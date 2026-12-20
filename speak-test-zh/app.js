'use strict';

// ===== 中译英口语判定原型 =====
// 形态：只给中文，用户说英文。判定 = V2 复合闸（整句距离 + 相对间隔 + 逐词覆盖）。
// 录音链与 speak-test-d 同一条已真机验证的链：Web Audio 直采 PCM、采集链常驻、
// 等第一帧、滴声后才计入（修 2026-12-20 录音按钮无反应：旧版调用了未实现的录音接口）。

const SENTENCES = [
  { cn: '我有一个新书包。', en: 'I have a new schoolbag.', seg: [0.30, 1.98] },
  { cn: '它是蓝色的，很大。', en: 'It is blue and big.', seg: [2.88, 4.64] },
  { cn: '我把书放进去。', en: 'I put my books in it.', seg: [5.54, 7.06] },
  { cn: '我也把铅笔放进去。', en: 'I put my pencils in it too.', seg: [7.96, 9.88] },
  { cn: '我每天背着它去上学。', en: 'I take it to school every day.', seg: [10.78, 12.62] },
];

const DJ = globalThis.DtwJudge;
const PCM = globalThis.SpeakPCM;
const WP = globalThis.WORD_PARAMS;
const statusEl = document.getElementById('status');
const cardsEl = document.getElementById('cards');
const player = document.getElementById('player');
function setStatus(s) { statusEl.textContent = s; }
window.addEventListener('error', (e) => { setStatus('页面出错：' + (e.message || e.type)); });

// ===== 参照特征（解码带读 → 重采样 16k → 逐句切分算 MFCC） =====
const refs = SENTENCES.map(() => null);
let engineReady = false;
async function loadRefs() {
  try {
    const url = '../p001/audio/full.mp3';
    const buf = await (await fetch(url)).arrayBuffer();
    const AC = window.AudioContext || window.webkitAudioContext;
    const actx = new AC();
    const audio = await actx.decodeAudioData(buf);
    const ch = audio.getChannelData(0);
    const pcm16 = PCM.resampleTo16k(ch, audio.sampleRate);
    SENTENCES.forEach((s, i) => {
      const a = Math.floor(s.seg[0] * 16000), b = Math.floor(s.seg[1] * 16000);
      refs[i] = DJ.analyze(pcm16.slice(a, b));
    });
    try { actx.close(); } catch (e) { /* 忽略 */ }
    engineReady = true;
    setStatus('判定已就绪。看着中文点「录音」，听到「滴」一声后说出英文。');
    document.querySelectorAll('.rec').forEach(b => { b.disabled = false; });
  } catch (e) {
    setStatus('参照音频加载失败：' + (e && e.message ? e.message : e));
  }
}

// ===== 卡片 =====
const cardState = SENTENCES.map(() => ({ lastSamples: null }));
const cardEls = [];
SENTENCES.forEach((s, i) => {
  const div = document.createElement('div');
  div.className = 'card';
  div.innerHTML =
    '<div class="cn">' + (i + 1) + '. ' + s.cn + '</div>' +
    '<div class="hint">看着中文，说出英文——听到「滴」一声再开始（提前读会丢前半句）</div>' +
    '<div class="btns">' +
      '<button class="rec" disabled>🎙 录音</button>' +
      '<button class="ref">🔊 听带读</button>' +
      '<button class="mine" style="display:none">▶ 听我的</button>' +
      '<button class="peek">👀 看答案</button>' +
      '<span class="vol"><i></i><i></i><i></i><i></i><i></i></span>' +
    '</div>' +
    '<div class="en hidden"></div>' +
    '<div class="result"></div>';
  cardsEl.appendChild(div);
  const els = {
    rec: div.querySelector('.rec'), ref: div.querySelector('.ref'),
    mine: div.querySelector('.mine'), peek: div.querySelector('.peek'),
    en: div.querySelector('.en'), result: div.querySelector('.result'),
    vol: div.querySelector('.vol'),
  };
  cardEls.push(els);
  els.en.textContent = s.en;
  els.peek.addEventListener('click', () => {
    const hidden = els.en.classList.toggle('hidden');
    els.peek.textContent = hidden ? '👀 看答案' : '🙈 藏起来';
  });
  els.ref.addEventListener('click', () => {
    player.src = '../p001/audio/full.mp3#t=' + s.seg[0] + ',' + s.seg[1];
    player.play().catch(() => {});
  });
  els.mine.addEventListener('click', () => {
    const smp = cardState[i].lastSamples;
    if (!smp) return;
    player.src = URL.createObjectURL(new Blob([PCM.encodeWav16(smp)], { type: 'audio/wav' }));
    player.play().catch(() => {});
  });
  els.rec.addEventListener('click', () => toggleRecord(i));
});

