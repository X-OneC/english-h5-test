// Pronunciada 主判离线验收：node test-pron.mjs
// kid 五句对官方记录（judge-results-20261221.json，total 59/71/71/64/71）、
// 成人样本、数字负例（内容门塌缩）、91 例电池口径对照（vs V2.4.1 verdict）。
import fs from 'node:fs';
import { createPronJudge, adaptResult } from './pron-judge.mjs';

const BASE = '/home/hatch/workspace/proactivity/english-asr-regression-2026-12-20/';
globalThis.window = {};
eval(fs.readFileSync(new URL('./pron-targets-p001.js', import.meta.url), 'utf8'));
const targets = globalThis.window.PRON_TARGETS_P001;

function readWav(path) {
  const buf = fs.readFileSync(path);
  let off = 12, dataOff = -1, dataLen = 0, ch = 1;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const sz = buf.readUInt32LE(off + 4);
    if (id === 'data') { dataOff = off + 8; dataLen = sz; break; }
    off += 8 + sz + (sz % 2);
  }
  const n = Math.floor(dataLen / 2 / ch);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = buf.readInt16LE(dataOff + i * 2) / 32768;
  return out;
}

const judge = await createPronJudge({ targets, modelUrl: undefined, bundleUrl: undefined });
console.log('pronunciada scorer ready');
let fail = 0;
const check = (name, cond, detail) => {
  console.log((cond ? 'PASS' : 'FAIL') + ' | ' + name + (detail ? ' | ' + detail : ''));
  if (!cond) fail++;
};
const fmt = (r) => `${r.verdict} total=${r.score} acc=${r.accuracyScore} flu=${r.fluencyScore} compl=${r.completeness} gate=${r.contentGate} weak=[${r.words.filter(w => w.weak).map(w => w.word)}]`;

const KID = BASE + 'samples/kid-20261221/';
const kidExpect = [59, 71, 71, 64, 71];
const kidFiles = ['kid-s1-134612_0_olbl.wav', 'kid-s2-134710_1_4r42.wav', 'kid-s3-134812_2_uquo.wav', 'kid-s4-134848_3_6p2h.wav', 'kid-s5-134919_4_mjuk.wav'];
kidFiles.forEach((f, i) => {
  const r = judge.score(readWav(KID + f), i);
  console.log('  ' + f + ' -> ' + fmt(r));
  check('kid s' + (i + 1) + ' 官方 total', Math.abs(r.score - kidExpect[i]) <= 2 || r.contentGate, `total=${r.score} expect≈${kidExpect[i]}`);
});
for (const [f, min] of [['s01.wav', 75], ['s07.wav', 68]]) {
  const r = judge.score(readWav(BASE + 'samples/' + f), 0);
  console.log('  adult ' + f + ' -> ' + fmt(r));
  check('成人 ' + f, r.verdict === 'pass' && r.score >= min, `total=${r.score}`);
}
for (const f of ['s05.wav', 's06.wav']) {
  for (let t = 0; t < 3; t++) {
    const r = judge.score(readWav(BASE + 'samples/' + f), t);
    console.log('  digits ' + f + ' -> 句' + (t + 1) + ' ' + fmt(r));
    check(`数字 ${f} 句${t + 1} 塌缩`, r.verdict === 'fail' && r.contentGate && r.score <= 15 && r.completeness === 0 && r.words.every(w => w.weak), `score=${r.score}`);
  }
}
// 91 例电池口径对照
const man = JSON.parse(fs.readFileSync(BASE + 'battery91/manifest.json', 'utf8'));
const v241 = JSON.parse(fs.readFileSync(BASE + 'v24/battery91-v24.json', 'utf8')).cases;
let posPass = 0, posTotal = 0, leaks = [], killed = [], changed = [];
for (const m of man) {
  const r = judge.score(readWav(BASE + 'battery91/' + m.file), m.target);
  const pass = r.verdict === 'pass';
  if (m.should) { posTotal++; if (pass) posPass++; else killed.push(m.name); }
  else if (pass) leaks.push(m.name);
  const old = v241[m.name] ? (v241[m.name].v24 === 'pass') : null;
  if (old !== null && old !== pass) changed.push(`${m.name}: V2.4.1 ${old ? 'pass' : 'fail'} -> Pron ${pass ? 'pass' : 'fail'} (total=${r.score})`);
}
console.log(`battery91 under Pronunciada: pos ${posPass}/${posTotal}, leaks=[${leaks.join('；')}], killed=[${killed.join('；')}]`);
console.log('verdict changed vs V2.4.1 (' + changed.length + '):');
changed.forEach(c => console.log('  ' + c));
fs.writeFileSync(new URL('./test-pron-results.json', import.meta.url),
  JSON.stringify({ posPass, posTotal, leaks, killed, changed }, null, 1));
// 混合守卫口径（页面实际行为）：Pron 结果 + 自研内容守卫（contentGate 或 margin<0 且 SNR 可信 → 塌缩）
import { createRequire } from 'node:module';
const require2 = createRequire(import.meta.url);
globalThis.window = globalThis;
require2('./judge-v24.js');
require2('./word-params.js');
const DJ = globalThis.DtwJudge, WP2 = globalThis.WORD_PARAMS;
const SEG = [[0.30, 1.98], [2.88, 4.64], [5.54, 7.06], [7.96, 9.88], [10.78, 12.62]];
const teacher = readWav(BASE + 'teacher-full-16k.wav');
const refs = SEG.map(([a, b]) => DJ.analyze(teacher.slice(Math.floor(a * 16000), Math.floor(b * 16000))));
function hybrid(samples, idx) {
  const r = judge.score(samples, idx);
  const dj = DJ.judgeV24(samples, refs, idx, WP2.bounds[idx], WP2.thresholds[String(idx)]);
  const snrOk = !dj.quality || dj.quality.snr == null || dj.quality.snr >= 20;
  if (dj.contentGate || (dj.margin != null && dj.margin < 0 && snrOk)) return { ...r, verdict: 'fail', guarded: true };
  return { ...r, guarded: false };
}
let hPos = 0, hLeaks = [], hKilled = [];
for (const m of man) {
  const r = hybrid(readWav(BASE + 'battery91/' + m.file), m.target);
  if (m.should) { if (r.verdict === 'pass') hPos++; else hKilled.push(m.name); }
  else if (r.verdict === 'pass') hLeaks.push(m.name);
}
console.log(`battery91 under HYBRID (Pron+守卫): pos ${hPos}/${posTotal}, leaks=[${hLeaks.join('；')}], killed=[${hKilled.join('；')}]`);
fs.writeFileSync(new URL('./test-pron-hybrid.json', import.meta.url),
  JSON.stringify({ posPass: hPos, posTotal, leaks: hLeaks, killed: hKilled }, null, 1));

console.log(fail ? `\n${fail} 条未过` : '\n全部通过');
process.exit(fail ? 1 : 0);
