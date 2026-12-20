'use strict';

// ===== 课程数据：p001 My Schoolbag（seg 为 full.mp3 中的句段起止秒；hard 为该句难词） =====
const SENTENCES = [
  { cn: '我有一个新书包。', en: 'I have a new schoolbag.', keywords: ['have', 'new', 'schoolbag'], hard: 'schoolbag', seg: [0.30, 1.98] },
  { cn: '它是蓝色的，很大。', en: 'It is blue and big.', keywords: ['blue', 'big'], hard: 'blue', seg: [2.88, 4.64] },
  { cn: '我把书放进去。', en: 'I put my books in it.', keywords: ['put', 'books'], hard: 'books', seg: [5.54, 7.06] },
  { cn: '我也把铅笔放进去。', en: 'I put my pencils in it too.', keywords: ['put', 'pencils', 'too'], hard: 'pencils', seg: [7.96, 9.88] },
  { cn: '我每天背着它去上学。', en: 'I take it to school every day.', keywords: ['take', 'school', 'every', 'day'], hard: 'every', seg: [10.78, 12.62] },
];
const J = globalThis.SpeakJudge;

// ===== 判定宽松度（默认宽松；宽松只放发音偏差，读成别的词/漏读照样不过，规则在 judge.js） =====
let judgeMode = 'lenient';
const modeSel = document.getElementById('modeSel');
if (modeSel) modeSel.addEventListener('change', () => { judgeMode = modeSel.value; });

// ===== 页面搭建 =====
const statusEl = document.getElementById('status');
const cardsEl = document.getElementById('cards');
const player = document.getElementById('player');
const exportBtn = document.getElementById('exportBtn');
const engineSel = document.getElementById('engineSel');
function setStatus(s) { statusEl.textContent = s; }

// ===== 环境提示：App 内置浏览器（抖音/微信/微博/QQ）且录音能力不完整时，只提示不拦截 =====
(function checkEnv() {
  const el = document.getElementById('envTip');
  if (!el) return;
  const ua = navigator.userAgent || '';
  const inApp = /(Aweme|Bytedance|Douyin|MicroMessenger|Weibo|QQ\/)/i.test(ua);
  const lacks = !(navigator.mediaDevices && navigator.mediaDevices.getUserMedia) || typeof window.MediaRecorder === 'undefined';
  if (inApp && lacks) el.style.display = 'block';
})();

// 每张卡的词级状态：{words:[{word,ok}], transcript} | null
const cardState = SENTENCES.map(() => null);

SENTENCES.forEach((s, i) => {
  const card = document.createElement('section');
  card.className = 'card';
  card.id = 'card-' + i;
  card.innerHTML =
    '<p class="cn">' + (i + 1) + '. ' + s.cn + '</p>' +
    '<p class="hint">看着中文，点录音，用英语说出来</p>' +
    '<div class="row">' +
    '<button class="rec-btn" disabled>🎤 录音</button>' +
    '<button class="play-btn">🔊 听带读</button>' +
    '<button class="my-btn" style="display:none">▶ 听我的</button>' +
    '</div>' +
    '<div class="live-msg"></div>' +
    '<div class="retry-ctx"></div>' +
    '<div class="result"></div>';
  cardsEl.appendChild(card);
  card.querySelector('.rec-btn').addEventListener('click', () => toggleRecord(i));
  card.querySelector('.play-btn').addEventListener('click', () => playSegment(i));
  card.querySelector('.my-btn').addEventListener('click', () => playMine(i));
});

// ===== 我的录音回放：录音只存本机，录完自动挂到本卡「听我的」，点开即播最近一条 =====
const myPlayer = new Audio();
const myUrls = {}; // idx -> objectURL（本卡最近一条录音）
function storeRecording(idx, word, blob, mime) {
  recordings.push({ idx, word: word || null, blob, mime });
  updateExport();
  if (myUrls[idx]) URL.revokeObjectURL(myUrls[idx]);
  myUrls[idx] = URL.createObjectURL(blob);
  const btn = document.querySelector('#card-' + idx + ' .my-btn');
  if (btn) btn.style.display = '';
}
function playMine(i) {
  const url = myUrls[i];
  if (!url) return;
  try { player.pause(); } catch (e) { /* 忽略 */ }
  try { wordPlayer.pause(); } catch (e) { /* 忽略 */ }
  myPlayer.src = url;
  myPlayer.play();
}

// ===== 带读播放（full.mp3 句段） =====
let segEnd = -1;
function playSegment(i) {
  const [a, b] = SENTENCES[i].seg;
  segEnd = b + 0.1;
  try { player.currentTime = Math.max(0, a - 0.05); } catch (e) { /* 元数据未就绪时忽略 */ }
  player.play();
}
player.addEventListener('timeupdate', () => {
  if (segEnd > 0 && player.currentTime >= segEnd) { player.pause(); segEnd = -1; }
});

// ===== 单词带读（words.mp3 精灵里的时间轴，与 p001 正式课 timing.words 一致） =====
const wordPlayer = document.getElementById('wordPlayer');
const WORD_SEG = {
  'w-schoolbag': [0.3, 1.18], 'w-blue': [1.53, 2.65], 'w-big': [3.0, 3.88],
  'w-put': [4.23, 5.11], 'w-book': [5.46, 6.1], 'w-pencil': [6.45, 7.41],
  'w-take': [7.76, 8.72], 'w-everyday': [9.07, 10.27], 'w-new': [10.62, 11.58],
};
const WORD_KEY = {
  schoolbag: 'w-schoolbag', blue: 'w-blue', big: 'w-big', put: 'w-put',
  book: 'w-book', books: 'w-book', pencil: 'w-pencil', pencils: 'w-pencil',
  take: 'w-take', every: 'w-everyday', new: 'w-new',
};
let wordSegEnd = -1;
wordPlayer.addEventListener('timeupdate', () => {
  if (wordSegEnd > 0 && wordPlayer.currentTime >= wordSegEnd) { wordPlayer.pause(); wordSegEnd = -1; }
});
// 播某个词的带读；没有单词音频的词退回整句带读
function playWordAudio(idx, word) {
  const key = WORD_KEY[word];
  if (key && WORD_SEG[key]) {
    const [a, b] = WORD_SEG[key];
    wordSegEnd = b + 0.05;
    try { wordPlayer.currentTime = Math.max(0, a - 0.03); } catch (e) { /* 元数据未就绪时忽略 */ }
    wordPlayer.play();
  } else {
    playSegment(idx);
  }
}

