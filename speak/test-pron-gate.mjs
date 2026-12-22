// 完整度闸门回归（l 拍板口径 + 课页硬性验收线；2026-12-22 调整方向 A+C+fail 豁免）：
// 1) 正样本零压分（硬指标，新口径）：kid 五句、成人、battery91 全部正样本（含
//    重噪声 SNR10/SNR5）、p002/p003 老师音——原始分已 pass（≥60）的案子闸门后
//    score/accuracyScore 必须与官方原始分逐例相等；已判 fail 的变动只记录不判 FAIL。
//    噪声豁免：SNR<20 时完整度闸门不塌缩；50–100 封顶区已砍除。
// 2) 错句组（音频打句5 target、源句≠句5 的 41 例）：闸门后 ≥50 分必须归零。
// 3) l 真机案复现：构造官方原始结果 (total .51 / acc .48 / comp .14) 过
//    adaptResult，总分必须 = 5。
// 4) 数字负例 × 句1–5：闸门后全部 <60 且 ≤18。
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
globalThis.window = globalThis;
require('./pron-targets-p001.js'); require('./pron-targets-p002.js'); require('./pron-targets-p003.js');
require('./lesson-p002.js'); require('./lesson-p003.js');

function readWav(file) {
  const b = fs.readFileSync(file);
  let off = 12, data = null;
  while (off < b.length - 8) {
    const id = b.toString('ascii', off, off + 4), size = b.readUInt32LE(off + 4);
    if (id === 'data') { data = b.subarray(off + 8, off + 8 + size); break; }
    off += 8 + size;
  }
  const n = data.length >> 1, out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = data.readInt16LE(i * 2) / 32768;
  return out;
}

const { createPronJudge, adaptResult } = await import('./pron-judge.mjs');
const loader = {
  MODEL_URL: 'https://huggingface.co/spaces/kimitonatsu/pronunciada/resolve/main/models/model.onnx',
  BUNDLE_URL: 'https://huggingface.co/spaces/kimitonatsu/pronunciada/resolve/main/models/pronunciada-en.bin',
  pillShow() {}, pillHide() {}, pillError() {},
};
const pyRound = (x) => Math.floor(x + 0.5);
const ROOT = process.env.HOME + '/workspace/proactivity/english-asr-regression-2026-12-20/';
const SAMPLES = ROOT + 'samples/';

let fails = 0;
const check = (name, ok, extra = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'} | ${name}${extra ? ' | ' + extra : ''}`);
  if (!ok) fails++;
};

// 用某个 targets 建 judge，并提供「官方原始分 vs 闸门后分（走生产 score()，
// 含 SNR 估计与噪声豁免）」对照
async function judgeWith(targets) {
  const j = await createPronJudge({ targets, onProgress: null, loader });
  return {
    both(samples, idx) {
      const raw = j.scorer.score(samples, targets[idx], 0.5);
      const rawTotal = pyRound(100 * (raw.scores?.total ?? raw.prob ?? 0));
      const rawAcc = pyRound(100 * (raw.scores?.accuracy ?? 0));
      const rawComp = pyRound(100 * (raw.completeness ?? 0));
      const out = j.score(samples, idx);
      return { rawTotal, rawAcc, rawComp, score: out.score, acc: out.accuracyScore, comp: out.completeness, gate: out.contentGate, snr: out.snr };
    },
  };
}

const j1 = await judgeWith(globalThis.PRON_TARGETS_P001);
const reduced = [];
function positive(label, samples, idx, J = j1) {
  const r = J.both(samples, idx);
  const changed = r.score !== r.rawTotal || r.acc !== r.rawAcc;
  // 新口径（l 2026-12-22 定）：原始分已判 fail（<60）的案子不计入压分口径
  const violation = changed && r.rawTotal >= 60;
  if (changed) reduced.push(`${label}: total ${r.rawTotal}→${r.score}, acc ${r.rawAcc}→${r.acc}, comp=${r.rawComp}, snr=${r.snr?.toFixed(1)}${violation ? '【计入口径】' : '【已判fail豁免】'}`);
  console.log(`  ${violation ? '✗' : '·'} ${label} | total ${r.rawTotal}→${r.score} acc ${r.rawAcc}→${r.acc} comp=${r.rawComp} snr=${r.snr?.toFixed(1)}`);
  return !violation;
}

