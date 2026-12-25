'use strict';

// ===== V3 自研判定引擎（2026-12-25 按 Pronunciada 管道重设计，完整产品版）=====
// 9 层管道：L1 录音接入 → L2 预处理（重采样/PCM 归一/边缘静音补齐）→ L3 录音质量门
// → L4 特征（MFCC+差分+CMVN，掩码驱动）→ L5 DTW 对齐（含逐词/逐段删除代价）
// → L6 逐词证据（声音×present×长度 多因子连乘）→ L7 完整度链+流利度
// → L8 校准与封顶（宽严双头 logit 混合 + 短语/独词封顶 + 地板纪律）→ L9 结果合成。
// 纯代码、无模型文件；输出与 pron-judge.mjs 完全同形，app.js 渲染零改动。
// 机制出处：~/workspace/proactivity/pron-mechanism-audit-2026-12-25/机制清单.md（下称清单 #N）；
// 设计：~/workspace/proactivity/pron-engine-redesign-2026-12-25/设计稿.md。
// 阈值不在代码里写死：全部来自 judge-v3-calib.js 的标定参数（电池标定集产出）。

const SR = 16000;
const WIN = 400, HOP = 160, NFFT = 512, NMEL = 26, NCEP = 13;
const P_CLIP = 1e-4; // 清单 #21：概率全局 clip，防 logit 爆炸

// ================= L1 录音接入 =================
// 输入：Float32Array / 普通数组 / 多声道数组的数组。输出：单声道 Float32Array + 元信息。
// 清单 #4 前半：多声道取均值、NaN/Inf 清洗在此层落位。
function ingest(input) {
  let x;
  if (input && typeof input === 'object' && !Array.isArray(input) &&
      (Array.isArray(input.channels) || input.channels instanceof Float32Array)) {
    x = input.channels;
  } else { x = input; }
  let mono;
  if (Array.isArray(x) && x.length && (Array.isArray(x[0]) || x[0] instanceof Float32Array)) {
    const n = Math.min(...x.map(c => c.length));
    mono = new Float32Array(n);
    for (let i = 0; i < n; i++) { let s = 0; for (const c of x) s += c[i]; mono[i] = s / x.length; }
  } else {
    mono = new Float32Array(x ? x.length : 0);
    if (x) for (let i = 0; i < x.length; i++) mono[i] = x[i];
  }
  let peak = 0;
  for (let i = 0; i < mono.length; i++) {
    let v = mono[i];
    if (Number.isNaN(v)) v = 0; else if (v === Infinity) v = 1; else if (v === -Infinity) v = -1;
    mono[i] = v;
    const a = Math.abs(v); if (a > peak) peak = a;
  }
  return { wave: mono, peak, durationS: mono.length / SR };
}