// ===== 分解带读（小学版失败辅导：模仿式分解带读 + 拼读段文字，不做口舌动作讲解） =====
// 口径（2026-12-18 用户定）：「词尾怎么发」这类文字讲解小学生看不懂，不在小学版展示，
// 归初高中/成人学段；数据层保留 tip_zh 字段位，p001 不填、页面不渲染。
// 音频由锁定声线 TTS 按「部分1. 部分2. 整词.」生成（assets/coach/），
// bounds 为生成时 RMS 实测的第 2、3 段起始秒，用于拼读段同步高亮（实测值，非假装对齐）。
const COACH = {
  schoolbag: { steps: ['school', 'bag', 'schoolbag'], src: 'assets/coach/schoolbag.mp3', bounds: null },
  big: { steps: ['bi', 'g', 'big'], src: 'assets/coach/big.mp3', bounds: [1.72, 2.42] },
  pencils: { steps: ['pen', 'cils', 'pencils'], src: 'assets/coach/pencils.mp3', bounds: [1.16, 2.02] },
  books: { steps: ['book', 's', 'books'], src: 'assets/coach/books.mp3', bounds: [1.36, 2.12] },
  every: { steps: ['ev', 'ery', 'every'], src: 'assets/coach/every.mp3', bounds: null },
  blue: { steps: ['b', 'lue', 'blue'], src: 'assets/coach/blue.mp3', bounds: [1.36, 2.28] },
};
const coachPlayer = document.getElementById('coachPlayer');
let coachCtx = null; // {idx, word}
function coachStepEls(idx, word) {
  return document.querySelectorAll('#card-' + idx + ' .coach[data-word="' + word + '"] .cstep');
}
function setCoachStep(idx, word, active) {
  coachStepEls(idx, word).forEach((el, k) => el.classList.toggle('on', k === active));
}
coachPlayer.addEventListener('timeupdate', () => {
  if (!coachCtx) return;
  const c = COACH[coachCtx.word];
  if (!c || !c.bounds) return; // 没有实测分段就不做高亮，整行显示
  const t = coachPlayer.currentTime;
  setCoachStep(coachCtx.idx, coachCtx.word, t < c.bounds[0] ? 0 : (t < c.bounds[1] ? 1 : 2));
});
// 播分解带读；播完（thenWord）再播一次整词原音
function playCoach(idx, word, thenWord) {
  const c = COACH[word];
  if (!c) { if (thenWord) playWordAudio(idx, word); return; }
  coachCtx = { idx, word };
  coachPlayer.src = c.src;
  setCoachStep(idx, word, c.bounds ? 0 : -1);
  coachPlayer.onended = () => {
    setCoachStep(idx, word, -1);
    coachCtx = null;
    if (thenWord) playWordAudio(idx, word);
  };
  const p = coachPlayer.play();
  if (p && p.catch) p.catch(() => { coachCtx = null; if (thenWord) playWordAudio(idx, word); });
}
// 听带读入口：有分解版的词先播分解版再播整词原音，没有的走原单词带读
function playCoachOrWord(idx, word) {
  if (COACH[word]) playCoach(idx, word, true);
  else playWordAudio(idx, word);
}

// ===== 引擎（tiny.en 默认 / base.en 对照，均为浏览器本地 sherpa-onnx Whisper） =====
const ClsRef = () => globalThis[Symbol.for('sherpaOnnx.OfflineRecognizer')];
let curEngine = 'tiny';
let activeRec = null;
const recCache = { tiny: null, base: null };
let baseFilesLoaded = false;
let engineReady = false;

function createRecognizer(engine) {
  const Cls = ClsRef();
  const files = engine === 'base'
    ? { encoder: './whisper-base-encoder.onnx', decoder: './whisper-base-decoder.onnx' }
    : { encoder: './whisper-encoder.onnx', decoder: './whisper-decoder.onnx' };
  return new Cls({
    modelConfig: { debug: 0, tokens: './tokens.txt', whisper: files },
  }, Module);
}

async function fetchConcat(urls, onProgress) {
  const chunks = [];
  let total = 0;
  for (const u of urls) {
    const resp = await fetch(u);
    if (!resp.ok) throw new Error('下载失败 ' + u + ' (' + resp.status + ')');
    const buf = new Uint8Array(await resp.arrayBuffer());
    chunks.push(buf); total += buf.length;
    if (onProgress) onProgress(total);
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.length; }
  return out;
}

async function loadBaseFiles() {
  if (baseFilesLoaded) return;
  const enc = await fetchConcat(['whisper-base-encoder.onnx'],
    (n) => setStatus('base.en 模型下载中… ' + (n / 1048576).toFixed(0) + ' MB（只需下载一次）'));
  Module.FS_createDataFile('/whisper-base-encoder.onnx', null, enc, true, true, true);
  const dec = await fetchConcat(['whisper-base-decoder.onnx.part1', 'whisper-base-decoder.onnx.part2'],
    (n) => setStatus('base.en 模型下载中… ' + ((enc.length + n) / 1048576).toFixed(0) + ' MB（只需下载一次）'));
  Module.FS_createDataFile('/whisper-base-decoder.onnx', null, dec, true, true, true);
  baseFilesLoaded = true;
}

async function switchEngine(engine) {
  if (engine === curEngine && activeRec) return;
  engineReady = false;
  document.querySelectorAll('.rec-btn').forEach((b) => { b.disabled = true; });
  try {
    if (engine === 'base') {
      setStatus('正在准备 base.en 引擎…');
      await loadBaseFiles();
    }
    // 释放非当前引擎的识别器（模型文件留在内存文件系统里，切回时免下载、只需重建）
    const other = engine === 'base' ? 'tiny' : 'base';
    if (recCache[other]) { recCache[other].free(); recCache[other] = null; }
    if (activeRec && activeRec !== recCache[engine]) activeRec = null;
    if (!recCache[engine]) recCache[engine] = createRecognizer(engine);
    activeRec = recCache[engine];
    curEngine = engine;
    engineReady = true;
    setStatus('识别引擎已就绪（' + (engine === 'base' ? 'base.en' : 'tiny.en') + '，本地运行）。点任意一句的「录音」，用英语读出中文的意思。');
    document.querySelectorAll('.rec-btn').forEach((b) => { b.disabled = false; });
    maybeSelfTest();
  } catch (e) {
    setStatus('引擎切换失败：' + e.message + '（仍可使用 ' + curEngine + '.en）');
    window.__speakDemoError = String(e && e.stack || e);
    engineSel.value = curEngine;
    engineReady = !!activeRec;
    if (engineReady) document.querySelectorAll('.rec-btn').forEach((b) => { b.disabled = false; });
  }
}

