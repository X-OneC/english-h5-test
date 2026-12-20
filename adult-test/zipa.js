// ZIPA 本地打分：Kaldi fbank + CTC Viterbi LLR 打分（映射拟合自 Pronunciada 官方包，音素分平均误差约 13 分）
// 浏览器与 node 共用。模型 log_probs 由外部 ort 会话提供。
'use strict';

// ---------- Kaldi fbank (lhotse FbankConfig: 80 mel, dither 0, snip_edges=false) ----------
function fftPow2(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      let t = re[i]; re[i] = re[j]; re[j] = t;
      t = im[i]; im[i] = im[j]; im[j] = t;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = -2 * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cwr = 1, cwi = 0;
      for (let k = 0; k < len / 2; k++) {
        const ur = re[i + k], ui = im[i + k];
        const vr = re[i + k + len / 2] * cwr - im[i + k + len / 2] * cwi;
        const vi = re[i + k + len / 2] * cwi + im[i + k + len / 2] * cwr;
        re[i + k] = ur + vr; im[i + k] = ui + vi;
        re[i + k + len / 2] = ur - vr; im[i + k + len / 2] = ui - vi;
        const nwr = cwr * wr - cwi * wi; cwi = cwr * wi + cwi * wr; cwr = nwr;
      }
    }
  }
}

const MEL = f => 1127 * Math.log(1 + f / 700);
let _melFilters = null;
function melFilters() {
  if (_melFilters) return _melFilters;
  const nfft = 512, nbins = nfft / 2 + 1, sr = 16000;
  const lo = MEL(20), hi = MEL(7600), step = (hi - lo) / 81;
  const filters = [];
  for (let m = 0; m < 80; m++) {
    const l = lo + step * m, c = l + step, r = c + step;
    const w = new Float32Array(nbins);
    for (let k = 0; k < nbins; k++) {
      const mel = MEL(k * sr / nfft);
      if (mel > l && mel < c) w[k] = (mel - l) / (c - l);
      else if (mel >= c && mel < r) w[k] = (r - mel) / (r - c);
    }
    filters.push(w);
  }
  _melFilters = filters;
  return filters;
}

function fbank(wav) {
  // wav: Float32Array [-1,1] @16k -> Float32Array [T*80]
  const N = wav.length, shift = 160, win = 400, nfft = 512;
  const T = Math.floor((N + 80) / 160);
  const filters = melFilters();
  const povey = new Float32Array(win);
  for (let i = 0; i < win; i++) povey[i] = Math.pow(0.54 - 0.46 * Math.cos(2 * Math.PI * i / (win - 1)), 0.85);
  const out = new Float32Array(T * 80);
  const frame = new Float32Array(win);
  const re = new Float32Array(nfft), im = new Float32Array(nfft);
  const at = i => { // snip_edges=false: reflection padding
    if (i < 0) i = -i;
    if (i >= N) i = 2 * (N - 1) - i;
    if (i < 0) i = 0; if (i >= N) i = N - 1;
    return wav[i];
  };
  for (let t = 0; t < T; t++) {
    const start = t * shift - 120; // 实测对齐 kaldi_native_fbank 的帧格（中心在 t*160+80）
    let mean = 0;
    for (let i = 0; i < win; i++) { frame[i] = at(start + i); mean += frame[i]; }
    mean /= win;
    let prev = frame[0] - mean;
    for (let i = 0; i < win; i++) {
      let v = frame[i] - mean;
      const pv = v - 0.97 * prev; prev = v;
      frame[i] = pv * povey[i];
    }
    re.fill(0); im.fill(0);
    re.set(frame);
    fftPow2(re, im);
    for (let m = 0; m < 80; m++) {
      const w = filters[m];
      let e = 0;
      for (let k = 0; k < w.length; k++) if (w[k] !== 0) e += w[k] * (re[k] * re[k] + im[k] * im[k]);
      out[t * 80 + m] = Math.log(Math.max(e, 1e-10));
    }
  }
  return { data: out, T };
}

