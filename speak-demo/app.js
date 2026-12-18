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
    '<div class="live-msg"></div>' +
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
  if (mediaRecorder) {
    try { mediaRecorder.onstop = null; if (mediaRecorder.state === 'recording') mediaRecorder.stop(); } catch (e) { /* 忽略 */ }
    mediaRecorder = null;
  }
  if (t) setRecBtns(t.idx, false, t.kind === 'word' ? t.word : null);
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
  if (!engineReady) { showMsg(target.idx, '识别引擎还没就绪，稍等一下再试'); return; }
  if (recTarget) {
    if (mediaRecorder && mediaRecorder.state === 'recording') {
      showMsg(target.idx, '正在录另一段，先点「停止」再录这一段');
      return;
    }
    resetRecState(); // 状态残留但录音器已停：自愈，不许静默卡死
  }
  try {
    await ensureMic();
  } catch (e) {
    showMsg(target.idx, '麦克风打不开：' + e.message + '（请允许麦克风权限后重试）');
    return;
  }
  recChunks = [];
  recTarget = target;
  try {
    const mr = new MediaRecorder(micStream);
    mediaRecorder = mr;
    mr.ondataavailable = (e) => { if (e.data && e.data.size) recChunks.push(e.data); };
    mr.onstop = async () => {
      const t = recTarget;
      recTarget = null;
      if (mediaRecorder === mr) mediaRecorder = null;
      if (!t) return;
      setRecBtns(t.idx, false, t.kind === 'word' ? t.word : null);
      try {
        const blob = new Blob(recChunks, { type: mr.mimeType || 'audio/webm' });
        recordings.push({ idx: t.idx, word: t.word || null, blob, mime: blob.type });
        updateExport();
        await processRecording(t, blob);
      } catch (e) {
        showMsg(t.idx, '录音处理出错：' + e.message + '（可以直接重试）');
      }
    };
    mr.start();
  } catch (e) {
    // 录音启动失败（机型不支持/状态异常）：回滚全部状态 + 可见提示，绝不留死局
    recTarget = null;
    mediaRecorder = null;
    showMsg(target.idx, '录音启动失败：' + e.message + '。可以重试；这个词也可以点「跳过」先过。');
    return;
  }
  setRecBtns(target.idx, true, target.kind === 'word' ? target.word : null);
  if (target.kind === 'sentence') showMsg(target.idx, '录音中…说完点「停止」');
  else showMsg(target.idx, '录音中…只读「' + target.word + '」这一个词，说完再点一次这个词停止');
}

function stopRecording() { if (mediaRecorder && mediaRecorder.state === 'recording') mediaRecorder.stop(); }