engineSel.addEventListener('change', () => switchEngine(engineSel.value));

window.__onSherpaReady = async function () {
  try {
    recCache.tiny = createRecognizer('tiny');
    activeRec = recCache.tiny;
    curEngine = 'tiny';
    engineReady = true;
    setStatus('识别引擎已就绪（tiny.en，本地运行）。点任意一句的「录音」，用英语读出中文的意思。');
    document.querySelectorAll('.rec-btn').forEach((b) => { b.disabled = false; });
    const q = new URLSearchParams(location.search);
    if (q.get('engine') === 'base') { engineSel.value = 'base'; await switchEngine('base'); }
    maybeSelfTest();
  } catch (e) {
    setStatus('识别引擎初始化失败：' + e.message);
    window.__speakDemoError = String(e && e.stack || e);
  }
};

function recognize(samples) {
  const stream = activeRec.createStream();
  stream.acceptWaveform(16000, samples);
  activeRec.decode(stream);
  const r = activeRec.getResult(stream);
  stream.free();
  return (r && r.text) ? r.text.trim() : '';
}

// ===== 录音（整句 / 单词共用一条管线） =====
let micStream = null;
let mediaRecorder = null;
let recChunks = [];
let recTarget = null; // {kind:'sentence'|'word', idx, word?}
const recordings = [];

async function ensureMic() {
  // 缓存的流若轨道已 ended（如系统回收麦克风），丢弃重取，否则 MediaRecorder 会录到空流
  if (micStream && micStream.getAudioTracks().every((t) => t.readyState === 'ended')) micStream = null;
  if (micStream) return micStream;
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    throw new Error('当前浏览器不支持麦克风录音');
  }
  micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
  return micStream;
}

// 强制清掉录音状态并恢复按钮——任何异常路径的兜底，保证用户永远能重来
function resetRecState() {
  const t = recTarget;
  recTarget = null;
  stopLevelWatch();
  teardownCapture();
  if (mediaRecorder) {
    try { mediaRecorder.onstop = null; if (mediaRecorder.state === 'recording') mediaRecorder.stop(); } catch (e) { /* 忽略 */ }
    mediaRecorder = null;
  }
  if (t) { setRecBtns(t.idx, false, t.kind === 'word' ? t.word : null, t.mode); clearRetryCtx(t.idx); }
}

// word/mode 为空 = 整句录音键；否则只动 data-word、data-mode 都对上的那个词按钮
// （红词有两个录音入口：只读这个词 word / 放回句子里读 sentence，互不干扰）
function setRecBtns(idx, recording, word, mode) {
  const card = document.getElementById('card-' + idx);
  const btn = card.querySelector('.rec-btn');
  if (word == null) {
    btn.textContent = recording ? '⏹ 停止' : '🎤 录音';
    btn.classList.toggle('recording', recording);
    return;
  }
  card.querySelectorAll('.word-rec, .word-ctx').forEach((b) => {
    if (b.dataset.word === word && b.dataset.mode === mode) {
      b.textContent = recording ? '⏹ 停止' : (b.dataset.label || b.textContent);
      b.classList.toggle('recording', recording);
    }
  });
}

// ===== 录音电平监测：持续静音约 1.5 秒就在录音界面给可见提示（只提示，不中断录音） =====
let levelWatch = null;
// borrowedAnalyser：Web Audio 采集管线自带的 analyser（借用，不另开 AudioContext）；
// 不传则自开一个监测专用 Context（MediaRecorder 兜底路径用）。
function startLevelWatch(idx, borrowedAnalyser) {
  stopLevelWatch();
  try {
    let an = borrowedAnalyser || null;
    let ownCtx = null;
    if (!an) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC || !micStream) return;
      ownCtx = new AC();
      if (ownCtx.resume) ownCtx.resume();
      const src = ownCtx.createMediaStreamSource(micStream);
      an = ownCtx.createAnalyser();
      an.fftSize = 2048;
      src.connect(an);
    }
    const buf = new Float32Array(an.fftSize);
    let lastLoud = performance.now();
    let hinted = false;
    const timer = setInterval(() => {
      an.getFloatTimeDomainData(buf);
      let s = 0;
      for (let i = 0; i < buf.length; i++) s += buf[i] * buf[i];
      if (Math.sqrt(s / buf.length) >= 0.003) lastLoud = performance.now();
      if (!hinted && performance.now() - lastLoud > 1500) {
        hinted = true;
        showMsg(idx, '好像没听到声音，检查一下麦克风，或把手机拿近一点');
      }
    }, 250);
    levelWatch = { ctx: ownCtx, timer };
  } catch (e) { /* 监测失败不影响录音本身 */ }
}
function stopLevelWatch() {
  if (!levelWatch) return;
  clearInterval(levelWatch.timer);
  if (levelWatch.ctx) { try { levelWatch.ctx.close(); } catch (e) { /* 忽略 */ } }
  levelWatch = null;
}

// ===== 录音采集：Web Audio 直采 PCM 为主，MediaRecorder 仅作极端兜底 =====
// 为什么不用 MediaRecorder 当主路：它产出的容器格式跨环境不一致——
// iOS（含微信 WKWebView）是 AAC/MP4，decodeAudioData 解码不可靠（Decoding failed/静音）。
// 直采原始采样后自己重采样到 16kHz 喂识别器，采样率取自活的 AudioContext，
// 不读容器头、不信文件自报采样率，「Decoding failed」从构造上消失。
const PCM = globalThis.SpeakPCM;
let capture = null; // {ctx, source, node, sink, analyser, chunks, kind, sampleRate, finishing}
let lastCaptureKind = null;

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

