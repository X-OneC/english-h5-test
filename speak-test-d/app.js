'use strict';

// ===== 自研比对版：不用任何 ASR 模型 =====
// 判定 = 用户录音与老师带读的声学特征（MFCC）做 DTW 对齐比距离 + 时长门。
// 无模型下载：参照特征直接从带读音频现算，页面秒开。
// 离线验证（2026-12-20，l 本人 10 段原声）：正常读 4 段全过（13.3–14.2），
// 读数字 2 段全不过（16.9/17.3），极短/空白段被时长门拦下。阈值 15.5 为成人声线校准值。

const SENTENCES = [
  { cn: '我有一个新书包。', en: 'I have a new schoolbag.', seg: [0.30, 1.98] },
  { cn: '它是蓝色的，很大。', en: 'It is blue and big.', seg: [2.88, 4.64] },
  { cn: '我把书放进去。', en: 'I put my books in it.', seg: [5.54, 7.06] },
  { cn: '我也把铅笔放进去。', en: 'I put my pencils in it too.', seg: [7.96, 9.88] },
  { cn: '我每天背着它去上学。', en: 'I take it to school every day.', seg: [10.78, 12.62] },
];

const DJ = globalThis.DtwJudge;
const PCM = globalThis.SpeakPCM;
const statusEl = document.getElementById('status');
const cardsEl = document.getElementById('cards');
const player = document.getElementById('player');
function setStatus(s) { statusEl.textContent = s; }

// ===== 参照特征：解码带读音频，逐句切分算 MFCC =====
const refs = SENTENCES.map(() => null); // {feats, speechSec}
let engineReady = false;
async function loadRefs() {
  try {
    const url = '../p001/audio/full.mp3';
    const buf = await (await fetch(url)).arrayBuffer();
    const AC = window.AudioContext || window.webkitAudioContext;
    const ctx = new AC();
    const audio = await ctx.decodeAudioData(buf);
    const ch = audio.getChannelData(0);
    const pcm16 = PCM.resampleTo16k(ch, audio.sampleRate);
    SENTENCES.forEach((s, i) => {
      const a = Math.floor(s.seg[0] * 16000), b = Math.floor(s.seg[1] * 16000);
      const segSamples = pcm16.slice(a, b);
      const trimmed = DJ.trimSilence(segSamples);
      refs[i] = { feats: DJ.mfcc(segSamples), speechSec: trimmed.length / 16000 };
    });
    try { ctx.close(); } catch (e) { /* 忽略 */ }
    engineReady = true;
    setStatus('判定已就绪（自研声学比对，无模型下载）。点任意一句的「录音」，听到「滴」一声后开始读。');
    document.querySelectorAll('.rec-btn').forEach((b) => { b.disabled = false; });
  } catch (e) {
    setStatus('带读音频加载失败：' + (e && e.message ? e.message : e));
  }
}

// ===== 卡片 =====
const myUrls = SENTENCES.map(() => null);
SENTENCES.forEach((s, i) => {
  const card = document.createElement('section');
  card.className = 'card';
  card.id = 'card-' + i;
  card.innerHTML =
    '<p class="cn">' + (i + 1) + '. ' + s.cn + '</p>' +
    '<p class="en">' + s.en + '</p>' +
    '<p class="hint">看着中文，点录音——听到「滴」一声后再开始读（提前读会丢前半句）</p>' +
    '<div class="row">' +
    '<button class="rec-btn" disabled>🎤 录音</button>' +
    '<button class="play-btn">🔊 听带读</button>' +
    '<button class="my-btn" style="display:none">▶ 听我的</button>' +
    '</div>' +
    '<div class="live-msg"></div>' +
    '<div class="result"></div>';
  cardsEl.appendChild(card);
  card.querySelector('.rec-btn').addEventListener('click', () => toggleRecord(i));
  card.querySelector('.play-btn').addEventListener('click', () => playSegment(i));
  card.querySelector('.my-btn').addEventListener('click', () => playMine(i));
});

