// Pronunciada 主判适配层（浏览器 WASM 官方构建 1.4.0，与 Python 包同数：
// 官方 cpp/npm README 称十语言样例与 Python 包四位小数一致；本地 kid 五句
// 实测 total 与 judge-results-20261221.json 逐项差 0）。
// 输入：Float32Array 16k 单声道 + 官方 target（phones_for 生成，随 pron-targets-*.js 走）。
// 输出：与自研 judgeV24 相同的页面结果形状（score/accuracyScore/completeness/
// fluencyScore/words[{word,pct,weak,covered,phones}]），app.js 渲染零改动。
// 口径：total/accuracy/fluency/completeness 与逐词分全用官方 scores；
// 逐词 pct = 官方词分（0–10）×10；弱词线 <80、弱音线 <60（与小程序 SPEC §4 一致）；
// verdict 线：total ≥ 60 为 pass（SPEC 骨架线）。
// 内容门（承接 V2.4.1 红线）：官方口径下读数字 total 41–48、prob 0.09–0.39，
// 个别词分仍偏高——整句证据（total<50 且 prob<0.40）确认内容对不上时，
// 呈现按 V2.4.1 同规则塌缩（总分 ≤15、逐词全弱不覆盖、完整度 0）。
// 完整度闸门（2026-12-21 l 拍板，课页转真机案：乱读句5 给 51/48/14）：官方
// total/accuracy 是独立回归头、合成不含完整度，内容对不上时能撑到 51 分。
// 适配层只压呈现、不动官方分：完整度 ≤50 → 塌缩（总分/准确 ≤ max(3, 完整度
// ×0.35)，逐词全弱不覆盖，完整度照实显示）。
// 调整方向（l 2026-12-22 定，首轮回归 44 例正样本 7 例被压后）：
// A 噪声豁免——SNR 低（测法同自研质量门：20ms 帧电平 p95−p10）时完整度多半
//   被引擎低估，不塌缩；C 砍掉 50–100 封顶区（少检一词的正样本不削）；
//   已判 fail 的案子不计入零压分口径。回归：test-pron-gate.mjs。
// 豁免线定 10（2026-12-22 回归两轮实测校准）：本估计器下干净 TTS 声线实测
//   13.7–18.9、真噪声正样本 13.1/17.7，两组交叠、无阈值能分开；而按新口径
//   噪声正样本原始分全已 fail（豁免与否不计压分），豁免在现有样本里实际只
//   会漏过错句（线 20 时漏 6 例、线 15 时漏 3 例）。故线压到极端噪声区 <10：
//   只保护烂到 SNR 个位数的录音，红线（错句高分清零）优先。
import { createScorer } from './vendor/pronunciada/index.mjs?v=2026122204';

export const PASS_LINE = 60;
export const WEAK_WORD_LINE = 80;
export const WEAK_PHONE_LINE = 60;

const pyRound = (x) => Math.floor(x + 0.5);

// SNR 估计（与自研质量门同测法，借 Pronunciada quality.py 机制）：
// 20ms 帧电平 dB，SNR = p95 − p10(audible)。样本太短返回 null（按可信处理）。
export function estimateSnr(samples) {
  const FRAME = 320;
  const n = Math.floor(samples.length / FRAME);
  if (n < 5) return null;
  const levels = [];
  for (let f = 0; f < n; f++) {
    let mean = 0;
    for (let k = 0; k < FRAME; k++) mean += samples[f * FRAME + k];
    mean /= FRAME;
    let s = 0;
    for (let k = 0; k < FRAME; k++) { const d = samples[f * FRAME + k] - mean; s += d * d; }
    levels.push(10 * Math.log10(s / FRAME + 1e-12));
  }
  const sorted = [...levels].sort((a, b) => a - b);
  const audible = sorted.filter((v) => v > -90);
  const pct = (arr, q) => arr[Math.min(arr.length - 1, Math.max(0, Math.floor(q * arr.length)))];
  const noise = audible.length ? pct(audible, 0.10) : -90;
  return pct(sorted, 0.95) - noise;
}

// opts.trustworthy === false（SNR<10 的极端噪声）时完整度闸门不塌缩（A 豁免）
export function adaptResult(r, opts = {}) {
  const s = r.scores || {};
  const total = pyRound(100 * (s.total ?? r.prob ?? 0));
  const words = (r.words || []).map((w) => {
    const pct = pyRound(10 * (typeof w.score === 'number' ? w.score : 10 * (w.prob ?? 0)));
    return {
      word: w.text,
      pct,
      weak: pct < WEAK_WORD_LINE,
      covered: !w.omitted,
      omitted: !!w.omitted,
      phones: (w.phones || []).map((p) => {
        const pp = pyRound(10 * (typeof p.score === 'number' ? p.score : 10 * (p.prob ?? 0)));
        return { ipa: p.ipa, pct: pp, weak: pp < WEAK_PHONE_LINE };
      }),
    };
  });
  let score = total;
  let accuracyScore = pyRound(100 * (s.accuracy ?? 0));
  let completeness = pyRound(100 * (r.completeness ?? 0));
  const probGate = total < 50 && (r.prob ?? 1) < 0.40;
  const compGate = completeness <= 50 && opts.trustworthy !== false;
  const contentGate = probGate || compGate;
  if (probGate) {
    const gateScore = Math.min(15, Math.max(3, pyRound(20 * (r.prob ?? 0))));
    score = Math.min(score, gateScore);
    accuracyScore = Math.min(accuracyScore, gateScore);
    completeness = 0;
    for (const w of words) { w.weak = true; w.covered = false; w.pct = Math.min(w.pct, 12); }
  }
  if (compGate) {
    const gateScore = Math.max(3, pyRound(completeness * 0.35));
    score = Math.min(score, gateScore);
    accuracyScore = Math.min(accuracyScore, gateScore);
    for (const w of words) { w.weak = true; w.covered = false; w.pct = Math.min(w.pct, 12); }
  }
  return {
    verdict: score >= PASS_LINE ? 'pass' : 'fail',
    failReason: contentGate ? 'content_mismatch' : (score >= PASS_LINE ? null : 'content'),
    contentGate,
    engine: 'pronunciada',
    score,
    accuracyScore,
    completeness,
    fluencyScore: pyRound(100 * (s.fluency ?? 0)),
    fluencyEvents: [],
    words,
    weak: words.filter((w) => w.weak).length,
    prob: r.prob,
    snr: opts.snr ?? null,
  };
}

// targets: 官方 target 数组（与课程句序一致）；loader: window.PronLoader（提供 URL 常量与进度条）
export async function createPronJudge({ targets, modelUrl, bundleUrl, onProgress }) {
  const scorer = await createScorer({
    lang: 'en',
    model: modelUrl,
    bundle: bundleUrl,
    onProgress: onProgress || undefined,
  });
  return {
    scorer,
    score(samples, idx) {
      const t = targets[idx];
      if (!t) throw new Error('no pronunciada target for sentence ' + idx);
      const snr = estimateSnr(samples);
      return adaptResult(scorer.score(samples, t, 0.5), { trustworthy: snr == null || snr >= 10, snr });
    },
    free() { try { scorer.free(); } catch (e) { /* 已释放 */ } },
  };
}
