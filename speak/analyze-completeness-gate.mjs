// 完整度闸门取证（2026-12-21 课页转来真机案例：乱读句5 → 总分51/准确48/完整度14）。
// 只做分析、不改产品口径：把正/负样本过 Pronunciada 官方引擎，
// 看 total / accuracy / completeness / prob 的分布，验证「总分随完整度封顶」
// 是否能把内容对不上的压下去、且不误伤正样本。
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
globalThis.window = globalThis;
require('./pron-targets-p001.js');
const targets = globalThis.PRON_TARGETS_P001;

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

const { createPronJudge } = await import('./pron-judge.mjs');
const loader = {
  MODEL_URL: 'https://huggingface.co/spaces/kimitonatsu/pronunciada/resolve/main/models/model.onnx',
  BUNDLE_URL: 'https://huggingface.co/spaces/kimitonatsu/pronunciada/resolve/main/models/pronunciada-en.bin',
  pillShow() {}, pillHide() {}, pillError() {},
};
const judge = await createPronJudge({ targets, onProgress: null, loader });
const BASE = process.env.HOME + '/workspace/proactivity/english-asr-regression-2026-12-20/samples/';
const raw = (s, i) => judge.judge ? null : null;

// adaptResult 已带 prob 塌缩；这里要看官方原始四维，绕过适配层：
// pron-judge 的 score 返回映射后的结果（含 total 等），原始值在 r.raw 里没有；
// 改用 score 的返回值字段：total/accuracy/completeness/prob 均透传官方（×100）。
function row(label, samples, idx) {
  const r = judge.score(samples, idx);
  console.log(`${label} | total=${r.score} acc=${r.accuracyScore} comp=${r.completeness} flu=${r.fluencyScore} prob=${r.prob?.toFixed(2)} gate=${r.contentGate ? 'Y' : '-'}`);
  return r;
}

console.log('== 正样本（应对得高、完整度应高） ==');
for (let k = 1; k <= 5; k++) {
  const f = fs.readdirSync(BASE + 'kid-20261221').find(x => x.startsWith(`kid-s${k}-`));
  row(`kid s${k}→句${k}`, readWav(BASE + 'kid-20261221/' + f), k - 1);
}
row('成人 s01→句1', readWav(BASE + 's01.wav'), 0);
row('成人 s07→句1', readWav(BASE + 's07.wav'), 0);

console.log('== 负样本：乱读/错内容（应被压） ==');
row('数字 s05→句5（l 真机案例同型）', readWav(BASE + 's05.wav'), 4);
row('数字 s06→句5', readWav(BASE + 's06.wav'), 4);
row('数字 s05→句1', readWav(BASE + 's05.wav'), 0);
row('s4音频→句1（此前对照组）', readWav(BASE + 'kid-20261221/' + fs.readdirSync(BASE + 'kid-20261221').find(x => x.startsWith('kid-s4-'))), 0);
// battery91 错句：读句X 的音频打句5 的 target（句5 是最长句、与真机案例同 target）
const ROOT = process.env.HOME + '/workspace/proactivity/english-asr-regression-2026-12-20/';
const man = JSON.parse(fs.readFileSync(ROOT + 'battery91/manifest.json', 'utf8'));
let neg = [];
// 名字形如「错句 heart句5→判句1」：源句=句5 的音频打句5 target 是内容对上的，剔除
for (const m of man.filter(x => !x.should && x.target !== 4 && !/句5→判/.test(x.name))) {
  const r = judge.score(readWav(ROOT + 'battery91/' + m.file), 4);
  neg.push({ name: m.name, total: r.score, comp: r.completeness, prob: r.prob });
}
neg.sort((a, b) => b.total - a.total);
console.log('错句音频→句5target，total 最高的 8 例：');
neg.slice(0, 8).forEach(n => console.log(`  ${n.name} | total=${n.total} comp=${n.comp} prob=${n.prob?.toFixed(2)}`));
console.log(`错句→句5 共 ${neg.length} 例：total≥50 的 ${neg.filter(n => n.total >= 50).length} 例，comp≤30 的 ${neg.filter(n => n.comp <= 30).length} 例，total≥50 且 comp≤30 的 ${neg.filter(n => n.total >= 50 && n.comp <= 30).length} 例`);
// 同批错句按各自原 target 的反面统计已在 test-pron 有；这里补：65 例错句对自身
// 正确 target 之外的全部 target 取平均表现太贵，只看对句5 的分布已足够定性。

// 闸门模拟：comp≤50 → 塌缩（score/acc 压到 ≤ max(3, comp×0.35)）；50<comp<100 → total 封顶 comp
function gated(r) {
  if (r.completeness <= 50) return Math.min(r.score, Math.max(3, Math.round(r.completeness * 0.35)));
  if (r.completeness < 100) return Math.min(r.score, r.completeness);
  return r.score;
}
console.log('== 闸门模拟（负样本） ==');
console.log('数字 s05→句5 gated =', gated(judge.score(readWav(BASE + 's05.wav'), 4)));
console.log('数字 s06→句5 gated =', gated(judge.score(readWav(BASE + 's06.wav'), 4)));
console.log('l 真机案（total51/comp14）gated =', Math.min(51, Math.max(3, Math.round(14 * 0.35))));
console.log('错句→句5 闸门后 total≥50 的 =', neg.filter(n => gated({ score: n.total, completeness: n.comp }) >= 50).length, '/', neg.length);
