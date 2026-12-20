'use strict';

// ===== transducer 测试版：与旧 Demo 同一批句子、同一套判定（judge.js），只换识别发动机 =====
// 发动机：sherpa-onnx 流式 zipformer transducer（int8）+ modified_beam_search + 课文热词。
// 离线回归（2026-12-20，l 本人 10 段原声）：无热词时 schoolbag 三段错两段（NEWSBACK/SCOOBACK）；
// 带热词后三段全对（I HAVE A NEW SCHOOLBAG）；读数字段仍是胡话、过不了判定（符合预期）。

const SENTENCES = [
  { cn: '我有一个新书包。', en: 'I have a new schoolbag.', seg: [0.30, 1.98] },
  { cn: '它是蓝色的，很大。', en: 'It is blue and big.', seg: [2.88, 4.64] },
  { cn: '我把书放进去。', en: 'I put my books in it.', seg: [5.54, 7.06] },
  { cn: '我也把铅笔放进去。', en: 'I put my pencils in it too.', seg: [7.96, 9.88] },
  { cn: '我每天背着它去上学。', en: 'I take it to school every day.', seg: [10.78, 12.62] },
];

// 热词：整句 + 难词，按模型 BPE 词表切分（与离线回归用的同一份）
const HOTWORDS = [
  '▁I ▁HAVE ▁A ▁NEW ▁SC HO OL B A G',
  '▁IT ▁IS ▁B L U E ▁AND ▁B IG',
  '▁I ▁P UT ▁MY ▁BO O K S ▁IN ▁IT',
  '▁I ▁P UT ▁MY ▁P EN CI L S ▁IN ▁IT ▁TO O',
  '▁I ▁TAKE ▁IT ▁TO ▁SC HO OL ▁EVERY ▁DAY',
  '▁SC HO OL B A G', '▁B L U E', '▁B IG', '▁BO O K S', '▁P EN CI L S', '▁EVERY',
].join('\n');

const J = globalThis.SpeakJudge;
const PCM = globalThis.SpeakPCM;
const statusEl = document.getElementById('status');
const cardsEl = document.getElementById('cards');
const player = document.getElementById('player');
function setStatus(s) { statusEl.textContent = s; }

// ===== Module 钩子（loader 在 app.js 之前加载，钩子在运行时初始化时才触发） =====
Module.setStatus = function (status) {
  const m = /Downloading data\.\.\. \((\d+)\/(\d+)\)/.exec(status || '');
  if (m) {
    const got = Number(m[1]) / 1048576, tot = Number(m[2]) / 1048576;
    setStatus('模型下载中… ' + got.toFixed(0) + ' / ' + tot.toFixed(0) + ' MB（只需下载一次，之后秒开）');
  }
};

let recognizer = null;
let engineReady = false;
Module.onRuntimeInitialized = function () {
  try {
    const cfg = {
      featConfig: { sampleRate: 16000, featureDim: 80 },
      modelConfig: {
        transducer: { encoder: './encoder.onnx', decoder: './decoder.onnx', joiner: './joiner.onnx' },
        paraformer: { encoder: '', decoder: '' },
        zipformer2Ctc: { model: '' },
        nemoCtc: { model: '' },
        toneCtc: { model: '' },
        tokens: './tokens.txt', numThreads: 1, provider: 'cpu', debug: 0,
        modelType: '', modelingUnit: 'bpe', bpeVocab: '',
      },
      decodingMethod: 'modified_beam_search',
      maxActivePaths: 4,
      enableEndpoint: 0,
      rule1MinTrailingSilence: 2.4,
      rule2MinTrailingSilence: 1.2,
      rule3MinUtteranceLength: 20,
      hotwordsFile: '',
      hotwordsScore: 2.5,
      hotwordsBuf: HOTWORDS,
      hotwordsBufSize: new TextEncoder().encode(HOTWORDS).length,
      ctcFstDecoderConfig: { graph: '', maxActive: 3000 },
      ruleFsts: '',
      ruleFars: '',
    };
    recognizer = createOnlineRecognizer(Module, cfg);
    if (!recognizer.handle) {
      setStatus('引擎创建失败（recognizer handle=0）——配置被底层拒绝，请截图这行字发我。');
      return;
    }
    engineReady = true;
    setStatus('识别引擎已就绪（transducer + 热词，本地运行）。点任意一句的「录音」，看着中文用英语读出来。');
    document.querySelectorAll('.rec-btn').forEach((b) => { b.disabled = false; });
    if (location.search.indexOf('selftest') >= 0) runSelfTest();
  } catch (e) {
    setStatus('引擎初始化失败：' + (e && e.message ? e.message : e));
  }
};

