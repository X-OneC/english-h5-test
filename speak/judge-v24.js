'use strict';

// ===== V2.4 判定（在 V2.3 基础上修归因，不动红线闸门；与 Python ours_judge_v24.py 等价移植）=====
// 改动：①逐词估计器换路径跨度 ±3 帧窗口 min（修 I/a/It 假弱）②流利度事件层
// （VAD 切块 + 块级 DTW 对齐，指到具体词）③三项分开输出 content/words/fluency。
// ===== 自研声学比对判定（无任何第三方 ASR / 模型）=====
// 原理：把用户录音与老师带读音频都转成 MFCC 声学特征（手写 mel 滤波器组 + DCT），
// 用 DTW 对齐后算平均帧距离：越小越像。另加时长门：有效语音太短直接判没读完。
// 本文件与离线原型（dtw-proto/，Python）算法逐项对齐，阈值由真实样本校准：
// l 本人正常读全句距离 ≤14.22，读数字 ≥16.86（2026-12-20，句 1 实测）。

const SR = 16000;
const WIN = 400, HOP = 160, NFFT = 512, NMEL = 26, NCEP = 13;

// ---- radix-2 FFT（512 点，零填充）----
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

// ---- mel 滤波器组（与原型一致：2595*log10 公式）----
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

// ---- 静音裁剪：10ms 帧能量，首尾低于峰值 8% 的部分去掉 ----
function trimSilence(x) {
  const frame = 160;
  const n = Math.floor(x.length / frame);
  if (n === 0) return x;
  const e = new Float32Array(n);
  let peak = 0;
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let k = 0; k < frame; k++) { const v = x[i * frame + k]; s += v * v; }
    e[i] = s / frame;
    if (e[i] > peak) peak = e[i];
  }
  if (peak <= 0) return new Float32Array(0);
  let a = -1, b = -1;
  for (let i = 0; i < n; i++) if (e[i] > peak * 0.08) { if (a < 0) a = i; b = i; }
  if (a < 0) return new Float32Array(0);
  return x.slice(a * frame, (b + 1) * frame);
}

// ---- 帧能量（与 MFCC 帧同 hop 对齐），供去静音帧使用 ----
function frameEnergies(x) {
  const n = Math.floor(x.length / HOP);
  const e = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let k = 0; k < HOP; k++) { const v = x[i * HOP + k]; s += v * v; }
    e[i] = s / HOP;
  }
  return e;
}

// ---- V2.4 新增：不裁剪版分析（流利度层切块特征用，与 Python _drop_sil_cmvn(seg, mfcc(seg)) 对齐：
// 不做 trim_silence，直接 MFCC -> 去静音帧 -> CMVN）----
function analyzeNoTrim(input) {
  const featsAll = mfccRaw(input);
  const e = frameEnergies(input);
  let peak = 0;
  for (let i = 0; i < e.length; i++) if (e[i] > peak) peak = e[i];
  const feats = [];
  const m = Math.min(e.length, featsAll.length);
  for (let i = 0; i < m; i++) if (e[i] > peak * 0.01) feats.push(featsAll[i]);
  const kept = feats.length ? feats : featsAll;
  if (kept.length) {
    const dim = kept[0].length;
    const mean = new Float32Array(dim);
    for (const f of kept) for (let d = 0; d < dim; d++) mean[d] += f[d];
    for (let d = 0; d < dim; d++) mean[d] /= kept.length;
    for (let k = 0; k < kept.length; k++) {
      const nf = new Float32Array(dim);
      for (let d = 0; d < dim; d++) nf[d] = kept[k][d] - mean[d];
      kept[k] = nf;
    }
  }
  return kept;
}

