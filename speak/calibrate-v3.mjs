// V3 标定（设计稿第 4 节纪律：标定集与验收集严格分开）
// 标定集：battery91 正样本中的成人 + TTS 声线（heart/bella/emma）20 例（按目标句分组）
//         + 负样本：读数字 s05/s06 × 句1-5（10 例）+ 标定正样本的跨句错配对（80 例）
// 验收集（kid 一手 5 句、孩子 c01/c02/s10、噪声 3 例、错句 41 例）不参与任何阈值产出。
// 产出：judge-v3-calib.js（标定参数）+ refdata-p001.js（产品参照）+ 标定报告 JSON。
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { REG, buildFixtureRefs, buildProductRefs, refToData, readWav } from './v3-refbuild.mjs';

const require = createRequire(import.meta.url);
const V3 = require('./judge-v3.js');

const refs = buildFixtureRefs();
const man = JSON.parse(fs.readFileSync(REG + 'battery91/manifest.json', 'utf8'));
const SAMPLES = REG + 'samples/';

const calPos = man.filter(m => m.should && /成人|声线/.test(m.name));
// 儿童声线标定锚：refs-child 三名其他儿童（boy6/girl6/sister）读全 5 句的正确录音 15 例。
// 不在冻结电池内（电池只有 kid-20261221 一个孩子），不用它们标定则阈值全是成人/TTS
// 声线产出、对童声系统性偏严（电池首跑 kid 偏差 35 分实锤）。kid 五句仍是纯验收集。
for (const who of ['boy6', 'girl6', 'sister']) for (let sIdx = 1; sIdx <= 5; sIdx++) {
  calPos.push({ name: '儿童' + who + '句' + sIdx, file: 'refs-child/' + who + '-s' + sIdx + '.wav', target: sIdx - 1, _abs: REG + 'refs-child/' + who + '-s' + sIdx + '.wav' });
}
const calNegDigits = [];
for (const f of ['s05.wav', 's06.wav']) for (let t = 0; t < 5; t++) calNegDigits.push({ name: '数字' + f, file: SAMPLES + f, target: t });
const evCache = new Map();
function evOf(file, target) {
  const key = file + '|' + target;
  if (!evCache.has(key)) evCache.set(key, V3.evidence(readWav(file), 16000, refs[target], refs));
  return evCache.get(key);
}
const posFile = (m) => m._abs || (REG + 'battery91/' + m.file);
const posEv = calPos.map(m => ({ ...m, ev: evOf(posFile(m), m.target) }));
const negEv = [];
for (const d of calNegDigits) negEv.push({ ...d, ev: evOf(d.file, d.target) });
for (const m of calPos) for (let t = 0; t < 5; t++) if (t !== m.target) negEv.push({ name: m.name + '→判句' + (t + 1), file: posFile(m), target: t, ev: evOf(posFile(m), t) });

const q = (arr, p) => { const s = [...arr].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.max(0, Math.floor(p * s.length)))]; };

const sentences = [];
for (let idx = 0; idx < 5; idx++) {
  const P = posEv.filter(x => x.target === idx);
  const N = negEv.filter(x => x.target === idx);
  const posDist = P.map(x => x.ev.dist).filter(isFinite);
  // 阈值是「过线」不是「分布上沿」：须在正样本分布上方留 headroom，
  // 典型正样本应落在 sigmoid 高位（首轮 +1.0/+1.5 实测整句分被压在 30-50）。
  // 口径承接 V2.4 出分层：逐句阈值 = 跨声线正确读最大距离 + 3.5 量级的余量思想。
  const sentThr = {
    lenient: Math.max(...posDist) + 2.5,
    strict: Math.min(q(posDist, 0.75) + 1.8, Math.max(...posDist) + 2.2),
  };
  const nW = refs[idx].words.length;
  const wordThr = [];
  for (let wi = 0; wi < nW; wi++) {
    const ds = P.map(x => x.ev.words[wi].d).filter(v => isFinite(v) && v < 90);
    wordThr.push({ lenient: Math.max(...ds) + 3.0, strict: Math.min(q(ds, 0.75) + 2.2, Math.max(...ds) + 2.7) });
  }
  const posSeg = P.flatMap(x => x.ev.words.flatMap(w => w.delSegs));
  const negSeg = N.flatMap(x => x.ev.words.flatMap(w => w.delSegs));
  const posDel = P.flatMap(x => x.ev.words.map(w => w.del));
  const negDel = N.flatMap(x => x.ev.words.map(w => w.del));
  // delSegThr：首轮用 (正q05+负q95)/2 中点被负样本高分位带偏（句1 达 3.0、正样本词段
  // 大批 <3 被误判 omitted）；改取正样本分段证据 q01 再留 0.25 余量（可为负）：
  // 硬规则「全段低于此线才算漏」+ 低线双保险，正常读出的词极少全段跌破。
  const delSegThr = q(posSeg, 0.01) - 0.25;
  // present 因子标定：delThr 取正样本 del 的 q05、delScale 取 (q50−q05)/3，
  // 使典型正样本词落在 sigmoid 高位、负样本词（del 多在 q05 以下）被压低。
  const delThr = q(posDel, 0.05);
  const delScale = Math.max(0.35, (q(posDel, 0.50) - q(posDel, 0.05)) / 3);
  const ratios = P.flatMap(x => x.ev.words.map(w => w.ratio)).filter(v => v > 0);
  const knee = q(ratios, 0.05);
  // 跨句对照 margin 标定（全课共用一套，此处按句存同值）：实测分布——正样本
  // margin q05≈1.2、错句漏过例 margin 为 −1.3..−3.3、负样本 q50≈−0.75。
  // marginThr 取负样本中位 −0.15（≈−0.9）：只封杀跌进错句区的 margin，
  // 对 margin 为小正数的远声线正样本（童声对全课参照普遍远、margin 天然压缩）
  // 只轻微计税。marginScale 取 (正q05 − 负q50)/4 并设 0.7 下限。
  const posM = posEv.map(x => x.ev.margin).filter(v => typeof v === 'number' && isFinite(v));
  const negM = negEv.map(x => x.ev.margin).filter(v => typeof v === 'number' && isFinite(v));
  const marginThr = q(negM, 0.50) - 0.15;
  const marginScale = Math.max(0.7, (q(posM, 0.05) - q(negM, 0.50)) / 4);
  sentences.push({
    sentThr, wordThr, delThr, delScale, delSegThr, marginThr, marginScale,
    alignMax: sentThr.lenient * 1.6,
    // 长度因子第一版从宽：knee 取 q05、floor 0.55、width 放宽——时长比分布宽，
    // 按母语窄分布惩罚会系统性压正常快读词（标定三跑实测整句分被拖 10+ 分）。
    knee, floor: 0.55, width: Math.max(0.45, knee - 0.15),
    _diag: {
      posDist: posDist.map(v => Math.round(v * 100) / 100),
      posSegQ05: q(posSeg, 0.05), negSegQ95: q(negSeg, 0.95),
      posDelQ05: q(posDel, 0.05), negDelQ95: q(negDel, 0.95),
    },
  });
}