console.log('== 正样本零压分（硬指标） ==');
let posOk = true;
for (let k = 1; k <= 5; k++) {
  const f = fs.readdirSync(SAMPLES + 'kid-20261221').find(x => x.startsWith(`kid-s${k}-`));
  posOk = positive(`kid s${k}`, readWav(SAMPLES + 'kid-20261221/' + f), k - 1) && posOk;
}
posOk = positive('成人 s01', readWav(SAMPLES + 's01.wav'), 0) && posOk;
posOk = positive('成人 s07', readWav(SAMPLES + 's07.wav'), 0) && posOk;
const man = JSON.parse(fs.readFileSync(ROOT + 'battery91/manifest.json', 'utf8'));
for (const m of man.filter(x => x.should)) {
  posOk = positive(`battery正 ${m.name}`, readWav(ROOT + 'battery91/' + m.file), m.target) && posOk;
}
for (const lid of ['p002', 'p003']) {
  const J = await judgeWith(globalThis['PRON_TARGETS_' + lid.toUpperCase()]);
  execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', `../${lid}/audio/full.mp3`, '-ar', '16000', '-ac', '1', `/tmp/teacher-${lid}.wav`]);
  const full = readWav(`/tmp/teacher-${lid}.wav`);
  globalThis.SPK_LESSON_DATA[lid].sentences.forEach((s, i) => {
    const [a, b] = s.seg;
    posOk = positive(`${lid} 老师音句${i + 1}`, full.slice(Math.floor(a * 16000), Math.floor(b * 16000)), i, J) && posOk;
  });
}
check('正样本零压分（新口径：已判 fail 不计）', posOk, reduced.length ? '有变动：' + reduced.join('；') : '全部逐例相等');

console.log('== 错句组（打句5 target）≥50 归零 ==');
let negTotal = 0, negHigh = 0;
for (const m of man.filter(x => !x.should && x.target !== 4 && !/句5→判/.test(x.name))) {
  const r = j1.both(readWav(ROOT + 'battery91/' + m.file), 4);
  negTotal++;
  if (r.score >= 50) { negHigh++; console.log(`  ✗ ${m.name} | ${r.rawTotal}→${r.score} comp=${r.rawComp}`); }
}
check(`错句 ${negTotal} 例闸门后 ≥50 归零`, negHigh === 0, `残余 ${negHigh}`);

console.log('== 数字负例 × 句1–5 ==');
let digOk = true;
for (const f of ['s05.wav', 's06.wav']) {
  for (let t = 0; t < 5; t++) {
    const r = j1.both(readWav(SAMPLES + f), t);
    if (!(r.score < 60 && r.score <= 18)) { digOk = false; console.log(`  ✗ ${f}→句${t + 1} score=${r.score}`); }
  }
}
check('数字 10 例全压到 ≤18 且 <60', digOk);

console.log('== l 真机案复现（构造原始结果） ==');
const fake = adaptResult({
  scores: { total: 0.51, accuracy: 0.48, fluency: 0.62 },
  completeness: 0.14, prob: 0.35,
  words: [{ text: 'I', score: 5.0, prob: 0.4, omitted: true, phones: [] }],
});
check('total 51 / comp 14 → 总分 5', fake.score === 5 && fake.accuracyScore === 5 && fake.completeness === 14 && fake.verdict === 'fail',
  `score=${fake.score} acc=${fake.accuracyScore} comp=${fake.completeness}`);

console.log(fails ? `${fails} 条未过` : '全部通过');
process.exit(fails ? 1 : 0);