// ---- 分析：裁剪 -> MFCC -> 去静音帧（能量 ≤ 峰值 1% 的帧丢弃）----
// 2026-12-20 真机慢读实测：逐词停顿的静音帧曾把距离从 13.9 抬到 17.3 误判不过；
// 去静音帧后正样本 12.5–13.9、数字段 15.5–15.7，分离恢复（离线全样本验证）。
function analyze(input) {
  const x = trimSilence(input);
  const featsAll = mfccRaw(x);
  const e = frameEnergies(x);
  let peak = 0;
  for (let i = 0; i < e.length; i++) if (e[i] > peak) peak = e[i];
  const feats = [];
  const m = Math.min(e.length, featsAll.length);
  for (let i = 0; i < m; i++) if (e[i] > peak * 0.01) feats.push(featsAll[i]);
  const kept = feats.length ? feats : featsAll;
  // CMVN（2026-12-20 真机 s11 教训）：逐维减去本段均值，消除手机/房间的声道偏移。
  // 真机正确读曾被声道偏移抬到 16.5 判不过，加 CMVN 后 13.9 过线；参照与录音同做。
  if (kept.length) {
    const dim = kept[0].length;
    const mean = new Float32Array(dim);
    for (const f of kept) for (let d = 0; d < dim; d++) mean[d] += f[d];
    for (let d = 0; d < dim; d++) mean[d] /= kept.length;
    for (let k = 0; k < kept.length; k++) {
      const nf = new Float32Array(dim);
      for (let d = 0; d < dim; d++) nf[d] = kept[k][d] - mean[d];
      kept[k] = nf;
    }
  }
  return { feats: kept, speechSec: kept.length * 0.01 };
}

// ---- MFCC + 一阶差分 + CMN，返回帧数组（每帧 26 维 Float32Array）----
function mfcc(input) {
  return analyze(input).feats;
}

