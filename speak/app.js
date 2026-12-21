'use strict';

/* ===== 口语训练页（独立产品：中译英 · V2.4 本地判定） =====
   完整版 = 带「说一说」入口的跟读版 + 本口语版的组合（非合并页，2026-12-21 15:33 l 定案）。
   形态：只给中文 → 孩子说英文 → 本地判定 → 结果卡（英文此时才亮出）。
   录音链与 speak-test-zh 同一条已真机验证的链：Web Audio 直采 PCM、采集链常驻、
   等第一帧、滴声后才计入。判定全在本地跑，不依赖服务器。 */

(function () {
  const DJ = window.DtwJudge, PCM = window.SpeakPCM, WP = window.WORD_PARAMS;

  // 课文数据与跟读版同源：由 build-lesson-data.mjs 从 ../<课号>/index.html 的 LESSON
  // 生成 lesson-<课号>.js（window.SPK_LESSON_DATA），本文件不手写课文（2026-12-21 l 定）。
  const SPK_LESSONS = window.SPK_LESSON_DATA || {};
  const WORD_AUDIO = { schoolbag: 1, blue: 1, big: 1, put: 1, book: 1, pencil: 1, take: 1, new: 1 };

  const qs = new URLSearchParams(location.search);
  const lessonId = SPK_LESSONS[qs.get('lesson')] ? qs.get('lesson') : 'p001';
  const L = SPK_LESSONS[lessonId];
  const SEG = L.sentences.map(s => s.seg);

  const statusEl = document.getElementById('spkStatus');
  const cardsEl = document.getElementById('spkCards');
  const dotsEl = document.getElementById('spkDots');
  const summaryEl = document.getElementById('spkSummary');
  const player = document.getElementById('spkPlayer');
  let interacted = false; // 减法：操作说明只在第一次录音前显示，之后让位（错误提示照常）
  function setStatus(s) { if (statusEl) { statusEl.textContent = s; statusEl.style.display = s ? '' : 'none'; } }
  window.addEventListener('error', (e) => { setStatus('页面出错：' + (e.message || e.type)); });
  const nameEl = document.getElementById('spkKicker');
  if (nameEl) nameEl.textContent = '口语训练 · 第 1 课 · ' + L.title;
  // 顶部插图横幅与跟读页同一张：路径走课文数据（id + illustration 字段），不写死文件名
  const illusWrap = document.getElementById('spkIllusWrap');
  const illusImg = document.getElementById('spkIllus');
  if (illusWrap && illusImg && L.illustration) {
    illusImg.src = '../' + L.id + '/' + L.illustration + '?v=' + (window.SPK_V || "1");
    illusImg.alt = L.title || '';
    illusWrap.hidden = false;
  }

  /* ===== 参照特征（校准同源的老师全句 16k wav，逐句切分算特征） =====
     参照必须用 judge-ref.wav：用 mp3 解码建参照会让 books 这类临界词的逐词距离
     漂过阈值、把流利度问题误标成发音弱（2026-12-21 冒烟实测）。 */
  const refs = L.sentences.map(() => null);
  let refsReady = false, refsFailed = false, refsLoading = false;
  function loadRefs() {
    if (refsReady) return Promise.resolve(true);
    if (refsLoading) return Promise.resolve(false);
    refsLoading = true; refsFailed = false;
    return (async () => {
      try {
        const buf = await (await fetch('judge-ref.wav')).arrayBuffer();
        const AC = window.AudioContext || window.webkitAudioContext;
        const actx = new AC();
        const audio = await actx.decodeAudioData(buf);
        const pcm16 = PCM.resampleTo16k(audio.getChannelData(0), audio.sampleRate);
        SEG.forEach(([a, b], i) => {
          refs[i] = DJ.analyze(pcm16.slice(Math.floor(a * 16000), Math.floor(b * 16000)));
        });
        try { actx.close(); } catch (e) { /* 忽略 */ }
        refsReady = true;
        setStatus('看着中文点「我来读」，听到「滴」一声后说出英文。');
        return true;
      } catch (e) {
        refsFailed = true;
        setStatus(''); // 同一信息只出现一次：加载失败由每张卡的错误框带「重新加载」承担，顶行不重复
        return false;
      } finally {
        refsLoading = false;
      }
    })();
  }

  /* ===== Pronunciada 主判（2026-12-21 l 拍板）：页面打开即初始化——
     缓存有模型则直接就绪，没有则立刻下载（进度走 PronLoader 悬浮条，不等录音才下）；
     加载失败/环境不支持才退自研 V2.4.1 兜底（judge-v24.js，内容门保留在兜底内）。 ===== */
  let pronJudge = null, pronState = 'idle', pronWaiters = [];
  function initPron() {
    const PL = window.PronLoader;
    const targets = window.PRON_TARGETS_P001;
    if (!PL || !targets || lessonId !== 'p001') { pronState = 'failed'; return; }
    pronState = 'loading';
    PL.cached().then(has => { if (!has && pronState === 'loading') PL.pillShow('正在下载评分模型… 0%'); });
    import('./pron-judge.mjs?v=2026122120').then(m => m.createPronJudge({
      targets,
      modelUrl: PL.MODEL_URL, bundleUrl: PL.BUNDLE_URL,
      onProgress: (p) => {
        if (p.total) PL.pillShow('正在下载评分模型（' + String(p.url).split('/').pop() + '）… ' + Math.round(100 * p.loaded / p.total) + '%');
      },
    })).then(j => {
      pronJudge = j; pronState = 'ready'; PL.pillHide();
      const w = pronWaiters; pronWaiters = [];
      w.forEach(([i, s]) => judge(i, s));
    }).catch(() => {
      pronState = 'failed';
      PL.pillError(() => { pronState = 'idle'; initPron(); });
      const w = pronWaiters; pronWaiters = [];
      w.forEach(([i, s]) => judge(i, s));
    });
  }
  initPron();

  /* ===== 滑动轨道（Swiper 11，vendored；参数全用其成熟默认值，见 vendor/LICENSE） =====
     跟手 followFinger+touchRatio 1（1:1）、threshold 5px、touchAngle 45°（纵向让给页面滚动）、
     resistanceRatio 0.85（边缘回弹）、longSwipesRatio 0.5、speed 300——均为 Swiper 文档默认值。 */
  let swiper = null, curIdx = 0;
  function goTo(i) {
    if (recIdx !== -1) return; // 录音中不许切句（recIdx 在下方录音链定义，运行时已赋值）
    if (swiper) swiper.slideTo(Math.max(0, Math.min(i, els.length)));
  }
  function syncNav() {
    if (!swiper) return;
    curIdx = swiper.activeIndex;
    if (dotsEl) dotsEl.querySelectorAll('.spk-dot').forEach((d, k) => {
      d.classList.toggle('on', k === Math.min(curIdx, els.length - 1));
    });
  }
  function buildDots() {
    if (!dotsEl) return;
    dotsEl.innerHTML = '';
    L.sentences.forEach((s, i) => {
      const b = document.createElement('button');
      b.className = 'spk-dot' + (i === 0 ? ' on' : '');
      b.setAttribute('aria-label', '第 ' + (i + 1) + ' 句');
      b.addEventListener('click', () => goTo(i));
      dotsEl.appendChild(b);
    });
  }
  function refreshHeight() {
    if (swiper && swiper.updateAutoHeight) swiper.updateAutoHeight(150);
  }
  function initSwiper() {
    if (swiper) { swiper.update(); swiper.slideTo(0, 0); syncNav(); return; }
    swiper = new window.Swiper(document.querySelector('.spk-swiper'), {
      slidesPerView: 1,
      spaceBetween: 16,
      speed: 300,
      threshold: 5,
      touchAngle: 45,
      resistanceRatio: 0.85,
      longSwipesRatio: 0.5,
      longSwipesMs: 300,
      autoHeight: true,
      observer: true,
      observeParents: true,
      on: { slideChange: syncNav },
    });
  }
  function summaryPlaceholder() {
    summaryEl.innerHTML =
      '<div class="spk-sumtitle">🏁 本课小结</div>' +
      '<div class="spk-sumline">把 5 句都读完，这里会出现你的星星和要再练的词。</div>';
  }

  /* ===== 逐句卡片与状态 ===== */
  let st, els;
  function starsOf(score) { return score >= 85 ? 3 : score >= 72 ? 2 : score >= 1 ? 1 : 0; }
  function wordKey(w) { return String(w).toLowerCase().replace(/[^a-z]/g, ''); }
  function fluText(ev) {
    if (ev.type === 'hesitation_inside_word') return '<b>' + ev.word + '</b> 卡了一下（停了 ' + ev.duration_s + ' 秒）';
    return '<b>' + ev.after_word + '</b> 到 <b>' + ev.before_word + '</b> 停了 ' + ev.duration_s + ' 秒';
  }

  function renderCards() {
    if (summaryEl.parentNode) summaryEl.parentNode.removeChild(summaryEl); // 汇总盒先摘下，清轨道时别误删
    cardsEl.innerHTML = '';
    els = L.sentences.map((s, i) => {
      const div = document.createElement('div');
      div.className = 'swiper-slide spk-card'; div.id = 'spkcard' + i;
      div.innerHTML =
        '<div class="spk-task">把这句说成英文 👇</div>' +
        '<div class="spk-cn">' + s.cn + '</div>' +
        '<div class="spk-bar">' +
          '<button class="spk-mic">🎤 我来读</button>' +
          '<button class="spk-mini spk-listen">▶ 听带读</button>' +
          '<button class="spk-mini spk-answer">看答案</button>' +
          '<button class="spk-mini spk-mine" style="display:none">▶ 听我的</button>' +
          '<button class="spk-cancel" style="display:none">不读了</button>' +
        '</div>' +
        '<div class="spk-wavewrap" style="display:none"><span class="spk-wave">' + '<i></i>'.repeat(10) + '</span></div>' +
        '<div class="spk-rechint" style="display:none">孩子正在说英文</div>' +
        '<div class="spk-en" style="display:none"></div>' +
        '<div class="spk-fb" style="display:none"></div>' +
        '<div class="spk-cardnav">' +
          '<button class="spk-navbtn spk-prev' + (i === 0 ? ' off' : '') + '">← 上一句</button>' +
          '<button class="spk-navbtn spk-next next">' + (i === L.sentences.length - 1 ? '看小结 →' : '下一句 →') + '</button>' +
        '</div>';
      cardsEl.appendChild(div);
      const e = {
        card: div,
        mic: div.querySelector('.spk-mic'), listen: div.querySelector('.spk-listen'),
        mine: div.querySelector('.spk-mine'), wave: div.querySelector('.spk-wavewrap'),
        answer: div.querySelector('.spk-answer'),
        cancel: div.querySelector('.spk-cancel'), rechint: div.querySelector('.spk-rechint'),
        en: div.querySelector('.spk-en'), fb: div.querySelector('.spk-fb'),
      };
      e.mic.addEventListener('click', () => toggleRec(i));
      e.cancel.addEventListener('click', () => cancelRec());
      e.listen.addEventListener('click', () => playRef(i));
      e.mine.addEventListener('click', () => playMine(i));
      e.answer.addEventListener('click', () => peekAnswer(i));
      div.querySelector('.spk-prev').addEventListener('click', () => goTo(i - 1));
      div.querySelector('.spk-next').addEventListener('click', () => goTo(i + 1));
      return e;
    });
    // 第 6 张：课末汇总卡（未完成时是占位说明，完成后由 maybeSummary 填真内容）
    const sumSlide = document.createElement('div');
    sumSlide.className = 'swiper-slide spk-sumslide';
    summaryEl.hidden = false;
    sumSlide.appendChild(summaryEl);
    const backNav = document.createElement('div');
    backNav.className = 'spk-cardnav';
    backNav.innerHTML = '<button class="spk-navbtn">← 回到句子</button>';
    backNav.querySelector('button').addEventListener('click', () => goTo(els.length - 1));
    sumSlide.appendChild(backNav);
    cardsEl.appendChild(sumSlide);
    summaryPlaceholder();
    buildDots();
    initSwiper();
  }
  function initState() {
    st = L.sentences.map(() => ({ done: false, unjudged: false, best: null, lastSamples: null, lastResult: null }));
    curIdx = 0;
    renderCards();
    summaryPlaceholder();
  }
  // 状态改由底部圆点承担（2026-12-21 l 定，卡内不再有状态 chip）：
  // cls 映射圆点状态色——pass=绿（已过）、retry=橙（再练）、sys=蓝灰（未判定），无 cls=灰（未读）
  function setChip(i, txt, cls) {
    const d = dotsEl && dotsEl.children[i];
    if (!d) return;
    d.classList.remove('st-pass', 'st-retry', 'st-sys');
    if (cls === 'pass') d.classList.add('st-pass');
    else if (cls === 'retry') d.classList.add('st-retry');
    else if (cls === 'sys') d.classList.add('st-sys');
  }
  function showFb(i, cls, html) {
    const fb = els[i].fb;
    fb.className = 'spk-fb ' + cls;
    fb.innerHTML = html;
    fb.style.display = '';
    refreshHeight();
  }
  function hideFb(i) { els[i].fb.style.display = 'none'; refreshHeight(); }
  function btnsHtml(buttons) {
    return '<div class="spk-fbtns">' + buttons.map(b =>
      '<button data-act="' + b.act + '"' + (b.cls ? ' class="' + b.cls + '"' : '') + '>' + b.txt + '</button>').join('') + '</div>';
  }
  function wireBtns(i, handlers) {
    els[i].fb.querySelectorAll('button[data-act]').forEach(btn => {
      btn.addEventListener('click', () => { const h = handlers[btn.dataset.act]; if (h) h(); });
    });
  }
  function scrollToCard(i) { goTo(i); } // 滑动版：切句统一走 Swiper（i=句数 时滑到汇总卡）

  /* ===== 看答案（默认藏英文，点了才展开；判定后由 renderEn 接管染色呈现） ===== */
  function peekAnswer(i) {
    const e = els[i];
    e.en.textContent = L.sentences[i].en;
    e.en.style.display = '';
    e.answer.style.display = 'none';
    refreshHeight();
  }

  /* ===== 示范播放 ===== */
  function playRef(i) {
    const s = L.sentences[i];
    player.src = L.refFull + '#t=' + s.seg[0] + ',' + s.seg[1];
    player.play().catch(() => {});
  }
  function playMine(i) {
    const smp = st[i].lastSamples;
    if (!smp) return;
    player.src = URL.createObjectURL(new Blob([PCM.encodeWav16(smp)], { type: 'audio/wav' }));
    player.play().catch(() => {});
  }
  function playWordDemo(word, sentIdx) {
    let key = wordKey(word);
    if (key === 'books') key = 'book';
    if (key === 'pencils') key = 'pencil';
    if (WORD_AUDIO[key]) {
      player.src = '../p001/audio/w-' + key + '.mp3';
      player.play().catch(() => {});
    } else {
      playRef(sentIdx);
    }
  }

  /* ===== 结果渲染（规格第 3 节八态，落在逐句卡片上） ===== */
  function markDone(i, kind) {
    const s = st[i];
    s.done = true;
    if (kind === 'unjudged') { s.unjudged = true; if (!s.best) setChip(i, '未判定', 'sys'); }
    maybeSummary();
    scrollToCard(i + 1);
  }
  function weakChipsHtml(r) {
    const weak = r.words ? r.words.filter(w => w.weak) : [];
    if (!weak.length) return '';
    return '<br>这几个词再清楚一点：' + weak.map(w =>
      '<span class="spk-weakchip" data-word="' + w.word + '">▶ ' + w.word +
      '<span class="spk-tag">' + (w.covered ? '没读清楚' : '漏掉啦') + '</span></span>').join('');
  }
  function fluHtml(r) {
    return (r.fluencyEvents && r.fluencyEvents.length)
      ? '<br>流利度：' + r.fluencyEvents.map(fluText).join('；') + '，下次试着连起来读。' : '';
  }
  function renderEn(i, r) {
    const en = els[i].en;
    if (!r.words) { en.textContent = L.sentences[i].en; en.style.display = ''; return; }
    en.innerHTML = r.words.map(w => {
      let cls = 'spk-w ' + (w.weak ? 'weak' : (w.pct >= 60 ? 'good' : 'mid'));
      return '<span class="' + cls + '">' + w.word + '</span>';
    }).join(' ');
    (r.fluencyEvents || []).forEach(ev => {
      if (ev.type === 'hesitation_inside_word' && en.children[ev.word_index]) {
        en.children[ev.word_index].classList.add('stuck');
      }
    });
    en.style.display = '';
  }
  function renderResult(i, r) {
    renderEn(i, r);
    const weakHtml = weakChipsHtml(r), flu = fluHtml(r);
    if (r.verdict === 'pass') {
      setChip(i, '⭐'.repeat(starsOf(r.score)) + ' ' + r.score + ' 分', 'pass');
      showFb(i, 'ok',
        '<span class="spk-ftitle ok-t">' + (r.score >= 85 ? '太棒了！' : '读完啦 ⭐') + '</span>' +
        ' <span class="spk-fmeta">总分 ' + r.score + '｜准确 ' + r.accuracyScore + '｜完整度 ' + r.completeness + '</span>' +
        weakHtml + flu +
        btnsHtml([{ act: 'again', txt: '再读一次' }])); // 减法：下一句只留卡片导航一处，反馈框不重复给
    } else {
      setChip(i, '再练一次', 'retry');
      const mainLine = r.failReason === 'fluency' ? '内容都读对了，就是卡得有点久。' : '看看下面标出来的地方。';
      showFb(i, 'warn',
        '<span class="spk-ftitle warn-t">再试一次，就差一点</span>' +
        ' <span class="spk-fmeta">总分 ' + r.score + '｜准确 ' + r.accuracyScore + '｜完整度 ' + r.completeness + '</span>' +
        '<br>' + mainLine + weakHtml + flu +
        btnsHtml([{ act: 'again', txt: '🎤 再录一次', cls: 'primary' }])); // 减法：听整句=上面的听带读、下一句=卡片导航，反馈框只留再录一次
    }
    wireBtns(i, {
      again: () => toggleRec(i),
    });
    els[i].fb.querySelectorAll('.spk-weakchip').forEach(ch => {
      ch.addEventListener('click', () => playWordDemo(ch.dataset.word, i));
    });
  }
  function renderShort(i) {
    setChip(i, '再练一次', 'retry');
    showFb(i, 'warn',
      '<span class="spk-ftitle warn-t">再试一次，就差一点</span><br>好像没读完整句，再完整读一遍。' +
      btnsHtml([{ act: 'again', txt: '🎤 再录一次', cls: 'primary' }]));
    wireBtns(i, { again: () => toggleRec(i) });
  }
  function renderQuality(i, r) {
    const why = { too_noisy: '周围太吵了', too_quiet: '声音太小、听不清', mostly_silence: '没录到什么声音', clipped: '声音爆了（离麦太近）' };
    let line = '不是你读得不好，换个安静点的地方、离手机近一点再试试。';
    if (r.verdict === 'silent') { line = '没录到声音，看看麦克风有没有打开。'; }
    else { line = '这段录音' + (r.issues || []).map(x => why[x] || '').filter(Boolean).join('、') + '，先不判定。' + line; }
    setChip(i, '没听清', 'sys');
    showFb(i, 'sys',
      '<span class="spk-ftitle sys-t">👂 老师没听清</span><br>' + line +
      btnsHtml([{ act: 'again', txt: '🎤 再录一次', cls: 'sysb' }, { act: 'skip', txt: '先跳过 →', cls: 'ghostb' }])); // 减法：听我的录音卡上已有按钮，反馈框不重复
    wireBtns(i, { again: () => toggleRec(i), skip: () => markDone(i, 'unjudged') });
  }
  function renderError(i, kind) {
    setChip(i, '待判定', 'sys');
    if (kind === 'refs') {
      showFb(i, 'sys',
        '<span class="spk-ftitle sys-t">☁️ 老师的带读没加载好</span><br>不是你的问题，网络顺了再试。' +
        btnsHtml([{ act: 'reload', txt: '重新加载', cls: 'sysb' }, { act: 'skip', txt: '先跳过 →', cls: 'ghostb' }]));
      wireBtns(i, {
        reload: () => { loadRefs().then(ok => { if (ok) { hideFb(i); if (!st[i].best) setChip(i, '未读', ''); } else renderError(i, 'refs'); }); },
        skip: () => markDone(i, 'unjudged'),
      });
    } else {
      showFb(i, 'sys',
        '<span class="spk-ftitle sys-t">☁️ 刚才没判成</span><br>你的录音还在，不用重读。' +
        btnsHtml([{ act: 'rejudge', txt: '用刚才的录音再判一次', cls: 'sysb' }, { act: 'again', txt: '重新录' }, { act: 'skip', txt: '先跳过 →', cls: 'ghostb' }]));
      wireBtns(i, {
        rejudge: () => { if (st[i].lastSamples) judge(i, st[i].lastSamples); },
        again: () => toggleRec(i),
        skip: () => markDone(i, 'unjudged'),
      });
    }
  }

  /* ===== 判定（本地同步计算，先让等待态画出来再算） ===== */
  function judge(i, samples) {
    st[i].lastSamples = samples;
    if (pronState === 'loading') {
      // 模型还在下载（页面打开时已开始）：录音先存下，就绪后自动判定，不让孩子干等重录
      setChip(i, '老师正在准备…', 'sys');
      showFb(i, 'sys', '<span class="spk-ftitle sys-t">👂 评分模型马上就好，好了会自动判定这句，不用重录。</span>');
      pronWaiters.push([i, samples]);
      return;
    }
    if (pronState === 'ready' && pronJudge) {
      let peak = 0;
      for (let k = 0; k < samples.length; k++) { const a = Math.abs(samples[k]); if (a > peak) peak = a; }
      if (samples.length < 4000 || peak < 0.001) { renderQuality(i, { verdict: 'silent' }); return; }
      setChip(i, '老师正在听…', 'sys');
      showFb(i, 'sys', '<span class="spk-ftitle sys-t">👂 老师正在听…</span>');
      setTimeout(() => {
        let r;
        try {
          r = pronJudge.score(samples, i);
        } catch (e) {
          judgeFallback(i, samples);
          return;
        }
        // 内容守卫（承接 V2.4.1 红线）：Pronunciada 评的是发音可接受度、不核对内容，
        // 实测 TTS 读错句对目标句能给 60–80 分（91 例电池 30 例漏过）——用自研的
        // 整句证据把关：内容门触发，或间隔 <0（更像另一句）且环境可信时，
        // 按内容对不上塌缩呈现。孩子正常读间隔恒 >0（kid 五句 0.4–1.5），不误伤；
        // 自研只把关、不出分，分数口径仍是 Pronunciada 官方。
        if (refsReady) {
          try {
            const dj = DJ.judgeV24(samples, refs, i, WP.bounds[i], WP.thresholds[String(i)]);
            const snrOk = !dj.quality || dj.quality.snr == null || dj.quality.snr >= 20;
            if (dj.contentGate || (dj.margin != null && dj.margin < 0 && snrOk)) {
              r.contentGate = true;
              r.verdict = 'fail';
              r.failReason = 'content_mismatch';
              r.engine = 'pronunciada+dj-guard';
              const gs = Math.min(15, Math.max(3, Math.round(20 * (r.prob ?? 0))));
              r.score = Math.min(r.score, gs);
              r.accuracyScore = Math.min(r.accuracyScore, gs);
              r.completeness = 0;
              (r.words || []).forEach(w => { w.weak = true; w.covered = false; w.pct = Math.min(w.pct, 12); });
              r.weak = (r.words || []).length;
            }
          } catch (e) { /* 守卫算不出时以 Pronunciada 结果为准 */ }
        }
        st[i].lastResult = r;
        st[i].best = r;
        renderResult(i, r);
      }, 30);
      return;
    }
    judgeFallback(i, samples);
  }
  function judgeFallback(i, samples) {
    if (!refsReady) { renderError(i, 'refs'); return; }
    setChip(i, '老师正在听…', 'sys');
    showFb(i, 'sys', '<span class="spk-ftitle sys-t">👂 老师正在听…</span>');
    setTimeout(() => {
      let r;
      try {
        r = DJ.judgeV24(samples, refs, i, WP.bounds[i], WP.thresholds[String(i)]);
      } catch (e) {
        renderError(i, 'judge');
        return;
      }
      st[i].lastResult = r;
      if (r.verdict === 'silent' || r.verdict === 'quality') { renderQuality(i, r); return; }
      if (r.verdict === 'short') { renderShort(i); return; }
      // l 2026-12-21 定：重新读就重新识别判断，最新一次为准（覆盖旧成绩，汇总同步按最新一次）
      st[i].best = r;
      renderResult(i, r);
    }, 30);
  }

  /* ===== 录音链（与 speak-test-zh 同款已真机验证链） ===== */
  let micStream = null, capture = null, collecting = false, chunks = null;
  let recIdx = -1, waiters = [], lastLevelAt = 0, recTimer = null, recStartAt = 0;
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
  function onFrame(data) {
    if (waiters.length) { const w = waiters; waiters = []; w.forEach(r => r()); }
    if (collecting && chunks) chunks.push(data);
    if (collecting && recIdx >= 0) {
      const now = Date.now();
      if (now - lastLevelAt > 120) {
        lastLevelAt = now;
        let peak = 0;
        for (let k = 0; k < data.length; k++) { const a = Math.abs(data[k]); if (a > peak) peak = a; }
        const h = Math.min(17, Math.max(4, Math.round(peak * 46)));
        els[recIdx].wave.querySelectorAll('i').forEach((b, bi) => {
          b.style.height = Math.max(4, h - Math.abs(4.5 - bi) * 1.6) + 'px';
        });
      }
    }
  }
  function waitFirstFrame(timeoutMs) {
    return new Promise((resolve) => {
      let done = false;
      const t = setTimeout(() => { if (!done) { done = true; resolve(false); } }, timeoutMs);
      waiters.push(() => { if (!done) { done = true; clearTimeout(t); resolve(true); } });
    });
  }
  async function ensureMic() {
    if (micStream) return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('当前打开方式拿不到麦克风（微信里打开常被拦），请用手机系统浏览器打开本页');
    }
    // 关掉浏览器自带的通话降噪/自动增益：判定吃原始声，那套处理会扭曲声学特征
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
    const sink = ctx.createGain(); sink.gain.value = 0; sink.connect(ctx.destination);
    let node = null;
    if (ctx.audioWorklet && typeof window.AudioWorkletNode !== 'undefined') {
      try {
        const url = URL.createObjectURL(new Blob([WORKLET_CODE], { type: 'application/javascript' }));
        try { await ctx.audioWorklet.addModule(url); } finally { URL.revokeObjectURL(url); }
        node = new AudioWorkletNode(ctx, 'speak-pcm-capture');
        node.port.onmessage = (e) => onFrame(e.data);
      } catch (e) { node = null; }
    }
    if (!node) {
      if (!ctx.createScriptProcessor) throw new Error('没有可用的采集节点');
      node = ctx.createScriptProcessor(4096, 1, 1);
      node.onaudioprocess = (e) => onFrame(new Float32Array(e.inputBuffer.getChannelData(0)));
    }
    source.connect(node); node.connect(sink);
    capture = { ctx, sampleRate: ctx.sampleRate };
    return capture;
  }
  function beep() {
    try {
      if (!capture) return;
      const ctx = capture.ctx;
      const osc = ctx.createOscillator(); const g = ctx.createGain();
      osc.frequency.value = 880; g.gain.value = 0.12;
      osc.connect(g); g.connect(ctx.destination);
      osc.start();
      g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.12);
      osc.stop(ctx.currentTime + 0.13);
    } catch (e) { /* 提示音失败不阻塞录音 */ }
    try { if (navigator.vibrate) navigator.vibrate(40); } catch (e) { /* 忽略 */ }
  }
  function resetCardUI(i) {
    if (swiper) swiper.allowTouchMove = true; // 录音结束/取消后恢复滑动
    const e = els[i];
    e.card.classList.remove('active');
    e.mic.classList.remove('recording');
    e.mic.textContent = st[i].best ? '🎤 再读一次' : '🎤 我来读';
    e.wave.style.display = 'none';
    e.cancel.style.display = 'none';
    e.rechint.style.display = 'none';
    els.forEach(x => x.card.classList.remove('dim'));
  }
  function cancelRec() {
    if (recIdx < 0) return;
    const i = recIdx;
    collecting = false; chunks = null; recIdx = -1;
    if (recTimer) { clearInterval(recTimer); recTimer = null; }
    resetCardUI(i);
    if (st[i].best) renderResult(i, st[i].best);
    else if (st[i].lastResult && (st[i].lastResult.verdict === 'quality' || st[i].lastResult.verdict === 'silent')) renderQuality(i, st[i].lastResult);
  }
  async function toggleRec(i) {
    const e = els[i];
    if (recIdx === i && collecting) {
      // 结束录音 → 先存本地样本 → 判定
      collecting = false;
      const ch = chunks || [];
      const sampleRate = capture ? capture.sampleRate : 16000;
      chunks = null; recIdx = -1;
      if (recTimer) { clearInterval(recTimer); recTimer = null; }
      resetCardUI(i);
      const samples = PCM.resampleTo16k(PCM.concat(ch), sampleRate);
      st[i].lastSamples = samples;
      let peak = 0;
      for (let k = 0; k < samples.length; k++) { const a = Math.abs(samples[k]); if (a > peak) peak = a; }
      if (samples.length >= 4000 && peak >= 0.001) e.mine.style.display = '';
      judge(i, samples);
      return;
    }
    if (recIdx !== -1) return;
    if (!refsReady) {
      if (refsFailed) { renderError(i, 'refs'); return; }
      if (!refsLoading) loadRefs();
      showFb(i, 'sys', '<span class="spk-ftitle sys-t">👂 老师的带读还在加载</span><br>稍等一下再读。');
      return;
    }
    try {
      e.mic.textContent = '⏳ 准备中…';
      hideFb(i);
      await ensureMic();
      await ensureCapture();
      const got = await waitFirstFrame(2500);
      if (!got) { resetCardUI(i); renderQuality(i, { verdict: 'silent' }); return; }
      chunks = [];
      collecting = true;
      recIdx = i;
      if (!interacted) { interacted = true; if (statusEl && statusEl.textContent.indexOf('看着中文') === 0) setStatus(''); }
      await new Promise(r => setTimeout(r, 350));
      chunks = [];
      beep();
      if (swiper) swiper.allowTouchMove = false; // 录音中锁滑，别把正在录的句子滑走
      e.card.classList.add('active');
      els.forEach((x, k) => { if (k !== i) x.card.classList.add('dim'); });
      e.mic.classList.add('recording');
      e.mic.textContent = '● 录音中... 点这里结束';
      e.wave.style.display = 'flex';
      e.cancel.style.display = '';
      e.rechint.style.display = '';
      e.rechint.textContent = '孩子正在说英文';
      recStartAt = Date.now();
      recTimer = setInterval(() => {
        const sec = Math.floor((Date.now() - recStartAt) / 1000);
        if (sec >= 50) e.rechint.textContent = '快一分钟啦，读完就点「读完了」哦';
      }, 500);
    } catch (err) {
      resetCardUI(i);
      showFb(i, 'sys', '<span class="spk-ftitle sys-t">🎤 录音没启动</span><br>' +
        (err && err.message ? err.message : err) + '。若是权限被拒，请在浏览器设置里允许麦克风后重试。');
    }
  }

  /* ===== 课末汇总（S7） ===== */
  function maybeSummary() {
    if (!st.every(s => s.done)) { summaryPlaceholder(); refreshHeight(); return; }
    const totalStars = st.reduce((a, s) => a + (s.best ? starsOf(s.best.score) : 0), 0);
    const nPass = st.filter(s => s.best && s.best.verdict === 'pass').length;
    const nFail = st.filter(s => s.best && s.best.verdict === 'fail').length;
    const nUnj = st.filter(s => s.unjudged && !s.best).length;
    let weakHtml = '', fluHtml = '';
    const seenW = new Set(), seenF = new Set();
    st.forEach((s, i) => {
      const r = s.best || s.lastResult;
      if (!r || !r.words) return;
      r.words.filter(w => w.weak).forEach(w => {
        const key = i + ':' + w.word;
        if (seenW.has(key)) return; seenW.add(key);
        weakHtml += '<span class="spk-sumweak" data-word="' + w.word + '" data-sent="' + i + '">▶ <b>' + w.word + '</b>（第' + (i + 1) + '句）<span class="spk-tag">' + (w.covered ? '没读清楚' : '漏掉啦') + '</span></span>';
      });
      (r.fluencyEvents || []).forEach(ev => {
        const key = i + ':' + ev.type + ':' + ev.word_index;
        if (seenF.has(key)) return; seenF.add(key);
        fluHtml += '<span class="spk-sumweak">' + fluText(ev) + '<span class="spk-tag">卡顿</span></span>';
      });
    });
    summaryEl.innerHTML =
      '<div class="spk-sumtitle">🎉 今天读完啦</div>' +
      '<div class="spk-sumstars">' + '⭐'.repeat(Math.max(totalStars, 0)) + '</div>' +
      '<div class="spk-sumline">总星数 ' + totalStars + ' · 读过 ' + nPass + ' 句 · 再练 ' + nFail + ' 句' +
      (nUnj ? ' · 未判定 ' + nUnj + ' 句' : '') + '</div>' +
      (weakHtml ? '<div class="spk-sumsec">本课弱词清单（点词听示范）</div>' + weakHtml : '<div class="spk-sumsec">本课没有弱词，每个词都读清楚了 👍</div>') +
      (fluHtml ? '<div class="spk-sumsec">流利度小提醒</div>' + fluHtml : '') +
      '<button class="spk-restart" id="spkRestart">再来一遍</button>';
    refreshHeight();
    summaryEl.querySelector('#spkRestart').addEventListener('click', () => { initState(); window.scrollTo({ top: 0, behavior: 'smooth' }); });
    summaryEl.querySelectorAll('.spk-sumweak[data-word]').forEach(ch => {
      ch.addEventListener('click', () => playWordDemo(ch.dataset.word, Number(ch.dataset.sent)));
    });
  }

  /* ===== 冒烟测试钩子（页面不可见，仅供无头注入真录音走完整判定链） ===== */
  window.__speakDebug = {
    judgeWithSamples(i, samples, sampleRate) {
      const s16 = PCM.resampleTo16k(Float32Array.from(samples), sampleRate || 16000);
      st[i].lastSamples = s16;
      judge(i, s16);
    },
    getState() { return st; },
    refsReady() { return refsReady; },
    swiperIndex() { return swiper ? swiper.activeIndex : -1; },
  };

  initState();
  setStatus('正在准备…');
  loadRefs();
})();
