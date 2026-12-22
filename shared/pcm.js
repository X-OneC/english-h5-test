'use strict';

// ===== PCM 直采工具（纯函数，浏览器与 node 单测共用） =====
// 背景（2026-12-18 实测矩阵）：iPhone 微信里 MediaRecorder 产出 AAC/MP4，
// 经 decodeAudioData 在 WKWebView 里解码不可靠（Decoding failed / 静音全红）。
// 录音改走 Web Audio 直采原始 PCM：采样率取自活的 AudioContext，
// 不读任何容器头、不依赖任何文件自报的采样率，容器格式从构造上被绕开。

// 合并采集回调攒下的 Float32Array 分片
function concatChunks(chunks) {
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Float32Array(total);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.length; }
  return out;
}

// 线性插值重采样到 16kHz（识别器输入规格）。srcRate 必须是采样来源的真实采样率
// （浏览器里取 AudioContext.sampleRate），绝不取文件头自报值。
function resampleTo16k(input, srcRate) {
  if (!input || !input.length || !srcRate) return new Float32Array(0);
  if (srcRate === 16000) return input instanceof Float32Array ? input : new Float32Array(input);
  const ratio = srcRate / 16000;
  const outLen = Math.max(0, Math.floor(input.length / ratio));
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const j = Math.floor(pos);
    const f = pos - j;
    const a = input[j] || 0;
    const b = j + 1 < input.length ? input[j + 1] : a;
    out[i] = a + (b - a) * f;
  }
  return out;
}

// 把 16kHz float 采样编码成 16-bit PCM 单声道 WAV（录音导出用）
function encodeWav16(samples) {
  const n = samples.length;
  const buf = new ArrayBuffer(44 + n * 2);
  const v = new DataView(buf);
  const wstr = (off, s) => { for (let i = 0; i < s.length; i++) v.setUint8(off + i, s.charCodeAt(i)); };
  wstr(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); wstr(8, 'WAVE');
  wstr(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, 16000, true); v.setUint32(28, 32000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  wstr(36, 'data'); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) {
    const x = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(44 + i * 2, x < 0 ? x * 32768 : x * 32767, true);
  }
  return buf;
}

const SpeakPCM = { concat: concatChunks, resampleTo16k, encodeWav16 };
if (typeof globalThis !== 'undefined') globalThis.SpeakPCM = SpeakPCM;
if (typeof module !== 'undefined' && module.exports) module.exports = SpeakPCM;