function mfccRaw(input) {
  let x = input;
  if (x.length < WIN) {
    const p = new Float32Array(WIN);
    p.set(x);
    x = p;
  }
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
      let s = 0;
      const row = FB[m];
      for (let k = 0; k <= NFFT / 2; k++) {
        const p = re[k] * re[k] + im[k] * im[k];
        s += p * row[k];
      }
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
  // CMN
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

// ---- DTW（缩放对角线带约束，路径长度归一化；与原型 dtw.py 对齐）----
function dtwDistance(a, b) {
  const n = a.length, m = b.length;
  if (n === 0 || m === 0) return Infinity;
  const band = Math.max(Math.floor(Math.max(n, m) * 0.4), 20);
  const INF = 1e18;
  let prev = new Float64Array(m).fill(INF);
  let prevLen = new Float64Array(m);
  for (let i = 0; i < n; i++) {
    const cur = new Float64Array(m).fill(INF);
    const curLen = new Float64Array(m);
    const center = n > 1 ? Math.round(i * (m - 1) / (n - 1)) : 0;
    const j0 = Math.max(0, center - band), j1 = Math.min(m, center + band + 1);
    for (let j = j0; j < j1; j++) {
      let s = 0;
      const ai = a[i], bj = b[j];
      for (let k = 0; k < ai.length; k++) { const d = ai[k] - bj[k]; s += d * d; }
      const local = Math.sqrt(s);
      if (i === 0 && j === 0) { cur[j] = local; curLen[j] = 1; continue; }
      let best = INF, bl = 0;
      if (j > 0 && cur[j - 1] < best) { best = cur[j - 1]; bl = curLen[j - 1]; }
      if (prev[j] < best) { best = prev[j]; bl = prevLen[j]; }
      if (j > 0 && prev[j - 1] < best) { best = prev[j - 1]; bl = prevLen[j - 1]; }
      if (best < INF) { cur[j] = best + local; curLen[j] = bl + 1; }
    }
    prev = cur; prevLen = curLen;
  }
  if (prevLen[m - 1] === 0) return Infinity;
  return prev[m - 1] / prevLen[m - 1];
}

// ---- 对外判定 ----
// ref: analyze() 的参照结果 {feats, speechSec}；testSamples: 用户录音 16k float
// 返回 {verdict: 'pass'|'fail'|'short'|'silent', distance, ratio}
// 逐句阈值：每句的「天然距离」不同（跨 3 个声线正确读实测：句2 普遍比句1 远 1 分左右），
// 用同一把尺时句2 的正确读会被误杀（l 真机 14.9 即此例）。
// 阈值 = 该句跨声线正确读最大距离 + 3.5（l 本人口音偏移量，句1 实测 ≤2.9）。
const PASS_THRESHOLDS = [14.5, 15.4, 15.0, 12.5, 13.2];
const PASS_THRESHOLD = PASS_THRESHOLDS[0];
function judge(testSamples, ref, threshold) {
  const thr = typeof threshold === 'number' ? threshold : PASS_THRESHOLD;
  let peak = 0;
  for (let i = 0; i < testSamples.length; i++) { const a = Math.abs(testSamples[i]); if (a > peak) peak = a; }
  if (testSamples.length < 4000 || peak < 0.001) return { verdict: 'silent', distance: null, ratio: 0 };
  const a = analyze(testSamples);
  const ratio = ref.speechSec > 0 ? a.speechSec / ref.speechSec : 0;
  if (ratio < 0.5) return { verdict: 'short', distance: null, ratio };
  const d = dtwDistance(ref.feats, a.feats);
  return { verdict: d <= thr ? 'pass' : 'fail', distance: d, ratio };
}

// ===== 带路径 DTW + 逐词评分 =====
// 词边界来自逐词停顿版带读的切分（映射到正常带读的保留帧比例）；
// 逐词分数 = 该词参照帧段在对齐路径上的平均局部距离；逐词阈值由 3 个其他声线正确读校准。
function dtwWithPath(a, b) {
  const n = a.length, m = b.length;
  if (!n || !m) return { dist: Infinity, path: [] };
  const band = Math.max(Math.floor(Math.max(n, m) * 0.4), 20);
  const INF = 1e18;
  const cost = new Float64Array(n * m).fill(INF);
  const back = new Int8Array(n * m).fill(-1);
  const C = (i, j) => cost[i * m + j];
  for (let i = 0; i < n; i++) {
    const center = n > 1 ? Math.round(i * (m - 1) / (n - 1)) : 0;
    const j0 = Math.max(0, center - band), j1 = Math.min(m, center + band + 1);
    for (let j = j0; j < j1; j++) {
      let d2 = 0;
      for (let k = 0; k < a[i].length; k++) { const d = b[j][k] - a[i][k]; d2 += d * d; }
      const loc = Math.sqrt(d2);
      if (i === 0 && j === 0) { cost[0] = loc; continue; }
      let best = INF, bp = -1;
      if (j > 0 && C(i, j - 1) < best) { best = C(i, j - 1); bp = 0; }
      if (i > 0 && C(i - 1, j) < best) { best = C(i - 1, j); bp = 1; }
      if (i > 0 && j > 0 && C(i - 1, j - 1) < best) { best = C(i - 1, j - 1); bp = 2; }
      if (bp >= 0) { cost[i * m + j] = best + loc; back[i * m + j] = bp; }
    }
  }
  const total = C(n - 1, m - 1);
  if (!isFinite(total) || total >= INF / 2) return { dist: Infinity, path: [] };
  const path = [];
  let i = n - 1, j = m - 1;
  while (true) {
    path.push([i, j]);
    if (i === 0 && j === 0) break;
    const bp = back[i * m + j];
    if (bp === 0) j -= 1; else if (bp === 1) i -= 1; else if (bp === 2) { i -= 1; j -= 1; } else break;
  }
  path.reverse();
  return { dist: total / path.length, path };
}
function localDist(a, b) { let d2 = 0; for (let k = 0; k < a.length; k++) { const d = b[k] - a[k]; d2 += d * d; } return Math.sqrt(d2); }
// bounds: [[word, startFrac, endFrac]...]（参照保留帧比例）; thresholds: [..]
// 返回 [{word, score, weak}]
function wordScores(refFeats, testFeats, bounds, thresholds) {
  const { path } = dtwWithPath(refFeats, testFeats);
  if (!path.length) return null;
  const prof = new Float64Array(refFeats.length).fill(99);
  for (const [i, j] of path) {
    const d = localDist(refFeats[i], testFeats[j]);
    if (d < prof[i]) prof[i] = d;
  }
  return bounds.map(([word, a, b], k) => {
    const i0 = Math.floor(a * refFeats.length);
    const i1 = Math.max(i0 + 1, Math.floor(b * refFeats.length));
    let s = 0; for (let i = i0; i < i1; i++) s += prof[i];
    const score = s / (i1 - i0);
    // pct：逐词百分制（相对分：词距离对该词阈值的换算，与 Pronunciada 的人类校准分不同）
    // covered：宽松覆盖（距离 <= 1.5 倍阈值）——只判「这个词的位置有没有读到」，不判读得好不好
    const pct = Math.round(100 / (1 + Math.exp((score - thresholds[k]) / 3)));
    return { word, score, pct, weak: score > thresholds[k], covered: score <= thresholds[k] * 1.5 };
  });
}

// Python round() 是银行家舍入（.5 取偶），JS Math.round 是 .5 向上；
// V2.4 出分统一用 pyRound 与 Python 版逐分对齐（如总分 88.5 → 88 而非 89）。
function pyRound(x) {
  const f = Math.floor(x);
  const d = x - f;
  if (d > 0.5) return f + 1;
  if (d < 0.5) return f;
  return f % 2 === 0 ? f : f + 1;
}

// ===== V2.4 逐词估计器（窗口 min，修超短词假弱；与 Python ours_judge_v24._word_details 等价）=====
// V2.3 只取 DTW 路径上的对齐帧算距离，路径在词首错位几帧就把超短词（I/a/It）整段污染。
// V2.4：每词取其路径跨度 ±3 帧的本地窗口，逐参照帧在窗口内取 min 后求均值；
// 只在词的邻域找最佳匹配帧、不跨词搜索，缺词/错词洗不白。阈值表与 covered（1.5 倍）口径不动。
function wordScoresV24(refFeats, testFeats, bounds, thresholds) {
  const { path } = dtwWithPath(refFeats, testFeats);
  if (!path.length) return null;
  const jsByI = new Map();
  for (const [i, j] of path) {
    if (!jsByI.has(i)) jsByI.set(i, []);
    jsByI.get(i).push(j);
  }
  return bounds.map(([word, a, b], k) => {
    const i0 = Math.floor(a * refFeats.length);
    const i1 = Math.max(i0 + 1, Math.floor(b * refFeats.length));
    const jsAll = [];
    for (let i = i0; i < i1; i++) { const l = jsByI.get(i); if (l) for (const j of l) jsAll.push(j); }
    let d;
    if (jsAll.length) {
      const j0 = Math.max(0, Math.min(...jsAll) - 3);
      const j1 = Math.min(testFeats.length, Math.max(...jsAll) + 4);
      let sum = 0;
      for (let i = i0; i < i1; i++) {
        let mn = Infinity;
        for (let j = j0; j < j1; j++) { const dd = localDist(refFeats[i], testFeats[j]); if (dd < mn) mn = dd; }
        sum += mn;
      }
      d = sum / (i1 - i0);
    } else {
      d = 99.0;
    }
    const thr = thresholds[k];
    const pct = pyRound(100 / (1 + Math.exp((d - thr) / 3)));
    return { word, dist: d, score: d, pct, thr, weak: d > thr, covered: d <= thr * 1.5 };
  });
}

// ===== V2.4 流利度层（与 Python _bursts/_burst_feats/_fluency 等价移植）=====
// 原始波形 VAD 切语音块（10ms 帧能量 > 峰值 1% 为有声，≥0.30s 静音切块）→
// 块级单调 DP 对齐到词（成本 = DTW 距离×帧数 + 时长先验罚 10/帧）→
// ≥1.0s 停顿后允许下一块与上一块重叠一词，重叠被选中 = 词内卡顿，否则词间长停顿。
function burstsOf(x) {
  const frame = 160;
  const n = Math.floor(x.length / frame);
  if (n < 10) return [];
  const e = new Float32Array(n);
  let peak = 0;
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let k = 0; k < frame; k++) { const v = x[i * frame + k]; s += v * v; }
    e[i] = s / frame;
    if (e[i] > peak) peak = e[i];
  }
  if (peak <= 0) return [];
  const speech = new Array(n);
  const idx = [];
  for (let i = 0; i < n; i++) { speech[i] = e[i] > peak * 0.01; if (speech[i]) idx.push(i); }
  if (!idx.length) return [];
  const s0 = idx[0], s1 = idx[idx.length - 1];
  let bursts = [];
  let runStart = s0, i = s0;
  while (i <= s1) {
    if (!speech[i]) {
      let j = i;
      while (j <= s1 && !speech[j]) j++;
      if (j - i >= 30) { bursts.push([runStart * 0.01, i * 0.01]); runStart = j; }
      i = j;
    } else i++;
  }
  bursts.push([runStart * 0.01, (s1 + 1) * 0.01]);
  bursts = bursts.filter(([a, b]) => b - a >= 0.08);
  return bursts;
}
function burstFeats(x, a, b) {
  const seg = x.slice(Math.floor(a * 16000), Math.floor(b * 16000));
  if (seg.length < 400) return null;
  const f = analyzeNoTrim(seg);
  return f.length >= 3 ? f : null;
}
function fluencyOf(testSamples, refFeats, bounds, nTestFrames) {
  const words = bounds.map(bnd => bnd[0]);
  const bursts = burstsOf(testSamples).filter(([a, b]) => b - a >= 0.15);
  if (!bursts.length) return { score: 100, events: [] };
  const longAfter = new Set();
  for (let k = 0; k < bursts.length - 1; k++) if (bursts[k + 1][0] - bursts[k][1] >= 1.0) longAfter.add(k);
  if (!longAfter.size) return { score: 100, events: [] };
  const refWords = bounds.map(([w, a, b]) => {
    const i0 = Math.floor(a * refFeats.length);
    const i1 = Math.max(i0 + 1, Math.floor(b * refFeats.length));
    return refFeats.slice(i0, i1);
  });
  const bfeats = bursts.map(([a, b]) => burstFeats(testSamples, a, b));
  if (bfeats.some(f => !f)) return { score: 100, events: [] };
  const B = bursts.length, W = words.length;
  const ratio = nTestFrames ? nTestFrames / refFeats.length : 1.0;
  let states = new Map([[0, { cost: 0, assign: [] }]]);
  for (let k = 0; k < B; k++) {
    const nstates = new Map();
    for (const [i, st] of states) {
      if (i >= W) continue;
      for (let j = i + 1; j <= Math.min(W, i + 3); j++) {
        const span = [];
        let expFrames = 0;
        for (let t = i; t < j; t++) { for (const fr of refWords[t]) span.push(fr); expFrames += refWords[t].length; }
        expFrames *= ratio;
        const nc = st.cost + dtwDistance(span, bfeats[k]) * bfeats[k].length + 10.0 * Math.abs(expFrames - bfeats[k].length);
        const starts = [j];
        if (longAfter.has(k) && j - 1 > i) starts.push(j - 1);
        for (const ns of starts) {
          if (!nstates.has(ns) || nc < nstates.get(ns).cost) {
            nstates.set(ns, { cost: nc, assign: [...st.assign, [i, j - 1]] });
          }
        }
      }
    }
    states = nstates;
    if (!states.size) break;
  }
  let final = null;
  for (const st of states.values()) {
    if (st.assign.length && st.assign[st.assign.length - 1][1] === W - 1) {
      if (!final || st.cost < final.cost) final = st;
    }
  }
  if (!final) return { score: 100, events: [] };
  const assign = final.assign;
  const events = [];
  for (const k of [...longAfter].sort((x, y) => x - y)) {
    if (k + 1 >= B) continue;
    const prevLast = assign[k][1];
    const nextFirst = assign[k + 1][0];
    const dur = bursts[k + 1][0] - bursts[k][1];
    const durR = Math.round(dur * 100) / 100;
    if (nextFirst === prevLast) {
      events.push({ type: 'hesitation_inside_word', word: words[prevLast], word_index: prevLast, duration_s: durR });
    } else {
      events.push({ type: 'long_pause', after_word: words[prevLast], before_word: words[nextFirst], word_index: nextFirst, duration_s: durR });
    }
  }
  let penalty = 0;
  for (const ev of events) penalty += Math.min(35.0, 15 + 10 * (ev.duration_s - 1.0));
  return { score: pyRound(Math.max(0.0, 100.0 - penalty)), events };
}