// ================= L2 预处理 =================
// 线性插值重采样到 16k（浏览器录音链 shared/pcm.js 已统一 16k，此为离线/异源兜底；
// 清单 #5 的多相 FIR 口径在浏览器侧由 WebAudio 采样率统一承担，引擎内不重复实现）。
function resample16k(x, srcRate) {
  if (!srcRate || srcRate === SR) return x;
  if (srcRate < 1000 || srcRate > 768000) return x; // 清单 #5 合法范围外不猜
  const n = Math.max(1, Math.round(x.length * SR / srcRate));
  const out = new Float32Array(n);
  const ratio = srcRate / SR;
  for (let i = 0; i < n; i++) {
    const pos = i * ratio, j = Math.floor(pos), f = pos - j;
    const a = x[Math.min(j, x.length - 1)], b = x[Math.min(j + 1, x.length - 1)];
    out[i] = a + (b - a) * f;
  }
  return out;
}
// 清单 #4：整数 PCM 识别与归一（峰值 > 4.0 判未缩放整数 PCM）+ clip 到 [-1,1]
function normalizePcm(x) {
  let peak = 0;
  for (let i = 0; i < x.length; i++) { const a = Math.abs(x[i]); if (a > peak) peak = a; }
  const out = new Float32Array(x.length);
  if (peak > 4.0) {
    let allInt = true;
    for (let i = 0; i < x.length; i++) if (Math.abs(x[i] - Math.round(x[i])) > 1e-6) { allInt = false; break; }
    const scale = allInt ? (peak > 32767 ? 2147483648 : 32768) : peak;
    for (let i = 0; i < x.length; i++) out[i] = x[i] / scale;
  } else {
    for (let i = 0; i < x.length; i++) out[i] = x[i];
  }
  for (let i = 0; i < out.length; i++) out[i] = Math.max(-1, Math.min(1, out[i]));
  return out;
}
// 10ms 帧电平（与 MFCC 同 hop 网格）
function frameLevelsDb(x) {
  const n = Math.floor(x.length / HOP);
  const lv = new Float32Array(n);
  for (let f = 0; f < n; f++) {
    let s = 0;
    for (let k = 0; k < HOP; k++) { const v = x[f * HOP + k]; s += v * v; }
    lv[f] = 10 * Math.log10(s / HOP + 1e-12);
  }
  return lv;
}
function pctOf(sorted, q) { return sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(q * sorted.length)))]; }
// 语音帧掩码（清单 #3 的语音帧定义）：帧电平在 p95 的 35dB 内、且高于最静 60ms 的 12dB
function speechMask(x) {
  const lv = frameLevelsDb(x);
  const n = lv.length;
  if (!n) return { mask: new Uint8Array(0), levels: lv };
  const sorted = [...lv].sort((a, b) => a - b);
  const p95 = pctOf(sorted, 0.95);
  let quiet = Infinity;
  for (let i = 0; i + 6 <= n; i++) {
    let s = 0; for (let k = 0; k < 6; k++) s += lv[i + k];
    quiet = Math.min(quiet, s / 6);
  }
  if (!isFinite(quiet)) quiet = sorted[0];
  const mask = new Uint8Array(n);
  for (let f = 0; f < n; f++) mask[f] = (lv[f] >= p95 - 35 && lv[f] >= quiet + 12) ? 1 : 0;
  return { mask, levels: lv };
}
// 清单 #3：边缘静音补齐——语音距边缘 < 0.06s 的一侧补静音到 0.3s；正常留白不动
function edgePad(x) {
  const { mask } = speechMask(x);
  const n = mask.length;
  if (!n) return x;
  let first = -1, last = -1;
  for (let i = 0; i < n; i++) if (mask[i]) { if (first < 0) first = i; last = i; }
  if (first < 0) return x;
  const padHead = first * 0.01 < 0.06 ? Math.max(0, Math.round((0.3 - first * 0.01) * SR)) : 0;
  const tailS = (n - 1 - last) * 0.01;
  const padTail = tailS < 0.06 ? Math.max(0, Math.round((0.3 - tailS) * SR)) : 0;
  if (!padHead && !padTail) return x;
  const out = new Float32Array(padHead + x.length + padTail);
  out.set(x, padHead);
  return out;
}
// L2 总入口：重采样 → PCM 归一 → 边缘补齐 → 掩码（参照与录音同一管线）
function preprocess(input, srcRate) {
  const { wave } = ingest(input);
  let x = resample16k(wave, srcRate || SR);
  x = normalizePcm(x);
  x = edgePad(x);
  const { mask } = speechMask(x);
  return { wave: x, mask };
}