async function startWebAudioCapture() {
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC || !micStream) throw new Error('Web Audio 不可用');
  const ctx = new AC();
  if (ctx.state === 'suspended') { try { await ctx.resume(); } catch (e) { /* 忽略 */ } }
  const source = ctx.createMediaStreamSource(micStream);
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 2048;
  source.connect(analyser);
  const sink = ctx.createGain(); // 采集节点要连到 destination 才会持续跑，用 0 增益避免回声
  sink.gain.value = 0;
  sink.connect(ctx.destination);
  const chunks = [];
  let node = null, kind = null;
  if (ctx.audioWorklet && typeof window.AudioWorkletNode !== 'undefined') {
    try {
      const url = URL.createObjectURL(new Blob([WORKLET_CODE], { type: 'application/javascript' }));
      try { await ctx.audioWorklet.addModule(url); } finally { URL.revokeObjectURL(url); }
      node = new AudioWorkletNode(ctx, 'speak-pcm-capture');
      node.port.onmessage = (e) => { chunks.push(e.data); };
      kind = 'worklet';
    } catch (e) { node = null; }
  }
  if (!node) {
    if (!ctx.createScriptProcessor) {
      try { await ctx.close(); } catch (e) { /* 忽略 */ }
      throw new Error('没有可用的采集节点');
    }
    node = ctx.createScriptProcessor(4096, 1, 1);
    node.onaudioprocess = (e) => { chunks.push(new Float32Array(e.inputBuffer.getChannelData(0))); };
    kind = 'script';
  }
  source.connect(node);
  node.connect(sink);
  capture = { ctx, source, node, sink, analyser, chunks, kind, sampleRate: ctx.sampleRate, finishing: false };
  lastCaptureKind = kind;
  return capture;
}

function teardownCapture() {
  const cap = capture;
  capture = null;
  if (!cap) return;
  try { cap.source.disconnect(); } catch (e) { /* 忽略 */ }
  try { cap.node.disconnect(); } catch (e) { /* 忽略 */ }
  try { cap.sink.disconnect(); } catch (e) { /* 忽略 */ }
  try { cap.ctx.close(); } catch (e) { /* 忽略 */ }
}

// 停止 Web Audio 采集 → 合并分片 → 重采样 16k → 走采样处理（导出留一份自编码 WAV）
async function finishCaptureAndProcess() {
  const t = recTarget;
  const cap = capture;
  recTarget = null;
  stopLevelWatch();
  if (!t || !cap) { teardownCapture(); return; }
  setRecBtns(t.idx, false, t.kind === 'word' ? t.word : null, t.mode);
  const sampleRate = cap.sampleRate;
  const chunks = cap.chunks;
  teardownCapture();
  try {
    const samples = PCM.resampleTo16k(PCM.concat(chunks), sampleRate);
    const blob = new Blob([PCM.encodeWav16(samples)], { type: 'audio/wav' });
    storeRecording(t.idx, t.word, blob, 'audio/wav');
    await processSamples(t, samples);
  } catch (e) {
    showMsg(t.idx, '录音处理出了点问题，可以直接重试');
  }
}

function recordingActive() {
  return !!capture || !!(mediaRecorder && mediaRecorder.state === 'recording');
}

// ===== 开头能量检查（PCM 直采专用） =====
// 实测教训：WebView 里录音是间歇性抽风——同一台设备时而全绿、时而交白卷（[BLANK_AUDIO]）。
// 录音开始约 0.45 秒内若电平持续为零（死流），自动重启一次采集（换新 AudioContext + 重取麦克风流）；
// 重启后仍为零，才提示用户检查麦克风权限。阈值只认近乎数字零的死流，普通安静间隙（底噪峰值更高）不触发。
let captureRestartUsed = false;
function captureFlat(cap) {
  let peak = 0;
  for (const c of cap.chunks) {
    for (let i = 0; i < c.length; i += 8) {
      const a = Math.abs(c[i]);
      if (a > peak) peak = a;
    }
  }
  return peak < 0.0005;
}
function scheduleHeadCheck(target) {
  setTimeout(async () => {
    if (recTarget !== target || !capture || capture.finishing) return;
    if (!captureFlat(capture)) return;
    if (captureRestartUsed) {
      showMsg(target.idx, '好像没听到声音，检查一下麦克风权限，或把手机拿近一点');
      return;
    }
    captureRestartUsed = true;
    teardownCapture();
    stopLevelWatch();
    try {
      if (micStream) {
        micStream.getTracks().forEach((t) => { try { t.stop(); } catch (e) { /* 忽略 */ } });
        micStream = null;
      }
      await ensureMic();
      if (recTarget !== target) return; // 期间用户已停录，不再重启
      await startWebAudioCapture();
      startLevelWatch(target.idx, capture.analyser);
      scheduleHeadCheck(target); // 复查一次：仍为零则走提示分支
    } catch (e) {
      if (recTarget === target) showMsg(target.idx, '好像没听到声音，检查一下麦克风权限，或把手机拿近一点');
    }
  }, 450);
}