// ===== 录音质量门（借 Pronunciada quality.py 的机制，阈值按儿童放宽） =====
// 打分前先验录音本身：太吵/太轻/削波/几乎没声 → 不下判定、请重录，
// 不让环境问题冤枉读的人（电视噪声误杀就是这么来的）。
// 测法与 Pronunciada 一致：20ms 帧电平 dB；SNR = p95 − p10（无需 VAD）；
// 期望语音时长 = 音节数 × 0.192s（英语 FLEURS 中位）。其成人版 too_short 线 0.716
// 会误拦孩子快读（c01 实测 0.66），这里放宽到 0.5；且 too_short 不作硬拦，
// 短读由判定自身的时长门（对参照）处理，质量门只硬拦会污染判定的四项。
const SYLLABLES = [6, 5, 6, 8, 8]; // 五句各自的音节数
function _pct(sorted, q) { return sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(q * sorted.length)))]; }
function qualityGate(samples, nSyl) {
  const FRAME = 320; // 20ms @16k
  const n = Math.floor(samples.length / FRAME);
  if (n < 5) return { issues: ['mostly_silence'], snr: null, speechDb: null, speechRatio: 0 };
  const levels = [];
  let clip = 0, peak = 0;
  for (let i = 0; i < samples.length; i++) { const a = Math.abs(samples[i]); if (a > peak) peak = a; if (a >= 0.99) clip++; }
  // 削波平顶段：>=3 个连续样本贴在峰值 0.999 以上（录爆后被缩放的情况）
  if (peak >= 0.1) {
    let run = 0;
    for (let i = 0; i < samples.length; i++) {
      if (Math.abs(samples[i]) >= peak * 0.999) { run++; if (run >= 3) clip++; } else run = 0;
    }
  }
  const clippedShare = clip / samples.length;
  for (let f = 0; f < n; f++) {
    let mean = 0; for (let k = 0; k < FRAME; k++) mean += samples[f * FRAME + k];
    mean /= FRAME;
    let s = 0; for (let k = 0; k < FRAME; k++) { const d = samples[f * FRAME + k] - mean; s += d * d; }
    levels.push(10 * Math.log10(s / FRAME + 1e-12));
  }
  const sorted = [...levels].sort((x, y) => x - y);
  const audible = sorted.filter(v => v > -90);
  const noise = audible.length ? _pct(audible, 0.10) : -90;
  const p95 = _pct(sorted, 0.95);
  const snr = p95 - noise;
  const speechThr = Math.max(p95 - 30, noise + 0.35 * (p95 - noise));
  const isSpeech = levels.map(v => v > speechThr);
  for (let f = 0; f < n; f++) { // 桥接 <100ms 的间隙
    if (!isSpeech[f]) { let g = 0; while (f + g < n && !isSpeech[f + g] && g < 5) g++; if (g > 0 && g < 5 && f + g < n) { for (let k = 0; k < g; k++) isSpeech[f + k] = true; } }
  }
  let speechFrames = 0, speechLevelSum = 0;
  for (let f = 0; f < n; f++) if (isSpeech[f]) { speechFrames++; speechLevelSum += levels[f]; }
  const speechS = speechFrames * 0.02;
  const speechDb = speechFrames ? speechLevelSum / speechFrames : null;
  const speechShare = speechS / (samples.length / 16000);
  const expected = (nSyl || 6) * 0.192;
  const speechRatio = speechS / expected;
  const issues = [];
  if (clippedShare > 0.002) issues.push('clipped');
  if (snr < 12.1) issues.push('too_noisy');
  if (speechDb !== null && speechDb < -69.1) issues.push('too_quiet');
  if (speechRatio < 0.5) issues.push('too_short');
  if (speechShare < 0.312 || speechS < 0.3) issues.push('mostly_silence');
  return { issues, snr, speechDb, speechRatio, speechShare };
}
const QUALITY_HARD = ['clipped', 'too_noisy', 'too_quiet', 'mostly_silence'];