// ================= L3 录音质量门（清单 #1 + #2，阈值用 Pronunciada 原值） =================
const GATE = {
  clippedShare: 0.002, snrMin: 12.1, quietDb: -69.1,
  shortRatio: 0.716, silenceShare: 0.312, speechMinS: 0.3, secPerSyl: 0.192,
};
const GATE_HARD = ['clipped', 'too_noisy', 'too_quiet', 'mostly_silence'];
function qualityGate(samples, nSyl) {
  const FRAME = 320; // 20ms @16k
  const n = Math.floor(samples.length / FRAME);
  if (n < 5) return { issues: ['mostly_silence'], verdict: 'retry', snr: null, speechDb: null, speechRatio: 0, speechShare: 0 };
  let clip = 0, peak = 0;
  for (let i = 0; i < samples.length; i++) { const a = Math.abs(samples[i]); if (a > peak) peak = a; if (a >= 0.99) clip++; }
  if (peak >= 0.1) { // 削波平顶段：>=3 个连续样本贴在峰值 0.999 以上
    let run = 0;
    for (let i = 0; i < samples.length; i++) {
      if (Math.abs(samples[i]) >= peak * 0.999) { run++; if (run >= 3) clip++; } else run = 0;
    }
  }
  const clippedShare = clip / samples.length;
  const levels = [];
  for (let f = 0; f < n; f++) {
    let mean = 0; for (let k = 0; k < FRAME; k++) mean += samples[f * FRAME + k];
    mean /= FRAME;
    let s = 0; for (let k = 0; k < FRAME; k++) { const d = samples[f * FRAME + k] - mean; s += d * d; }
    levels.push(10 * Math.log10(s / FRAME + 1e-12));
  }
  const sorted = [...levels].sort((a, b) => a - b);
  const audible = sorted.filter(v => v > -90); // 清单 #2：数字静音不算噪声底
  const noise = audible.length ? pctOf(audible, 0.10) : -90;
  const p95 = pctOf(sorted, 0.95);
  const snr = p95 - noise;
  const speechThr = Math.max(p95 - 30, noise + 0.35 * (p95 - noise));
  const isSpeech = levels.map(v => v > speechThr);
  for (let f = 0; f < n; f++) { // 桥接 <100ms（5 帧）的间隙
    if (!isSpeech[f]) { let g = 0; while (f + g < n && !isSpeech[f + g] && g < 5) g++; if (g > 0 && g < 5 && f + g < n) for (let k = 0; k < g; k++) isSpeech[f + k] = true; }
  }
  let speechFrames = 0, speechLevelSum = 0;
  for (let f = 0; f < n; f++) if (isSpeech[f]) { speechFrames++; speechLevelSum += levels[f]; }
  const speechS = speechFrames * 0.02;
  const speechDb = speechFrames ? speechLevelSum / speechFrames : null;
  const speechShare = speechS / (samples.length / SR);
  const expected = (nSyl || 6) * GATE.secPerSyl;
  const speechRatio = speechS / expected;
  const issues = [];
  if (clippedShare > GATE.clippedShare) issues.push('clipped');
  if (snr < GATE.snrMin) issues.push('too_noisy');
  if (speechDb !== null && speechDb < GATE.quietDb) issues.push('too_quiet');
  if (speechRatio < GATE.shortRatio) issues.push('too_short');
  // 短提示（期望 <=1.5s）改判口径照清单 #1
  const silenceHit = expected <= 1.5
    ? speechS < Math.min(GATE.speechMinS, GATE.shortRatio * expected)
    : (speechShare < GATE.silenceShare || speechS < GATE.speechMinS);
  if (silenceHit) issues.push('mostly_silence');
  const hard = issues.filter(x => GATE_HARD.includes(x));
  return { issues, verdict: hard.length ? 'retry' : 'pass', hard, snr, speechDb, speechRatio, speechShare, speechS };
}

