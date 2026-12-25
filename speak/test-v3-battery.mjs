// V3 引擎验收电池（设计稿第 4 节，样本冻结）：
// 验收集 = kid 一手 5 句 + 孩子 c01/c02/s10 + 噪声 3 例 + 错句 41 例 + 数字 10 例。
// 标定集（成人+TTS 声线 20 例等）已在 calibrate-v3.mjs 用尽，本脚本不调任何参。
// Pronunciada 基线 = 线上生产口径 score()（含适配层闸门），同批录音离线双跑逐例对账。
// 三条线：①结论一致率 ≥95% ②错句漏过 ≤2/41 ③kid 总分平均偏差 ≤5 分。
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { REG, buildFixtureRefs, readWav } from './v3-refbuild.mjs';

const require = createRequire(import.meta.url);
const V3 = require('./judge-v3.js');
const calib = require('./judge-v3-calib.js').p001;
const refs = buildFixtureRefs();

globalThis.window = {};
eval(fs.readFileSync(new URL('./pron-targets-p001.js', import.meta.url), 'utf8'));
const targets = globalThis.window.PRON_TARGETS_P001;
const { createPronJudge } = await import('./pron-judge.mjs');
const pron = await createPronJudge({ targets, modelUrl: undefined, bundleUrl: undefined });
console.log('pronunciada scorer ready');

const SAMPLES = REG + 'samples/';
const man = JSON.parse(fs.readFileSync(REG + 'battery91/manifest.json', 'utf8'));
const cases = [];
for (let k = 1; k <= 5; k++) {
  const f = fs.readdirSync(SAMPLES + 'kid-20261221').find(x => x.startsWith(`kid-s${k}-`));
  cases.push({ group: 'kid', name: 'kid s' + k, file: SAMPLES + 'kid-20261221/' + f, target: k - 1 });
}
for (const m of man.filter(x => x.should && /孩子/.test(x.name))) {
  cases.push({ group: /噪|白噪|电视/.test(m.name) ? 'noise' : 'child', name: m.name, file: REG + 'battery91/' + m.file, target: m.target });
}
const wrong = man.filter(x => !x.should && x.target !== 4 && !/句5→判/.test(x.name));
for (const m of wrong) cases.push({ group: 'wrong41', name: m.name, file: REG + 'battery91/' + m.file, target: 4 });
for (const f of ['s05.wav', 's06.wav']) for (let t = 0; t < 5; t++) cases.push({ group: 'digits', name: '数字' + f + '→句' + (t + 1), file: SAMPLES + f, target: t });

const rows = [];
let msTotal = 0;
for (const c of cases) {
  const samples = readWav(c.file);
  const pr = pron.score(samples, c.target);
  const t0 = performance.now();
  const cal = { ...calib.sentences[c.target], s: calib.s, passLine: calib.passLine };
  const vr = V3.judgeSentence(samples, 16000, refs[c.target], cal, refs);
  msTotal += performance.now() - t0;
  const v3verdict = vr.verdict === 'quality' ? 'fail' : vr.verdict;
  rows.push({
    ...c, pronVerdict: pr.verdict, pronScore: pr.score,
    v3Verdict: v3verdict, v3Score: vr.verdict === 'quality' ? null : vr.score,
    v3Quality: vr.verdict === 'quality' ? vr.issues : undefined,
    v3Completeness: vr.verdict === 'quality' ? null : vr.completeness,
    agree: v3verdict === pr.verdict,
  });
  console.log(`${c.group.padEnd(8)} ${c.name.padEnd(22)} pron=${pr.verdict}/${pr.score}  v3=${v3verdict}/${vr.verdict === 'quality' ? 'Q:' + vr.issues.join('+') : vr.score}  ${v3verdict === pr.verdict ? '·' : '✗不一致'}`);
}

const agree = rows.filter(r => r.agree).length;
const leaks = rows.filter(r => r.group === 'wrong41' && r.pronVerdict === 'fail' && r.v3Verdict === 'pass');
const kidRows = rows.filter(r => r.group === 'kid');
const kidDev = kidRows.reduce((s, r) => s + Math.abs((r.v3Score ?? 0) - r.pronScore), 0) / kidRows.length;
const posQuality = rows.filter(r => (r.group === 'kid' || r.group === 'child' || r.group === 'noise') && r.v3Quality);
const line1 = agree / rows.length >= 0.95;
const line2 = leaks.length <= 2;
const line3 = kidDev <= 5;
console.log('== 三条线 ==');
console.log(`① 结论一致率 ${agree}/${rows.length} = ${(100 * agree / rows.length).toFixed(1)}% ${line1 ? 'PASS' : 'FAIL'}`);
console.log(`② 错句漏过 ${leaks.length}/41 ${line2 ? 'PASS' : 'FAIL'}${leaks.length ? '：' + leaks.map(l => l.name).join('；') : ''}`);
console.log(`③ kid 总分平均偏差 ${kidDev.toFixed(2)} 分 ${line3 ? 'PASS' : 'FAIL'}（kid v3 分：${kidRows.map(r => r.v3Score).join('/')}; pron：${kidRows.map(r => r.pronScore).join('/')}）`);
console.log(`附带：正样本被质量门拦截 ${posQuality.length} 例${posQuality.length ? '：' + posQuality.map(r => r.name + '(' + r.v3Quality.join('+') + ')').join('；') : ''}；v3 单句判定平均 ${(msTotal / rows.length).toFixed(0)}ms`);
fs.writeFileSync(process.env.HOME + '/workspace/proactivity/pron-engine-redesign-2026-12-25/battery-v3-results.json',
  JSON.stringify({ agree, total: rows.length, leaks: leaks.map(l => l.name), kidDev, rows }, null, 1));
process.exit(line1 && line2 && line3 ? 0 : 1);
