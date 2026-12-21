// 逐课判定路径验收（l 18:56 定）：每门已上线课必须走 Pronunciada 官方引擎。
// - p002/p003：target 文件存在、句数与课数据一致；老师整课音频逐句切分后
//   用该课 target 实跑 WASM 评分（能出分、不抛错）——老师音是 TTS 声线，
//   只验链路与量级（≥40 视为链路正常），不作发音达标线。
// - 交叉负例：p001 孩子录音打 p002 的 target，应低分（内容对不上）。
// - 缺 target 的课：app.js 必须落 failed（未就绪），静态核对查找逻辑。
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
globalThis.window = globalThis;
require('./lesson-p001.js'); require('./lesson-p002.js'); require('./lesson-p003.js');
require('./pron-targets-p001.js'); require('./pron-targets-p002.js'); require('./pron-targets-p003.js');
const DATA = globalThis.SPK_LESSON_DATA;

let fails = 0;
const check = (name, ok, extra = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'} | ${name}${extra ? ' | ' + extra : ''}`);
  if (!ok) fails++;
};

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
const BASE = process.env.HOME + '/workspace/proactivity/english-asr-regression-2026-12-20/samples/';

for (const lid of ['p002', 'p003']) {
  const targets = globalThis['PRON_TARGETS_' + lid.toUpperCase()];
  const L = DATA[lid];
  check(`${lid} target 句数与课数据一致`, Array.isArray(targets) && targets.length === L.sentences.length,
    `targets=${targets && targets.length} sentences=${L.sentences.length}`);
  // 老师整课 mp3 → 16k wav → 按 seg 逐句切
  execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', `../${lid}/audio/full.mp3`,
    '-ar', '16000', '-ac', '1', `/tmp/teacher-${lid}.wav`]);
  const full = readWav(`/tmp/teacher-${lid}.wav`);
  const judge = await createPronJudge({ targets, onProgress: null, loader });
  let allOk = true, totals = [];
  L.sentences.forEach((s, i) => {
    const [a, b] = s.seg;
    const seg = full.slice(Math.floor(a * 16000), Math.floor(b * 16000));
    try {
      const r = judge.score(seg, i);
      totals.push(r.score);
      if (!(r.score >= 40)) allOk = false;
    } catch (e) { allOk = false; totals.push('ERR:' + e.message); }
  });
  check(`${lid} 老师音逐句实跑出分（量级≥40）`, allOk, 'totals=' + totals.join('/'));
  if (lid === 'p002') {
    const kid = readWav(BASE + 'kid-20261221/kid-s1-134612_0_olbl.wav');
    const r = judge.score(kid, 0);
    check('交叉负例 kid句1→p002句1 低分', r.score < 60, 'score=' + r.score);
  }
}

// 缺 target → 未就绪：静态核对 app.js 查找与失败分支
const appSrc = fs.readFileSync(new URL('./app.js', import.meta.url), 'utf8');
check('app.js 按课号查 target 且缺失落 failed',
  appSrc.includes("window['PRON_TARGETS_' + String(lessonId).toUpperCase()]") &&
  appSrc.includes("if (!PL || !targets) { pronState = 'failed'; return; }"));
check('app.js 不再写死 p001 限制', !appSrc.includes("lessonId !== 'p001'"));

console.log(fails ? `${fails} 条未过` : '全部通过');
process.exit(fails ? 1 : 0);
