// 同源托管验收（2026-12-21 紧急修：模型改同源）：
// 1) pron-loader.js 不再引用任何外部模型源（无 huggingface），URL 由脚本
//    自身位置推导、指向同目录 models/；
// 2) 用本地 HTTP 服务（模拟 GitHub Pages 同源）给出的 models/ URL 实跑
//    createPronJudge 初始化 + kid s1 判定，total 必须仍是 59；
// 3) 仓库内模型文件清单与字节数核对（model.onnx / pronunciada-en.bin）。
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
globalThis.window = globalThis;
require('./pron-targets-p001.js');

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

let fails = 0;
const check = (name, ok, extra = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'} | ${name}${extra ? ' | ' + extra : ''}`);
  if (!ok) fails++;
};

const loaderSrc = fs.readFileSync(new URL('./pron-loader.js', import.meta.url), 'utf8');
check('loader 无外部模型源', !/huggingface|hf\.co/.test(loaderSrc) && loaderSrc.includes('models/model.onnx') && loaderSrc.includes('models/pronunciada-en.bin'));
const m1 = fs.statSync(new URL('./models/model.onnx', import.meta.url)).size;
const m2 = fs.statSync(new URL('./models/pronunciada-en.bin', import.meta.url)).size;
check('模型文件齐备', m1 === 52323977 && m2 === 9588704, `model.onnx=${m1} pronunciada-en.bin=${m2}`);

const PORT = process.env.SAMEORIGIN_PORT || '8901';
const { createPronJudge } = await import('./pron-judge.mjs');
const judge = await createPronJudge({
  targets: globalThis.PRON_TARGETS_P001,
  modelUrl: `http://127.0.0.1:${PORT}/speak/models/model.onnx`,
  bundleUrl: `http://127.0.0.1:${PORT}/speak/models/pronunciada-en.bin`,
  onProgress: null,
});
const KID = process.env.HOME + '/workspace/proactivity/english-asr-regression-2026-12-20/samples/kid-20261221/';
const f = fs.readdirSync(KID).find(x => x.startsWith('kid-s1-'));
const r = judge.score(readWav(KID + f), 0);
check('同源路径初始化+kid s1 判定', r.score === 59, `total=${r.score}`);
console.log(fails ? `${fails} 条未过` : '全部通过');
process.exit(fails ? 1 : 0);