let segEnd = -1;
function playSegment(i) {
  const seg = SENTENCES[i].seg;
  segEnd = seg[1] + 0.1;
  try { player.currentTime = Math.max(0, seg[0] - 0.05); } catch (e) { /* 忽略 */ }
  player.play();
}
player.addEventListener('timeupdate', () => {
  if (segEnd > 0 && player.currentTime >= segEnd) { player.pause(); segEnd = -1; }
});
function playMine(i) {
  if (!myUrls[i]) return;
  const a = new Audio(myUrls[i]);
  a.play();
}
function showMsg(i, msg) {
  document.querySelector('#card-' + i + ' .live-msg').textContent = msg || '';
}

// ===== 录音：Web Audio 直采 PCM（采集链常驻、等第一帧、提示音后计入；与 transducer 版同一条已验证的链） =====
let micStream = null;
let capture = null;
let collecting = false;
let activeChunks = null;
let recIdx = -1;
let frameWaiters = [];
let lastLevelAt = 0;

const WORKLET_CODE = [
  'class SpeakPcmCapture extends AudioWorkletProcessor {',
  '  process(inputs) {',
  '    const ch = inputs[0] && inputs[0][0];',
  '    if (ch) this.port.postMessage(ch.slice(0));',
  '    return true;',
  '  }',
  '}',
  "registerProcessor('speak-pcm-capture', SpeakPcmCapture);",
].join('\n');

function onAudioFrame(data) {
  if (frameWaiters.length) { const w = frameWaiters; frameWaiters = []; w.forEach((r) => r()); }
  if (collecting && activeChunks) activeChunks.push(data);
  if (collecting && recIdx >= 0) {
    const now = Date.now();
    if (now - lastLevelAt > 250) {
      lastLevelAt = now;
      let peak = 0;
      for (let k = 0; k < data.length; k++) { const a = Math.abs(data[k]); if (a > peak) peak = a; }
      const bars = peak < 0.01 ? '▁' : peak < 0.05 ? '▃' : peak < 0.15 ? '▅' : '▇';
      showMsg(recIdx, '● 录音中 ' + bars + ' 读完点「停止」');
    }
  }
}

function waitFirstFrame(timeoutMs) {
  return new Promise((resolve) => {
    let done = false;
    const t = setTimeout(() => { if (!done) { done = true; resolve(false); } }, timeoutMs);
    frameWaiters.push(() => { if (!done) { done = true; clearTimeout(t); resolve(true); } });
  });
}

async function ensureMic() {
  if (micStream) return;
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    throw new Error('当前浏览器拿不到麦克风，请用系统浏览器打开');
  }
  micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
}

async function ensureCapture() {
  if (capture) {
    if (capture.ctx.state === 'suspended') { try { await capture.ctx.resume(); } catch (e) { /* 忽略 */ } }
    return capture;
  }
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) throw new Error('Web Audio 不可用');
  const ctx = new AC();
  if (ctx.state === 'suspended') { try { await ctx.resume(); } catch (e) { /* 忽略 */ } }
  const source = ctx.createMediaStreamSource(micStream);
  const sink = ctx.createGain();
  sink.gain.value = 0;
  sink.connect(ctx.destination);
  let node = null;
  if (ctx.audioWorklet && typeof window.AudioWorkletNode !== 'undefined') {
    try {
      const url = URL.createObjectURL(new Blob([WORKLET_CODE], { type: 'application/javascript' }));
      try { await ctx.audioWorklet.addModule(url); } finally { URL.revokeObjectURL(url); }
      node = new AudioWorkletNode(ctx, 'speak-pcm-capture');
      node.port.onmessage = (e) => onAudioFrame(e.data);
    } catch (e) { node = null; }
  }
  if (!node) {
    if (!ctx.createScriptProcessor) throw new Error('没有可用的采集节点');
    node = ctx.createScriptProcessor(4096, 1, 1);
    node.onaudioprocess = (e) => onAudioFrame(new Float32Array(e.inputBuffer.getChannelData(0)));
  }
  source.connect(node);
  node.connect(sink);
  capture = { ctx, source, node, sink, sampleRate: ctx.sampleRate };
  return capture;
}

