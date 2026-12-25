/* judge-b.js — 路线B 自研判定：音素后验·内容验证（2026-12-25 工程移植）
 *
 * 链：录音(16k Float32) → Kaldi fbank(JS，源自 adult-test/zipa.js 并经实测
 * 修正：其名义 povey 窗与 kaldi_native_fbank 不符，脉冲探针测得 knf 有效窗
 * = Hann^0.85、已按此改窗并换 knf 的 eps 对数底；修正后全文件 fbank 与 knf
 * 平均差 0.001 量级) → ZIPA-small q4 ONNX（zipa-small-crctc-500k，
 * CC BY 4.0；与 Pronunciada 共用同一模型文件 models/model.onnx——两文件
 * log_probs 实测逐值一致，max|diff|=0）→ CTC 贪心解码出 IPA 音素串 →
 * 音素折叠（去修饰符/清浊/近音元音，表与离线验证脚本 route_b3.py 逐字同源）
 * → 对本课全部句子算半全局对齐编辑距离 SG → 闭集 argmin + τ/灰区/边距裁决。
 *
 * 裁决（τ/灰区/边距由 SpeechOcean762 儿童子集全量标定，见 judge-b-calib.js）：
 *   argmin≠本句 或 SG>grayHi → fail；SG≤τ → pass；灰区(τ<SG≤grayHi)首犯 →
 *   verdict 'quality'（issues:['unclear']，页面走重录提示）；同句再犯灰区 →
 *   按边距 margin（次小 SG − 本句 SG）≥ marginLine 判 pass、否则 fail。
 *
 * 结果同形（与 pron-judge.mjs / judge-v3.js 一致，app.js 渲染零改动）：
 *   {verdict, score, accuracyScore, completeness, fluencyScore, words[{word,pct,weak,covered,phones}]}
 * 映射口径（如实，不编造发音分）：
 *   accuracyScore = 100×(1−SG)：内容音素匹配度，不是声学发音质量分；
 *   completeness = 逐词覆盖率（词级半全局 NED≤0.5 的词占比）——漏词的真实信号；
 *   逐词 pct = 100×(1−该词在解码串中的最佳局部 NED)，weak 线 <80 同现行口径；
 *   fluencyScore = null：本引擎无流利度信号，不编造（上传元数据按 null 处理）；
 *   score = (accuracyScore + completeness)/2 取整。
 *   工程量（SG/argmin/margin/解码串）只进 result.b 供测试对账，页面不渲染。
 */
(function (global) {
'use strict';

const TOKENS = ["<blk>", "<sos/eos>", "<unk>", "▁", "a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k", "l", "m", "n", "o", "p", "q", "r", "s", "t", "u", "v", "w", "x", "y", "z", "æ", "ç", "ð", "ø", "ħ", "ŋ", "œ", "ǀ", "ǁ", "ǂ", "ǃ", "ɐ", "ɑ", "ɒ", "ɓ", "ɔ", "ɕ", "ɖ", "ɗ", "ɘ", "ə", "ɛ", "ɜ", "ɞ", "ɟ", "ɠ", "ɢ", "ɣ", "ɤ", "ɥ", "ɦ", "ɧ", "ɨ", "ɪ", "ɬ", "ɭ", "ɮ", "ɯ", "ɰ", "ɱ", "ɲ", "ɳ", "ɴ", "ɵ", "ɶ", "ɸ", "ɹ", "ɺ", "ɻ", "ɽ", "ɾ", "ʀ", "ʁ", "ʂ", "ʃ", "ʄ", "ʈ", "ʉ", "ʊ", "ʋ", "ʌ", "ʍ", "ʎ", "ʏ", "ʐ", "ʑ", "ʒ", "ʔ", "ʕ", "ʘ", "ʙ", "ʛ", "ʜ", "ʝ", "ʟ", "ʡ", "ʢ", "ʰ", "ʲ", "ʷ", "ʼ", "ː", "˞", "ˠ", "ˤ", "̃", "̚", "̥", "̩", "̪", "̴", "̺", "β", "θ", "χ", "ᶑ", "ⱱ"];
const FOLD_TABLES = {"DIACR": ["\u02b0", "\u02b2", "\u02b7", "\u02bc", "\u02d0", "\u02de", "\u02e0", "\u02e4", "\u0303", "\u031a", "\u0325", "\u0329", "\u032a", "\u0334", "\u033a"], "FOLD2": {"b": "p", "d": "t", "g": "k", "v": "f", "z": "s", "\u0292": "\u0283", "\u00f0": "\u03b8", "\u027e": "t", "\u0279": "r", "\u0261": "k"}, "FOLD3": {"\u026a": "i", "\u028a": "u", "\u00e6": "\u025b"}};
const DIACR = new Set(FOLD_TABLES.DIACR);
const FOLD2 = FOLD_TABLES.FOLD2, FOLD3 = FOLD_TABLES.FOLD3;
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

// 音素折叠（route_b3.py fold 逐字移植；按码点迭代，与 Python str 迭代一致）
function fold(s) {
  let out = '';
  for (const ch of s) {
    if (DIACR.has(ch)) continue;
    let c = has(FOLD2, ch) ? FOLD2[ch] : ch;
    c = has(FOLD3, c) ? FOLD3[c] : c;
    out += c;
  }
  return out;
}

function lev(a, b) {
  if (a.length < b.length) { const t = a; a = b; b = t; }
  let prev = new Array(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] !== b[j - 1] ? 1 : 0));
    }
    prev = cur;
  }
  return prev[b.length];
}