async function startRecording(target) {
  if (!engineReady) { showMsg(target.idx, '识别引擎还没就绪，稍等一下再试'); return; }
  if (recTarget) {
    if (recordingActive()) {
      showMsg(target.idx, '正在录另一段，先点「停止」再录这一段');
      return;
    }
    resetRecState(); // 状态残留但录音已停：自愈，不许静默卡死
  }
  try {
    await ensureMic();
  } catch (e) {
    showMsg(target.idx, '麦克风打不开（请允许麦克风权限后重试；如果是在微信、抖音里打开的，请改用浏览器打开）');
    return;
  }
  recTarget = target;
  let started = false;
  // 主路：Web Audio 直采 PCM
  try {
    await startWebAudioCapture();
    started = true;
    captureRestartUsed = false;
    startLevelWatch(target.idx, capture.analyser);
    scheduleHeadCheck(target);
  } catch (e) {
    teardownCapture();
  }
  // 极端兜底：Web Audio 拿不到流时才用 MediaRecorder（其解码失败会走没录上分流）
  if (!started) {
    recChunks = [];
    try {
      const mr = new MediaRecorder(micStream);
      mediaRecorder = mr;
      mr.ondataavailable = (e) => { if (e.data && e.data.size) recChunks.push(e.data); };
      mr.onstop = async () => {
        const t = recTarget;
        recTarget = null;
        stopLevelWatch();
        if (mediaRecorder === mr) mediaRecorder = null;
        if (!t) return;
        setRecBtns(t.idx, false, t.kind === 'word' ? t.word : null, t.mode);
        try {
          const blob = new Blob(recChunks, { type: mr.mimeType || 'audio/webm' });
          storeRecording(t.idx, t.word, blob, blob.type);
          await processRecording(t, blob);
        } catch (e) {
          showMsg(t.idx, '录音处理出了点问题，可以直接重试');
        }
      };
      mr.start();
      lastCaptureKind = 'mediarecorder';
      started = true;
      startLevelWatch(target.idx);
    } catch (e) {
      // 两条路都启动失败：回滚全部状态 + 可见提示，绝不留死局
      recTarget = null;
      mediaRecorder = null;
      showMsg(target.idx, '录音启动失败。可以重试；这个词也可以点「跳过」先过。');
      return;
    }
  }
  setRecBtns(target.idx, true, target.kind === 'word' ? target.word : null, target.mode);
  if (target.kind === 'sentence') {
    showMsg(target.idx, '录音中…说完点「停止」');
  } else {
    const st0 = cardState[target.idx];
    const isShadow = !!(st0 && st0.shadowWord === target.word);
    if (target.mode === 'sentence') {
      showRetryCtx(target); // 带句重读：整句摆出来、目标词高亮
      showMsg(target.idx, '录音中…把整句读出来（「' + target.word + '」放回句子里读），说完再点一次这个词停止');
    } else {
      showMsg(target.idx, isShadow
        ? '录音中…跟着读一遍「' + target.word + '」，说完再点一次这个词停止'
        : '录音中…只读「' + target.word + '」这个词，说完再点一次这个词停止');
    }
  }
}

function stopRecording() {
  if (capture) {
    if (!capture.finishing) { capture.finishing = true; void finishCaptureAndProcess(); }
    return;
  }
  if (mediaRecorder && mediaRecorder.state === 'recording') mediaRecorder.stop();
}

function toggleRecord(idx) {
  if (recTarget && recTarget.idx === idx) {
    // 本卡有录音在进行（整句或单词）：点整句录音键 = 停止它，给单词录音留一个总出口
    if (recordingActive()) { stopRecording(); return; }
    resetRecState();
  }
  startRecording({ kind: 'sentence', idx });
}

async function decodeTo16k(arrayBuffer) {
  const oac = new OfflineAudioContext(1, 16000, 16000);
  const audioBuf = await oac.decodeAudioData(arrayBuffer);
  return audioBuf.getChannelData(0);
}

// ===== 没录上分流 =====
// 解码失败、录到静音、录音太短、音量太轻，都属于「没录上」，不是「读错了」：
// 不进判定、不标红任何词、不计入重读/跟读的失败次数、已有成绩一律不覆盖。
const MIN_REC_SEC = 0.4;    // 短于 0.4 秒视为没录上
const MIN_REC_RMS = 0.0025; // 整体 RMS 低于此值视为静音（真人最轻样本约 0.009，留足余量）
function rmsOf(samples) {
  let s = 0;
  for (let i = 0; i < samples.length; i++) s += samples[i] * samples[i];
  return Math.sqrt(s / Math.max(1, samples.length));
}
// 转写为空、或只剩 [ Silence ] / (silence) 这类静音标记（去掉括号注释后无任何字母数字）→ 没录上
function isNoCaptureText(text) {
  if (!text) return true;
  const rest = text.replace(/\[[^\]]*\]/g, ' ').replace(/\([^)]*\)/g, ' ');
  if (!/[a-z0-9]/i.test(rest)) return true;
  const toks = rest.toLowerCase().split(/[^a-z]+/).filter(Boolean);
  return toks.length > 0 && toks.every((t) => ['silence', 'blank', 'audio', 'no', 'speech', 'inaudible', 'music'].includes(t));
}
function noCapture(target) {
  clearRetryCtx(target.idx);
  showMsg(target.idx, '这次没录上，靠近手机再点录音试一次');
}

// ===== 成绩只进不退：整句判定结果按词并入已有成绩 =====
// 已经判对的词，哪怕这次重读被引擎听错，也保持绿、不许翻案；
// 本函数只把「未过的词」里这次读对的补成 ok（含宽松标记），其余一律不动。
function mergeSentenceIntoState(idx, res) {
  const st = cardState[idx];
  if (!st) return;
  res.words.forEach((entry, k) => {
    const ow = st.words[k];
    if (ow && !ow.ok && entry.ok) {
      ow.ok = true;
      if (entry.lenient) ow.lenient = true;
      ow.heard = entry.heard;
    }
  });
  if (st.shadowWord && !st.words.some((w) => !w.ok && w.word === st.shadowWord)) st.shadowWord = null;
}

// MediaRecorder 兜底路径：先在前端试解码，解不出 = 没录上（不让引擎把英文技术报错甩给用户）
async function processRecording(target, blob) {
  showMsg(target.idx, '识别中…（在本机进行，稍等几秒）');
  let samples;
  try {
    const buf = await blob.arrayBuffer();
    samples = await decodeTo16k(buf);
  } catch (e) {
    noCapture(target);
    return;
  }
  await processSamples(target, samples);
}

