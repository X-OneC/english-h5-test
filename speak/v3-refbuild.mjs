// V3 参照数据构建（离线工具链，标定/电池/产品 refdata 共用同一代码路径）
// - 词边界按设计稿删除清单 #6 重新生成：旧 bounds 只作「时间锚点」，数值经新管线
//   帧集（L2 掩码保留帧）重新映射产出，不直接沿用旧分数值；阈值一律走标定，不在此处产生。
// - 产品课（p001）：优先用老师正常带读自身的语音停顿切分，停顿数对不上词数时
//   回退到同句锚点分数（仅限句文本与锚点集一致的课）。
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const V3 = require('./judge-v3.js');

export const REG = process.env.HOME + '/workspace/proactivity/english-asr-regression-2026-12-20/';
export const SEG = [[0.30, 1.98], [2.88, 4.64], [5.54, 7.06], [7.96, 9.88], [10.78, 12.62]];

export function readWav(path) {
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

let _old = null;
export function loadOldAssets() {
  if (_old) return _old;
  const dir = '/tmp/v3-old-assets';
  fs.mkdirSync(dir, { recursive: true });
  for (const f of ['judge-v24.js', 'word-params.js']) {
    const src = execFileSync('git', ['-C', process.env.HOME + '/workspace/english-h5-test', 'show', 'archive/selfjudge-v241:speak/' + f], { maxBuffer: 1 << 24 }).toString();
    fs.writeFileSync(dir + '/' + f, src);
  }
  globalThis.window = globalThis;
  require(dir + '/judge-v24.js');
  require(dir + '/word-params.js');
  _old = { DJ: globalThis.DtwJudge, WP: globalThis.WORD_PARAMS };
  return _old;
}

// 旧管线保留帧（trim 偏移 + 能量>峰值1% 保留）在原波形上的 MFCC 帧序号列表
function oldKeptFrames(DJ, wave) {
  const trimmed = DJ.trimSilence(wave);
  const trimStart = Math.round((wave.length - trimmed.length) / 160 / 2); // trimSilence 按整段首尾裁，偏移由首裁帧数决定——用能量帧对齐重算：
  // 精确重算 trim 起点：与 judge-v24 trimSilence 同口径（10ms 帧能量 > 峰值 8% 的首帧）
  const frame = 160, n = Math.floor(wave.length / frame);
  const e = new Float32Array(n);
  let peak = 0;
  for (let i = 0; i < n; i++) { let s = 0; for (let k = 0; k < frame; k++) { const v = wave[i * frame + k]; s += v * v; } e[i] = s / frame; if (e[i] > peak) peak = e[i]; }
  let a = 0; for (let i = 0; i < n; i++) if (e[i] > peak * 0.08) { a = i; break; }
  void trimStart;
  const m = Math.floor(trimmed.length / 160);
  const et = new Float32Array(m);
  let pk2 = 0;
  for (let i = 0; i < m; i++) { let s = 0; for (let k = 0; k < 160; k++) { const v = trimmed[i * 160 + k]; s += v * v; } et[i] = s / 160; if (et[i] > pk2) pk2 = et[i]; }
  const kept = [];
  for (let i = 0; i < m; i++) if (et[i] > pk2 * 0.01) kept.push(a + i);
  return kept;
}

// 锚点分数（旧保留帧坐标）→ 新管线掩码帧坐标
export function regenBounds(wave, oldBounds) {
  const { DJ } = loadOldAssets();
  const oldKept = oldKeptFrames(DJ, wave);
  const pre = V3.preprocess(wave, 16000);
  const newKept = [];
  for (let i = 0; i < pre.mask.length; i++) if (pre.mask[i]) newKept.push(i);
  const rankOf = (origFrame) => {
    let lo = 0, hi = newKept.length - 1, best = 0;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (newKept[mid] <= origFrame) { best = mid; lo = mid + 1; } else hi = mid - 1; }
    return best;
  };
  const out = oldBounds.map(([w, fa, fb]) => {
    const oi0 = oldKept[Math.min(oldKept.length - 1, Math.round(fa * (oldKept.length - 1)))];
    const oi1 = oldKept[Math.min(oldKept.length - 1, Math.round(fb * (oldKept.length - 1)))];
    return [w, rankOf(oi0) / newKept.length, rankOf(oi1) / newKept.length];
  });
  out[0][1] = 0; out[out.length - 1][2] = 1;
  for (let i = 1; i < out.length; i++) out[i][1] = Math.max(out[i][1], out[i - 1][2]);
  return out;
}