// 半全局对齐归一化编辑距离（route_b3.py semiglobal_ned_full 逐字移植）：
// 目标必须全长被覆盖，解码串首尾多余内容免费、内部插入计费。入参为码点数组。
function sgNed(dec, tgt) {
  const n = dec.length, m = tgt.length;
  if (!m) return 1.0;
  let prev = new Array(m + 1);
  for (let j = 0; j <= m; j++) prev[j] = j;
  let best = prev[m];
  for (let i = 1; i <= n; i++) {
    const cur = new Array(m + 1).fill(0);
    for (let j = 1; j <= m; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (dec[i - 1] !== tgt[j - 1] ? 1 : 0));
    }
    prev = cur;
    if (prev[m] < best) best = prev[m];
  }
  return best / m;
}

// PRON_TARGETS 条目 → B 目标（词级/句级 IPA 串 + 折叠码点数组，建一次复用）
function buildTargets(pronTargets) {
  return pronTargets.map(t => {
    const words = t.words.map(w => {
      const ipas = [];
      for (const syl of w.syllables) for (const ph of syl.phones) ipas.push(ph.ipa);
      const ipa = ipas.join('');
      return { text: w.text, ipas, ipa, foldedArr: [...fold(ipa)] };
    });
    const full = words.map(w => w.ipa).join('');
    return { text: t.text, words, foldedArr: [...fold(full)] };
  });
}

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
  // 窗函数：kaldi_native_fbank 的有效窗经脉冲探针实测 = Hann^0.85（并非名义
  // povey 的 (0.54-0.46cos)^0.85——后者边缘值 0.117 与实测 w(0)=0 矛盾；
  // hann^0.85 对探针窗形拟合 RMSE 0.0024，全文件 fbank 与 knf 平均差 0.001）。
  const povey = new Float32Array(win);
  for (let i = 0; i < win; i++) povey[i] = Math.pow(0.5 - 0.5 * Math.cos(2 * Math.PI * i / (win - 1)), 0.85);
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
      out[t * 80 + m] = Math.log(Math.max(e, 1.1920928955078125e-07)); // knf eps (float32 epsilon) 对数底
    }
  }
  return { data: out, T };
}



// CTC 贪心解码（route_b_zipa.py decode 逐字移植）：逐帧 argmax、塌缩重复、去 blank(0)，
// token 串直接拼接（'▁' 为词界 token，后续按 Python 同口径处理）。
function greedyDecode(lp, T, V) {
  let out = '', prev = -1;
  for (let t = 0; t < T; t++) {
    const o = t * V;
    let bi = 0, bv = lp[o];
    for (let k = 1; k < V; k++) if (lp[o + k] > bv) { bv = lp[o + k]; bi = k; }
    if (bi !== prev && bi !== 0) out += TOKENS[bi] || '?';
    prev = bi;
  }
  return out;
}