// 采样处理（Web Audio 直采与 MediaRecorder 兜底共用）：
// 太短/太轻（静音）、识别引擎抛错、转写只是静音标记，一律走没录上分流，不进判定。
async function processSamples(target, samples) {
  showMsg(target.idx, '识别中…（在本机进行，稍等几秒）');
  if (samples.length < 16000 * MIN_REC_SEC || rmsOf(samples) < MIN_REC_RMS) {
    noCapture(target);
    return;
  }
  await new Promise((r) => setTimeout(r, 30));
  let text;
  try {
    text = recognize(samples);
  } catch (e) {
    noCapture(target);
    return;
  }
  if (isNoCaptureText(text)) {
    noCapture(target);
    return;
  }
  try {
    if (target.kind === 'sentence') {
      const res = J.judgeSentence(text, SENTENCES[target.idx], { lenient: judgeMode === 'lenient' });
      const old = cardState[target.idx];
      if (old) {
        // 成绩只进不退：已对的词保留原状态（含跟读/跳过/宽松标记），未过的词用新判定、可补过，
        // 仍未过的词保留已累计的失败次数（tries）
        const words = res.words.map((nw, k) => {
          const ow = old.words[k];
          if (ow && ow.ok) {
            return { word: nw.word, ok: true, heard: ow.heard, via: ow.via, skipped: ow.skipped, lenient: ow.lenient, finalLenient: ow.finalLenient, tries: ow.tries };
          }
          return ow ? Object.assign({}, nw, { tries: ow.tries }) : nw;
        });
        const shadowWord = (old.shadowWord && words.some((w) => !w.ok && w.word === old.shadowWord)) ? old.shadowWord : null;
        cardState[target.idx] = { words, transcript: text, shadowWord };
      } else {
        cardState[target.idx] = { words: res.words, transcript: text, shadowWord: null };
      }
    } else {
      const st = cardState[target.idx];
      if (st) {
        const wi = (typeof target.widx === 'number' && st.words[target.widx] && st.words[target.widx].word === target.word)
          ? target.widx : st.words.findIndex((x) => x.word === target.word && !x.ok);
        const w = wi >= 0 ? st.words[wi] : null;
        if (w && !w.ok) {
          if (st.shadowWord === target.word) {
            // 跟读通过：听带读后跟读一遍「且词级判定过」才算过（2026-12-20 修：
            // 原实现无条件放行，读数字也能过——跟读是降门槛，不是免判定）
            const simMinS = judgeMode === 'lenient' ? J.JUDGE_CONFIG.lenientSim : J.JUDGE_CONFIG.wordSim;
            const jwS = J.judgeWord(text, target.word, simMinS);
            if (jwS.pass) {
              w.ok = true; w.via = 'shadow';
              st.shadowWord = null;
              st.lastWordTry = { word: target.word, text, pass: true, sim: jwS.sim, shadow: true };
            } else {
              st.lastWordTry = { word: target.word, text, pass: false, sim: jwS.sim, shadow: true };
            }
          } else if (target.mode === 'sentence') {
            // 带句重读（自选加强项）：整句判定结果按词并入已有成绩——已对的词不翻案，
            // 未过的词这次读对就补过；目标词合并后仍未过，再用词级判定看对齐位置附近的转写。
            const simMin = judgeMode === 'lenient' ? J.JUDGE_CONFIG.lenientSim : J.JUDGE_CONFIG.wordSim;
            const sRes = J.judgeSentence(text, SENTENCES[target.idx], { lenient: judgeMode === 'lenient' });
            mergeSentenceIntoState(target.idx, sRes);
            let pass = false, via = null, sim = 0;
            if (w.ok) {
              pass = true; sim = 1;
              if (w.finalLenient) via = 'final-lenient';
              else if (w.lenient) via = 'lenient';
            } else {
              const entry = sRes.words[wi];
              const near = (entry && entry.heard && entry.heard.length)
                ? entry.heard.join(' ')
                : (sRes.heard.slice(Math.max(0, wi - 1), wi + 2).join(' ') || text);
              let jw = J.judgeWord(near, target.word, simMin);
              if (!jw.pass) {
                const jw2 = J.judgeWord(text, target.word, simMin); // 对齐偏了时用整段转写兜底再判一次
                if (jw2.pass) jw = jw2;
              }
              pass = jw.pass; sim = jw.sim; via = jw.via || null;
              if (pass) {
                w.ok = true;
                if (via === 'final-lenient') w.finalLenient = true; // 词尾宽容放行，标记出来
                else if (via === 'lenient' || sim < J.JUDGE_CONFIG.wordSim) w.lenient = true; // 音近放行，标记出来
              }
            }
            if (!pass) {
              w.tries = (w.tries || 0) + 1;
              if (w.tries >= 2) st.shadowWord = target.word; // 同词两次不过 → 进跟读通过路径，不许卡住
            }
            st.lastWordTry = { word: target.word, text, pass, sim, via };
          } else {
            // 只读这个词（默认路径，与 v2 一致）：词级判定直接判这段录音的转写
            const simMin = judgeMode === 'lenient' ? J.JUDGE_CONFIG.lenientSim : J.JUDGE_CONFIG.wordSim;
            const jw = J.judgeWord(text, target.word, simMin);
            if (jw.pass) {
              w.ok = true;
              if (jw.via === 'final-lenient') w.finalLenient = true;
              else if (jw.sim < J.JUDGE_CONFIG.wordSim) w.lenient = true;
            } else {
              w.tries = (w.tries || 0) + 1;
              if (w.tries >= 2) st.shadowWord = target.word;
            }
            st.lastWordTry = { word: target.word, text, pass: jw.pass, sim: jw.sim, via: jw.via || null };
          }
        }
      }
    }
    renderResult(target.idx);
    // 刚进入跟读路径：自动播带读（有分解版的词先播分解带读、再播整词原音），孩子跟着读一遍
    const stAfter = cardState[target.idx];
    if (target.kind === 'word' && stAfter && stAfter.shadowWord === target.word) playCoachOrWord(target.idx, target.word);
  } catch (e) {
    showMsg(target.idx, '识别时出了点问题，再点录音试一次');
  }
}

// ===== 结果渲染（逐词标出） =====
function escapeHtml(s) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// 瞬时消息（录音中/识别中/出错）写独立的 .live-msg 区，绝不触碰 .result——
// .result 里的红词按钮就是词重试的停止控件，曾被 showMsg 的 innerHTML 冲掉导致卡死。
function showMsg(idx, msg) {
  const el = document.querySelector('#card-' + idx + ' .live-msg');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('show');
}

function clearMsg(idx) {
  const el = document.querySelector('#card-' + idx + ' .live-msg');
  if (!el) return;
  el.textContent = '';
  el.classList.remove('show');
}