export function metaFromTargets(lessonId) {
  const g = {};
  const code = fs.readFileSync(new URL('./pron-targets-' + lessonId + '.js', import.meta.url), 'utf8');
  const fn = new Function('window', code + '; return window.PRON_TARGETS_' + lessonId.toUpperCase() + ';');
  const targets = fn(g);
  return targets.map(t => ({
    words: t.words.map(w => ({
      word: w.text,
      phones: w.syllables.reduce((s, sy) => s + sy.phones.length, 0),
    })),
    syllables: t.words.reduce((s, w) => s + w.syllables.length, 0),
    text: t.text,
  }));
}

// 电池夹具参照：teacher-full-16k.wav 五句（与 test-v24 同一夹具）
export function buildFixtureRefs() {
  const { WP } = loadOldAssets();
  const teacher = readWav(REG + 'teacher-full-16k.wav');
  const metas = metaFromTargets('p001');
  return SEG.map(([a, b], i) => {
    const seg = teacher.slice(Math.floor(a * 16000), Math.floor(b * 16000));
    const bounds = regenBounds(seg, WP.bounds[i]);
    return V3.buildRef(seg, 16000, { ...metas[i], bounds });
  });
}

// 产品参照：课目录 full.mp3 老师正常带读 + lesson seg 切分
export function buildProductRefs(lessonId) {
  execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', '../' + lessonId + '/audio/full.mp3', '-ar', '16000', '-ac', '1', '/tmp/v3-' + lessonId + '.wav']);
  const full = readWav('/tmp/v3-' + lessonId + '.wav');
  const g = {};
  new Function('window', fs.readFileSync(new URL('./lesson-' + lessonId + '.js', import.meta.url), 'utf8'))(g);
  const lesson = g.SPK_LESSON_DATA[lessonId];
  const metas = metaFromTargets(lessonId);
  const { WP } = loadOldAssets();
  return lesson.sentences.map((s, i) => {
    const seg = full.slice(Math.floor(s.seg[0] * 16000), Math.floor(s.seg[1] * 16000));
    const nW = metas[i].words.length;
    // 优先：老师带读自身停顿切分（掩码语音段数 == 词数时采用）
    const pre = V3.preprocess(seg, 16000);
    const runs = [];
    let st = -1;
    for (let f = 0; f <= pre.mask.length; f++) {
      const on = f < pre.mask.length && pre.mask[f];
      if (on && st < 0) st = f;
      if (!on && st >= 0) { runs.push([st, f]); st = -1; }
    }
    let bounds;
    if (runs.length === nW) {
      // bounds 坐标 = 参照保留帧（feats）比例：边界掩码帧 → 其在保留帧序列中的名次分数
      const keptIdx = [];
      for (let f = 0; f < pre.mask.length; f++) if (pre.mask[f]) keptIdx.push(f);
      const fracAt = (maskFrame) => {
        let lo = 0, hi = keptIdx.length - 1, best = 0;
        while (lo <= hi) { const mid = (lo + hi) >> 1; if (keptIdx[mid] <= maskFrame) { best = mid; lo = mid + 1; } else hi = mid - 1; }
        return best / keptIdx.length;
      };
      bounds = metas[i].words.map((w, wi) => [w.word, wi === 0 ? 0 : fracAt((runs[wi - 1][1] + runs[wi][0]) / 2), wi === nW - 1 ? 1 : fracAt((runs[wi][1] + runs[wi + 1][0]) / 2)]);
    } else if (WP.bounds[i] && WP.bounds[i].length === nW && WP.bounds[i].every((b, k) => b[0] === metas[i].words[k].word)) {
      bounds = regenBounds(seg, WP.bounds[i]); // 同句锚点回退（锚点经新管线重映射）
    } else {
      bounds = metas[i].words.map((w, wi) => [w.word, wi / nW, (wi + 1) / nW]);
    }
    return V3.buildRef(seg, 16000, { ...metas[i], bounds });
  });
}

export function refToData(ref) {
  return {
    feats: ref.feats.map(row => Array.from(row, v => Math.round(v * 1000) / 1000)),
    speechSec: Math.round(ref.speechSec * 1000) / 1000,
    words: ref.words, syllables: ref.syllables, bounds: ref.bounds,
  };
}