const DEFAULT_CALIB = { tau: 0.60, grayHi: 0.75, margin: 0.10, wordHit: 0.5 };

// session/ort 由调用方注入：浏览器 = ort-web 全局 ort + InferenceSession；
// Node 验收 = onnxruntime-node。模型 = ZIPA-small q4（见文件头注）。
function createBJudge(opts) {
  const ort = opts.ort, session = opts.session;
  const calib = Object.assign({}, DEFAULT_CALIB, opts.calib || {});
  const tgts = buildTargets(opts.targets);
  const graySeen = new Map(); // sentenceIdx -> 已命中灰区次数（出最终裁决即清零）
  const V = 127;

  async function score(samples, idx) {
    const fb = fbank(samples);
    const x = new ort.Tensor('float32', fb.data, [1, fb.T, 80]);
    const xl = new ort.Tensor('int64', BigInt64Array.from([BigInt(fb.T)]), [1]);
    const out = await session.run({ x, x_lens: xl });
    const lpT = out.log_probs, lpLenT = out.log_probs_len;
    const T = Number(lpLenT.data[0]);
    const raw = greedyDecode(lpT.data, T, V);
    const decArr = [...fold(raw.replace(/▁/g, ''))];
    const sgs = tgts.map(t => sgNed(decArr, t.foldedArr));
    let argmin = 0;
    for (let j = 1; j < sgs.length; j++) if (sgs[j] < sgs[argmin]) argmin = j;
    const sgT = sgs[idx];
    let margin = Infinity;
    for (let j = 0; j < sgs.length; j++) if (j !== idx && sgs[j] - sgT < margin) margin = sgs[j] - sgT;

    // 逐词内容证据：该词折叠串在解码串中的最佳局部（半全局）NED
    const tgt = tgts[idx];
    const words = tgt.words.map(w => {
      const wNed = sgNed(decArr, w.foldedArr);
      const pct = Math.max(0, Math.min(100, Math.round(100 * (1 - wNed))));
      return {
        word: w.text, pct, weak: pct < 80, covered: wNed <= calib.wordHit,
        phones: w.ipas.map(ipa => ({ ipa, pct })),
        _wNed: wNed,
      };
    });
    const coveredN = words.filter(w => w.covered).length;
    const completeness = Math.round(100 * coveredN / words.length);
    const accuracyScore = Math.max(0, Math.min(100, Math.round(100 * (1 - sgT))));
    const bInfo = { sg: +sgT.toFixed(4), argmin, margin: +margin.toFixed(4), decoded: raw };

    let verdict;
    if (argmin !== idx || sgT > calib.grayHi) {
      verdict = 'fail'; graySeen.delete(idx);
    } else if (sgT <= calib.tau) {
      verdict = 'pass'; graySeen.delete(idx);
    } else {
      // 灰区：首犯提示重录（quality 态不出分），同句再犯按边距裁决
      const n = (graySeen.get(idx) || 0) + 1;
      if (n < 2) {
        graySeen.set(idx, n);
        return { verdict: 'quality', issues: ['unclear'], b: bInfo };
      }
      verdict = margin >= calib.margin ? 'pass' : 'fail';
      graySeen.delete(idx);
      bInfo.grayResolved = true;
    }
    const score = Math.round((accuracyScore + completeness) / 2);
    return {
      verdict, score, accuracyScore, completeness, fluencyScore: null,
      words: words.map(w => ({ word: w.word, pct: w.pct, weak: w.weak, covered: w.covered, phones: w.phones })),
      b: bInfo,
    };
  }
  return { score, targets: tgts, calib };
}

const BJudge = { createBJudge, fold, sgNed, lev, greedyDecode, fbank, buildTargets, TOKENS, DEFAULT_CALIB };
if (typeof module !== 'undefined' && module.exports) module.exports = BJudge;
else global.BJudge = BJudge;
})(typeof window !== 'undefined' ? window : globalThis);