// 带句重读上下文：整句摆出来、目标词高亮（独立元素，不碰 .result）
function showRetryCtx(target) {
  const el = document.querySelector('#card-' + target.idx + ' .retry-ctx');
  if (!el) return;
  const parts = J.tokens(SENTENCES[target.idx].en);
  const inner = parts.map((t, k) => (k === target.widx ? '<mark>' + escapeHtml(t) + '</mark>' : escapeHtml(t))).join(' ');
  el.innerHTML = '把「' + escapeHtml(target.word) + '」放回句子里读一遍：<span class="ctx-en">' + inner + '.</span>';
  el.style.display = 'block';
}
function clearRetryCtx(idx) {
  const el = document.querySelector('#card-' + idx + ' .retry-ctx');
  if (!el) return;
  el.style.display = 'none';
  el.innerHTML = '';
}

function renderResult(idx) {
  const st = cardState[idx];
  if (!st) return;
  const s = SENTENCES[idx];
  const box = document.querySelector('#card-' + idx + ' .result');
  box.style.display = 'block';
  clearMsg(idx);
  clearRetryCtx(idx);
  const missed = st.words.filter((w) => !w.ok);
  let html = '<div class="transcript">你说的是：' + (st.transcript ? escapeHtml(st.transcript) : '（没听清）') + '</div>';
  // 状态分开标记：自己读过（绿）/ 跟读通过（蓝）/ 跳过（灰），不许混成一类
  html += '<div class="words">' + st.words.map((w, wi) => {
    if (w.ok && w.via === 'shadow') return '<span class="w shadow">' + escapeHtml(w.word) + '（跟读）</span>';
    if (w.ok && w.skipped) return '<span class="w skipped">' + escapeHtml(w.word) + '（跳过）</span>';
    if (w.ok) return '<span class="w ok">' + escapeHtml(w.word) + '</span>';
    const isShadow = st.shadowWord === w.word;
    if (isShadow) {
      const lblS = '🎤 跟读 ' + w.word;
      return '<button class="w miss word-rec" data-word="' + escapeHtml(w.word) + '" data-widx="' + wi + '" data-mode="word" data-label="' + escapeHtml(lblS) + '">' + escapeHtml(lblS) + '</button>' +
        '<button class="mini-btn word-play" data-word="' + escapeHtml(w.word) + '">🔊 再听带读</button>' +
        '<button class="mini-btn skip-btn" data-word="' + escapeHtml(w.word) + '">跳过</button>';
    }
    // 红词两个录音入口并行：默认「只读这个词」（与 v2 一致），「放回句子里读」是自选加强项
    const lblW = '🎤 只读 ' + w.word;
    return '<button class="w miss word-rec" data-word="' + escapeHtml(w.word) + '" data-widx="' + wi + '" data-mode="word" data-label="' + escapeHtml(lblW) + '">' + escapeHtml(lblW) + '</button>' +
      '<button class="w miss word-ctx" data-word="' + escapeHtml(w.word) + '" data-widx="' + wi + '" data-mode="sentence" data-label="🎤 放回句子里读">🎤 放回句子里读</button>' +
      '<button class="mini-btn skip-btn" data-word="' + escapeHtml(w.word) + '">跳过</button>';
  }).join(' ') + '</div>';
  // 失败辅导（小学版）：词级重读失败过至少一次的难词，出现分解带读区——
  // 拼读段文字 + 分解带读音频（模仿式），不渲染文字讲解（tip_zh 归初高中/成人学段）。
  html += st.words.filter((w) => !w.ok && COACH[w.word] && ((w.tries || 0) >= 1 || st.shadowWord === w.word)).map((w) => {
    const c = COACH[w.word];
    return '<div class="coach" data-word="' + escapeHtml(w.word) + '">' +
      '<div class="coach-label">跟我拼一拼：先听分解带读，再自己读一遍。</div>' +
      '<div class="coach-steps">' + c.steps.map((sp) => '<span class="cstep">' + escapeHtml(sp) + '</span>').join(' → ') + '</div>' +
      '<button class="mini-btn coach-play" data-word="' + escapeHtml(w.word) + '">🔊 听分解带读</button>' +
      '</div>';
  }).join('');
  if (!missed.length) {
    const notes = [];
    const lw = st.words.filter((w) => w.lenient).map((w) => w.word);
    const fw = st.words.filter((w) => w.finalLenient).map((w) => w.word);
    const sw = st.words.filter((w) => w.via === 'shadow').map((w) => w.word);
    const kw = st.words.filter((w) => w.skipped).map((w) => w.word);
    if (lw.length) notes.push('「' + lw.join('、') + '」是音近，宽松档算过');
    if (fw.length) notes.push('「' + fw.join('、') + '」是词尾音近，算过');
    if (sw.length) notes.push('「' + sw.join('、') + '」是跟读通过');
    if (kw.length) notes.push('跳过了「' + kw.join('、') + '」，下次再练');
    html += '<div class="verdict pass">✓ 过了！' + (notes.length ? '（' + notes.join('；') + '）' : '') + '</div>';
  } else if (st.shadowWord) {
    html += '<div class="verdict fail">「' + escapeHtml(st.shadowWord) + '」读了两次还没过：带读已经放给你听了，点「🎤 跟读 ' +
      escapeHtml(st.shadowWord) + '」跟着读一遍就算过；不想读也可以点「跳过」。</div>';
  } else if (missed.length === 1) {
    html += '<div class="verdict fail">就差一个词：' + escapeHtml(missed[0].word) + '。点「🎤 只读 ' + escapeHtml(missed[0].word) + '」只读这个词就行；也可以点「🎤 放回句子里读」把整句再读一遍——已经读对的词不会因为重读被改错。读不过可以点「跳过」。</div>';
  } else {
    html += '<div class="verdict fail">有 ' + missed.length + ' 个词还没读对（上面标红的）。逐个补：点「只读」只读那个词，或点「放回句子里读」读整句补——已经读对的词不会因为重读被改错。哪个词都可以点「跳过」先过。</div>' +
      '<div class="answer">正确句：<span class="en">' + s.en + '</span>　点「🔊 听带读」听一遍。</div>';
  }
  if (st.lastWordTry) {
    const t = st.lastWordTry;
    if (t.shadow) {
      html += '<div class="hint">「' + escapeHtml(t.word) + '」跟读完成，记为跟读通过。</div>';
    } else {
      html += '<div class="hint">刚才那一遍「' + escapeHtml(t.word) + '」听成：' +
        (t.text ? escapeHtml(t.text) : '（没听清）') + '（相似度 ' + t.sim.toFixed(2) +
        (t.pass ? (t.via === 'final-lenient' ? '，词尾音近，算过）' : '，过了）') : '，再试一次）') + '</div>';
    }
  }
  box.innerHTML = html;
  box.querySelectorAll('.word-rec, .word-ctx').forEach((b) => {
    b.addEventListener('click', () => {
      // 正在录的就是这个词、这个模式 → 再点一次 = 停止（停止控件必须始终存活）
      if (recTarget && recTarget.idx === idx && recTarget.kind === 'word' &&
        recTarget.word === b.dataset.word && recTarget.mode === b.dataset.mode) {
        if (recordingActive()) { stopRecording(); return; }
        resetRecState();
      }
      startRecording({ kind: 'word', idx, word: b.dataset.word, widx: Number(b.dataset.widx), mode: b.dataset.mode || 'word' });
    });
  });
  box.querySelectorAll('.coach-play').forEach((b) => {
    b.addEventListener('click', () => playCoach(idx, b.dataset.word, true));
  });
  box.querySelectorAll('.skip-btn').forEach((b) => {
    b.addEventListener('click', () => {
      const w = st.words.find((x) => x.word === b.dataset.word && !x.ok);
      if (w) {
        w.ok = true; w.skipped = true; // 跳过记为跳过，不算通过
        if (st.shadowWord === w.word) st.shadowWord = null;
        st.lastWordTry = null;
        renderResult(idx);
      }
    });
  });
  box.querySelectorAll('.word-play').forEach((b) => {
    b.addEventListener('click', () => playCoachOrWord(idx, b.dataset.word));
  });
}