// ===== V2.2 复合判定（2026-12-20 深夜 91 例离线电池定版） =====
// V2.1 的 (间隔>=1.2 || 弱词<=1) 中弱词支路是错句漏过的主通道：漏过的 34 个
// 负样本弱词全 <=1、间隔多为负——读的明明更像另一句，却被弱词支路放进来；
// 而弱词硬顶又会误杀真实孩子（c01/c02 弱词 4）。故 V2.2 改为：
//   过 = 时长门 && 距离<=逐句阈值 && (相对间隔>=1.2 || 慢读豁免)
// 慢读豁免 = 时长比>=2 && 距离<=阈值-1 && 弱词<=1 && 间隔>=0
// （读得特别慢会天然压低间隔，孩子慢读 s10 间隔仅 +0.4 靠此保住）。
// 离线成绩：错句漏过 34→4（残余全为 books/pencils 同框句对，声学不可分），
// 真实孩子样本全过。判定前先过质量门：录音本身不合格不下判定、请重录。
function judgeV2(testSamples, refs, idx, bounds, wthrs) {
  const thr = PASS_THRESHOLDS[idx];
  let peak = 0;
  for (let i = 0; i < testSamples.length; i++) { const a = Math.abs(testSamples[i]); if (a > peak) peak = a; }
  if (testSamples.length < 4000 || peak < 0.001) return { verdict: 'silent', distance: null, margin: null, weak: null, ratio: 0 };
  const q = qualityGate(testSamples, SYLLABLES[idx]);
  const hard = q.issues.filter(x => QUALITY_HARD.includes(x));
  if (hard.length) return { verdict: 'quality', issues: hard, quality: q, distance: null, margin: null, weak: null, ratio: 0 };
  const a = analyze(testSamples);
  const ref = refs[idx];
  const ratio = ref.speechSec > 0 ? a.speechSec / ref.speechSec : 0;
  if (ratio < 0.5) return { verdict: 'short', distance: null, margin: null, weak: null, ratio, score: null, completeness: Math.round(100 * ratio) };
  const ds = refs.map(r => dtwDistance(r.feats, a.feats));
  const dist = ds[idx];
  let others = 0; for (let j = 0; j < ds.length; j++) if (j !== idx) others += ds[j];
  const margin = others / (ds.length - 1) - dist;
  const ws = wordScores(ref.feats, a.feats, bounds, wthrs);
  const weak = ws ? ws.filter(w => w.weak).length : 99;
  const slowRescue = ratio >= 2 && dist <= thr - 1 && weak <= 1 && margin >= 0;
  const pass = dist <= thr && (margin >= 1.2 || slowRescue);
  // ===== V2.3 出分层（学 Pronunciada 的报表形态：总分 + 逐词分 + 完整度单列） =====
  // 总分是相对分：距离对本句阈值的换算（过线≈66 分，明显好≈90+）；
  // 间隔为负（读起来更像另一句）时封顶 45——借 Pronunciada 的短句封顶思想：
  // 分数不许高于证据支持的程度。且总分与判定不许打架：不过时封顶 59。
  // 完整度只测「词位读满没有」= 宽松词覆盖（1.5 倍阈值），与总分分开报。
  // 不用弱词占比（孩子每个词都超成人词阈值时会把完整度冤成个位数），
  // 不用时长比（孩子发音时长天然短、慢速带读参照天然长，两头都不准）。
  // 已知边界：「只读后半句」会把前半的词位也松松对上，完整度会高估——
  // 那种读法由总分与判定拦（59 分封顶），完整度不负责抓它；音素级完整度我们没有。
  // 注意：这是相对分，不是 Pronunciada 那种对齐人类评分的校准分；校准靠后续标注样本拟合。
  let score = 100 / (1 + Math.exp((dist - thr - 1.5) / 2.2));
  if (margin < 0) score = Math.min(score, 45);
  if (!pass) score = Math.min(score, 59);
  score = Math.round(score);
  const completeness = ws && ws.length ? Math.round(100 * ws.filter(w => w.covered).length / ws.length) : null;
  return { verdict: pass ? 'pass' : 'fail', distance: dist, margin, weak, ratio, words: ws, quality: q, score, completeness };
}