// ================= L4 特征层（复用旧引擎 MFCC 本体：mel 滤波器组 + DCT + 差分） =================
function fft512(re, im) {
  const n = NFFT;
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
    const ang = -2 * Math.PI / len;
    const wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cwr = 1, cwi = 0;
      for (let k = 0; k < len / 2; k++) {
        const ur = re[i + k], ui = im[i + k];
        const vr = re[i + k + len / 2] * cwr - im[i + k + len / 2] * cwi;
        const vi = re[i + k + len / 2] * cwi + im[i + k + len / 2] * cwr;
        re[i + k] = ur + vr; im[i + k] = ui + vi;
        re[i + k + len / 2] = ur - vr; im[i + k + len / 2] = ui - vi;
        const nwr = cwr * wr - cwi * wi;
        cwi = cwr * wi + cwi * wr; cwr = nwr;
      }
    }
  }
}
const FB = (() => {
  const hz2mel = (f) => 2595 * Math.log10(1 + f / 700);
  const mel2hz = (m) => 700 * (Math.pow(10, m / 2595) - 1);
  const lo = hz2mel(0), hi = hz2mel(SR / 2);
  const pts = [];
  for (let i = 0; i < NMEL + 2; i++) pts.push(mel2hz(lo + (hi - lo) * i / (NMEL + 1)));
  const bins = pts.map((p) => Math.floor((NFFT + 1) * p / SR));
  const fb = [];
  for (let m = 1; m <= NMEL; m++) {
    const row = new Float32Array(NFFT / 2 + 1);
    const l = bins[m - 1], c = bins[m], r = bins[m + 1];
    for (let k = l; k < c; k++) row[k] = (k - l) / Math.max(1, c - l);
    for (let k = c; k < r; k++) row[k] = (r - k) / Math.max(1, r - c);
    fb.push(row);
  }
  return fb;
})();
const HAMMING = (() => {
  const w = new Float32Array(WIN);
  for (let i = 0; i < WIN; i++) w[i] = 0.54 - 0.46 * Math.cos(2 * Math.PI * i / (WIN - 1));
  return w;
})();
function mfccRaw(input) {
  let x = input;
  if (x.length < WIN) { const p = new Float32Array(WIN); p.set(x); x = p; }
  const pe = new Float32Array(x.length);
  pe[0] = x[0];
  for (let i = 1; i < x.length; i++) pe[i] = x[i] - 0.97 * x[i - 1];
  const nFrames = 1 + Math.floor((x.length - WIN) / HOP);
  const cep = [];
  const re = new Float64Array(NFFT), im = new Float64Array(NFFT);
  for (let f = 0; f < nFrames; f++) {
    re.fill(0); im.fill(0);
    const off = f * HOP;
    for (let i = 0; i < WIN; i++) re[i] = pe[off + i] * HAMMING[i];
    fft512(re, im);
    const logE = new Float32Array(NMEL);
    for (let m = 0; m < NMEL; m++) {
      let s = 0; const row = FB[m];
      for (let k = 0; k <= NFFT / 2; k++) { const p = re[k] * re[k] + im[k] * im[k]; s += p * row[k]; }
      logE[m] = Math.log(Math.max(s, 1e-10));
    }
    const c = new Float32Array(NCEP);
    for (let k = 0; k < NCEP; k++) {
      let s = 0;
      for (let nn = 0; nn < NMEL; nn++) s += logE[nn] * Math.cos(Math.PI * k * (nn + 0.5) / NMEL);
      c[k] = s * Math.sqrt(2 / NMEL) * (k === 0 ? Math.sqrt(0.5) : 1);
    }
    cep.push(c);
  }
  const mean = new Float32Array(NCEP);
  for (const c of cep) for (let k = 0; k < NCEP; k++) mean[k] += c[k] / cep.length;
  const out = [];
  for (let f = 0; f < cep.length; f++) {
    const row = new Float32Array(NCEP * 2);
    for (let k = 0; k < NCEP; k++) row[k] = cep[f][k] - mean[k];
    for (let k = 0; k < NCEP; k++) {
      const prev = f === 0 ? cep[0][k] - mean[k] : cep[f - 1][k] - mean[k];
      row[NCEP + k] = row[k] - prev;
    }
    out.push(row);
  }
  return out;
}
// L4 总入口：MFCC → 按 L2 掩码保留语音帧 → CMVN（逐维减均值，参照与录音同做）
function featuresOf(pre) {
  const all = mfccRaw(pre.wave);
  const kept = [];
  const m = Math.min(all.length, pre.mask.length);
  for (let i = 0; i < m; i++) if (pre.mask[i]) kept.push(all[i]);
  const use = kept.length >= 3 ? kept : all;
  if (use.length) {
    const dim = use[0].length;
    const mean = new Float32Array(dim);
    for (const f of use) for (let d = 0; d < dim; d++) mean[d] += f[d];
    for (let d = 0; d < dim; d++) mean[d] /= use.length;
    for (let k = 0; k < use.length; k++) {
      const nf = new Float32Array(dim);
      for (let d = 0; d < dim; d++) nf[d] = use[k][d] - mean[d];
      use[k] = nf;
    }
  }
  return use;
}
// 参照条目构建（离线/测试与产品同一代码路径）：meta = {words:[{word, phones}], syllables, bounds:[[word,a,b]...]}
function buildRef(wave, srcRate, meta) {
  const pre = preprocess(wave, srcRate);
  const feats = featuresOf(pre);
  return {
    feats, speechSec: feats.length * 0.01,
    words: meta.words, syllables: meta.syllables,
    bounds: meta.bounds, // 分数坐标（参照保留帧比例），与 feats 同帧集
  };
}