// ===== 导出录音（只下载到本机，不上传） =====
function updateExport() {
  exportBtn.disabled = recordings.length === 0;
  exportBtn.textContent = '导出本次录音（' + recordings.length + '）';
}
exportBtn.addEventListener('click', () => {
  recordings.forEach((r, i) => {
    setTimeout(() => {
      const ext = r.mime.includes('wav') ? 'wav' : (r.mime.includes('mp4') ? 'm4a' : (r.mime.includes('ogg') ? 'ogg' : 'webm'));
      const a = document.createElement('a');
      a.href = URL.createObjectURL(r.blob);
      a.download = 'speak-p001-s' + (r.idx + 1) + (r.word ? '-word-' + r.word : '') + '-' + (i + 1) + '.' + ext;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    }, i * 350);
  });
});

// ===== 无头自检钩子 =====
// ?judgetest=1：跑 6 条真人实测转写 + 词级用例，JSON 写进 #selftest-result（DONE 前缀）
// ?selftest=1：用课文原声片段跑识别+判定，并把逐词结果渲染到第 1 张卡
async function maybeSelfTest() {
  const q = new URLSearchParams(location.search);
  const out = document.getElementById('selftest-result');
  if (q.has('judgetest')) {
    const S1 = SENTENCES[0];
    const cases = [
      ['tiny1', 'I have onions to goop back'],
      ['tiny2', 'I have a new scuba bat'],
      ['tiny3', 'I have a new scoop back'],
      ['base1', 'I have a new school bag!'],
      ['base2', 'I have a new Suge bag'],
      ['base3', 'I have a new scoop back'],
    ];
    const res = {};
    for (const [name, t] of cases) {
      const r = J.judgeSentence(t, S1);
      res[name] = { verdict: r.verdict, missed: r.missed, marks: r.words.map((w) => (w.ok ? '✓' : '✗') + w.word).join(' ') };
    }
    // 宽松档：正例（scoop back 音近应整句过）+ 负例（瞎读/读成别的词/漏读必须不过）
    const L = (t) => J.judgeSentence(t, S1, { lenient: true });
    res.lenientScoopBack = (r => ({ verdict: r.verdict, lenientWord: r.lenientWord }))(L('I have a new scoop back'));
    res.lenientBanana = (r => ({ verdict: r.verdict }))(L('banana banana banana'));
    res.lenientSchoolBus = (r => ({ verdict: r.verdict, missed: r.missed }))(L('I have a new school bus'));
    res.lenientHalf = (r => ({ verdict: r.verdict, missed: r.missed }))(L('I have a'));
    res.wordScoopBack = J.judgeWord('scoop back', 'schoolbag');
    out.textContent = 'DONE ' + JSON.stringify({ ok: true, judge: res });
    return;
  }
  if (!q.has('selftest') || !engineReady) return;
  try {
    const resp = await fetch('../p001/audio/full.mp3');
    const buf = await resp.arrayBuffer();
    const samples = await decodeTo16k(buf);
    const sr = 16000;
    const [a, b] = SENTENCES[0].seg;
    const seg = samples.slice(Math.floor(a * sr), Math.ceil(b * sr));
    const t0 = performance.now();
    const text = recognize(seg);
    const dt = (performance.now() - t0) / 1000;
    const res = J.judgeSentence(text, SENTENCES[0]);
    cardState[0] = { words: res.words, transcript: text };
    renderResult(0);
    out.textContent = 'DONE ' + JSON.stringify({
      ok: true, engine: curEngine, transcript: text, verdict: res.verdict, missed: res.missed,
      marks: res.words.map((w) => (w.ok ? '✓' : '✗') + w.word).join(' '), seconds: +dt.toFixed(1),
    });
  } catch (e) {
    out.textContent = 'DONE ' + JSON.stringify({ ok: false, error: String(e && e.stack || e) });
  }
}
if (new URLSearchParams(location.search).has('judgetest')) {
  document.addEventListener('DOMContentLoaded', maybeSelfTest);
}

window.__speakDemo = {
  get ready() { return engineReady; },
  get engine() { return curEngine; },
  judgeSentence: J.judgeSentence, judgeWord: J.judgeWord, recognize, SENTENCES,
  isNoCaptureText,
  get captureKind() { return lastCaptureKind; },
  // 测试钩子：把一段转写按「带句重读」路径并入已有成绩（与生产代码共用 mergeSentenceIntoState）
  applyCtxTranscript(idx, text) {
    const res = J.judgeSentence(text, SENTENCES[idx], { lenient: judgeMode === 'lenient' });
    if (!cardState[idx]) cardState[idx] = { words: res.words, transcript: text, shadowWord: null };
    else mergeSentenceIntoState(idx, res);
    renderResult(idx);
    return cardState[idx];
  },
};