function beep() {
  try {
    if (!capture) return;
    const ctx = capture.ctx;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.frequency.value = 880;
    g.gain.value = 0.12;
    osc.connect(g); g.connect(ctx.destination);
    osc.start();
    g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.12);
    osc.stop(ctx.currentTime + 0.13);
  } catch (e) { /* 提示音失败不阻塞录音 */ }
  try { if (navigator.vibrate) navigator.vibrate(40); } catch (e) { /* 忽略 */ }
}

async function toggleRecord(i) {
  const btn = document.querySelector('#card-' + i + ' .rec-btn');
  if (recIdx === i && collecting) {
    collecting = false;
    const chunks = activeChunks || [];
    const sampleRate = capture ? capture.sampleRate : 16000;
    activeChunks = null;
    recIdx = -1;
    btn.classList.remove('recording');
    btn.textContent = '🎤 录音';
    btn.disabled = false;
    await processRecording(i, { chunks, sampleRate });
    return;
  }
  if (recIdx !== -1) return;
  if (!engineReady) return;
  try {
    btn.disabled = true;
    btn.textContent = '⏳ 准备中';
    showMsg(i, '正在打开麦克风…先别读，听到「滴」一声再开始');
    document.querySelector('#card-' + i + ' .result').innerHTML = '';
    await ensureMic();
    await ensureCapture();
    const gotFrame = await waitFirstFrame(2500);
    if (!gotFrame) {
      btn.disabled = false;
      btn.textContent = '🎤 录音';
      showMsg(i, '麦克风没有声音进来——请确认麦克风没被其他应用占用，再点一次录音');
      return;
    }
    activeChunks = [];
    collecting = true;
    recIdx = i;
    await new Promise((r) => setTimeout(r, 350));
    activeChunks = [];
    beep();
    btn.disabled = false;
    btn.classList.add('recording');
    btn.textContent = '⏹ 停止';
    showMsg(i, '● 录音中——请开始读，读完点「停止」');
  } catch (e) {
    btn.disabled = false;
    btn.textContent = '🎤 录音';
    showMsg(i, '打不开麦克风：请允许麦克风权限，或换系统浏览器打开本页');
  }
}

async function processRecording(i, cap) {
  const samples = PCM.resampleTo16k(PCM.concat(cap.chunks), cap.sampleRate);
  const resEl = document.querySelector('#card-' + i + ' .result');
  // 回放留底（只存本机）
  let peak = 0;
  for (let k = 0; k < samples.length; k++) { const a = Math.abs(samples[k]); if (a > peak) peak = a; }
  if (samples.length >= 4000 && peak >= 0.001) {
    try {
      if (myUrls[i]) URL.revokeObjectURL(myUrls[i]);
      myUrls[i] = URL.createObjectURL(new Blob([PCM.encodeWav16(samples)], { type: 'audio/wav' }));
      document.querySelector('#card-' + i + ' .my-btn').style.display = '';
    } catch (e) { /* 忽略 */ }
  }
  showMsg(i, '判定中…');
  await new Promise((r) => setTimeout(r, 30));
  const ref = refs[i];
  const r = DJ.judge(samples, ref.feats, ref.speechSec);
  showMsg(i, '');
  const durTxt = '录音时长：' + (samples.length / 16000).toFixed(1) + ' 秒';
  if (r.verdict === 'silent') {
    resEl.innerHTML = '<span class="fail">没录上声音</span>——请确认麦克风没被挡住、离嘴近一点，再读一次。（没录上不会判错）<br><span class="heard">' + durTxt + '</span>';
  } else if (r.verdict === 'short') {
    resEl.innerHTML = '<span class="fail">✗ 没读完</span>——录到的声音太短（只有标准句的 ' + Math.round(r.ratio * 100) + '%），请把整句读完再点停止。<br><span class="heard">' + durTxt + '</span>';
  } else {
    const pass = r.verdict === 'pass';
    resEl.innerHTML =
      (pass ? '<span class="pass">✓ 过了</span>' : '<span class="fail">✗ 没过</span>') +
      '<br><span class="heard">' + durTxt + '｜相似距离：' + r.distance.toFixed(1) + '（≤' + DJ.PASS_THRESHOLD + ' 算过，越小越像）</span>';
  }
}

loadRefs();