// ===== 卡片 =====
const myUrls = SENTENCES.map(() => null);
SENTENCES.forEach((s, i) => {
  const card = document.createElement('section');
  card.className = 'card';
  card.id = 'card-' + i;
  const wordsHtml = s.en.replace(/\.$/, '').split(' ')
    .map((w) => '<span class="w">' + w + '</span>').join(' ') + '.';
  card.innerHTML =
    '<p class="cn">' + (i + 1) + '. ' + s.cn + '</p>' +
    '<p class="en">' + wordsHtml + '</p>' +
    '<p class="hint">看着中文，点录音，用英语说出来</p>' +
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

// ===== 录音：Web Audio 直采 PCM（与旧版同一条链，绕开 WebView 容器解码问题） =====
let micStream = null;
let capture = null; // {ctx, source, node, sink, chunks, sampleRate}
let recIdx = -1;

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

async function ensureMic() {
  if (micStream) return;
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    throw new Error('当前浏览器拿不到麦克风，请用系统浏览器打开');
  }
  micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
}

async function startCapture() {
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) throw new Error('Web Audio 不可用');
  const ctx = new AC();
  if (ctx.state === 'suspended') { try { await ctx.resume(); } catch (e) { /* 忽略 */ } }
  const source = ctx.createMediaStreamSource(micStream);
  const sink = ctx.createGain();
  sink.gain.value = 0;
  sink.connect(ctx.destination);
  const chunks = [];
  let node = null;
  if (ctx.audioWorklet && typeof window.AudioWorkletNode !== 'undefined') {
    try {
      const url = URL.createObjectURL(new Blob([WORKLET_CODE], { type: 'application/javascript' }));
      try { await ctx.audioWorklet.addModule(url); } finally { URL.revokeObjectURL(url); }
      node = new AudioWorkletNode(ctx, 'speak-pcm-capture');
      node.port.onmessage = (e) => { chunks.push(e.data); };
    } catch (e) { node = null; }
  }
  if (!node) {
    if (!ctx.createScriptProcessor) throw new Error('没有可用的采集节点');
    node = ctx.createScriptProcessor(4096, 1, 1);
    node.onaudioprocess = (e) => { chunks.push(new Float32Array(e.inputBuffer.getChannelData(0))); };
  }
  source.connect(node);
  node.connect(sink);
  capture = { ctx, source, node, sink, chunks, sampleRate: ctx.sampleRate };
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

async function toggleRecord(i) {
  const btn = document.querySelector('#card-' + i + ' .rec-btn');
  if (recIdx === i && capture) { // 停止并判定
    const cap = capture;
    recIdx = -1;
    btn.classList.remove('recording');
    btn.textContent = '🎤 录音';
    teardownCapture();
    await processRecording(i, cap);
    return;
  }
  if (recIdx !== -1) return; // 正在录别的卡
  if (!engineReady) return;
  try {
    await ensureMic();
    await startCapture();
    recIdx = i;
    btn.classList.add('recording');
    btn.textContent = '⏹ 停止';
    showMsg(i, '录音中…读完点「停止」');
    const resEl = document.querySelector('#card-' + i + ' .result');
    resEl.innerHTML = '';
  } catch (e) {
    showMsg(i, '打不开麦克风：请允许麦克风权限，或换系统浏览器打开本页');
  }
}

async function processRecording(i, cap) {
  const samples = PCM.resampleTo16k(PCM.concat(cap.chunks), cap.sampleRate);
  let peak = 0;
  for (let k = 0; k < samples.length; k++) { const a = Math.abs(samples[k]); if (a > peak) peak = a; }
  const resEl = document.querySelector('#card-' + i + ' .result');
  if (samples.length < 4000 || peak < 0.001) {
    showMsg(i, '');
    resEl.innerHTML = '<span class="fail">没录上声音</span>——请确认麦克风没被挡住、离嘴近一点，再读一次。（没录上不会判错）';
    return;
  }
  // 回放留底（只存本机）
  try {
    if (myUrls[i]) URL.revokeObjectURL(myUrls[i]);
    myUrls[i] = URL.createObjectURL(new Blob([PCM.encodeWav16(samples)], { type: 'audio/wav' }));
    document.querySelector('#card-' + i + ' .my-btn').style.display = '';
  } catch (e) { /* 忽略 */ }
  showMsg(i, '识别中…');
  await new Promise((r) => setTimeout(r, 30)); // 让提示先渲染
  let heard = '';
  try {
    heard = recognize(samples);
  } catch (e) {
    showMsg(i, '');
    resEl.innerHTML = '<span class="fail">识别出错了</span>：' +
      String((e && e.name ? e.name + ' ' : '') + (e && e.message ? e.message : e)).slice(0, 160);
    return;
  }
  showMsg(i, '');
  const r = J.judgeSentence(heard, SENTENCES[i].en, { lenient: true });
  const enEl = document.querySelector('#card-' + i + ' .en');
  enEl.innerHTML = r.words.map((w) =>
    '<span class="w ' + (w.ok ? 'ok' : 'bad') + '">' + w.word + '</span>').join(' ') + '.';
  const pass = r.verdict === 'pass';
  resEl.innerHTML =
    (pass ? '<span class="pass">✓ 过了</span>' : '<span class="fail">✗ 没过</span>') +
    '<br><span class="heard">听到的是：' + (heard ? '"' + heard + '"' : '（什么都没听到）') + '</span>';
}

// ===== 自检（?selftest=1）：拿内置样本走完整识别链，结果写进状态区，供无麦克风环境验证 =====
async function runSelfTest() {
  const lines = [];
  for (const name of ['selftest-s01.wav', 'selftest-s05.wav']) {
    try {
      const buf = await (await fetch(name)).arrayBuffer();
      const v = new DataView(buf);
      const n = (buf.byteLength - 44) / 2;
      const samples = new Float32Array(n);
      for (let i = 0; i < n; i++) samples[i] = v.getInt16(44 + i * 2, true) / 32768;
      const text = recognize(samples);
      lines.push(name + ' => "' + text + '"');
    } catch (e) {
      lines.push(name + ' => ERROR ' + (e && e.name ? e.name + ' ' : '') + (e && e.message ? e.message : e));
    }
  }
  setStatus('自检结果：' + lines.join(' ｜ '));
}

function recognize(samples) {
  const stream = recognizer.createStream();
  const step = 1600;
  for (let i = 0; i < samples.length; i += step) {
    stream.acceptWaveform(16000, samples.subarray(i, Math.min(samples.length, i + step)));
  }
  stream.acceptWaveform(16000, new Float32Array(8000));
  stream.inputFinished();
  while (recognizer.isReady(stream)) recognizer.decode(stream);
  const text = recognizer.getResult(stream).text || '';
  try { stream.free(); } catch (e) { /* 忽略 */ }
  return text.toLowerCase();
}
