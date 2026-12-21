// V2.4 JS 离线验证：node test-v24.mjs
// 用 kid-20261221 一手 5 句 + battery91 读数字负样本 2 例，对照 Python V2.4 地面结果。
import { createRequire } from 'node:module';
import fs from 'node:fs';
const require = createRequire(import.meta.url);
global.window = globalThis;
require('./judge-v24.js');
require('./word-params.js');
const DJ = globalThis.DtwJudge;
const WP = globalThis.WORD_PARAMS;

const BASE = '/home/hatch/workspace/proactivity/english-asr-regression-2026-12-20/';
const SEG = [[0.30, 1.98], [2.88, 4.64], [5.54, 7.06], [7.96, 9.88], [10.78, 12.62]];

function readWav(path) {
  const buf = fs.readFileSync(path);
  let off = 12, dataOff = -1, dataLen = 0, sr = 16000, ch = 1, bits = 16;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const sz = buf.readUInt32LE(off + 4);
    if (id === 'fmt ') { sr = buf.readUInt32LE(off + 12); ch = buf.readUInt16LE(off + 10); bits = buf.readUInt16LE(off + 22); }
    if (id === 'data') { dataOff = off + 8; dataLen = sz; break; }
    off += 8 + sz + (sz % 2);
  }
  if (dataOff < 0 || bits !== 16) throw new Error('bad wav ' + path);
  const n = Math.floor(dataLen / 2 / ch);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let c = 0; c < ch; c++) s += buf.readInt16LE(dataOff + (i * ch + c) * 2);
    out[i] = s / ch / 32768;
  }
  if (sr !== 16000) throw new Error('sr!=16000 ' + path + ' ' + sr);
  return out;
}

const teacher = readWav(BASE + 'teacher-full-16k.wav');
const refs = SEG.map(([a, b]) => DJ.analyze(teacher.slice(Math.floor(a * 16000), Math.floor(b * 16000))));

function run(path, idx) {
  const x = readWav(path);
  return DJ.judgeV24(x, refs, idx, WP.bounds[idx], WP.thresholds[String(idx)]);
}
function fmt(r) {
  if (!r) return 'null';
  const weak = r.words ? r.words.filter(w => w.weak).map(w => w.word) : [];
  const ev = (r.fluencyEvents || []).map(e => e.type === 'hesitation_inside_word'
    ? `${e.word}词内卡顿${e.duration_s}s` : `${e.after_word}→${e.before_word}停顿${e.duration_s}s`).join('；');
  return `${r.verdict} score=${r.score} acc=${r.accuracyScore} flu=${r.fluencyScore} weak=[${weak}] events=[${ev}] compl=${r.completeness} dist=${r.distance != null ? r.distance.toFixed(1) : '-'} margin=${r.margin != null ? r.margin.toFixed(1) : '-'}`;
}

let fail = 0;
function check(name, cond, detail) {
  console.log((cond ? 'PASS' : 'FAIL') + ' | ' + name + (detail ? ' | ' + detail : ''));
  if (!cond) fail++;
}

const KID = BASE + 'samples/kid-20261221/';
const cases = [
  ['kid-s1-134612_0_olbl.wav', 0, r => r.verdict === 'pass' && r.score === 89],
  ['kid-s2-134710_1_4r42.wav', 1, r => r.verdict === 'pass' && r.score === 84],
  // s3 总分 JS 89 vs Python 88：JS 距离 11.961 vs Python ≈12.04（numpy float32 与 JS float64 的
  // FFT 数值差 <0.1），恰好跨过出分取整边界；verdict/弱词/流利度事件逐项一致，容差 ±1。
  ['kid-s3-134812_2_uquo.wav', 2, r => r.verdict === 'pass' && Math.abs(r.score - 88) <= 1 &&
    r.fluencyEvents.length === 1 && r.fluencyEvents[0].type === 'hesitation_inside_word' &&
    r.fluencyEvents[0].word === 'books' && !(r.words || []).some(w => w.weak)],
  ['kid-s4-134848_3_6p2h.wav', 3, r => r.verdict === 'fail' && r.failReason === 'content' &&
    r.fluencyEvents.length === 2 && r.fluencyScore >= 48 && r.fluencyScore <= 58],
  ['kid-s5-134919_4_mjuk.wav', 4, r => r.verdict === 'pass' && r.score === 76],
];
for (const [f, idx, pred] of cases) {
  const r = run(KID + f, idx);
  console.log('  ' + f + ' -> ' + fmt(r));
  check('kid s' + (idx + 1), pred(r), '');
}
// 负样本：读数字（battery91 case_026/027，target 句1）必须 fail（或被质量/时长门拦下，总之不得 pass）
for (const f of ['case_026.wav', 'case_027.wav']) {
  const r = run(BASE + 'battery91/' + f, 0);
  console.log('  ' + f + ' -> ' + fmt(r));
  check('负样本 ' + f + ' 不得 pass', r.verdict !== 'pass', r.verdict);
}
// V2.4.1 红线：成年声线（l 本人 s05/s06）读数字 × 句1-3，必须触发硬性内容门：
// 总分 ≤15、完整度 0、逐词全弱（零绿词）
for (const f of ['s05.wav', 's06.wav']) {
  for (let tgt = 0; tgt < 3; tgt++) {
    const r = run(BASE + 'samples/' + f, tgt);
    console.log('  ' + f + ' -> 句' + (tgt + 1) + ' ' + fmt(r) + ' gate=' + r.contentGate);
    check(`数字 ${f} 句${tgt + 1} 内容门塌缩`,
      r.verdict === 'fail' && r.contentGate === true && r.score <= 15 && r.completeness === 0 &&
      (r.words || []).every(w => w.weak && !w.covered && w.pct <= 12),
      `score=${r.score} compl=${r.completeness}`);
  }
}
console.log(fail ? `\n${fail} 条未过` : '\n全部通过');
process.exit(fail ? 1 : 0);