// ================= L5 DTW 对齐层（含删除代价） =================
function localDist(a, b) { let d2 = 0; for (let k = 0; k < a.length; k++) { const d = b[k] - a[k]; d2 += d * d; } return Math.sqrt(d2); }
// 带约束 DTW：返回总代价、归一化距离、路径（复用旧引擎本体）
function dtwFull(a, b) {
  const n = a.length, m = b.length;
  if (!n || !m) return { total: Infinity, norm: Infinity, path: [] };
  const band = Math.max(Math.floor(Math.max(n, m) * 0.4), 20);
  const INF = 1e18;
  const cost = new Float64Array(n * m).fill(INF);
  const back = new Int8Array(n * m).fill(-1);
  const C = (i, j) => cost[i * m + j];
  for (let i = 0; i < n; i++) {
    const center = n > 1 ? Math.round(i * (m - 1) / (n - 1)) : 0;
    const j0 = Math.max(0, center - band), j1 = Math.min(m, center + band + 1);
    for (let j = j0; j < j1; j++) {
      const loc = localDist(a[i], b[j]);
      if (i === 0 && j === 0) { cost[0] = loc; continue; }
      let best = INF, bp = -1;
      if (j > 0 && C(i, j - 1) < best) { best = C(i, j - 1); bp = 0; }
      if (i > 0 && C(i - 1, j) < best) { best = C(i - 1, j); bp = 1; }
      if (i > 0 && j > 0 && C(i - 1, j - 1) < best) { best = C(i - 1, j - 1); bp = 2; }
      if (bp >= 0) { cost[i * m + j] = best + loc; back[i * m + j] = bp; }
    }
  }
  const total = C(n - 1, m - 1);
  if (!isFinite(total) || total >= INF / 2) return { total: Infinity, norm: Infinity, path: [] };
  const path = [];
  let i = n - 1, j = m - 1;
  while (true) {
    path.push([i, j]);
    if (i === 0 && j === 0) break;
    const bp = back[i * m + j];
    if (bp === 0) j -= 1; else if (bp === 1) i -= 1; else if (bp === 2) { i -= 1; j -= 1; } else break;
  }
  path.reverse();
  return { total, norm: total / path.length, path };
}
function dtwNorm(a, b) { return dtwFull(a, b).norm; }
// 对齐层总入口：全句对齐 + 每词跨度 + 删除证据（清单 #6/#7 的 DTW 等价物）
// 删除证据的构造（2026-12-25 标定三跑定版）：不用「跳过重对齐的代价差」——总代价随
// 参照长度机械变化、归一化后又被重路由噪声淹没，正样本删除证据全负、完整度崩坏。
// 改用跨度内的局部对照（llr_del 与 llr_sub 的混合等价物）：对词跨度内的每个测试帧，
// 比较它与「本词参照帧」的最佳距离 inMin 和与「邻域内非本词参照帧」的最佳距离 outMin，
// del = mean(outMin − inMin)。词真读了 → 本词参照明显更配（del 大正）；词没读 →
// 跨度里的声音本就是邻词的，与邻词参照同样配（del≈0 或负）。单次距离矩阵内算完。
function alignEvidence(ref, testFeats) {
  const full = dtwFull(ref.feats, testFeats);
  if (!full.path.length) return { impossible: true, dist: Infinity, words: [] };
  const R = ref.feats.length, T = testFeats.length;
  const D = new Float32Array(R * T);
  for (let i = 0; i < R; i++) for (let j = 0; j < T; j++) D[i * T + j] = localDist(ref.feats[i], testFeats[j]);
  const jsByI = new Map();
  for (const [i, j] of full.path) {
    if (!jsByI.has(i)) jsByI.set(i, []);
    jsByI.get(i).push(j);
  }
  const words = ref.bounds.map(([word, fa, fb], wi) => {
    const i0 = Math.floor(fa * R);
    const i1 = Math.max(i0 + 1, Math.floor(fb * R));
    // 跨度（清单 #7）：路径回溯给每词测试帧起止
    const jsAll = [];
    for (let i = i0; i < i1; i++) { const l = jsByI.get(i); if (l) for (const j of l) jsAll.push(j); }
    let span = null;
    if (jsAll.length) span = [Math.min(...jsAll), Math.max(...jsAll)];
    // 声音距离：路径跨度 ±3 帧窗口 min 估计器（清单 #19 的帧级取值，承接 V2.4 已验证口径）
    let d = 99;
    if (span) {
      const j0 = Math.max(0, span[0] - 3), j1 = Math.min(T, span[1] + 4);
      let sum = 0;
      for (let i = i0; i < i1; i++) {
        let mn = Infinity;
        for (let j = j0; j < j1; j++) { const dd = D[i * T + j]; if (dd < mn) mn = dd; }
        sum += mn;
      }
      d = sum / (i1 - i0);
    }
    // 删除证据：跨度内逐测试帧的 (outMin − inMin)，邻域 = 本词两侧各（词长+10）帧
    let del = -1000;
    const delSegs = [];
    if (span) {
      const o0 = Math.max(0, i0 - (i1 - i0) - 10), o1 = Math.min(R, i1 + (i1 - i0) + 10);
      const frameDel = [];
      for (let j = span[0]; j <= span[1]; j++) {
        let inMin = Infinity, outMin = Infinity;
        for (let i = i0; i < i1; i++) { const dd = D[i * T + j]; if (dd < inMin) inMin = dd; }
        for (let i = o0; i < o1; i++) { if (i >= i0 && i < i1) continue; const dd = D[i * T + j]; if (dd < outMin) outMin = dd; }
        frameDel.push(isFinite(outMin) && isFinite(inMin) ? outMin - inMin : 0);
      }
      del = frameDel.reduce((a, b) => a + b, 0) / frameDel.length;
      // 词内分段：按音素数把跨度切段（帧段近似音素位，设计 L6 第一版口径）
      const nSeg = Math.max(1, Math.min((ref.words[wi] && ref.words[wi].phones) || 3, frameDel.length, 6));
      for (let sIdx = 0; sIdx < nSeg; sIdx++) {
        const s0 = Math.floor(frameDel.length * sIdx / nSeg);
        const s1 = Math.max(s0 + 1, Math.floor(frameDel.length * (sIdx + 1) / nSeg));
        let ss = 0; for (let k = s0; k < s1; k++) ss += frameDel[k];
        delSegs.push(ss / (s1 - s0));
      }
    }
    const ratio = span ? (span[1] - span[0] + 1) / (i1 - i0) : 0;
    return { word, d, del, delSegs, span, ratio, refFrames: i1 - i0 };
  });
  return { impossible: false, dist: full.norm, total: full.total, words };
}