// ===== V2.4 复合判定（2026-12-21，与 Python ours_judge_v24.judge 等价）=====
// 红线闸门（质量门、时长比、整句距离+间隔、慢读豁免）与 V2.3 逐行一致，未动。
// 变化只有三处：①逐词估计器换窗口 min（wordScoresV24）②新增流利度层（fluencyOf）
// ③三项分开输出（accuracyScore / words / fluencyScore+fluencyEvents）；
// 总判定 = 内容过 && 流利度分 >= 40；总分在 accuracy 基础上受流利度封顶，任一不过封顶 59。
function judgeV24(testSamples, refs, idx, bounds, wthrs) {
  const thr = PASS_THRESHOLDS[idx];
  let peak = 0;
  for (let i = 0; i < testSamples.length; i++) { const a = Math.abs(testSamples[i]); if (a > peak) peak = a; }
  if (testSamples.length < 4000 || peak < 0.001) return { verdict: 'silent', distance: null, margin: null, weak: null, ratio: 0 };
  const q = qualityGate(testSamples, SYLLABLES[idx]);
  const hard = q.issues.filter(x => QUALITY_HARD.includes(x));
  if (hard.length) return { verdict: 'quality', issues: hard, quality: q, distance: null, margin: null, weak: null, ratio: 0 };
  const a = analyze(testSamples);
  const ref = refs[idx];
  const ratio = ref.speechSec > 0 ? a.speechSec / ref.speechSec : 0;
  if (ratio < 0.5) return { verdict: 'short', distance: null, margin: null, weak: null, ratio, score: null, completeness: pyRound(100 * ratio) };
  const ds = refs.map(r => dtwDistance(r.feats, a.feats));
  const dist = ds[idx];
  let others = 0; for (let j = 0; j < ds.length; j++) if (j !== idx) others += ds[j];
  const margin = others / (ds.length - 1) - dist;
  const ws = wordScoresV24(ref.feats, a.feats, bounds, wthrs);
  const weak = ws ? ws.filter(w => w.weak).length : 99;
  const flu = fluencyOf(testSamples, ref.feats, bounds, a.feats.length);
  const slowRescue = ratio >= 2 && dist <= thr - 1 && weak <= 1 && margin >= 0;
  const contentOk = dist <= thr && (margin >= 1.2 || slowRescue);
  const fluencyOk = flu.score >= 40;
  const pass = contentOk && fluencyOk;
  let rawScore = 100 / (1 + Math.exp((dist - thr - 1.5) / 2.2));
  if (margin < 0) rawScore = Math.min(rawScore, 45.0);
  let accuracy = contentOk ? rawScore : Math.min(rawScore, 59.0);
  let total = flu.events.length ? Math.min(accuracy, 40 + 0.6 * flu.score) : accuracy;
  if (!pass) total = Math.min(total, 59.0);
  // V2.4.1 硬性内容门（2026-12-21 红线事故，与 Python ours_judge_v24.py 同口径）：
  // 整句距离超阈值且间隔 <1.2 = 内容与目标句对不上（乱读/数字/无关内容）。
  // 逐词窗口 min 对这类语音会逐词捡到近似帧（实测读数字逐词全绿、完整度 100），
  // 词级证据不足以定罪，由整句证据直接塌缩呈现：总分 ≤15、逐词全弱不覆盖、完整度 0。
  // 通过样本 dist 必 ≤ 阈值，本门对 pass 样本不可能触发；强噪声（too_noisy）时
  // 距离/间隔不可信，属「没法验」不塌缩（判定仍不过）。
  // 边界带：dist 在阈值下 0.5 内且间隔 <0.8 同样算对不上（s05→句2 实测 dist 与阈值贴线）。
  // 两档条件对 pass 样本均不可能触发：pass 需间隔 ≥1.2，或慢读豁免 dist ≤ 阈值-1。
  // 环境豁免：数字样本录音干净（SNR 56–61）、孩子正常读 SNR ≥35；白噪样本 SNR 仅
  // 12.6/17.5，距离/间隔被噪声污染，不作内容定罪（与 Python 版同口径，字段 snr）。
  const contentGate = !q.issues.includes('too_noisy') && (q.snr == null || q.snr >= 20) &&
    ((dist > thr && margin < 1.2) || (dist >= thr - 0.5 && margin < 0.8));
  let wordsOut = ws;
  let weakOut = weak;
  if (contentGate) {
    const gateScore = Math.min(15, Math.max(3, pyRound(15 * (margin + 1.5) / 2.7)));
    total = Math.min(total, gateScore);
    accuracy = Math.min(accuracy, gateScore);
    if (ws) {
      wordsOut = ws.map(w => ({ ...w, weak: true, covered: false, pct: Math.min(w.pct, 12) }));
      weakOut = wordsOut.length;
    }
  }
  const completeness = wordsOut && wordsOut.length ? pyRound(100 * wordsOut.filter(w => w.covered).length / wordsOut.length) : null;
  return {
    verdict: pass ? 'pass' : 'fail',
    failReason: pass ? null : (contentGate ? 'content_mismatch' : (contentOk ? 'fluency' : 'content')),
    contentGate,
    distance: dist, margin, weak: weakOut, ratio, words: wordsOut, quality: q,
    score: pyRound(total), accuracyScore: pyRound(accuracy),
    fluencyScore: flu.score, fluencyEvents: flu.events, completeness,
  };
}

const DtwJudge = { mfcc, analyze, analyzeNoTrim, dtwDistance, judge, judgeV2, judgeV24, trimSilence, PASS_THRESHOLD, PASS_THRESHOLDS, dtwWithPath, wordScores, wordScoresV24, fluencyOf, burstsOf, qualityGate, SYLLABLES };
if (typeof globalThis !== 'undefined') globalThis.DtwJudge = DtwJudge;
if (typeof module !== 'undefined' && module.exports) module.exports = DtwJudge;