// ---------- 打分：emission table + Viterbi LLR ----------
const V = 127;
function emission(lp, T) {
  // returns {tok: lp (same), blank: [T], wild: [T]}
  const blank = new Float32Array(T), wild = new Float32Array(T);
  for (let t = 0; t < T; t++) {
    const o = t * V;
    const a = lp[o], b = lp[o + 3];
    blank[t] = a > b ? a + Math.log1p(Math.exp(b - a)) : b + Math.log1p(Math.exp(a - b));
    let mx = -Infinity;
    for (let k = 0; k < V; k++) { if (k === 0 || k === 3) continue; if (lp[o + k] > mx) mx = lp[o + k]; }
    let s = 0;
    for (let k = 0; k < V; k++) { if (k === 0 || k === 3) continue; s += Math.exp(lp[o + k] - mx); }
    wild[t] = Math.max(mx + Math.log(s), -50);
  }
  return { blank, wild };
}

function viterbi(lp, em, T, flat, slotOf, wildSlot) {
  const M = flat.length, S = 2 * M + 1, NEG = -1e30;
  let dp = new Float64Array(S).fill(NEG); dp[0] = 0;
  const emitAt = (t, k) => {
    if ((k & 1) === 0) return em.blank[t];
    const ti = (k - 1) >> 1;
    return slotOf[ti] === wildSlot ? em.wild[t] : lp[t * V + flat[ti]];
  };
  for (let k = 0; k < S; k++) dp[k] += emitAt(0, k);
  const ndp = new Float64Array(S);
  for (let t = 1; t < T; t++) {
    ndp.set(dp);
    for (let k = 1; k < S; k++) {
      let cand = dp[k - 1];
      if ((k & 1) === 1 && k >= 2) {
        const ti = (k - 1) >> 1, pi = (k - 3) >> 1;
        if (flat[ti] !== flat[pi] || slotOf[ti] !== slotOf[pi]) cand = Math.max(cand, dp[k - 2]);
      }
      if (cand > ndp[k]) ndp[k] = cand;
    }
    for (let k = 0; k < S; k++) dp[k] = ndp[k] + emitAt(t, k);
  }
  return Math.max(dp[S - 1], dp[S - 2]);
}

const sigmoid = z => 1 / (1 + Math.exp(-z));
// 拟合常数（117 个音素样本对 Pronunciada 官方音素分拟合，MAE≈13）
const FIT = { a: 0.05, b: 0.20, c: 1.6 };

function scoreSentence(lp, T, sentence) {
  const em = emission(lp, T);
  const flat = [], slotOf = [], slotWord = [];
  sentence.words.forEach((w, wi) => w.phones.forEach(p => {
    const si = slotOf.length ? Math.max(...slotOf) + 1 : 0;
    p.toks.forEach(t => { flat.push(t); slotOf.push(si); });
    slotWord.push(wi);
  }));
  const nSlots = slotWord.length;
  const Lcan = viterbi(lp, em, T, flat, slotOf, -1);
  const phoneScore = [], present = [];
  for (let si = 0; si < nSlots; si++) {
    const Lw = viterbi(lp, em, T, flat, slotOf, si);
    const llrSub = Math.min(Lcan - Lw, 0);
    const f2 = [], s2 = [];
    for (let i = 0; i < flat.length; i++) if (slotOf[i] !== si) { f2.push(flat[i]); s2.push(slotOf[i]); }
    const Ld = viterbi(lp, em, T, f2, s2, -1);
    const llrDel = Lcan - Ld;
    phoneScore.push(Math.round(100 * sigmoid(FIT.a * llrSub + FIT.b * llrDel + FIT.c)));
    present.push(llrDel);
  }
  const words = sentence.words.map((w, wi) => {
    const idx = [];
    slotWord.forEach((x, i) => { if (x === wi) idx.push(i); });
    const mean = idx.reduce((s, i) => s + phoneScore[i], 0) / idx.length;
    const meanDel = idx.reduce((s, i) => s + present[i], 0) / idx.length;
    const pPresent = sigmoid(1.0 * (meanDel + 4));
    const score = Math.round(mean * (0.35 + 0.65 * pPresent));
    return { text: w.text, score, present: Math.round(100 * pPresent),
             phones: idx.map(i => ({ ipa: w.phones[idx.indexOf(i)] ? sentence.words[wi].phones[idx.indexOf(i)].ipa : '', score: phoneScore[i] })) };
  });
  const completeness = Math.round(words.reduce((s, w) => s + w.present, 0) / words.length);
  const accuracy = Math.round(words.reduce((s, w) => s + w.score, 0) / words.length);
  const total = Math.round(0.75 * accuracy + 0.25 * completeness);
  return { total, accuracy, completeness, words };
}

if (typeof module !== 'undefined') module.exports = { fbank, scoreSentence };
