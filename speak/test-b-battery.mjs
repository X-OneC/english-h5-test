// B 引擎（路线B·音素后验内容验证）冻结电池验收：node test-b-battery.mjs
// 引擎 = 页面同款 judge-b.js + judge-b-calib.js（参数由 SpeechOcean762 儿童子集
// 全量标定，电池未参与选参）；模型 = 页面同款 models/model.onnx（与 Pronunciada
// 共用文件，log_probs 逐值一致已验）；运行时 = onnxruntime-node（浏览器为 ort-web，
// 同为官方 ONNX Runtime）。案例组装与离线链 route_b_zipa.py 逐字同口径：
// 正 6（kid 5 + 慢读 s10）/ 负 53（错句 41 + 数字 10 + c01/c02）/ 噪声 3 单列。
// 灰区口径：首判 quality（提示重录）后以同一录音再判一次，取边距裁决为最终结论。
// 依赖：onnxruntime-node 装在 ~/workspace/tools/ort-node（本机验收环境，非仓库内）。
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const B = require('./judge-b.js');
const CALIB = require('./judge-b-calib.js');
const ortReq = createRequire(process.env.HOME + '/workspace/tools/ort-node/package.json');
const ort = ortReq('onnxruntime-node');

globalThis.window = {};
eval(fs.readFileSync(new URL('./pron-targets-p001.js', import.meta.url), 'utf8'));
const targets = globalThis.window.PRON_TARGETS_P001;

function readWav(path) {
  const buf = fs.readFileSync(path);
  let off = 12, dataOff = -1, dataLen = 0;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const sz = buf.readUInt32LE(off + 4);
    if (id === 'data') { dataOff = off + 8; dataLen = sz; break; }
    off += 8 + sz + (sz % 2);
  }
  const n = Math.floor(dataLen / 2);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = buf.readInt16LE(dataOff + i * 2) / 32768;
  return out;
}

const session = await ort.InferenceSession.create(new URL('./models/model.onnx', import.meta.url).pathname);
const judge = B.createBJudge({ targets, session, ort, calib: CALIB });
console.log('B judge ready; calib =', JSON.stringify(CALIB));

const rows = JSON.parse(fs.readFileSync(process.env.HOME + '/workspace/proactivity/pron-engine-redesign-2026-12-25/battery-v3-results.json', 'utf8')).rows;
const pyRows = JSON.parse(fs.readFileSync(process.env.HOME + '/workspace/proactivity/judge-route-sprint-2026-12-25/work/route_b3_results.json', 'utf8'));
const pyByName = new Map(pyRows.map(r => [r.name, r]));

const items = [];
for (const r of rows) {
  const name = r.name, grp = r.group;
  let kind, tgt;
  if (grp === 'kid') { kind = 'pos'; tgt = r.target; }
  else if (name.startsWith('孩子慢读')) { kind = 'pos'; tgt = 0; }
  else if (grp === 'noise') { kind = 'noise'; tgt = r.target; }
  else if (grp === 'child') { kind = 'neg'; tgt = 0; }
  else {
    kind = 'neg';
    const m = name.match(/判句(\d)/) || name.match(/→句(\d)/);
    tgt = m ? parseInt(m[1], 10) - 1 : r.target;
  }
  items.push({ name, file: r.file, kind, tgt });
}
console.log(`电池 ${items.length} 例 (pos=${items.filter(i => i.kind === 'pos').length}, neg=${items.filter(i => i.kind === 'neg').length}, noise=${items.filter(i => i.kind === 'noise').length})`);

async function judgeFinal(samples, tgt) {
  const r1 = await judge.score(samples, tgt);
  if (r1.verdict !== 'quality') return { stage1: r1.verdict, final: r1.verdict, r: r1 };
  const r2 = await judge.score(samples, tgt);
  return { stage1: 'quality(灰区)', final: r2.verdict, r: r2 };
}

const out = [];
let posPass = 0, leaks = [];
for (const it of items) {
  const samples = readWav(it.file);
  const { stage1, final, r } = await judgeFinal(samples, it.tgt);
  const py = pyByName.get(it.name);
  const pySg = py ? py.sg[it.tgt] : null;
  const rec = { ...it, stage1, final, sg: r.b ? r.b.sg : null, argmin: r.b ? r.b.argmin : null, margin: r.b ? r.b.margin : null, pySg, score: r.score ?? null, completeness: r.completeness ?? null };
  out.push(rec);
  if (it.kind === 'pos' && final === 'pass') posPass++;
  if (it.kind === 'neg' && final === 'pass') leaks.push(it.name);
  console.log(`${it.kind.padEnd(5)} ${it.name.padEnd(24)} tgt=句${it.tgt + 1} sg=${rec.sg} (py ${pySg}) argmin=${rec.argmin} margin=${rec.margin} ${stage1} -> ${final}${r.score != null ? ' score=' + r.score + ' compl=' + r.completeness : ''}`);
}
const negN = items.filter(i => i.kind === 'neg').length;
console.log('== 结论 ==');
console.log(`正样本通过 ${posPass}/6 ${posPass === 6 ? 'PASS' : 'FAIL'}`);
console.log(`负样本漏过 ${leaks.length}/${negN} ${leaks.length === 0 ? 'PASS' : 'FAIL: ' + leaks.join('；')}`);
const noiseRows = out.filter(r => r.kind === 'noise');
console.log('噪声组（单列）:', noiseRows.map(r => `${r.name}=${r.final}(sg ${r.sg})`).join('；'));

// l 真机成人录音（83f030，p001 句1，成人读对；页面 V3 pass/73、Pron 58）
const ADULT = process.env.HOME + '/workspace/proactivity/judge-route-sprint-2026-12-25/work/adult-83f030/20261225-134232_p001_s0_83f030.wav';
if (fs.existsSync(ADULT)) {
  const { stage1, final, r } = await judgeFinal(readWav(ADULT), 0);
  console.log(`成人真机录音 83f030: ${stage1} -> ${final} score=${r.score} acc=${r.accuracyScore} compl=${r.completeness} sg=${r.b.sg} argmin=${r.b.argmin} margin=${r.b.margin}`);
  console.log('  逐词:', r.words.map(w => `${w.word}:${w.pct}${w.covered ? '' : '(未覆盖)'}`).join(' '));
  out.push({ name: '成人83f030', kind: 'adult', final, sg: r.b.sg, score: r.score });
}
fs.writeFileSync(process.env.HOME + '/workspace/proactivity/judge-route-sprint-2026-12-25/work/b-battery-results.json',
  JSON.stringify({ calib: CALIB, posPass, leaks, rows: out }, null, 1));
console.log('saved b-battery-results.json');
process.exit(posPass === 6 && leaks.length === 0 ? 0 : 1);
