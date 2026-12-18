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

// ===== 页面搭建 =====
const statusEl = document.getElementById('status');
const cardsEl = document.getElementById('cards');
const player = document.getElementById('player');
const exportBtn = document.getElementById('exportBtn');
const engineSel = document.getElementById('engineSel');
function setStatus(s) { statusEl.textContent = s; }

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
    '</div>' +
    '<div class="result"></div>';
  cardsEl.appendChild(card);
  card.querySelector('.rec-btn').addEventListener('click', () => toggleRecord(i));
  card.querySelector('.play-btn').addEventListener('click', () => playSegment(i));
});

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
  if (micStream) return micStream;
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    throw new Error('当前浏览器不支持麦克风录音');
  }
  micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
  return micStream;
}

function setRecBtns(idx, recording, word) {
  const card = document.getElementById('card-' + idx);
  const btn = card.querySelector('.rec-btn');
  if (word == null) {
    btn.textContent = recording ? '⏹ 停止' : '🎤 录音';
    btn.classList.toggle('recording', recording);
  }
  card.querySelectorAll('.word-rec').forEach((b) => {
    if (b.dataset.word === word) {
      b.textContent = recording ? '⏹ 停止' : '🎤 重读 ' + word;
      b.classList.toggle('recording', recording);
    }
  });
}

async function startRecording(target) {
  if (recTarget || !engineReady) return;
  try {
    await ensureMic();
  } catch (e) {
    showMsg(target.idx, '麦克风打不开：' + e.message + '（请允许麦克风权限后重试）');
    return;
  }
  recChunks = [];
  recTarget = target;
  mediaRecorder = new MediaRecorder(micStream);
  mediaRecorder.ondataavailable = (e) => { if (e.data && e.data.size) recChunks.push(e.data); };
  mediaRecorder.onstop = async () => {
    const blob = new Blob(recChunks, { type: mediaRecorder.mimeType || 'audio/webm' });
    const t = recTarget;
    recTarget = null;
    setRecBtns(t.idx, false, t.kind === 'word' ? t.word : null);
    recordings.push({ idx: t.idx, word: t.word || null, blob, mime: blob.type });
    updateExport();
    await processRecording(t, blob);
  };
  mediaRecorder.start();
  setRecBtns(target.idx, true, target.kind === 'word' ? target.word : null);
  if (target.kind === 'sentence') showMsg(target.idx, '录音中…说完点「停止」');
  else showMsg(target.idx, '录音中…只读「' + target.word + '」这一个词，说完点「停止」');
}

function stopRecording() { if (mediaRecorder && mediaRecorder.state === 'recording') mediaRecorder.stop(); }

function toggleRecord(idx) {
  if (recTarget && recTarget.kind === 'sentence' && recTarget.idx === idx) { stopRecording(); return; }
  startRecording({ kind: 'sentence', idx });
}

async function decodeTo16k(arrayBuffer) {
  const oac = new OfflineAudioContext(1, 16000, 16000);
  const audioBuf = await oac.decodeAudioData(arrayBuffer);
  return audioBuf.getChannelData(0);
}

async function processRecording(target, blob) {
  showMsg(target.idx, '识别中…（在本机进行，稍等几秒）');
  try {
    const buf = await blob.arrayBuffer();
    const samples = await decodeTo16k(buf);
    await new Promise((r) => setTimeout(r, 30));
    const text = recognize(samples);
    if (target.kind === 'sentence') {
      const res = J.judgeSentence(text, SENTENCES[target.idx]);
      cardState[target.idx] = { words: res.words, transcript: text };
    } else {
      const jw = J.judgeWord(text, target.word);
      const st = cardState[target.idx];
      if (st) {
        const w = st.words.find((x) => x.word === target.word && !x.ok);
        if (w && jw.pass) w.ok = true;
        st.lastWordTry = { word: target.word, text, pass: jw.pass, sim: jw.sim };
      }
    }
    renderResult(target.idx);
  } catch (e) {
    showMsg(target.idx, '识别出错：' + e.message);
  }
}

// ===== 结果渲染（逐词标出） =====
function escapeHtml(s) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function showMsg(idx, msg) {
  const box = document.querySelector('#card-' + idx + ' .result');
  box.style.display = 'block';
  box.innerHTML = '<div class="transcript">' + escapeHtml(msg) + '</div>';
}

function renderResult(idx) {
  const st = cardState[idx];
  if (!st) return;
  const s = SENTENCES[idx];
  const box = document.querySelector('#card-' + idx + ' .result');
  box.style.display = 'block';
  const missed = st.words.filter((w) => !w.ok);
  let html = '<div class="transcript">你说的是：' + (st.transcript ? escapeHtml(st.transcript) : '（没听清）') + '</div>';
  html += '<div class="words">' + st.words.map((w) => {
    if (w.ok) return '<span class="w ok">' + escapeHtml(w.word) + '</span>';
    return '<button class="w miss word-rec" data-word="' + escapeHtml(w.word) + '">🎤 重读 ' + escapeHtml(w.word) + '</button>';
  }).join(' ') + '</div>';
  if (!missed.length) {
    html += '<div class="verdict pass">✓ 过了！</div>';
  } else if (missed.length === 1) {
    html += '<div class="verdict fail">就差一个词：' + escapeHtml(missed[0].word) + '。点上面红色的词，只重读它一个词就行。</div>';
  } else {
    html += '<div class="verdict fail">有 ' + missed.length + ' 个词还没读对（上面标红的）。点红色的词逐个重读，或整句再录一次。</div>' +
      '<div class="answer">正确句：<span class="en">' + s.en + '</span>　点「🔊 听带读」听一遍。</div>';
  }
  if (st.lastWordTry) {
    const t = st.lastWordTry;
    html += '<div class="hint">刚才重读「' + escapeHtml(t.word) + '」听成：' +
      (t.text ? escapeHtml(t.text) : '（没听清）') + '（相似度 ' + t.sim.toFixed(2) + (t.pass ? '，过了）' : '，再试一次）') + '</div>';
  }
  box.innerHTML = html;
  box.querySelectorAll('.word-rec').forEach((b) => {
    b.addEventListener('click', () => {
      if (recTarget && recTarget.kind === 'word' && recTarget.idx === idx && recTarget.word === b.dataset.word) { stopRecording(); return; }
      startRecording({ kind: 'word', idx, word: b.dataset.word });
    });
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
      const ext = r.mime.includes('mp4') ? 'm4a' : (r.mime.includes('ogg') ? 'ogg' : 'webm');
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
};
