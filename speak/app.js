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
  // 2026-12-25 华为浏览器点不中修复：监听同时绑 wrap 与圆键（命中目标可能是键内 svg 或
  // ::after 扩出的命中圈，一律以 currentTarget 捕获指针校正）；底栏三键 pointerdown
  // 一律 preventDefault、话筒键再加 touchstart preventDefault、底栏整体禁 contextmenu，
  // 掐掉长按选字/系统菜单抢手势（华为浏览器不认 user-select 的 JS 兜底，与 shared/nocopy.js
  // 的 document 级 selectstart 拦截双保险）。另加点按录音兜底（见 releaseHold），长按主路径不动。
  const micWrap = document.getElementById('spkMicWrap');
  function endTapRec() {
    if (!tapRec) return;
    tapRec = false; tapArm = false; holdActive = false;
    if (recIdx !== -1) stopRec(); // 与长按同口径收尾：时长达标送判、太短闪提示
  }
  if (micBtn) {
    // 同一次物理按下会沿 micBtn → micWrap 冒泡触发两次 onMicDown（结束点按态的那次尤其致命：
    // 第一遍 endTapRec 清空守卫标志后，第二遍会把新录音又启起来），按 pointerId+timeStamp 去重
    let lastDownKey = '', lastUpKey = '';
    const onMicDown = (ev) => {
      const key = ev.pointerId + '@' + ev.timeStamp;
      if (key === lastDownKey) return;
      lastDownKey = key;
      if (!els || curIdx >= els.length) return;
      ev.preventDefault();
      if (tapRec) { endTapRec(); return; } // 点按态录音中：这次点按 = 结束送判，不启新录音
      if (recIdx !== -1 || holdActive) return;
      try { ev.currentTarget.setPointerCapture(ev.pointerId); } catch (e) { /* 不支持捕获时靠两个元素自身的事件兜底 */ }
      try { if (navigator.vibrate) navigator.vibrate(10); } catch (e) { /* iOS 不支持震动，静默跳过 */ }
      pressAt = Date.now();
      holdActive = true; holdReady = false;
      startRec(curIdx);
    };
    const releaseHold = (ev) => {
      if (ev && ev.pointerId !== undefined) { // 与 onMicDown 同口径去重，防冒泡两遍把点按武装状态翻倍处理
        const key = ev.pointerId + '@' + ev.timeStamp;
        if (key === lastUpKey) return;
        lastUpKey = key;
      }
      if (tapRec) return; // 点按态：松手不收尾，等下一次点按结束
      if (!holdActive) return;
      holdActive = false;
      if (holdReady && recIdx !== -1) { stopRec(); return; }
      // 备录阶段就松手（还没真正开录）：一次完整短点按（<300ms）转点按录音兜底——
      // 重新置 holdActive 让 startRec 的等待点放行，真开录时转入点按态（startRec 内处理）；
      // 非短点按维持原路径：startRec 在等待点检查 holdActive，自行走中止/太短路径
      if (Date.now() - pressAt < 300) { tapArm = true; holdActive = true; }
    };
    [micBtn, micWrap].forEach((el) => {
      if (!el) return;
      el.addEventListener('pointerdown', onMicDown);
      el.addEventListener('pointerup', releaseHold);
      el.addEventListener('pointercancel', releaseHold);
      el.addEventListener('contextmenu', (ev) => ev.preventDefault()); // 长按不许弹系统菜单
      // 话筒只走 Pointer Events、不用 click：touchstart 一并 preventDefault 掐掉触摸默认手势；
      // 两侧键靠 click 触发，只做 pointerdown 层（click 不受其影响），不碰 touchstart 防误伤
      el.addEventListener('touchstart', (ev) => { if (ev.cancelable) ev.preventDefault(); }, { passive: false });
    });
  }
  // 底栏其余两键 pointerdown preventDefault（不影响各自 click 逻辑），底栏整体禁系统菜单
  [listenBtn, mineBtn].forEach((b) => { if (b) b.addEventListener('pointerdown', (ev) => ev.preventDefault()); });
  const bottomBar = document.getElementById('spkBottomBar');
  if (bottomBar) bottomBar.addEventListener('contextmenu', (ev) => ev.preventDefault());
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

  /* ===== 服务端判定（2026-12-25 l 拍板上线，取代端侧 Pronunciada）：
     录音 → POST /api/judge/v1/judge → 服务端 Pronunciada 出分（与原端侧同
     口径：官方 scores + 内容门 + 完整度闸门，原型已验 kid 五句逐项差 0）。
     端侧模型下载链整体下线：页面不再加载 pron-loader/评分模型，不再有
     「未就绪/先存后判」状态。失败口径守红线：网络/服务异常 → 明确报错 +
     可重试（renderServerError），宁可不出分、不许假分、绝不切任何本地引擎。 ===== */
  const JUDGE_API = '/api/judge/v1/judge';
  const JUDGE_TIMEOUT_MS = 20000; // 规格客户端超时：服务端排队截止 8s，留足网络余量
  function newRequestId() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return 'h5-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  }
  async function judgeRemote(i, samples) {
    const fd = new FormData();
    fd.append('audio', new Blob([PCM.encodeWav16(samples)], { type: 'audio/wav' }), 'rec.wav');
    fd.append('lesson_id', lessonId);
    fd.append('sentence_index', String(i));
    fd.append('text', L.sentences[i].en);
    fd.append('request_id', newRequestId());
    fd.append('client', 'h5');
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), JUDGE_TIMEOUT_MS);
    try {
      const resp = await fetch(JUDGE_API, { method: 'POST', body: fd, signal: ctl.signal });
      const data = await resp.json().catch(() => null);
      if (!resp.ok || !data || typeof data.score !== 'number') {
        const code = data && data.error && data.error.code ? data.error.code : ('HTTP ' + resp.status);
        throw new Error('judge failed: ' + code);
      }
      if (!Array.isArray(data.fluencyEvents)) data.fluencyEvents = [];
      if (!Array.isArray(data.words)) data.words = [];
      return data;
    } finally {
      clearTimeout(timer);
    }
  }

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
  }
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
  // 判定服务异常态（2026-12-25 服务端判定上线，取代原「未就绪」态）：
  // 网络/服务异常时只出这个状态——明确报错 + 重试入口，不出任何分数、
  // 不切任何其他引擎。录音还在本句 lastSamples 里，重判不用重录。
  function renderServerError(i) {
    setChip(i, '未判定', 'sys');
    showFb(i, 'sys',
      '<span class="spk-ftitle sys-t">☁️ 评分服务连不上</span><br>网络或服务出了点问题，这次没有出分。你的录音还在，可以再判一次。' +
      btnsHtml([{ act: 'rejudge', txt: '用刚才的录音再判一次', cls: 'sysb' }, { act: 'skip', txt: '先跳过', cls: 'ghostb' }]));
    wireBtns(i, {
      rejudge: () => { if (st[i].lastSamples) judge(i, st[i].lastSamples); },
      skip: () => markDone(i, 'unjudged'),
    });
    syncBottomBar(); // 异常也算一次尝试：辅助键随 tried 立即解锁
    maybeSummary(); // 结果出口全覆盖：未判定一出，小结计数即时刷新
  }

  /* ===== 判定（服务端 Pronunciada：录音上传 → 服务端出分 → 同形渲染） ===== */
  function judge(i, samples) {
    st[i].lastSamples = samples;
    st[i].tried = true; // 走到判定这一步即算「尝试过」：此后任何出口（出分/没听清/服务异常）都解锁辅助键
    let peak = 0;
    for (let k = 0; k < samples.length; k++) { const a = Math.abs(samples[k]); if (a > peak) peak = a; }
    if (samples.length < 4000 || peak < 0.001) { renderQuality(i, { verdict: 'silent' }); return; }
    setChip(i, '老师正在听…', 'sys');
    showFb(i, 'sys', '<span class="spk-ftitle sys-t">👂 老师正在听…</span>');
    syncBottomBar();
    judgeRemote(i, samples).then(r => {
      st[i].lastResult = r;
      // l 2026-12-21 定：重新读就重新识别判断，最新一次为准（覆盖旧成绩，汇总同步按最新一次）
      st[i].best = r;
      renderResult(i, r);
    }).catch(() => {
      renderServerError(i); // 红线：异常只报错可重试，绝不假出分
    });
  }
  /* ===== 录音链（与 speak-test-zh 同款已真机验证链；触发层 2026-12-21 改长按） ===== */
  let micStream = null, capture = null, collecting = false, chunks = null;
  let recIdx = -1, waiters = [], lastLevelAt = 0, recStartAt = 0;
  // 长按状态机：holdActive=手指还按着；holdReady=已真正开录（滴声已响）；pressAt=按下时刻（备录阶段中止按它判太短）
  let holdActive = false, holdReady = false, pressAt = 0, recUiTimer = null, capFlashTimer = null;
  // 点按录音兜底（2026-12-25）：tapArm=短点按已武装、备录放行中；tapRec=点按态录音中（再点一下话筒结束送判）
  let tapArm = false, tapRec = false;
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
      if (!got) { tapArm = false; resetHoldUI(i); renderQuality(i, { verdict: 'silent' }); return; }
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
      if (tapArm) { // 短点按转点按态：手指已经离开，状态文案明示如何结束（区别于长按的「松开结束」）
        tapArm = false; tapRec = true;
        if (liveStatusEl) liveStatusEl.textContent = '点按录音中 · 再点一下话筒结束';
      }
      syncBottomBar(); // 录音开始：辅助键进入锁定态（recIdx 已置位）
      recStartAt = Date.now();
      recUiTimer = setInterval(() => {
        if (recIdx < 0) return;
        const sec = Math.floor((Date.now() - recStartAt) / 1000);
        if (liveTimeEl) liveTimeEl.textContent = fmtRecTime(sec);
        if (sec >= REC_MAX_SEC) { tapRec = false; tapArm = false; stopRec(); return; } // 到点自动停止并送判（手指还按着也收）
        const remain = REC_MAX_SEC - sec;
        if (remain <= 10 && liveStatusEl) liveStatusEl.textContent = tapRec ? '还剩 ' + remain + ' 秒，再点一下话筒结束' : '还剩 ' + remain + ' 秒，松手结束';
      }, 200);
    } catch (err) {
      holdActive = false; holdReady = false; tapArm = false; tapRec = false;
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
     renderServerError、flashTooShort、markDone（跳过）。 */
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
    refsReady() { return true; }, // 冒烟钩子旧名：服务端判定无端侧就绪态，恒 true
    pronState() { return 'server'; }, // 冒烟钩子旧名：判定已转服务端
    swiperIndex() { return swiper ? swiper.activeIndex : -1; },
  };

  initState();
})();