function toggleRecord(idx) {
  if (recTarget && recTarget.idx === idx) {
    // 本卡有录音在进行（整句或单词）：点整句录音键 = 停止它，给单词录音留一个总出口
    if (mediaRecorder && mediaRecorder.state === 'recording') { stopRecording(); return; }
    resetRecState();
  }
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
      const res = J.judgeSentence(text, SENTENCES[target.idx], { lenient: judgeMode === 'lenient' });
      cardState[target.idx] = { words: res.words, transcript: text, shadowWord: null };
    } else {
      const st = cardState[target.idx];
      if (st) {
        const w = st.words.find((x) => x.word === target.word && !x.ok);
        if (w) {
          if (st.shadowWord === target.word) {
            // 跟读通过：听带读后跟读一遍即算过，与「自己读过」分开标记（via=shadow）
            w.ok = true; w.via = 'shadow';
            st.shadowWord = null;
            st.lastWordTry = { word: target.word, text, pass: true, sim: 0, shadow: true };
          } else {
            const simMin = judgeMode === 'lenient' ? J.JUDGE_CONFIG.lenientSim : J.JUDGE_CONFIG.wordSim;
            const jw = J.judgeWord(text, target.word, simMin);
            if (jw.pass) {
              w.ok = true;
              if (jw.sim < J.JUDGE_CONFIG.wordSim) w.lenient = true; // 宽松档音近放行，标记出来
            } else {
              w.tries = (w.tries || 0) + 1;
              if (w.tries >= 2) st.shadowWord = target.word; // 同词两次不过 → 进跟读通过路径，不许卡住
            }
            st.lastWordTry = { word: target.word, text, pass: jw.pass, sim: jw.sim };
          }
        }
      }
    }
    renderResult(target.idx);
    // 刚进入跟读路径：自动播该词带读，孩子跟着读一遍
    const stAfter = cardState[target.idx];
    if (target.kind === 'word' && stAfter && stAfter.shadowWord === target.word) playWordAudio(target.idx, target.word);
  } catch (e) {
    showMsg(target.idx, '识别出错：' + e.message);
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

function renderResult(idx) {
  const st = cardState[idx];
  if (!st) return;
  const s = SENTENCES[idx];
  const box = document.querySelector('#card-' + idx + ' .result');
  box.style.display = 'block';
  clearMsg(idx);
  const missed = st.words.filter((w) => !w.ok);
  let html = '<div class="transcript">你说的是：' + (st.transcript ? escapeHtml(st.transcript) : '（没听清）') + '</div>';
  // 状态分开标记：自己读过（绿）/ 跟读通过（蓝）/ 跳过（灰），不许混成一类
  html += '<div class="words">' + st.words.map((w) => {
    if (w.ok && w.via === 'shadow') return '<span class="w shadow">' + escapeHtml(w.word) + '（跟读）</span>';
    if (w.ok && w.skipped) return '<span class="w skipped">' + escapeHtml(w.word) + '（跳过）</span>';
    if (w.ok) return '<span class="w ok">' + escapeHtml(w.word) + '</span>';
    const isShadow = st.shadowWord === w.word;
    return '<button class="w miss word-rec" data-word="' + escapeHtml(w.word) + '">' +
      (isShadow ? '🎤 跟读 ' : '🎤 重读 ') + escapeHtml(w.word) + '</button>' +
      (isShadow ? '<button class="mini-btn word-play" data-word="' + escapeHtml(w.word) + '">🔊 再听带读</button>' : '') +
      '<button class="mini-btn skip-btn" data-word="' + escapeHtml(w.word) + '">跳过</button>';
  }).join(' ') + '</div>';
  if (!missed.length) {
    const notes = [];
    const lw = st.words.filter((w) => w.lenient).map((w) => w.word);
    const sw = st.words.filter((w) => w.via === 'shadow').map((w) => w.word);
    const kw = st.words.filter((w) => w.skipped).map((w) => w.word);
    if (lw.length) notes.push('「' + lw.join('、') + '」是音近，宽松档算过');
    if (sw.length) notes.push('「' + sw.join('、') + '」是跟读通过');
    if (kw.length) notes.push('跳过了「' + kw.join('、') + '」，下次再练');
    html += '<div class="verdict pass">✓ 过了！' + (notes.length ? '（' + notes.join('；') + '）' : '') + '</div>';
  } else if (st.shadowWord) {
    html += '<div class="verdict fail">「' + escapeHtml(st.shadowWord) + '」读了两次还没过：带读已经放给你听了，点「🎤 跟读 ' +
      escapeHtml(st.shadowWord) + '」跟着读一遍就算过；不想读也可以点「跳过」。</div>';
  } else if (missed.length === 1) {
    html += '<div class="verdict fail">就差一个词：' + escapeHtml(missed[0].word) + '。点上面红色的词，只重读它一个词就行；读不过可以点「跳过」。</div>';
  } else {
    html += '<div class="verdict fail">有 ' + missed.length + ' 个词还没读对（上面标红的）。点红色的词逐个重读，或整句再录一次；哪个词都可以点「跳过」先过。</div>' +
      '<div class="answer">正确句：<span class="en">' + s.en + '</span>　点「🔊 听带读」听一遍。</div>';
  }
  if (st.lastWordTry) {
    const t = st.lastWordTry;
    if (t.shadow) {
      html += '<div class="hint">「' + escapeHtml(t.word) + '」跟读完成，记为跟读通过。</div>';
    } else {
      html += '<div class="hint">刚才重读「' + escapeHtml(t.word) + '」听成：' +
        (t.text ? escapeHtml(t.text) : '（没听清）') + '（相似度 ' + t.sim.toFixed(2) + (t.pass ? '，过了）' : '，再试一次）') + '</div>';
    }
  }
  box.innerHTML = html;
  box.querySelectorAll('.word-rec').forEach((b) => {
    b.addEventListener('click', () => {
      if (recTarget && recTarget.idx === idx && recTarget.word === b.dataset.word) {
        if (mediaRecorder && mediaRecorder.state === 'recording') { stopRecording(); return; }
        resetRecState();
      }
      startRecording({ kind: 'word', idx, word: b.dataset.word });
    });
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
    b.addEventListener('click', () => playWordAudio(idx, b.dataset.word));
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
};
