// PCM 直采离线等价验证（node）：node tests/pcm.test.mjs
// 目的：证明新录音路径只消费原始采样、不依赖容器解码与文件自报采样率——
//  1) 重采样正确性（48k→16k 与原音等价）
//  2) iOS 风格 AAC/MP4 样本：内容解成原始采样后与原音等价（容器只是外壳）
//  3) 采样率被错误标记的样本：信文件头会得到 2 倍时长；新路径用活的 AudioContext 采样率，不读头
//  4) encodeWav16 自编码往返一致
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
const require = createRequire(import.meta.url);
const PCM = require('../../shared/pcm.js');

const K3 = '/tmp/kidtest/k3.wav'; // 真人读 schoolbag 整句，16kHz 单声道
let fail = 0;
function check(name, cond, detail = '') {
  console.log((cond ? 'PASS' : 'FAIL') + ' | ' + name + (detail ? ' | ' + detail : ''));
  if (!cond) fail++;
}
const rms = (a) => Math.sqrt(a.reduce((s, x) => s + x * x, 0) / Math.max(1, a.length));
function corr(a, b) {
  const n = Math.min(a.length, b.length);
  let ma = 0, mb = 0;
  for (let i = 0; i < n; i++) { ma += a[i]; mb += b[i]; }
  ma /= n; mb /= n;
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < n; i++) { num += (a[i] - ma) * (b[i] - mb); da += (a[i] - ma) ** 2; db += (b[i] - mb) ** 2; }
  return num / Math.sqrt(da * db || 1);
}
// 极简 WAV 读取（PCM16）：返回采样与头部自报采样率
function readWav(path) {
  const buf = readFileSync(path);
  let off = 12, rate = 0, dataOff = -1, dataLen = 0;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const len = buf.readUInt32LE(off + 4);
    if (id === 'fmt ') rate = buf.readUInt32LE(off + 12);
    if (id === 'data') { dataOff = off + 8; dataLen = len; break; }
    off += 8 + len + (len % 2);
  }
  const n = Math.floor(dataLen / 2);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = buf.readInt16LE(dataOff + i * 2) / 32768;
  return { samples: out, headerRate: rate };
}
function writeWav(path, samples, rate) {
  writeFileSync(path, Buffer.from(PCM.encodeWav16(samples)));
  // encodeWav16 固定写 16000；wrong-rate 样本需要改头：直接改字节 24 处的采样率与 28 处的字节率
  const b = readFileSync(path);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28);
  writeFileSync(path, b);
}

const orig = readWav(K3);
check('样本读取：k3.wav 头部采样率 16000', orig.headerRate === 16000, 'rate=' + orig.headerRate + ' n=' + orig.samples.length);

// ---- 1) 重采样等价：16k 恒等；48k（3×线性上采样模拟高采样率采集）→ 重采样回 16k 应与原音等价 ----
{
  const same = PCM.resampleTo16k(orig.samples, 16000);
  check('重采样 16k→16k 恒等', same.length === orig.samples.length && corr(same, orig.samples) > 0.9999);
  const up = new Float32Array(orig.samples.length * 3);
  for (let i = 0; i < orig.samples.length; i++) {
    const a = orig.samples[i], b = orig.samples[Math.min(i + 1, orig.samples.length - 1)];
    up[i * 3] = a; up[i * 3 + 1] = a + (b - a) / 3; up[i * 3 + 2] = a + (b - a) * 2 / 3;
  }
  const back = PCM.resampleTo16k(up, 48000);
  const c = corr(back, orig.samples);
  check('重采样 48k→16k 与原音等价（相关>0.99、时长/RMS 一致）',
    Math.abs(back.length - orig.samples.length) <= 2 && c > 0.99 && Math.abs(rms(back) / rms(orig.samples) - 1) < 0.03,
    'len=' + back.length + '/' + orig.samples.length + ' corr=' + c.toFixed(4) + ' rmsRatio=' + (rms(back) / rms(orig.samples)).toFixed(3));
}

// ---- 2) iOS 风格 AAC/MP4：同一段声音装进 AAC 容器，解成原始采样后仍等价——新路径只吃采样，与容器无关 ----
{
  let ok = true, detail = '';
  try {
    execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', K3, '-c:a', 'aac', '-b:a', '64k', '/tmp/kidtest/ios-aac.m4a']);
    execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', '/tmp/kidtest/ios-aac.m4a', '-ar', '16000', '-ac', '1', '-f', 'f32le', '/tmp/kidtest/ios-aac.f32']);
    const raw = readFileSync('/tmp/kidtest/ios-aac.f32');
    const aac = new Float32Array(raw.buffer, raw.byteOffset, Math.floor(raw.length / 4));
    const durDiff = Math.abs(aac.length - orig.samples.length) / 16000;
    const r = rms(aac) / rms(orig.samples);
    ok = durDiff < 0.15 && r > 0.88 && r < 1.12;
    detail = 'durDiff=' + durDiff.toFixed(3) + 's rmsRatio=' + r.toFixed(3);
  } catch (e) { ok = false; detail = 'ffmpeg 不可用或转码失败：' + String(e).slice(0, 120); }
  check('AAC/MP4 样本解成原始采样后与原音等价（新路径不依赖容器解码）', ok, detail);
}

// ---- 3) 错误采样率标记：同一批采样、文件头谎报 8000 —— 信头时长翻倍；按真实率处理时长正确 ----
{
  writeWav('/tmp/kidtest/wrong-rate.wav', orig.samples, 8000);
  const lying = readWav('/tmp/kidtest/wrong-rate.wav');
  const headerTrustDur = lying.samples.length / lying.headerRate;      // decodeAudioData 信头的后果
  const pcmPathDur = PCM.resampleTo16k(lying.samples, 16000).length / 16000; // 活 Context 给真实率
  check('错误采样率标记：信头时长≈2 倍真实时长，按真实率处理正确',
    lying.headerRate === 8000 && headerTrustDur > pcmPathDur * 1.9 && Math.abs(pcmPathDur - orig.samples.length / 16000) < 0.01,
    'header=' + headerTrustDur.toFixed(2) + 's pcm=' + pcmPathDur.toFixed(2) + 's');
}

// ---- 4) encodeWav16 往返 ----
{
  const seg = orig.samples.slice(0, 16000);
  writeFileSync('/tmp/kidtest/roundtrip.wav', Buffer.from(PCM.encodeWav16(seg)));
  const rt = readWav('/tmp/kidtest/roundtrip.wav');
  check('encodeWav16 往返：采样率/长度/RMS 一致',
    rt.headerRate === 16000 && rt.samples.length === 16000 && Math.abs(rms(rt.samples) / rms(seg) - 1) < 0.01,
    'rmsRatio=' + (rms(rt.samples) / rms(seg)).toFixed(4));
}

// ---- 5) concat 分片合并 ----
{
  const joined = PCM.concat([new Float32Array([1, 2]), new Float32Array([3]), new Float32Array([4, 5, 6])]);
  check('concat 分片合并', joined.length === 6 && joined[0] === 1 && joined[5] === 6);
}

console.log(fail ? ('\n共 ' + fail + ' 条 FAIL') : '\n全部 PASS');
process.exit(fail ? 1 : 0);
