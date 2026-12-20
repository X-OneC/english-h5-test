'use strict';

// ===== 中译英口语判定原型 =====
// 形态：只给中文，用户说英文。判定两层：
//  1) 整句层：录音与标准句带读的声学 DTW 距离（逐句阈值）+ 时长门；
//  2) 逐词层：对齐路径上的逐词局部距离（词边界来自逐词停顿带读切分，阈值由 3 个其他声线校准），
//     标出弱词；开头连续弱词 = 疑似漏读（完整度估计）。
// 内容转写核对需 ASR 引擎，未接入（页面底部有说明）。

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

// ===== 参照特征 =====
const refs = SENTENCES.map(() => null);
let engineReady = false;
async function loadRefs() {
  try {
    const url = '../p001/audio/full.mp3';
    const buf = await (await fetch(url)).arrayBuffer();
    const AC = window.AudioContext || window.webkitAudioContext;
    const actx = new AC();
    const audio = await actx.decodeAudioData(buf);
    const sr = audio.sampleRate;
    const ch = audio.getChannelData(0);
    SENTENCES.forEach((s, i) => {
      const a = Math.floor(s.seg[0] * sr), b = Math.floor(s.seg[1] * sr);
      refs[i] = DJ.analyze(ch.slice(a, b));
    });
    engineReady = true;
    setStatus('判定已就绪。看着中文点「录音」，听到「滴」一声后说出英文。');
    document.querySelectorAll('.rec').forEach(b => { b.disabled = false; });
  } catch (e) {
    setStatus('参照音频加载失败：' + (e && e.message ? e.message : e));
  }
}

// ===== 卡片 =====
const cardState = SENTENCES.map(() => ({ lastSamples: null }));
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
  const recBtn = div.querySelector('.rec');
  const refBtn = div.querySelector('.ref');
  const mineBtn = div.querySelector('.mine');
  const peekBtn = div.querySelector('.peek');
  const enEl = div.querySelector('.en');
  const resultEl = div.querySelector('.result');
  const volEl = div.querySelector('.vol');
  enEl.textContent = s.en;
  peekBtn.addEventListener('click', () => {
    const hidden = enEl.classList.toggle('hidden');
    peekBtn.textContent = hidden ? '👀 看答案' : '🙈 藏起来';
  });
  refBtn.addEventListener('click', () => {
    player.src = '../p001/audio/full.mp3#t=' + s.seg[0] + ',' + s.seg[1];
    player.play().catch(() => {});
  });
  mineBtn.addEventListener('click', () => {
    const smp = cardState[i].lastSamples;
    if (!smp) return;
    const n = smp.length;
    const buf = new Int16Array(n);
    for (let k = 0; k < n; k++) buf[k] = Math.max(-32768, Math.min(32767, Math.round(smp[k] * 32767)));
    const wav = new ArrayBuffer(44 + n * 2);
    const dv = new DataView(wav);
    const wstr = (o, t) => { for (let k = 0; k < t.length; k++) dv.setUint8(o + k, t.charCodeAt(k)); };
    wstr(0, 'RIFF'); dv.setUint32(4, 36 + n * 2, true); wstr(8, 'WAVEfmt ');
    dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
    dv.setUint32(24, 16000, true); dv.setUint32(28, 32000, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
    wstr(36, 'data'); dv.setUint32(40, n * 2, true);
    for (let k = 0; k < n; k++) dv.setInt16(44 + k * 2, buf[k], true);
    player.src = URL.createObjectURL(new Blob([wav], { type: 'audio/wav' }));
    player.play().catch(() => {});
  });
  recBtn.addEventListener('click', async () => {
    if (PCM.isRecording()) { PCM.stop(); return; }
    if (!engineReady) { setStatus('参照还没加载好，稍等再试。'); return; }
    const bars = volEl.querySelectorAll('i');
    try {
      await PCM.start((level) => {
        const h = Math.min(16, Math.max(3, Math.round(level * 260)));
        bars.forEach((b, bi) => { b.style.height = Math.max(3, h - Math.abs(2 - bi) * 2) + 'px'; });
      });
    } catch (e) {
      resultEl.innerHTML = '<span class="fail">录音没启动：</span> ' + (e && e.message ? e.message : e);
      return;
    }
    recBtn.textContent = '⏳ 准备中…'; recBtn.classList.add('recording'); recBtn.disabled = true;
    volEl.style.display = 'none';
    const res = await PCM.waitReady(3500).catch(() => null);
    if (!res || !res.ready) {
      PCM.stop();
      recBtn.textContent = '🎙 录音'; recBtn.classList.remove('recording'); recBtn.disabled = false;
      resultEl.innerHTML = '<span class="fail">没听到声音</span><br><span class="meta">麦克风可能没打开，或者离得太远。靠近一点再试一次。</span>';
      return;
    }
    if (navigator.vibrate) navigator.vibrate(60);
    try {
      const ac = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: 16000 });
      const o = ac.createOscillator(), g = ac.createGain();
      o.frequency.value = 880; g.gain.value = 0.08;
      o.connect(g); g.connect(ac.destination); o.start(); o.stop(ac.currentTime + 0.12);
      setTimeout(() => ac.close(), 300);
    } catch (e) { /* 无声环境以震动为准 */ }
    recBtn.textContent = '⏹ 读完点这里'; recBtn.disabled = false;
    volEl.style.display = 'flex';
    PCM.beginCapture();
    const samples = await new Promise((resolve) => { PCM.onStop = resolve; });
    recBtn.textContent = '🎙 录音'; recBtn.classList.remove('recording');
    volEl.style.display = 'none';
    cardState[i].lastSamples = samples;
    mineBtn.style.display = '';
    judge(i, samples, resultEl, enEl);
  });
});

function judge(i, samples, resultEl, enEl) {
  const ref = refs[i];
  const thr = DJ.PASS_THRESHOLDS[i];
  const r = DJ.judge(samples, ref, thr);
  const durTxt = '录音时长：' + (samples.length / 16000).toFixed(1) + ' 秒';
  if (r.verdict === 'silent') { resultEl.innerHTML = '<span class="fail">没录上声音</span><br><span class="meta">麦克风可能没打开，允许录音后再试。</span>'; return; }
  if (r.verdict === 'short') { resultEl.innerHTML = '<span class="fail">读得太短，好像没读完</span><br><span class="meta">' + durTxt + '，再完整读一遍。</span>'; return; }
  const ok = r.verdict === 'pass';
  // 逐词
  const test = DJ.analyze(samples);
  const bounds = WP.bounds[i];
  const wthr = WP.thresholds[String(i)];
  const ws = DJ.wordScores(ref.feats, test.feats, bounds, wthr);
  enEl.classList.remove('hidden');
  if (ws) {
    enEl.innerHTML = ws.map(w => '<span class="w' + (w.weak ? ' weak' : '') + '">' + w.word + '</span>').join(' ');
  }
  const weakWords = ws ? ws.filter(w => w.weak).map(w => w.word) : [];
  // 完整度：开头连续弱词数
  let leadWeak = 0;
  if (ws) { for (const w of ws) { if (w.weak) leadWeak++; else break; } }
  let html = (ok ? '<span class="pass">✓ 整句过了</span>' : '<span class="fail">✗ 整句还差一点</span>') +
    '<br><span class="meta">' + durTxt + '｜相似距离：' + r.distance.toFixed(1) + '（本句 ≤' + thr + ' 算过）</span>';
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
