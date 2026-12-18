'use strict';

// ===== 课程数据：p001 My Schoolbag（seg 为 full.mp3 中的句段起止秒） =====
const SENTENCES = [
  { cn: '我有一个新书包。', en: 'I have a new schoolbag.', keywords: ['have', 'new', 'schoolbag'], seg: [0.30, 1.98] },
  { cn: '它是蓝色的，很大。', en: 'It is blue and big.', keywords: ['blue', 'big'], seg: [2.88, 4.64] },
  { cn: '我把书放进去。', en: 'I put my books in it.', keywords: ['put', 'books'], seg: [5.54, 7.06] },
  { cn: '我也把铅笔放进去。', en: 'I put my pencils in it too.', keywords: ['put', 'pencils', 'too'], seg: [7.96, 9.88] },
  { cn: '我每天背着它去上学。', en: 'I take it to school every day.', keywords: ['take', 'school', 'every', 'day'], seg: [10.78, 12.62] },
];

// ===== 判定：归一化 → 关键词全中 + token F1 ≥ 0.85 =====
const CONTRACTIONS = {
  "it's": 'it is', "i'm": 'i am', "don't": 'do not', "can't": 'cannot',
  "let's": 'let us', "i've": 'i have', "that's": 'that is', "there's": 'there is',
  "what's": 'what is', "isn't": 'is not', "aren't": 'are not', "didn't": 'did not',
  "doesn't": 'does not', "we're": 'we are', "you're": 'you are',
  "he's": 'he is', "she's": 'she is',
};
function normalize(text) {
  let t = (text || '').toLowerCase().replace(/[’‘]/g, "'");
  t = t.replace(/[a-z]+'[a-z]+/g, (m) => CONTRACTIONS[m] || m.replace("'", ''));
  return t.replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
}
function tokens(text) {
  const n = normalize(text);
  return n ? n.split(' ') : [];
}
function tokenF1(a, b) {
  if (!a.length || !b.length) return 0;
  const count = {};
  b.forEach((w) => { count[w] = (count[w] || 0) + 1; });
  let hit = 0;
  a.forEach((w) => { if (count[w] > 0) { hit++; count[w]--; } });
  const p = hit / a.length, r = hit / b.length;
  return (p + r) ? (2 * p * r / (p + r)) : 0;
}
// 识别器常把复合词拆开输出（如 schoolbag → school bag）：
// 若干相邻 token 拼起来正好是目标句里的词，就先合并再判定。
function canonicalize(tt, targetTokens) {
  const tset = new Set(targetTokens);
  const out = [];
  for (let i = 0; i < tt.length;) {
    let merged = null, len = 0;
    for (let L = 3; L >= 2; L--) {
      if (i + L <= tt.length) {
        const cat = tt.slice(i, i + L).join('');
        if (cat !== tt[i] && tset.has(cat)) { merged = cat; len = L; break; }
      }
    }
    if (merged) { out.push(merged); i += len; } else { out.push(tt[i]); i++; }
  }
  return out;
}
function judge(transcript, s) {
  const target = tokens(s.en);
  const tt = canonicalize(tokens(transcript), target);
  const set = new Set(tt);
  const kwOk = s.keywords.every((k) => set.has(k));
  const f1 = tokenF1(tt, target);
  return { pass: kwOk && f1 >= 0.85, f1, kwOk };
}

// ===== 页面搭建 =====
const statusEl = document.getElementById('status');
const cardsEl = document.getElementById('cards');
const player = document.getElementById('player');
const exportBtn = document.getElementById('exportBtn');
function setStatus(s) { statusEl.textContent = s; }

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

// ===== 引擎初始化（wasm 运行时就绪后回调） =====
let recognizer = null;
let engineReady = false;
window.__onSherpaReady = function () {
  try {
    const Cls = globalThis[Symbol.for('sherpaOnnx.OfflineRecognizer')];
    recognizer = new Cls({
      modelConfig: {
        debug: 0,
        tokens: './tokens.txt',
        whisper: { encoder: './whisper-encoder.onnx', decoder: './whisper-decoder.onnx' },
      },
    }, Module);
    engineReady = true;
    setStatus('识别引擎已就绪（本地运行）。点任意一句的「录音」，用英语读出中文的意思。');
    document.querySelectorAll('.rec-btn').forEach((b) => { b.disabled = false; });
    maybeSelfTest();
  } catch (e) {
    setStatus('识别引擎初始化失败：' + e.message);
    window.__speakDemoError = String(e && e.stack || e);
  }
};

function recognize(samples) {
  const stream = recognizer.createStream();
  stream.acceptWaveform(16000, samples);
  recognizer.decode(stream);
  const r = recognizer.getResult(stream);
  stream.free();
  return (r && r.text) ? r.text.trim() : '';
}

// ===== 录音与识别 =====
let micStream = null;
let mediaRecorder = null;
let recChunks = [];
let activeIdx = -1;
const recordings = [];

async function ensureMic() {
  if (micStream) return micStream;
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    throw new Error('当前浏览器不支持麦克风录音');
  }
  micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
  return micStream;
}

