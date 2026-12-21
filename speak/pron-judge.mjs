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
import { createScorer } from './vendor/pronunciada/index.mjs';

export const PASS_LINE = 60;
export const WEAK_WORD_LINE = 80;
export const WEAK_PHONE_LINE = 60;

const pyRound = (x) => Math.floor(x + 0.5);

export function adaptResult(r) {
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
  const contentGate = total < 50 && (r.prob ?? 1) < 0.40;
  if (contentGate) {
    const gateScore = Math.min(15, Math.max(3, pyRound(20 * (r.prob ?? 0))));
    score = Math.min(score, gateScore);
    accuracyScore = Math.min(accuracyScore, gateScore);
    completeness = 0;
    for (const w of words) { w.weak = true; w.covered = false; w.pct = Math.min(w.pct, 12); }
  }
  return {
    verdict: total >= PASS_LINE && !contentGate ? 'pass' : 'fail',
    failReason: contentGate ? 'content_mismatch' : (total >= PASS_LINE ? null : 'content'),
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
      return adaptResult(scorer.score(samples, t, 0.5));
    },
    free() { try { scorer.free(); } catch (e) { /* 已释放 */ } },
  };
}