// 严厉度 s：在标定集上网格搜索（与 should 标签的一致率最高者；同分取离 0.5 最近）
function verdictWith(ev, ref, cal) { return V3.scoreWithCalib(ev, ref, cal).verdict; }
let bestS = 0.5, bestAgree = -1;
for (const s of [0, 0.25, 0.5, 0.75, 1]) {
  let ok = 0, tot = 0;
  for (const x of posEv) { const cal = { ...sentences[x.target], s, passLine: 60 }; tot++; if (verdictWith(x.ev, refs[x.target], cal) === 'pass') ok++; }
  for (const x of negEv) { const cal = { ...sentences[x.target], s, passLine: 60 }; tot++; if (verdictWith(x.ev, refs[x.target], cal) === 'fail') ok++; }
  const agree = ok / tot;
  if (agree > bestAgree + 1e-9 || (Math.abs(agree - bestAgree) <= 1e-9 && Math.abs(s - 0.5) < Math.abs(bestS - 0.5))) { bestAgree = agree; bestS = s; }
}

const calibOut = {
  version: 'v3-calib-20261225',
  note: '标定集=battery91 成人+TTS 声线正样本 20 例 + 数字/跨句错配负样本 90 例；验收集未参与。s 在标定集网格搜索选定。grades 为按年级分档预留（第一版单值）。',
  s: bestS, passLine: 60,
  grades: { 1: bestS },
  sentences: sentences.map(({ _diag, ...rest }) => rest),
};
const calibJs =
  '// V3 标定参数（calibrate-v3.mjs 由标定集产出，勿手改；重标定跑 node calibrate-v3.mjs）\n' +
  'const V3_CALIB_DATA = ' + JSON.stringify({ p001: calibOut }, null, 1) + ';\n' +
  "if (typeof window !== 'undefined') window.V3_CALIB = V3_CALIB_DATA;\n" +
  "if (typeof globalThis !== 'undefined') globalThis.V3_CALIB = V3_CALIB_DATA;\n" +
  "if (typeof module !== 'undefined' && module.exports) module.exports = V3_CALIB_DATA;\n";
fs.writeFileSync(new URL('./judge-v3-calib.js', import.meta.url), calibJs);

const prodRefs = buildProductRefs('p001');
const refJs =
  '// V3 产品参照数据 p001（buildProductRefs 产出：老师带读 full.mp3 同管线特征，勿手改）\n' +
  'window.V3_REFDATA_P001 = ' + JSON.stringify(prodRefs.map(refToData)) + ';\n';
fs.writeFileSync(new URL('./refdata-p001.js', import.meta.url), refJs);

const report = {
  calPosCount: calPos.length, calNegCount: negEv.length, s: bestS, calAgreement: bestAgree,
  sentences: sentences.map(s => s._diag),
};
fs.writeFileSync(process.env.HOME + '/workspace/proactivity/pron-engine-redesign-2026-12-25/calibration-report.json', JSON.stringify(report, null, 1));
console.log('标定完成 | 正样本', calPos.length, '| 负样本', negEv.length, '| s =', bestS, '| 标定集一致率', (bestAgree * 100).toFixed(1) + '%');
for (let i = 0; i < 5; i++) console.log('  句' + (i + 1), 'sentThr', JSON.stringify(sentences[i].sentThr), 'delSegThr', Math.round(sentences[i].delSegThr * 10) / 10, 'delThr', Math.round(sentences[i].delThr * 10) / 10, 'alignMax', Math.round(sentences[i].alignMax * 10) / 10);