// ================= L6 逐词证据 / L7 完整度+流利度 / L8 校准封顶 / L9 合成 =================
const sigmoid = (x) => 1 / (1 + Math.exp(-x));
const clipP = (p) => Math.min(1 - P_CLIP, Math.max(P_CLIP, p)); // 清单 #21
const logit = (p) => Math.log(clipP(p) / (1 - clipP(p)));
function pyRound(x) {
  const f = Math.floor(x), d = x - f;
  if (d > 0.5) return f + 1;
  if (d < 0.5) return f;
  return f % 2 === 0 ? f : f + 1;
}
// cal: 本句标定参数（judge-v3-calib.js 产出）：
// { s, passLine, sentThr:{lenient,strict}, wordThr:[{lenient,strict}...],
//   delThr, delScale, delSegThr, alignMax, knee, floor, width }
function scoreWithCalib(ev, ref, cal) {
  const heads = ['lenient', 'strict'];
  // ---- L6：逐词多因子连乘（清单 #9 架构；#11 漏词硬规则；#15 长度因子）----
  const words = ev.words.map((w, wi) => {
    const omitted = w.delSegs.length > 0 && w.delSegs.every(v => v < cal.delSegThr); // 清单 #11
    // present 因子：delThr/delScale 由标定集正样本 del 分布产出（delThr≈正样本 q05）。
    // 未被硬规则判 omitted 的词，present 只在 [0.75, 1] 内微调：短功能词（It/and/a）的
    // del 证据天然弱（哪儿都能匹配），无地板时会被连续因子系统性课税（标定六跑实测
    // 句2 三声线齐落 54-57）；真漏词由 omitted 硬规则 + 声音因子负责，不靠 present 连乘。
    const present = omitted ? 0.12
      : Math.min(1, Math.max(0.75, sigmoid((w.del - cal.delThr) / Math.max(0.5, cal.delScale))));
    let length = 1;
    if (!omitted) { // 被判 omitted 的词不评长度因子（清单 #12 口径）
      if (w.ratio < cal.knee) length = Math.max(cal.floor, 1 - (1 - cal.floor) * (cal.knee - w.ratio) / cal.width);
    }
    const probs = {};
    for (const h of heads) {
      const thr = (cal.wordThr[wi] && cal.wordThr[wi][h]) || cal.sentThr[h];
      // 声音证据地板 0.2：超短词（I/a/It）的 DTW 距离有已知的不稳定下限（kid 地面
      // 真相文档实测：自研对 I/It 系统性虚高、Pronunciada 同词概率 0.91+），单个词的
      // 距离爆炸不许把整句词均值打穿；真错词由 present/omitted 与句级证据负责。
      const sound = Math.max(0.2, sigmoid((thr - w.d) / 2.2));
      probs[h] = clipP(sound * present * length);
    }
    return { word: w.word, d: w.d, del: w.del, omitted, present, length, ratio: w.ratio, span: w.span, probs };
  });
  // ---- L7：完整度链（清单 #12）+ 流利度（清单 #18，跨度免费副产品）----
  const nW = words.length || 1;
  let completeness = 1 - words.filter(w => w.omitted).length / nW;
  if (ev.impossible || words.every(w => w.omitted)) completeness = 0;
  let pauseCount = 0, pauseTotal = 0;
  for (let k = 0; k + 1 < words.length; k++) {
    const a = words[k].span, b = words[k + 1].span;
    if (a && b) {
      const gap = (b[0] - a[1] - 1) * 0.01;
      if (gap > 0.2) { pauseCount++; pauseTotal += gap; }
    }
  }
  const pausePenalty = Math.min(40, Math.max(0, pauseTotal - 0.5) * 18 + pauseCount * 3);
  let ratePenalty = 0;
  const durRatio = ref.speechSec > 0 ? (ev.testSpeechSec || 0) / ref.speechSec : 1;
  if (durRatio > 1.7) ratePenalty = Math.min(25, (durRatio - 1.7) * 22);
  if (durRatio > 0 && durRatio < 0.5) ratePenalty = Math.min(20, (0.5 - durRatio) * 40);
  const fluencyScore = Math.max(0, Math.min(100, pyRound(100 - pausePenalty - ratePenalty)));
  // ---- L8：宽严双头 + logit 域混合（清单 #17）+ 封顶（#13/#14）+ 地板（#20/#21）----
  const blend = (pl, ps) => sigmoid((1 - cal.s) * logit(pl) + cal.s * logit(ps));
  const wordProb = words.map(w => blend(w.probs.lenient, w.probs.strict));
  const meanWord = {};
  for (const h of heads) meanWord[h] = words.length ? words.reduce((s, w) => s + w.probs[h], 0) / words.length : P_CLIP;
  let sentProb, accProb;
  if (ev.impossible) { // 清单 #20：对齐不可能 → 地板分 + 完整度 0，不许外推凑分
    sentProb = P_CLIP; accProb = P_CLIP;
  } else {
    const sp = {}, ap = {};
    for (const h of heads) {
      ap[h] = clipP(sigmoid((cal.sentThr[h] - ev.dist) / 2.2));
      // 句概率 = 句级声音证据与逐词证据的几何平均：两者是同一证据的两个视角，
      // 连乘会双重课税（标定四跑实测正样本被压 10+ 分）；几何平均与 Pronunciada
      // 标定混合头的「多证据合成」口径一致。
      sp[h] = clipP(Math.sqrt(ap[h] * meanWord[h]));
    }
    accProb = blend(ap.lenient, ap.strict);
    sentProb = blend(sp.lenient, sp.strict);
    // 跨句对照因子（清单 #6 llr_sub 的句级等价物）：DTW 单参照距离不是内容证据——
    // 读别的句也能在被拉伸的对齐里拿到中等距离（标定四跑实测句3/句4 读漏进句1）。
    // margin = 其他句参照的平均距离 − 本句距离：读对了本句时 margin 显著为正，
    // 读的是别的句时 margin 为负。无对照参照（如单句调用）时因子取 1 不生效。
    if (typeof ev.margin === 'number' && isFinite(ev.margin) && cal.marginThr != null) {
      // marginThr 标定在负样本分布上沿之下：margin 健康的正样本只轻微受影响，
      // 只有 margin 跌进错句区（显著为负）才被重压——它是内容封门，不是普遍税。
      const mf = sigmoid((ev.margin - cal.marginThr) / Math.max(0.8, cal.marginScale || 1.2));
      sentProb = clipP(sentProb * (0.2 + 0.8 * mf));
    }
    const meanBlend = words.length ? wordProb.reduce((a, b) => a + b, 0) / words.length : P_CLIP;
    if (words.length <= 4 || (ref.syllables || 99) <= 8) sentProb = Math.min(sentProb, meanBlend); // 清单 #13 短语封顶
    if (words.length === 1) sentProb = wordProb[0]; // 清单 #14 独词封顶（句概率 := 词概率）
  }
  // ---- L9：结果合成（与 pron-judge 完全同形）----
  let score = pyRound(100 * sentProb);
  let accuracyScore = pyRound(100 * accProb);
  if (words.length === 1 && wordProb[0] < 0.5) { // 清单 #14：词 0-10 分封顶 (3+7*prob/0.5)/10
    const cap = Math.round(100 * (3.0 + 7.0 * wordProb[0] / 0.5) / 10);
    score = Math.min(score, cap); accuracyScore = Math.min(accuracyScore, cap);
  }
  if (ev.impossible) { score = Math.min(score, 3); accuracyScore = Math.min(accuracyScore, 3); }
  const verdict = score >= (cal.passLine || 60) ? 'pass' : 'fail';
  if (verdict === 'fail') score = Math.min(score, (cal.passLine || 60) - 1);
  return {
    score, accuracyScore,
    completeness: pyRound(100 * completeness),
    fluencyScore,
    words: words.map((w, wi) => ({
      word: w.word, pct: pyRound(100 * wordProb[wi]),
      weak: pyRound(100 * wordProb[wi]) < 80, covered: !w.omitted, phones: [],
    })),
    verdict,
    failReason: verdict === 'pass' ? null : (ev.impossible ? 'content_mismatch' : 'content'),
    contentGate: !!ev.impossible,
    _ev: { dist: ev.dist, words: words.map(w => ({ word: w.word, d: w.d, del: w.del, omitted: w.omitted })) },
  };
}