// ===== 录音：Web Audio 直采 PCM（与 speak-test-d 同链，已真机验证） =====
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
    if (now - lastLevelAt > 120) {
      lastLevelAt = now;
      let peak = 0;
      for (let k = 0; k < data.length; k++) { const a = Math.abs(data[k]); if (a > peak) peak = a; }
      const h = Math.min(16, Math.max(3, Math.round(peak * 260)));
      cardEls[recIdx].vol.querySelectorAll('i').forEach((b, bi) => { b.style.height = Math.max(3, h - Math.abs(2 - bi) * 2) + 'px'; });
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
    throw new Error('当前打开方式拿不到麦克风（微信里打开常被拦），请用手机系统浏览器打开本页');
  }
  // 关掉浏览器自带的通话降噪/自动增益：那套处理为通话优化，会扭曲声学特征（判定吃原始声）
  micStream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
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
  capture = { ctx, sampleRate: ctx.sampleRate };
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
  const els = cardEls[i];
  const btn = els.rec;
  if (recIdx === i && collecting) {
    collecting = false;
    const chunks = activeChunks || [];
    const sampleRate = capture ? capture.sampleRate : 16000;
    activeChunks = null;
    recIdx = -1;
    btn.classList.remove('recording');
    btn.textContent = '🎙 录音';
    els.vol.style.display = 'none';
    const samples = PCM.resampleTo16k(PCM.concat(chunks), sampleRate);
    cardState[i].lastSamples = samples;
    let peak = 0;
    for (let k = 0; k < samples.length; k++) { const a = Math.abs(samples[k]); if (a > peak) peak = a; }
    if (samples.length >= 4000 && peak >= 0.001) els.mine.style.display = '';
    judge(i, samples, els.result, els.en);
    // 存录音入口：把这段原录下载下来发给 Muse 做校准（页面本身不上传、不留存）
    if (cardState[i].dlUrl) URL.revokeObjectURL(cardState[i].dlUrl);
    cardState[i].dlUrl = URL.createObjectURL(new Blob([PCM.encodeWav16(samples)], { type: 'audio/wav' }));
    const dl = document.createElement('div');
    dl.innerHTML = '<a href="' + cardState[i].dlUrl + '" download="kid-s' + (i + 1) + '.wav" style="font-size:13px;color:#2563eb">⬇ 存下这段录音（发给 Muse 校准用）</a>';
    els.result.appendChild(dl);
    return;
  }
  if (recIdx !== -1) return;
  if (!engineReady) { setStatus('参照还没加载好，稍等再试。'); return; }
  try {
    btn.disabled = true;
    btn.textContent = '⏳ 准备中…';
    els.result.innerHTML = '<span class="meta">正在打开麦克风…先别读，听到「滴」一声再开始。</span>';
    await ensureMic();
    await ensureCapture();
    const gotFrame = await waitFirstFrame(2500);
    if (!gotFrame) {
      btn.disabled = false;
      btn.textContent = '🎙 录音';
      els.result.innerHTML = '<span class="fail">麦克风没有声音进来</span><br><span class="meta">请确认麦克风没被其他应用占用，再点一次录音。</span>';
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
    btn.textContent = '⏹ 读完点这里';
    els.vol.style.display = 'flex';
  } catch (e) {
    btn.disabled = false;
    btn.textContent = '🎙 录音';
    els.result.innerHTML = '<span class="fail">录音没启动</span><br><span class="meta">' + (e && e.message ? e.message : e) + '。若是权限被拒，请在浏览器设置里允许麦克风后重试。</span>';
  }
}

function judge(i, samples, resultEl, enEl) {
  const thr = DJ.PASS_THRESHOLDS[i];
  const bounds = WP.bounds[i];
  const wthr = WP.thresholds[String(i)];
  const r = DJ.judgeV2(samples, refs, i, bounds, wthr);
  const durTxt = '录音时长：' + (samples.length / 16000).toFixed(1) + ' 秒';
  if (r.verdict === 'silent') { resultEl.innerHTML = '<span class="fail">没录上声音</span><br><span class="meta">麦克风可能没打开，允许录音后再试。</span>'; return; }
  if (r.verdict === 'quality') {
    const why = { too_noisy: '周围太吵了', too_quiet: '声音太小、听不清', mostly_silence: '没录到什么声音', clipped: '声音爆了（离麦克风太近）' };
    const reasons = r.issues.map(x => why[x] || x).join('、');
    resultEl.innerHTML = '<span class="fail">这段录音先不判定：' + reasons + '</span><br><span class="meta">换个安静点的地方、离手机近一点，再读一遍——不是你读得不好，是这段录音没法判。</span>';
    return;
  }
  if (r.verdict === 'short') { resultEl.innerHTML = '<span class="fail">读得太短，好像没读完</span><br><span class="meta">' + durTxt + '，再完整读一遍。</span>'; return; }
  const ok = r.verdict === 'pass';
  const ws = r.words;
  enEl.classList.remove('hidden');
  if (ws) {
    enEl.innerHTML = ws.map(w => '<span class="w' + (w.weak ? ' weak' : '') + '">' + w.word + '</span>').join(' ');
  }
  const weakWords = ws ? ws.filter(w => w.weak).map(w => w.word) : [];
  let leadWeak = 0;
  if (ws) { for (const w of ws) { if (w.weak) leadWeak++; else break; } }
  let html = (ok ? '<span class="pass">✓ 整句过了</span>' : '<span class="fail">✗ 整句还差一点</span>') +
    (r.score != null ? ' <span class="meta">总分 ' + r.score + '｜完整度 ' + r.completeness + '</span>' : '') +
    '<br><span class="meta">' + durTxt + '｜相似距离：' + r.distance.toFixed(1) + '（本句 ≤' + thr + '）｜间隔：' + (r.margin >= 0 ? '+' : '') + r.margin.toFixed(1) + '｜弱词：' + r.weak + ' 个</span>';
  if (leadWeak >= 2) {
    html += '<br><span class="weakline">开头的 ' + leadWeak + ' 个词好像没读到——是不是漏了前半句？</span>';
  } else if (weakWords.length) {
    html += '<br><span class="weakline">这几个词再清楚一点：' + weakWords.join('、') + '（点「听带读」对比一下）</span>';
  } else if (ok) {
    html += '<br><span class="meta">每个词都对上了。</span>';
  }
  resultEl.innerHTML = html;
}

loadRefs();
