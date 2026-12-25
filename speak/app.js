'use strict';

/* ===== 口语训练页（独立产品：中译英 · Pronunciada 唯一判定） =====
   完整版 = 带「说一说」入口的跟读版 + 本口语版的组合（非合并页，2026-12-21 15:33 l 定案）。
   形态：只给中文 → 孩子说英文 → 本地判定 → 结果卡（英文此时才亮出）。
   录音链与 speak-test-zh 同一条已真机验证的链：Web Audio 直采 PCM、采集链常驻、
   等第一帧、滴声后才计入。判定全在本地跑，不依赖服务器。 */

(function () {
  const PCM = window.SpeakPCM;

  // 课文数据与跟读版同源：由 build-lesson-data.mjs 从 ../<课号>/index.html 的 LESSON
  // 生成 lesson-<课号>.js（window.SPK_LESSON_DATA），本文件不手写课文（2026-12-21 l 定）。
  const SPK_LESSONS = window.SPK_LESSON_DATA || {};

  const qs = new URLSearchParams(location.search);
  const lessonId = SPK_LESSONS[qs.get('lesson')] ? qs.get('lesson') : 'p001';
  const L = SPK_LESSONS[lessonId];
  // 引擎开关（2026-12-25 V3 重设计）：默认 Pronunciada（线上行为不变）；
  // ?engine=v3 切自研 V3 引擎（纯代码、无模型下载）做真机测试/过线后替换。
  const ENGINE = qs.get('engine') === 'v3' ? 'v3' : (qs.get('engine') === 'b' ? 'b' : 'pron');
  const SEG = L.sentences.map(s => s.seg);

  const cardsEl = document.getElementById('spkCards');
  const dotsEl = document.getElementById('spkDots');
  const summaryEl = document.getElementById('spkSummary');
  const player = document.getElementById('spkPlayer');
  // 标题区走数据（大标题=课名；标题下无副题/说明行，2026-12-21 l 定减法，模式说明靠句子区任务标签）
  const titleEl = document.getElementById('spkTitle');
  if (titleEl) titleEl.textContent = L.title;
  document.title = '口语训练 · ' + L.title;
  // 底部条是唯一操作面（我来读/听带读/听我的/上下句），作用于当前句；
  // els[i].mic 等引用统一指向条上按钮，录音链的文案/状态切换因此自动落在条上。
  // 录音入口全局唯一（2026-12-21 l 定）：反馈区不再放再录/再读按钮，重读只走这里。
  const micBtn = document.getElementById('spkMicBtn');
  // 圆键回归纯图标（2026-12-21 l 定）：键下 caption 整行删除，所有状态下按钮下方无字；
  // 图标用 Material "mic" 竖直实心字形（HTML 里内联，JS 全程不换图标——录音态也不换停止方块，
  // 状态变化交给反馈区顶部的实时行：声波+计时+状态文案）。
  const listenBtn = document.getElementById('spkListenBtn');
  const mineBtn = document.getElementById('spkMineBtn');
  const prevBtn = document.getElementById('spkPrevBtn');
  const nextBtn = document.getElementById('spkNextBtn');
  const actRow = document.getElementById('spkActRow');
  function syncBottomBar() {
    if (!els || !st) return;
    const onSummary = curIdx >= els.length;
    if (actRow) actRow.style.display = onSummary ? 'none' : '';
    if (prevBtn) prevBtn.classList.toggle('off', curIdx === 0);
    if (nextBtn) {
      nextBtn.classList.toggle('off', onSummary);
      nextBtn.textContent = (!onSummary && curIdx === els.length - 1) ? '看小结' : '下一句';
    }
    if (!onSummary) {
      // 先试后帮（2026-12-21 l 定）：每句没尝试过之前，听带读锁住（置灰+真禁用），
      // 录音进行中也保持锁定；该句出过任何结果（pass/warn/short/没听清/未判定）后解锁，
      // 按句记忆（st[].tried），切句按新句状态重算。
      const locked = !st[curIdx].tried || recIdx !== -1;
      if (listenBtn) listenBtn.disabled = locked;
      // 听我的（2026-12-21 l 定，取代原「看答案」）：不套先试后帮的 tried 锁——它本身就是
      // 尝试的产物，可用性只看本句有没有录音（含未就绪流程里先存下的 lastSamples），
      // 再读一次后 lastSamples 已覆盖为最新录音、自动指向最新；录音进行中置灰（新录音还没落盘）。
      // 切句按 st[].lastSamples 逐句重算。
      if (mineBtn) mineBtn.disabled = recIdx !== -1 || !st[curIdx].lastSamples;
    }
  }
  // 录音键交互（2026-12-21 l 定，微信语音式）：按住录音、松手停止并送判，没有任何取消路径
  // （上滑取消已砍、「不读了」已删；录坏了就重读一次）。原点按 click 触发路径摘除干净。
  // Pointer Events + setPointerCapture 保底：手指滑出按钮再松手，pointerup 仍回到按钮上收尾。
  if (micBtn) {
    micBtn.addEventListener('pointerdown', (ev) => {
      if (!els || curIdx >= els.length) return;
      if (recIdx !== -1 || holdActive) return;
      ev.preventDefault();
      try { micBtn.setPointerCapture(ev.pointerId); } catch (e) { /* 不支持捕获时靠按钮自身事件兜底 */ }
      try { if (navigator.vibrate) navigator.vibrate(10); } catch (e) { /* iOS 不支持震动，静默跳过 */ }
      pressAt = Date.now();
      holdActive = true; holdReady = false;
      startRec(curIdx);
    });
    const releaseHold = () => {
      if (!holdActive) return;
      holdActive = false;
      if (holdReady && recIdx !== -1) stopRec();
      // 未就绪就松手：startRec 在每个等待点检查 holdActive，自行走中止/太短路径
    };
    micBtn.addEventListener('pointerup', releaseHold);
    micBtn.addEventListener('pointercancel', releaseHold);
    micBtn.addEventListener('contextmenu', (ev) => ev.preventDefault()); // 长按不许弹系统菜单
  }
  // 处理函数内再设一道同口径的锁：disabled 已能挡真实点击与 .click()，这里防合成事件直调
  // 底栏两键 toggle（2026-12-21 l 真机补）：自己正在播时再点一次 = 停（不是重头播），停下立即恢复常态。
  // toggle 只认 barPlay 归属、不看 player.paused（连点收敛口径）：play() 是异步的，狂点时 paused
  // 还没翻过来，按归属交替才保证第 N 下的终态确定；备录/录音中（holdActive/recIdx）一律不许起播。
  if (listenBtn) listenBtn.addEventListener('click', () => {
    if (!(els && curIdx < els.length && st && recIdx === -1 && !holdActive)) return;
    if (barPlay && barPlay.kind === 'ref') { stopBarPlay(); return; }
    if (st[curIdx].tried) playRef(curIdx);
  });
  if (mineBtn) mineBtn.addEventListener('click', () => {
    if (!(els && curIdx < els.length && st && recIdx === -1 && !holdActive)) return;
    if (barPlay && barPlay.kind === 'mine') { stopBarPlay(); return; }
    if (st[curIdx].lastSamples) playMine(curIdx);
  });
  if (prevBtn) prevBtn.addEventListener('click', () => goTo(curIdx - 1));
  if (nextBtn) nextBtn.addEventListener('click', () => goTo(curIdx + 1));
  // 顶部插图横幅与跟读页同一张：路径走课文数据（id + illustration 字段），不写死文件名
  const illusWrap = document.getElementById('spkIllusWrap');
  const illusImg = document.getElementById('spkIllus');
  if (illusWrap && illusImg && L.illustration) {
    illusImg.src = '../' + L.id + '/' + L.illustration + '?v=' + (window.SPK_V || "1");
    illusImg.alt = L.title || '';
    illusWrap.hidden = false;
  }

  /* ===== Pronunciada 主判（2026-12-21 l 拍板，18:58 定版收尾）：页面打开即初始化——
     缓存有模型则直接就绪，没有则立刻下载（进度走 PronLoader 悬浮条，不等录音才下）。
     它是唯一判定引擎：自研引擎已移除（只存归档分支 archive/selfjudge-v241，
     主线零存在）；下载中录音先存、就绪后自动判；失败/抛错只进未就绪态、不出分。 ===== */
  let pronJudge = null, pronState = 'idle', pronWaiters = [];
  function initPron() {
    const PL = window.PronLoader;
    const targets = window['PRON_TARGETS_' + String(lessonId).toUpperCase()];
    // 缺 target 的课直接落未就绪（failed → renderNotReady），绝不用别的方式出分（l 18:56 定）
    if (!PL || !targets) { pronState = 'failed'; return; }
    pronState = 'loading';
    PL.cached().then(async has => {
      if (!has && pronState === 'loading') {
        // 先经 PronLoader 把模型写进缓存再初始化引擎：引擎自带下载在 gzip 托管下
        // 写不进缓存（见 pron-loader 注释），由 loader 兜底保证只下一次。
        PL.pillShow('正在下载评分模型… 0%');
        try { await PL.ensureCached(f => { if (pronState === 'loading') PL.pillShow('正在下载评分模型… ' + Math.round(100 * f) + '%'); }); } catch (e) { /* 失败走引擎下载/未就绪态 */ }
      }
      // 缓存仍未命中（iOS 微信等环境 loader 写不进缓存，2026-12-24 日志实锤：
      // 引擎按规范 URL 从 ECS 直下 62MB 要 3 分钟以上）：引擎改走 OSS 签名地址
      // 直下，先保证本次能用；规范缓存由 loader 后续访问再补齐。
      let judgeUrls = { modelUrl: PL.MODEL_URL, bundleUrl: PL.BUNDLE_URL };
      try {
        if (!(await PL.cached())) {
          const s = PL.getSign ? await PL.getSign(false) : null;
          if (s && s.model && s.model.url && s.bundle && s.bundle.url) judgeUrls = { modelUrl: s.model.url, bundleUrl: s.bundle.url };
        }
      } catch (e) { /* 领签失败保持规范 URL 直下 */ }
      startJudge(judgeUrls);
    });
    function startJudge(judgeUrls) {
    import('./pron-judge.mjs?v=2026122302').then(m => m.createPronJudge({
      targets,
      modelUrl: judgeUrls.modelUrl, bundleUrl: judgeUrls.bundleUrl,
      onProgress: (p) => {
        if (p.total) PL.pillShow('正在下载评分模型（' + String(p.url).split('/').pop() + '）… ' + Math.min(100, Math.round(100 * p.loaded / p.total)) + '%');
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
  }
  /* ===== V3 自研引擎（2026-12-25 重设计）：纯代码随页面到达，无模型下载、无领签、
     无缓存等待——页面能打开就是能判。设计稿第 2.5 节写死：本路径不存在
     「未就绪先存后判」状态，录音只有两个去向：当场出分，或当场进重录提示。
     默认不启用（?engine=v3 才走），Pronunciada 仍是线上默认判定。 ===== */
  function initV3() {
    const refData = window['V3_REFDATA_' + String(lessonId).toUpperCase()];
    const calib = window.V3_CALIB && window.V3_CALIB[lessonId];
    if (!window.V3Judge || !refData || !calib) { pronState = 'failed'; return; }
    try {
      pronJudge = window.V3Judge.createV3Judge({ refData, calib });
      pronState = 'ready';
    } catch (e) { pronState = 'failed'; return; }
    // 可见标识：测试形态一眼可辨（l 真机自测口径）
    const tag = document.createElement('div');
    tag.id = 'v3EngineTag';
    tag.textContent = '新引擎 V3 测试版';
    tag.setAttribute('style', 'position:fixed;left:10px;bottom:86px;z-index:99;background:#7c5c2e;color:#fff;font-size:11px;line-height:1;padding:5px 8px;border-radius:8px;opacity:.92;pointer-events:none;');
    document.body.appendChild(tag);
  }
  /* ===== B 路线引擎（2026-12-25 工程移植，路线B·音素后验内容验证）：ZIPA 模型
     与 Pronunciada 共用同一文件（models/model.onnx，log_probs 逐值一致已验），
     字节走 PronLoader 规范缓存（命中零下载）；未命中先走 loader 缓存流程、
     再领签直下。运行时 onnxruntime-web 1.23.2（jsdelivr 懒加载，adult-test
     已验同版本同模型可在浏览器跑）。判定全在本地、不上传录音。
     默认不启用（?engine=b 才走），Pronunciada 仍是线上默认判定。 ===== */
  const ORT_CDN = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.23.2/dist/';
  function loadOrt() {
    return new Promise((res, rej) => {
      if (window.ort) return res(window.ort);
      const s = document.createElement('script');
      s.src = ORT_CDN + 'ort.wasm.min.js';
      s.onload = () => res(window.ort);
      s.onerror = rej;
      document.head.appendChild(s);
    });
  }
  function initB() {
    const PL = window.PronLoader;
    const targets = window['PRON_TARGETS_' + String(lessonId).toUpperCase()];
    if (!PL || !targets || !window.BJudge || !window.B_CALIB) { pronState = 'failed'; return; }
    pronState = 'loading';
    (async () => {
      let buf = null;
      try {
        if (!(await PL.cached())) {
          PL.pillShow('正在下载评分模型… 0%');
          try { await PL.ensureCached(f => { if (pronState === 'loading') PL.pillShow('正在下载评分模型… ' + Math.round(100 * f) + '%'); }); } catch (e) { /* 失败走直下 */ }
        }
        const cache = await caches.open(PL.CACHE_NAME);
        const hit = await cache.match(PL.MODEL_URL);
        if (hit) buf = await hit.arrayBuffer();
      } catch (e) { /* 缓存读不到走直下 */ }
      if (!buf) {
        let url = PL.MODEL_URL;
        try { const s = PL.getSign ? await PL.getSign(false) : null; if (s && s.model && s.model.url) url = s.model.url; } catch (e) { /* 领签失败保持规范 URL */ }
        const resp = await fetch(url);
        if (!resp.ok) throw new Error('model fetch ' + resp.status);
        buf = await resp.arrayBuffer();
      }
      const ort = await loadOrt();
      ort.env.wasm.wasmPaths = ORT_CDN;
      ort.env.wasm.numThreads = 1;
      const session = await ort.InferenceSession.create(buf, { executionProviders: ['wasm'] });
      pronJudge = window.BJudge.createBJudge({ targets, session, ort, calib: window.B_CALIB });
      pronState = 'ready';
      PL.pillHide();
      const w = pronWaiters; pronWaiters = [];
      w.forEach(([i, s]) => judge(i, s));
      // 可见标识：测试形态一眼可辨（l 真机自测口径，同 V3）
      const tag = document.createElement('div');
      tag.id = 'bEngineTag';
      tag.textContent = '新引擎 B 测试版';
      tag.setAttribute('style', 'position:fixed;left:10px;bottom:86px;z-index:99;background:#7c5c2e;color:#fff;font-size:11px;line-height:1;padding:5px 8px;border-radius:8px;opacity:.92;pointer-events:none;');
      document.body.appendChild(tag);
    })().catch(() => {
      pronState = 'failed';
      PL.pillError(() => { pronState = 'idle'; initB(); });
      const w = pronWaiters; pronWaiters = [];
      w.forEach(([i, s]) => judge(i, s));
    });
  }
  if (ENGINE === 'v3') initV3(); else if (ENGINE === 'b') initB(); else initPron();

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
    syncBottomBar();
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
    if (swiper) swiper.update(); // 满高布局：滑动区高度由 flex 定死，内容变化只需重算内部尺寸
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
        '<div class="spk-wavewrap" style="display:none"><span class="spk-wave">' + '<i></i>'.repeat(10) + '</span></div>' +
        '<div class="spk-rechint" style="display:none">孩子正在说英文</div>' +
        '<div class="spk-en" style="display:none"></div>' +
        '<div class="spk-fb" style="display:none"></div>';
      cardsEl.appendChild(div);
      const e = {
        card: div,
        mic: micBtn, listen: listenBtn,
        wave: div.querySelector('.spk-wavewrap'),
        rechint: div.querySelector('.spk-rechint'),
        en: div.querySelector('.spk-en'), fb: div.querySelector('.spk-fb'),
      };
      return e;
    });
    // 第 6 张：课末汇总卡（未完成时是占位说明，完成后由 maybeSummary 填真内容）
    const sumSlide = document.createElement('div');
    sumSlide.className = 'swiper-slide spk-sumslide';
    summaryEl.hidden = false;
    sumSlide.appendChild(summaryEl);
    cardsEl.appendChild(sumSlide); // 回句子走底部条「← 上一句」，汇总内不再放导航
    summaryPlaceholder();
    buildDots();
    initSwiper();
  }
  function initState() {
    st = L.sentences.map(() => ({ done: false, unjudged: false, best: null, lastSamples: null, lastResult: null, tried: false, noScoreTouch: false }));
    curIdx = 0;
    renderCards();
    summaryPlaceholder();
    syncBottomBar();
    L.sentences.forEach((s, i) => showGuide(i)); // 初始态每句都是未尝试：空白区先放居中标语
  }
  // 未尝试句子的空白区标语（2026-12-21 l 改定）：原引导语「按住下面的话筒，说出这句英文」
  // 与句首已有的「把这句说成英文」重复，已删；改为标语「看中文，说英文，练口语」在反馈区
  // 剩余空间内居中显示（card 挂 spk-tagline-on 后 fb 撑满并居中，见 index.html CSS）。
  // 状态口径不变：仅未尝试过的句子显示；开始录音/出结果即让位（各 fb 写入路径都清这个类），
  // 试过的句子回看显示其结果、不再显示标语。
  function showGuide(i) {
    if (!els || !els[i] || st[i].tried) return;
    const fb = els[i].fb;
    fb.className = 'spk-fb';
    fb.innerHTML = '<span class="spk-tagline">看中文，说英文，练口语</span>';
    fb.style.display = '';
    els[i].card.classList.add('spk-tagline-on');
    refreshHeight();
  }
  function clearTagline(i) {
    if (els && els[i]) els[i].card.classList.remove('spk-tagline-on');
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
    clearTagline(i);
    const fb = els[i].fb;
    fb.className = 'spk-fb ' + cls;
    fb.innerHTML = html;
    // 结论标题行就是标题+分数行的行内流（2026-12-21 l 定）：原挂在标题行右端的「听我的」
    // 小 pill 已删除（听我的统一收回底栏右键，全页只此一处）；为 pill 套的 flex 居中包裹
    // 一并摘除——大标题与小字分数行回归 inline 同行，基线天然对齐（居中对齐时小字是浮着的）。
    fb.style.display = '';
    refreshHeight();
  }
  function hideFb(i) { clearTagline(i); els[i].fb.style.display = 'none'; refreshHeight(); }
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

  /* ===== 播放（示范/听我的共用同一 player，互斥切换） =====
     英文显隐口径不变（2026-12-21 l 只批了换按钮）：出分由 renderEn 亮出染色英文，
     没听清保持隐藏；原「看答案」按钮及其 peekAnswer 已随按钮删除一并摘除。 */
  function playRef(i) {
    clearSegUi();
    const s = L.sentences[i];
    player.src = L.refFull + '#t=' + s.seg[0] + ',' + s.seg[1];
    barPlay = { kind: 'ref', endAt: s.seg[1] }; applyBarUi();
    player.play().catch(() => {});
  }
  function playMine(i) {
    clearSegUi();
    const smp = st[i].lastSamples;
    if (!smp) return;
    player.src = URL.createObjectURL(new Blob([PCM.encodeWav16(smp)], { type: 'audio/wav' }));
    barPlay = { kind: 'mine' }; applyBarUi();
    player.play().catch(() => {});
  }
  /* 底栏两键播放态（2026-12-21 l 真机点名补）：上一轮的「播放态样式」只有听我的挂了个
     .playing 类——图标是内联 SVG、类里只把米色底轻微加深，真机上等于没切换；播放中再点
     还是重头播、没有停；听带读干脆没挂任何状态。本轮统一走 barPlay + .playing 激活样式，
     状态由 player 的 play/pause/ended 与片段终点检查驱动，抢播走 clearSegUi 清态，
     点击 toggle 走 stopBarPlay。两键反馈形态不同（l 定，不强求统一）：听我的（回放自己
     录音）图标换 ■；听带读（放老师的声音）喇叭不换图标，靠 .playing 的 CSS 声波弧动画。 */
  let barPlay = null; // { kind:'mine'|'ref', endAt?:number } endAt 仅听带读（整句文件 #t= 片段）有
  const ICON_PLAY = 'M8 5v14l11-7z';
  const ICON_STOP = 'M6 6h12v12H6z';
  function setBtnIcon(btn, d) { const p = btn && btn.querySelector('svg path'); if (p) p.setAttribute('d', d); }
  function applyBarUi() {
    const mineOn = !!barPlay && barPlay.kind === 'mine';
    const refOn = !!barPlay && barPlay.kind === 'ref';
    if (mineBtn) { mineBtn.classList.toggle('playing', mineOn); setBtnIcon(mineBtn, mineOn ? ICON_STOP : ICON_PLAY); }
    if (listenBtn) listenBtn.classList.toggle('playing', refOn); // 只切类：声波弧动画在 CSS 里跟 .playing 走
  }
  function clearBarUi() { if (barPlay) { barPlay = null; applyBarUi(); } }
  function stopBarPlay() { try { player.pause(); } catch (e) { /* 忽略 */ } clearBarUi(); }
  // 音频仲裁总闸（2026-12-21 l 点名）：全局只有一个音频出口——带读/听我的/弱词共用同一
  // player 本就互斥（换 src 即顶替、起播先 clearSegUi 清旧态）；录音是另一条链，交叉点在
  // startRec：开录必须先把 player 停干净并清全部播放态（见 startRec 两处调用）。
  function stopAllPlayback() {
    try { player.pause(); } catch (e) { /* 忽略 */ }
    clearSegUi();
  }
  /* 逐词示范（2026-12-21 l 点名：点弱词 chip 只读这个词，不许播整句）。
     时间戳来源不是判定输出——Pronunciada 适配层逐词只有 {word,pct,weak,covered,phones}，
     raw 结果里的 start/end 是学生录音的时间轴，切老师音频对不上。
     用的是课数据里的现成资产（与跟读版同源、老师同一锁定声线）：
     生词优先走生词表音频 words.mp3 的段（vocabSeg），其余词走逐词停顿版 full-wp.mp3
     里该句第 wi 个词的段（wseg，生成时已校验段数与句词数对齐）。
     旧实现指向不存在的 ../p001/audio/w-<词>.mp3 且非生词一律回退整句，已整段替换。 */
  let segPlay = null; // { el, endAt, chip } chip=true 时走 SegPlayer、与 player 时间轴无关
  /* 单词播放 = 公共组件 SegPlayer（迁移第一步试点，2026-12-21 l 拍板「方向对，按这个迁移」；
     设计依据 edu-products h5-template《公共组件设计-2026-12-21》§3.1 / §4 第 1 步）：
     组件机制以跟读版 p001-flow 正本为基（精灵图专用元素预加载 + seek 落段前静音
     间隙 + 50ms 轮询段尾停），pad=0.2 与跟读版 LEAD 同口径——垫量定版数只有一个，
     不许两页各写一个。speak 此前三轮私有修法（指向不存在的独立词文件 → #t= 冷 seek
     被移动 WebView 吃词头 → WebAudio 点击时冷解码真机仍差一截）全部收敛到组件，
     不再并存。本页只保留自己的仲裁：stopAllPlayback/clearSegUi 经 stopChipAudio()
     调 SegPlayer.stop()，录音独占与 barPlay 状态机不动。判定零改动。 */
  const chipEls = {}; // SegPlayer 的 key -> chip 元素（onState 回调据此切播放态）
  let chipSeq = 0;
  const segPlayer = window.SegPlayer ? window.SegPlayer.create({
    pad: 0.2,
    onState: (key, on) => { const el = chipEls[key]; if (el) setChipPlaying(el, on); if (!on) delete chipEls[key]; },
  }) : null;
  if (segPlayer) { segPlayer.preload(L.refWords); segPlayer.preload(L.refSlow); }
  function stopChipAudio() { if (segPlayer) segPlayer.stop(); }
  function setChipPlaying(el, on) {
    if (!el) return;
    el.classList.toggle('playing', on);
    // 图标住在定宽槽 .spk-pic 里换字形（2026-12-21 l 真机补）：▶/■ 字形宽度不同，
    // 裸文本节点直接换会把 chip 盒子撑缩、整排跟着跳；槽宽固定后只换字形与颜色。
    const slot = el.querySelector('.spk-pic');
    if (slot) { slot.textContent = on ? '■' : '▶'; return; }
    const t = el.childNodes[0];
    if (t && t.nodeType === 3) t.textContent = t.textContent.replace(on ? '▶' : '■', on ? '■' : '▶');
  }
  function clearSegUi() {
    clearBarUi(); // 任何新播放（带读/单词/听我的）接管共用 player 时，底栏两键旧播放态先清
    stopChipAudio(); // 单词专用元素是独立声源，仲裁口径一致：任何新播放/停播都先掐掉它并作废在途 seek
    if (!segPlay) return;
    const el = segPlay.el;
    segPlay = null;
    setChipPlaying(el, false);
  }
  function stopSeg() {
    if (!segPlay) return;
    clearSegUi();
    try { player.pause(); } catch (e) { /* 忽略 */ }
  }
  player.addEventListener('timeupdate', () => {
    if (segPlay && !segPlay.chip && player.currentTime >= segPlay.endAt) stopSeg();
    if (barPlay && barPlay.endAt != null && player.currentTime >= barPlay.endAt) stopBarPlay();
  });
  player.addEventListener('ended', () => { clearSegUi(); });
  // 底栏播放态跟 player 真实事件走：play 时按 barPlay 补挂（防换源事件时序把状态冲掉），
  // pause 落在片段终点附近同样清态（媒体片段播完只 pause 不 ended，与 seg 同款口径）
  player.addEventListener('play', () => { if (barPlay) applyBarUi(); });
  player.addEventListener('pause', () => {
    if (segPlay && !segPlay.chip && player.currentTime >= segPlay.endAt - 0.2) clearSegUi();
    if (barPlay && barPlay.endAt != null && player.currentTime >= barPlay.endAt - 0.2) clearBarUi();
  });
  function playSeg(src, start, end, el) {
    clearSegUi();
    try { player.pause(); } catch (e) { /* 忽略 */ } // 单词走 SegPlayer 独立声源，底栏 player 必须先停（单出口仲裁）
    if (!segPlayer) return;
    segPlay = { el, endAt: end, chip: true };
    const key = 'chip' + (++chipSeq);
    chipEls[key] = el;
    segPlayer.play(key, src, start, end); // 播放态由 onState 回调切（组件起播/停播都通知）
  }
  function playWordDemo(word, sentIdx, wordIdx, chipEl) {
    if (recIdx !== -1 || holdActive) return; // 备录/录音中不许起播（音频仲裁：录音独占）
    let key = wordKey(word);
    if (key === 'books') key = 'book';
    if (key === 'pencils') key = 'pencil';
    // 段起止原样传给 playSeg，词头前垫由 SegPlayer 在 seek 时按 pad 处理（与跟读版同口径）
    const vs = L.vocabSeg && L.vocabSeg['w-' + key];
    if (vs) { playSeg(L.refWords, vs[0], vs[1], chipEl); return; }
    const ws = L.sentences[sentIdx] && L.sentences[sentIdx].wseg && L.sentences[sentIdx].wseg[wordIdx];
    if (ws) { playSeg(L.refSlow, ws[0], ws[1], chipEl); return; }
    playRef(sentIdx); // 数据缺段时的最后兜底（生成器已校验对齐，正常不会走到）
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
    // 带上词在句中的序号 wi：判定结果词序与句中词序一致，逐词示范按 wi 取段时间片
    const weak = r.words ? r.words.map((w, wi) => ({ w, wi })).filter(x => x.w.weak) : [];
    if (!weak.length) return '';
    // 弱词区标题跟标签走（2026-12-21 l 真机定的）：列出的词全部/大部是「漏掉啦」时标题说「没听到」，
    // 混合或以「没读清楚」为主时才说「再清楚一点」——别满屏漏掉啦还让人再清楚一点，自相矛盾。
    const missed = weak.filter(x => !x.w.covered).length;
    const head = missed * 2 > weak.length ? '这几个词没听到：' : '这几个词再清楚一点：';
    return '<br>' + head + weak.map(x =>
      '<span class="spk-weakchip" data-word="' + x.w.word + '" data-wi="' + x.wi + '"><span class="spk-pic">▶</span> ' + x.w.word +
      '<span class="spk-tag">' + (x.w.covered ? '没读清楚' : '漏掉啦') + '</span></span>').join('');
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
    st[i].qStreak = null; // 出分即清零质量门连续命中计数
    renderEn(i, r);
    const weakHtml = weakChipsHtml(r), flu = fluHtml(r);
    if (r.verdict === 'pass') {
      setChip(i, '⭐'.repeat(starsOf(r.score)) + ' ' + r.score + ' 分', 'pass');
      showFb(i, 'ok',
        '<span class="spk-ftitle ok-t">' + (r.score >= 85 ? '太棒了！' : '读完啦 ⭐') + '</span>' +
        ' <span class="spk-fmeta">总分 ' + r.score + '｜准确 ' + r.accuracyScore + '｜完整度 ' + r.completeness + '</span>' +
        weakHtml + flu); // 录音入口全局唯一：反馈区只给信息，重读走底部条（出结果后麦克风自动变「再读一次」）
    } else {
      setChip(i, '再练一次', 'retry');
      // 最低分档（2026-12-21 l 真机定的）：总分 ≤15（如完整度 0、整句没读出来）不是「差一点」，
      // 标题/正文换成先听词再读的引导；只读现成分数决定文案，不碰判定。warn 中档与 pass 档文案不变。
      // 分档加完整度维度（同日晚 l 真机补）：完整度 ≤20 时不论总分一律走最低分档——
      // 如总分 51 但完整度 14、满屏「漏掉啦」，说「就差一点」自相矛盾。
      // 废话全档删除（同日晚 l 点名）：原中档正文那句空话在所有分支一律摘除、不补文案；
      // 中档无正文时 bodyHtml 为空串——正文根本不渲染，标题行后由 weakHtml 自带的 <br> 直接接
      // 弱词区，间距收回正常行距量级（此前隔着废话行，标题行→弱词区实测 55.5px）。低分档的
      // 动作指引与 fluency 分支的正文是有效信息，保留且节奏不动。
      const lowBand = r.score <= 15 || r.completeness <= 20;
      const bodyHtml = lowBand ? '<br>别急，点任意一个词先听听，再读一次。'
        : (r.failReason === 'fluency' ? '<br>内容都读对了，就是卡得有点久。' : '');
      showFb(i, 'warn',
        '<span class="spk-ftitle warn-t">' + (lowBand ? '这句还没读出来' : '再试一次，就差一点') + '</span>' +
        ' <span class="spk-fmeta">总分 ' + r.score + '｜准确 ' + r.accuracyScore + '｜完整度 ' + r.completeness + '</span>' +
        bodyHtml + weakHtml + flu);
    }
    syncBottomBar(); // 出结果后底部麦克风文案切「再读一次」（有 best 时）
    els[i].fb.querySelectorAll('.spk-weakchip').forEach(ch => {
      ch.addEventListener('click', () => playWordDemo(ch.dataset.word, i, Number(ch.dataset.wi), ch));
    });
    // 出分即完成（2026-12-21 l 真机撞出的 bug 修复）：此前 renderResult 从不置 done，
    // done 只有「先跳过」能置——正经读完五句的人小结永远是占位。这里只置标记+刷小结，
    // 不走 markDone 的自动切句（出分后停在原句看结果是既有口径）。
    st[i].done = true;
    maybeSummary();
    maybeUploadBtn(i, r);
  }
  /* ===== 测试环境录音上传（2026-12-25 l 拍板：只做测试环境，生产不加） =====
     门禁是部署路径：仅当页面位于 /test-v3/ 下才出现按钮，生产 /speak/ 永不渲染。
     必须用户显式点击才上传、绝不自动：上传本句录音原声（lastSamples → 16k WAV）
     + 元数据 JSON（课/句序/引擎/页面分数/逐词），供 Muse 拉回本地双引擎离线对账。 */
  const TEST_UPLOAD = location.pathname.indexOf('/test-v3/') !== -1;
  function maybeUploadBtn(i, r) {
    if (!TEST_UPLOAD || !st[i].lastSamples) return;
    const fb = els[i].fb;
    if (!fb || fb.querySelector('.spk-uploadbtn')) return;
    const wrap = document.createElement('div');
    wrap.className = 'spk-fbtns';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ghostb spk-uploadbtn';
    btn.textContent = '上传这段录音验证';
    wrap.appendChild(btn);
    fb.appendChild(wrap);
    btn.addEventListener('click', () => uploadRecording(i, r, btn));
  }
  function uploadRecording(i, r, btn) {
    const smp = st[i].lastSamples;
    if (!smp) return;
    btn.disabled = true;
    btn.textContent = '上传中…';
    const meta = {
      lesson: lessonId,
      sentenceIndex: i,
      sentenceEn: L.sentences[i].en,
      engine: ENGINE,
      verdict: r.verdict || null,
      score: r.score,
      accuracyScore: r.accuracyScore,
      completeness: r.completeness,
      fluencyScore: (r.fluencyScore != null ? r.fluencyScore : null),
      words: (r.words || []).map(w => ({ word: w.word, pct: w.pct, weak: !!w.weak, covered: !!w.covered })),
      ts: new Date().toISOString(),
    };
    const fd = new FormData();
    fd.append('audio', new Blob([PCM.encodeWav16(smp)], { type: 'audio/wav' }), 'recording.wav');
    fd.append('meta', new Blob([JSON.stringify(meta)], { type: 'application/json' }), 'meta.json');
    fetch('/test-v3/api/upload-recording', { method: 'POST', body: fd })
      .then(res => res.json().then(j => ({ ok: res.ok && !!(j && j.ok), name: j && j.name })))
      .then(({ ok, name }) => {
        if (ok) {
          btn.textContent = '已上传 ✓ 等验证';
          if (name) rememberUpload({ name, lesson: lessonId, sentenceIndex: i, engine: ENGINE, score: r.score, ts: Date.now() });
        }
        else { btn.disabled = false; btn.textContent = '上传失败，再试一次'; }
      })
      .catch(() => { btn.disabled = false; btn.textContent = '上传失败，再试一次'; });
  }
  /* ===== 验证结果回传（2026-12-25 续：补闭环另一半） =====
     Muse 离线双引擎（Pronunciada × V3）跑完后把结果放回服务器，页面经
     GET /test-v3/api/uploads 查状态、GET /test-v3/api/uploads/<name>/result 取全文。
     入口是页角固定小字链「验证结果」，仅 /test-v3/ 渲染；只读展示，不碰判定与录音。 */
  const LS_UPLOADS = 'spkTestUploads';
  function myUploadNames() {
    try { return (JSON.parse(localStorage.getItem(LS_UPLOADS) || '[]') || []).map(x => x.name); }
    catch (e) { return []; }
  }
  function rememberUpload(rec) {
    try {
      const arr = (JSON.parse(localStorage.getItem(LS_UPLOADS) || '[]') || []).filter(x => x.name !== rec.name);
      arr.unshift(rec);
      localStorage.setItem(LS_UPLOADS, JSON.stringify(arr.slice(0, 20)));
    } catch (e) { /* localStorage 不可用时静默：列表仍可看，只是没有「本机」标记 */ }
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function fmtTs(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    if (isNaN(d)) return '';
    const p = n => String(n).padStart(2, '0');
    return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }
  function engineLabel(e) { return e === 'v3' ? 'V3' : (e === 'b' ? 'B' : (e === 'pron' ? 'Pron' : (e || ''))); }
  function scoreRow(label, a, b) {
    return '<tr><td>' + label + '</td><td>' + (a == null ? '—' : a) + '</td><td>' + (b == null ? '—' : b) + '</td></tr>';
  }
  function resultDetailHtml(result) {
    const p = result.pron || {}, v = result.v3 || {};
    let h = '';
    if (result.verdict_note) h += '<div class="spk-vnote">' + esc(result.verdict_note) + '</div>';
    h += '<table class="spk-vtable"><tr><th></th><th>Pronunciada</th><th>V3</th></tr>' +
      scoreRow('总分', p.total, v.total) + scoreRow('准确', p.accuracy, v.accuracy) +
      scoreRow('完整度', p.completeness, v.completeness) + '</table>';
    const pw = {}; (p.words || []).forEach(w => { pw[w.word] = w.pct; });
    const vw = {}; (v.words || []).forEach(w => { vw[w.word] = w.pct; });
    const words = []; const seen = {};
    (p.words || []).concat(v.words || []).forEach(w => { if (!seen[w.word]) { seen[w.word] = 1; words.push(w.word); } });
    if (words.length) {
      h += '<table class="spk-vtable"><tr><th>词</th><th>Pron</th><th>V3</th></tr>' +
        words.map(w => '<tr><td>' + esc(w) + '</td><td>' + (pw[w] == null ? '—' : pw[w]) + '</td><td>' + (vw[w] == null ? '—' : vw[w]) + '</td></tr>').join('') + '</table>';
    }
    if (result.verified_at) h += '<div class="spk-vtime">验证于 ' + esc(fmtTs(result.verified_at)) + '</div>';
    return h;
  }
  function initVerifyPanel() {
    if (!TEST_UPLOAD || document.getElementById('spkVerifyLink')) return;
    const link = document.createElement('button');
    link.type = 'button';
    link.id = 'spkVerifyLink';
    link.className = 'spk-verifylink';
    link.textContent = '验证结果';
    document.body.appendChild(link);
    const mask = document.createElement('div');
    mask.className = 'spk-verifymask';
    mask.hidden = true;
    mask.innerHTML = '<div class="spk-verifypanel"><div class="spk-vhead"><span>验证结果（测试）</span>' +
      '<button type="button" class="spk-vclose" aria-label="关闭">✕</button></div>' +
      '<div class="spk-vbody">点开加载中…</div></div>';
    document.body.appendChild(mask);
    const body = mask.querySelector('.spk-vbody');
    mask.querySelector('.spk-vclose').addEventListener('click', () => { mask.hidden = true; });
    mask.addEventListener('click', e => { if (e.target === mask) mask.hidden = true; });
    link.addEventListener('click', () => { mask.hidden = false; loadVerifyList(body); });
  }
  function loadVerifyList(body) {
    body.innerHTML = '加载中…';
    fetch('/test-v3/api/uploads?limit=20')
      .then(res => res.json())
      .then(j => {
        const items = (j && j.items) || [];
        if (!items.length) { body.innerHTML = '<div class="spk-vempty">还没有上传记录。</div>'; return; }
        const mine = myUploadNames();
        body.innerHTML = items.map((it, k) => {
          const pg = it.page || {};
          const head = '<div class="spk-vrow1"><b>' + esc(it.lesson || '') + ' · 第 ' + (Number(it.sentenceIndex) + 1) + ' 句</b>' +
            (mine.indexOf(it.name) !== -1 ? ' <span class="spk-vmine">本机</span>' : '') +
            ' <span class="spk-vchip ' + (it.has_result ? 'ok' : 'wait') + '">' + (it.has_result ? '已验证' : '待验证') + '</span></div>';
          const meta = '<div class="spk-vrow2">页面引擎 ' + esc(engineLabel(it.engine)) +
            (pg.score != null ? ' · 页面分 ' + pg.score : '') +
            (it.ts ? ' · ' + esc(fmtTs(it.ts)) : '') + '</div>';
          const sent = it.sentenceEn ? '<div class="spk-vrow2">' + esc(it.sentenceEn) + '</div>' : '';
          const toggle = it.has_result ? '<button type="button" class="spk-vtoggle" data-name="' + esc(it.name) + '">看双引擎对照</button><div class="spk-vdetail" hidden></div>' : '';
          return '<div class="spk-vitem" data-k="' + k + '">' + head + meta + sent + toggle + '</div>';
        }).join('');
        body.querySelectorAll('.spk-vtoggle').forEach(btn => {
          btn.addEventListener('click', () => {
            const box = btn.nextElementSibling;
            if (!box.hidden) { box.hidden = true; btn.textContent = '看双引擎对照'; return; }
            box.hidden = false;
            btn.textContent = '收起对照';
            if (box.dataset.loaded) return;
            box.innerHTML = '加载中…';
            fetch('/test-v3/api/uploads/' + encodeURIComponent(btn.dataset.name) + '/result')
              .then(res => res.json().then(j => ({ status: res.status, j })))
              .then(({ status, j }) => {
                if (status === 200 && j && j.result) { box.dataset.loaded = '1'; box.innerHTML = resultDetailHtml(j.result); }
                else { box.innerHTML = '<div class="spk-vnote">结果还没回来（待验证）。</div>'; }
              })
              .catch(() => { box.innerHTML = '<div class="spk-vnote">加载失败，关掉重开试试。</div>'; });
          });
        });
      })
      .catch(() => { body.innerHTML = '<div class="spk-vempty">列表加载失败，关掉重开试试。</div>'; });
  }
  if (TEST_UPLOAD) initVerifyPanel();
  function renderShort(i) {
    setChip(i, '再练一次', 'retry');
    showFb(i, 'warn',
      '<span class="spk-ftitle warn-t">再试一次，就差一点</span><br>好像没读完整句，再完整读一遍。');
    syncBottomBar();
    // 没读完整句也是一个结果出口：同样置完成（无分结果在小结里按未判定计），刷小结
    st[i].done = true;
    st[i].unjudged = true;
    maybeSummary();
  }
  function renderQuality(i, r) {
    st[i].tried = true; // 「没听清」也算尝试过（本函数还有一条不经 judge 的直达路径：录音链拿不到帧时）
    const why = { too_noisy: '周围太吵了', too_quiet: '声音太小、听不清', mostly_silence: '没录到什么声音', clipped: '声音爆了（离麦太近）' };
    let line = '不是你读得不好，换个安静点的地方、离手机近一点再试试。';
    if (r.verdict === 'silent') { line = '没录到声音，看看麦克风有没有打开。'; }
    else { line = '这段录音' + (r.issues || []).map(x => why[x] || '').filter(Boolean).join('、') + '，先不判定。' + line; }
    setChip(i, '没听清', 'sys');
    showFb(i, 'sys',
      '<span class="spk-ftitle sys-t">👂 老师没听清</span><br>' + line +
      btnsHtml([{ act: 'skip', txt: '先跳过', cls: 'ghostb' }])); // 录音入口全局唯一：反馈只留状态决策「先跳过」，重读走底部条
    wireBtns(i, { skip: () => markDone(i, 'unjudged') });
    syncBottomBar();
    maybeSummary(); // 结果出口全覆盖：没听清（未判定）一出，小结计数即时刷新（不点跳过切走也算未判定）
  }
  // V3 重录提示态（设计稿 2.3）：质量门命中硬项 → 不显示任何分数、不计尝试次数，
  // 按原因码分开说人话；同一句同一原因连续命中第 3 次起追加操作指引，防死循环。
  // 重读走底部条（录音入口全局唯一，与既有口径一致），反馈区只留「先跳过」。
  function renderQualityV3(i, r) {
    st[i].tried = true; // 已尝试（解锁听带读的口径与既有定版一致），但不算读过
    const COPY = {
      clipped: ['声音爆掉了', '离话筒稍远一点再读一次。', '把手机放到嘴边约一拳远的地方，正常音量读就行。'],
      too_noisy: ['周围有点吵', '换个安静点的地方再读。', '可以先把电视/音乐关掉，或者到房间里读。'],
      too_quiet: ['没听清', '声音大一点再读一次。', '离手机近一点，像平时说话那样大声读。'],
      mostly_silence: ['好像没录到声音', '按住话筒再读一次。', '确认手指一直按着圆形话筒键，听到提示后再开口。'],
      unclear: ['没听清', '再清楚地读一次。', '一个词一个词慢慢读，读完再松开话筒键。'],
    };
    const issue = (r.issues || []).find(x => COPY[x]) || 'mostly_silence';
    const prev = st[i].qStreak;
    st[i].qStreak = prev && prev.issue === issue ? { issue, n: prev.n + 1 } : { issue, n: 1 };
    const [title, line, guide] = COPY[issue];
    setChip(i, '没听清', 'sys');
    showFb(i, 'sys',
      '<span class="spk-ftitle sys-t">👂 ' + title + '</span><br>' + line +
      (st[i].qStreak.n >= 3 ? '<br>' + guide : '') +
      btnsHtml([{ act: 'skip', txt: '先跳过', cls: 'ghostb' }]));
    wireBtns(i, { skip: () => markDone(i, 'unjudged') });
    syncBottomBar();
    maybeSummary();
  }
  // 判定未就绪态（l 18:42 定版）：Pronunciada 没就绪时只出这个状态——
  // 明确提示 + 重试入口，不出任何分数、不切任何其他引擎。
  function renderNotReady(i) {
    setChip(i, '未就绪', 'sys');
    showFb(i, 'sys',
      '<span class="spk-ftitle sys-t">☁️ 评分还没准备好</span><br>评分模型没有加载完成，现在不能判定。你的录音还在，准备好后可以再判一次。' +
      btnsHtml([{ act: 'retry', txt: '重新加载评分模型', cls: 'sysb' }, { act: 'rejudge', txt: '用刚才的录音再判一次', cls: 'sysb' }, { act: 'skip', txt: '先跳过', cls: 'ghostb' }]));
    wireBtns(i, {
      retry: () => { pronState = 'idle'; initPron(); hideFb(i); if (!st[i].best) setChip(i, '未读', ''); },
      rejudge: () => { if (st[i].lastSamples) judge(i, st[i].lastSamples); },
      skip: () => markDone(i, 'unjudged'),
    });
    syncBottomBar(); // 未就绪也算一次尝试：辅助键随 tried 立即解锁（此前漏了这处同步，要切句才刷新）
    maybeSummary(); // 结果出口全覆盖：未就绪（未判定）一出，小结计数即时刷新
  }

  /* ===== 判定（Pronunciada 唯一引擎；本地同步计算，先让等待态画出来再算） ===== */
  function judge(i, samples) {
    st[i].lastSamples = samples;
    st[i].tried = true; // 走到判定这一步即算「尝试过」：此后任何出口（出分/没听清/未就绪/等模型）都解锁辅助键
    if (pronState === 'loading') {
      // 模型还在下载（页面打开时已开始）：录音先存下，就绪后自动判定，不让孩子干等重录
      setChip(i, '老师正在准备…', 'sys');
      showFb(i, 'sys', '<span class="spk-ftitle sys-t">👂 评分模型马上就好，好了会自动判定这句，不用重录。</span>');
      pronWaiters.push([i, samples]);
      syncBottomBar();
      maybeSummary(); // 结果出口全覆盖：等模型期间该句先按未判定计，出分后由 renderResult 覆盖
      return;
    }
    if (pronState !== 'ready' || !pronJudge) { renderNotReady(i); return; }
    let peak = 0;
    for (let k = 0; k < samples.length; k++) { const a = Math.abs(samples[k]); if (a > peak) peak = a; }
    if (samples.length < 4000 || peak < 0.001) { renderQuality(i, { verdict: 'silent' }); return; }
    setChip(i, '老师正在听…', 'sys');
    showFb(i, 'sys', '<span class="spk-ftitle sys-t">👂 老师正在听…</span>');
    setTimeout(() => {
      // B 引擎 score 为异步（ONNX 会话），Pron/V3 为同步：统一走 Promise 链，
      // 同步抛错与异步拒绝都落未就绪态（口径与原 try/catch 一致）。
      Promise.resolve()
        .then(() => pronJudge.score(samples, i))
        .then(r => {
          // 质量门/灰区硬拦截：命中不出分、进分原因重录提示态（设计稿 2.3；B 的灰区走 issues:['unclear']）
          if (r && r.verdict === 'quality') { renderQualityV3(i, r); return; }
          st[i].lastResult = r;
          // l 2026-12-21 定：重新读就重新识别判断，最新一次为准（覆盖旧成绩，汇总同步按最新一次）
          st[i].best = r;
          renderResult(i, r);
        })
        .catch(() => renderNotReady(i));
    }, 30);
  }
  /* ===== 录音链（与 speak-test-zh 同款已真机验证链；触发层 2026-12-21 改长按） ===== */
  let micStream = null, capture = null, collecting = false, chunks = null;
  let recIdx = -1, waiters = [], lastLevelAt = 0, recStartAt = 0;
  // 长按状态机：holdActive=手指还按着；holdReady=已真正开录（滴声已响）；pressAt=按下时刻（备录阶段中止按它判太短）
  let holdActive = false, holdReady = false, pressAt = 0, recUiTimer = null, capFlashTimer = null;
  // 反馈区顶部实时行（录音中）的三个动态件：声波条/计时/状态文案，只在录音期间存在于当前句 fb 里
  let liveWaveEl = null, liveTimeEl = null, liveStatusEl = null;
  const REC_MAX_SEC = 60; // 录音上限：到点自动停止并送判；最后 10 秒实时行倒计时提示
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
      // 反馈区顶部实时行声波（微信式活反馈）：用本帧 PCM 的 RMS 驱动 5 根竖条，没声音条就不动
      if (liveWaveEl) {
        let s2 = 0;
        for (let k = 0; k < data.length; k++) s2 += data[k] * data[k];
        const rms = Math.sqrt(s2 / data.length);
        const pat = [0.55, 0.85, 1, 0.72, 0.9];
        const bars = liveWaveEl.children;
        for (let bi = 0; bi < bars.length; bi++) {
          bars[bi].style.height = Math.max(3, Math.min(14, 3 + rms * 85 * pat[bi])).toFixed(1) + 'px';
        }
      }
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
    // 震动确认已前移到 pointerdown（按下轻震 10ms），滴声处不再重复震
  }
  function fmtRecTime(sec) {
    return Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0');
  }
  function resetHoldUI(i) {
    if (swiper) swiper.allowTouchMove = true; // 录音结束后恢复滑动
    const e = els[i];
    e.card.classList.remove('active');
    e.mic.classList.remove('recording');
    e.wave.style.display = 'none';
    e.rechint.style.display = 'none';
    liveWaveEl = null; liveTimeEl = null; liveStatusEl = null;
    els.forEach(x => x.card.classList.remove('dim'));
    syncBottomBar(); // 录音收尾统一重算底部条（含辅助键的录音中锁定解除/按 tried 解锁）
  }
  // 录音实时行：占反馈区顶部，录音开始时标语让位给它，结束后被结果/恢复内容取代
  function showLiveRow(i) {
    clearTagline(i);
    const fb = els[i].fb;
    fb.className = 'spk-fb';
    fb.innerHTML = '<span class="spk-live"><span class="spk-livewave">' + '<i></i>'.repeat(5) +
      '</span><span class="spk-livetime">0:00</span><span class="spk-livestatus">松开结束</span></span>';
    fb.style.display = '';
    liveWaveEl = fb.querySelector('.spk-livewave');
    liveTimeEl = fb.querySelector('.spk-livetime');
    liveStatusEl = fb.querySelector('.spk-livestatus');
    refreshHeight();
  }
  // 太短闪提示（微信话术感）：在反馈区顶部闪一行，不送判、不出结果、不算尝试（不解锁两键）；
  // 闪完恢复该句应有内容：有旧成绩回旧结果、未判定回没听清态、没试过回标语
  function flashTooShort(i) {
    // 太短在小结里按未判定计（l 定计数口径）：单设 noScoreTouch 标记，不动 tried——
    // 「太短不算尝试、不解锁辅助键」的既有口径不许被小结计数顺手改掉
    st[i].noScoreTouch = true;
    maybeSummary();
    clearTagline(i);
    const fb = els[i].fb;
    fb.className = 'spk-fb';
    fb.innerHTML = '<span class="spk-tooshort">说话时间太短</span>';
    fb.style.display = '';
    refreshHeight();
    if (capFlashTimer) clearTimeout(capFlashTimer);
    capFlashTimer = setTimeout(() => {
      capFlashTimer = null;
      if (st[i].best) renderResult(i, st[i].best);
      else if (st[i].lastResult && (st[i].lastResult.verdict === 'quality' || st[i].lastResult.verdict === 'silent')) renderQuality(i, st[i].lastResult);
      else showGuide(i);
    }, 1600);
  }
  // 备录阶段被松手打断：录音从未真正开始，按下时长 <0.4s 算误触闪提示，否则静默复位（标语按 tried 状态决定去留）
  function abortPrep(i) {
    const dur = Date.now() - pressAt;
    resetHoldUI(i);
    if (dur < 400) flashTooShort(i);
    else showGuide(i);
  }
  async function startRec(i) {
    const e = els[i];
    try {
      stopAllPlayback(); // 录音独占第一步（功能正确性）：按下瞬间先停一切在播的带读/回放/弱词并清态，
      // 否则手机外放的老师声音会串进接下来的采集、污染判定
      hideFb(i); // 标语/旧反馈先让位：录音一开始标语即消失（备录的短暂等待不另出文案）
      await ensureMic();
      await ensureCapture();
      if (!holdActive) { abortPrep(i); return; }
      const got = await waitFirstFrame(2500);
      if (!holdActive) { abortPrep(i); return; }
      if (!got) { resetHoldUI(i); renderQuality(i, { verdict: 'silent' }); return; }
      await new Promise(r => setTimeout(r, 350)); // 等采集链稳定，滴声前的一小段不计入（与旧链同口径）
      if (!holdActive) { abortPrep(i); return; }
      stopAllPlayback(); // 采集开始前的最后一道闸：备录期间万一有播放被起起来，这里再停干净
      chunks = [];
      collecting = true;
      recIdx = i;
      holdReady = true;
      beep(); // 滴声在真正开录这一刻：按下→备录→滴→开口
      if (swiper) swiper.allowTouchMove = false; // 录音中锁滑，别把正在录的句子滑走
      e.card.classList.add('active');
      els.forEach((x, k) => { if (k !== i) x.card.classList.add('dim'); });
      e.mic.classList.add('recording'); // 录音态只变粉底，麦克风字形不变
      showLiveRow(i); // 声波+计时+状态文案进反馈区顶部实时行；卡内旧波形/提示行从此不亮（反馈只此一处）
      syncBottomBar(); // 录音开始：辅助键进入锁定态（recIdx 已置位）
      recStartAt = Date.now();
      recUiTimer = setInterval(() => {
        if (recIdx < 0) return;
        const sec = Math.floor((Date.now() - recStartAt) / 1000);
        if (liveTimeEl) liveTimeEl.textContent = fmtRecTime(sec);
        if (sec >= REC_MAX_SEC) { stopRec(); return; } // 到点自动停止并送判（手指还按着也收）
        const remain = REC_MAX_SEC - sec;
        if (remain <= 10 && liveStatusEl) liveStatusEl.textContent = '还剩 ' + remain + ' 秒，松手结束';
      }, 200);
    } catch (err) {
      holdActive = false; holdReady = false;
      resetHoldUI(i);
      st[i].tried = true; // 按了录音但没启动也算一次尝试（与「没听清」同口径），别把孩子锁死在这一句
      showFb(i, 'sys', '<span class="spk-ftitle sys-t">🎤 录音没启动</span><br>' +
        (err && err.message ? err.message : err) + '。若是权限被拒，请在浏览器设置里允许麦克风后重试。');
      syncBottomBar();
    }
  }
  // 松手停止：先存本地样本 → 判定。太短容错（l 特别强调保留）：录音时长 <0.4s 一律不送判、
  // 不出结果、不算尝试，只闪提示——简化交互只砍了上滑取消，这条不动。
  function stopRec() {
    if (recIdx < 0 || !collecting) return;
    const i = recIdx;
    const dur = Date.now() - recStartAt;
    collecting = false;
    const ch = chunks || [];
    const sampleRate = capture ? capture.sampleRate : 16000;
    chunks = null; recIdx = -1; holdReady = false;
    if (recUiTimer) { clearInterval(recUiTimer); recUiTimer = null; }
    resetHoldUI(i);
    if (dur < 400) { flashTooShort(i); return; }
    const samples = PCM.resampleTo16k(PCM.concat(ch), sampleRate);
    st[i].lastSamples = samples;
    syncBottomBar(); // 本句录音已落盘：底栏「听我的」按 lastSamples 立即点亮（取代旧卡内 pill 的点亮逻辑）
    judge(i, samples);
  }

  /* ===== 课末汇总（S7）：有多少显示多少（2026-12-21 l 拍板，取代全有全无） =====
     计数口径：已读 = 有出分结果（best）；未判定 = 尝试过但无分数（没听清/未就绪/太短/跳过，
     含没点跳过就切走的）；还没读 = 从未尝试。一句都没尝试 → 占位；全部 done → 全量版式；
     其余 → 部分版式（🏁 本课小结 + 按实情拼的计数行，为 0 的段不显示）。
     调用点覆盖全部结果出口：renderResult/renderShort 置 done 后、renderQuality/
     renderNotReady、judge 等模型分支、flashTooShort、markDone（跳过）。 */
  function maybeSummary() {
    const nScored = st.filter(s => s.best).length;
    const nUnjudged = st.filter(s => !s.best && (s.tried || s.unjudged || s.noScoreTouch)).length;
    const nUntouched = st.length - nScored - nUnjudged;
    if (!nScored && !nUnjudged) { summaryPlaceholder(); refreshHeight(); return; }
    const totalStars = st.reduce((a, s) => a + (s.best ? starsOf(s.best.score) : 0), 0);
    const nPass = st.filter(s => s.best && s.best.verdict === 'pass').length;
    const nFail = st.filter(s => s.best && s.best.verdict === 'fail').length;
    let weakHtml = '', fluHtml = '';
    const seenW = new Set(), seenF = new Set();
    st.forEach((s, i) => {
      const r = s.best || s.lastResult;
      if (!r || !r.words) return;
      r.words.forEach((w, wi) => {
        if (!w.weak) return;
        const key = i + ':' + w.word;
        if (seenW.has(key)) return; seenW.add(key);
        weakHtml += '<span class="spk-sumweak" data-word="' + w.word + '" data-sent="' + i + '" data-wi="' + wi + '"><span class="spk-pic">▶</span> <b>' + w.word + '</b>（第' + (i + 1) + '句）<span class="spk-tag">' + (w.covered ? '没读清楚' : '漏掉啦') + '</span></span>';
      });
      (r.fluencyEvents || []).forEach(ev => {
        const key = i + ':' + ev.type + ':' + ev.word_index;
        if (seenF.has(key)) return; seenF.add(key);
        fluHtml += '<span class="spk-sumweak">' + fluText(ev) + '<span class="spk-tag">卡顿</span></span>';
      });
    });
    // 弱词区：全量版式维持旧口径（无弱词就报「没有弱词」）；部分版式只在真有出分时才敢报这句，
    // 一句都没出分（只有未判定）时整段不显示——没读出分不能说人家词都读清楚了
    const weakSecFull = weakHtml ? '<div class="spk-sumsec">本课弱词清单（点词听示范）</div>' + weakHtml
      : '<div class="spk-sumsec">本课没有弱词，每个词都读清楚了 👍</div>';
    const weakSec = weakHtml ? weakSecFull
      : (nScored ? '<div class="spk-sumsec">本课没有弱词，每个词都读清楚了 👍</div>' : '');
    const fluSec = fluHtml ? '<div class="spk-sumsec">流利度小提醒</div>' + fluHtml : '';
    const restartBtn = '<button class="spk-restart" id="spkRestart">再来一遍</button>';
    if (st.every(s => s.done)) {
      // 全部完成：维持原全量版式（未判定只数走了「先跳过」的，与旧口径一致）
      const nUnj = st.filter(s => s.unjudged && !s.best).length;
      summaryEl.innerHTML =
        '<div class="spk-sumtitle">🎉 今天读完啦</div>' +
        '<div class="spk-sumstars">' + '⭐'.repeat(Math.max(totalStars, 0)) + '</div>' +
        '<div class="spk-sumline">总星数 ' + totalStars + ' · 读过 ' + nPass + ' 句 · 再练 ' + nFail + ' 句' +
        (nUnj ? ' · 未判定 ' + nUnj + ' 句' : '') + '</div>' +
        weakSecFull + fluSec + restartBtn;
    } else {
      // 部分完成：计数行按实情拼，为 0 的段不显示
      const segs = ['总星数 ' + totalStars];
      if (nScored) {
        const sub = [];
        if (nPass) sub.push('读过 ' + nPass);
        if (nFail) sub.push('再练 ' + nFail);
        segs.push('已读 ' + nScored + ' 句' + (sub.length ? '（' + sub.join(' · ') + '）' : ''));
      }
      if (nUnjudged) segs.push('未判定 ' + nUnjudged + ' 句');
      if (nUntouched) segs.push('还没读 ' + nUntouched + ' 句');
      summaryEl.innerHTML =
        '<div class="spk-sumtitle">🏁 本课小结</div>' +
        '<div class="spk-sumstars">' + '⭐'.repeat(Math.max(totalStars, 0)) + '</div>' +
        '<div class="spk-sumline">' + segs.join(' · ') + '</div>' +
        weakSec + fluSec + restartBtn;
    }
    refreshHeight();
    summaryEl.querySelector('#spkRestart').addEventListener('click', () => { initState(); window.scrollTo({ top: 0, behavior: 'smooth' }); });
    summaryEl.querySelectorAll('.spk-sumweak[data-word]').forEach(ch => {
      ch.addEventListener('click', () => playWordDemo(ch.dataset.word, Number(ch.dataset.sent), Number(ch.dataset.wi), ch));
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
    refsReady() { return pronState === 'ready'; }, // 冒烟钩子旧名，语义已换成 Pronunciada 就绪
    pronState() { return pronState; },
    swiperIndex() { return swiper ? swiper.activeIndex : -1; },
  };

  initState();
})();