// ================= 对外 API =================
// judgeSentence：samples 为任意采样率波形（浏览器链已 16k）；ref 为 buildRef 条目或 refdata 条目
function judgeSentence(samples, srcRate, ref, cal, allRefs) {
  const pre = preprocess(samples, srcRate);
  const gate = qualityGate(pre.wave, ref.syllables);
  if (gate.verdict === 'retry') return { verdict: 'quality', issues: gate.hard, quality: gate };
  const testFeats = featuresOf(pre);
  const ev = alignEvidence(ref, testFeats);
  ev.testSpeechSec = testFeats.length * 0.01;
  if (allRefs && allRefs.length > 1) {
    const others = allRefs.filter(r => r !== ref).map(r => dtwNorm(r.feats, testFeats)).filter(isFinite);
    if (others.length && isFinite(ev.dist)) ev.margin = others.reduce((a, b) => a + b, 0) / others.length - ev.dist;
  }
  if (ev.dist > cal.alignMax) ev.impossible = true;
  const r = scoreWithCalib(ev, ref, cal);
  r.quality = gate;
  return r;
}
// 纯证据提取（标定/电池用，不含质量门拦截，便于看全量分布）
// allRefs 给全课参照时附带跨句对照 margin（其他句平均距离 − 本句距离）
function evidence(samples, srcRate, ref, allRefs) {
  const pre = preprocess(samples, srcRate);
  const testFeats = featuresOf(pre);
  const ev = alignEvidence(ref, testFeats);
  ev.testSpeechSec = testFeats.length * 0.01;
  ev.gate = qualityGate(pre.wave, ref.syllables);
  if (allRefs && allRefs.length > 1) {
    const others = allRefs.filter(r => r !== ref).map(r => dtwNorm(r.feats, testFeats)).filter(isFinite);
    if (others.length && isFinite(ev.dist)) ev.margin = others.reduce((a, b) => a + b, 0) / others.length - ev.dist;
  }
  return ev;
}
// refdata 条目（紧凑数组）→ 引擎参照条目
function refFromData(entry) {
  return {
    feats: entry.feats.map(row => Float32Array.from(row)),
    speechSec: entry.speechSec,
    words: entry.words, syllables: entry.syllables, bounds: entry.bounds,
  };
}
// 浏览器适配：与 pron-judge 同用法 createV3Judge({refData, calib}) → { score(samples, idx) }
function createV3Judge(opts) {
  const refs = opts.refData.map(refFromData);
  return {
    score(samples, idx) {
      const sent = opts.calib.sentences[idx];
      if (!sent || !refs[idx]) return { verdict: 'quality', issues: ['mostly_silence'], quality: null };
      // s / passLine 在标定文件顶层，须并入句级参数（漏并会让 logit 混合吃到 undefined 出 NaN 分）
      const cal = { ...sent, s: opts.calib.s, passLine: opts.calib.passLine };
      return judgeSentence(samples, SR, refs[idx], cal, refs);
    },
    free() {},
  };
}

const V3Judge = {
  ingest, preprocess, qualityGate, mfccRaw, featuresOf, buildRef,
  dtwFull, dtwNorm, alignEvidence, scoreWithCalib, judgeSentence, evidence,
  refFromData, createV3Judge, GATE, GATE_HARD, SR,
};
if (typeof globalThis !== 'undefined') globalThis.V3Judge = V3Judge;
if (typeof module !== 'undefined' && module.exports) module.exports = V3Judge;