async function toggleRecord(idx) {
  const card = document.getElementById('card-' + idx);
  const btn = card.querySelector('.rec-btn');
  if (activeIdx === idx && mediaRecorder && mediaRecorder.state === 'recording') {
    mediaRecorder.stop();
    return;
  }
  if (activeIdx !== -1 || !engineReady) return;
  try {
    await ensureMic();
  } catch (e) {
    showResult(idx, null, '麦克风打不开：' + e.message + '（请允许麦克风权限后重试）');
    return;
  }
  recChunks = [];
  activeIdx = idx;
  mediaRecorder = new MediaRecorder(micStream);
  mediaRecorder.ondataavailable = (e) => { if (e.data && e.data.size) recChunks.push(e.data); };
  mediaRecorder.onstop = async () => {
    const blob = new Blob(recChunks, { type: mediaRecorder.mimeType || 'audio/webm' });
    const myIdx = activeIdx;
    activeIdx = -1;
    btn.textContent = '🎤 录音';
    btn.classList.remove('recording');
    recordings.push({ idx: myIdx, blob, mime: blob.type });
    updateExport();
    await processRecording(myIdx, blob);
  };
  mediaRecorder.start();
  btn.textContent = '⏹ 停止';
  btn.classList.add('recording');
  showResult(idx, null, null, null, '录音中…说完点「停止」');
}

async function decodeTo16k(arrayBuffer) {
  const oac = new OfflineAudioContext(1, 16000, 16000);
  const audioBuf = await oac.decodeAudioData(arrayBuffer);
  return audioBuf.getChannelData(0);
}

async function processRecording(idx, blob) {
  showResult(idx, null, null, null, '识别中…（在本机进行，稍等几秒）');
  try {
    const buf = await blob.arrayBuffer();
    const samples = await decodeTo16k(buf);
    // 让 UI 先刷新出「识别中」，再跑同步解码
    await new Promise((r) => setTimeout(r, 30));
    const text = recognize(samples);
    const j = judge(text, SENTENCES[idx]);
    showResult(idx, text, null, j);
  } catch (e) {
    showResult(idx, null, '识别出错：' + e.message);
  }
}

function showResult(idx, transcript, error, j, pendingMsg) {
  const card = document.getElementById('card-' + idx);
  const box = card.querySelector('.result');
  box.style.display = 'block';
  if (pendingMsg) { box.innerHTML = '<div class="transcript">' + pendingMsg + '</div>'; return; }
  if (error) { box.innerHTML = '<div class="verdict fail">' + error + '</div>'; return; }
  const s = SENTENCES[idx];
  let html = '<div class="transcript">你说的是：' + (transcript ? escapeHtml(transcript) : '（没听清）') + '</div>';
  if (j && j.pass) {
    html += '<div class="verdict pass">✓ 过了！</div>';
  } else {
    html += '<div class="verdict fail">再试一次</div>' +
      '<div class="answer">正确句：<span class="en">' + s.en + '</span>　点「🔊 听带读」听一遍，再录一次。</div>';
  }
  if (j) html += '<div class="hint">相似度 ' + j.f1.toFixed(2) + '（≥0.85 且关键词全中才算过）</div>';
  box.innerHTML = html;
}
function escapeHtml(s) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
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
      a.download = 'speak-p001-s' + (r.idx + 1) + '-' + (i + 1) + '.' + ext;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    }, i * 350);
  });
});

// ===== 无头自检钩子（?selftest=1 时用课文原声片段跑一遍识别+判定） =====
async function maybeSelfTest() {
  const q = new URLSearchParams(location.search);
  if (!q.has('selftest')) return;
  const out = document.getElementById('selftest-result');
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
    const j = judge(text, SENTENCES[0]);
    out.textContent = JSON.stringify({ ok: true, transcript: text, f1: +j.f1.toFixed(3), kwOk: j.kwOk, pass: j.pass, seconds: +dt.toFixed(1) });
  } catch (e) {
    out.textContent = JSON.stringify({ ok: false, error: String(e && e.stack || e) });
  }
}

window.__speakDemo = {
  get ready() { return engineReady; },
  judge, recognize, SENTENCES,
};
