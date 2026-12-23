// Pronunciada 模型组合预加载（l 2026-12-21 定版）：
// ①跟读页/完整版路径停留时后台低优先级预下载（静默、saveData/2G 不抢流量）；
// ②口语页打开先查缓存，有则直接初始化、无则立刻下载并显示进度，下完自动初始化；
// ③只下一次：模型与语言包都进 Cache Storage（缓存名与 pronunciada 官方
//   WASM 包 index.mjs 内的 CACHE 常量对齐，createScorer 会直接命中）。
// 模型源：同源托管（2026-12-21 l 23:11 紧急修：HF 源国内下不动、真机卡 0%）。
// 模型文件就放在本脚本同目录的 models/ 下（随仓库走 GitHub Pages 同源）：
// 页面能打开，模型就能下。源仍是常量：备案后迁自有 CDN 只改下面两行
//（缓存按 URL 命中，换源后会重新下载一次，属预期）。
'use strict';
(function () {
  var SCRIPT_BASE = (document.currentScript && document.currentScript.src)
    ? document.currentScript.src.replace(/[^/]*$/, '') : '';
  var MODEL_URL = SCRIPT_BASE + 'models/model.onnx';            // 约 52MB，全语言共用
  var BUNDLE_URL = SCRIPT_BASE + 'models/pronunciada-en.bin';    // 英语语言包
  var CACHE_NAME = 'pronunciada-1';                      // 与官方 index.mjs 的 CACHE 对齐，勿改

  function urls() { return [MODEL_URL, BUNDLE_URL]; }

  // 缓存留不住的环境（配额/浏览器策略清缓存等）：写入后读回校验，写不进就打标，
  // 24 小时内不再反复下载烧流量（2026-12-23 主窗口急件：l 反馈「一直在下」）。
  var BROKEN_KEY = 'pron-cache-broken';
  function cacheBroken() {
    try { var t = Number(localStorage.getItem(BROKEN_KEY) || 0); return !!t && (Date.now() - t < 24 * 3600 * 1000); }
    catch (e) { return false; }
  }
  function markCacheBroken() { try { localStorage.setItem(BROKEN_KEY, String(Date.now())); } catch (e) { /* 无痕模式等 */ } }
  async function persistStorage() {
    try { if (navigator.storage && navigator.storage.persist) await navigator.storage.persist(); } catch (e) { /* 不支持则跳过 */ }
  }

  async function cached() {
    try {
      var cache = await caches.open(CACHE_NAME);
      for (var i = 0; i < urls().length; i++) {
        if (!(await cache.match(urls()[i]))) return false;
      }
      return true;
    } catch (e) { return false; }
  }

  // 写入后读回校验：put 不报错不等于落盘（配额回收/策略清理都会让 match 读不到）。
  // 读回长度对不上就打标「本环境不保留缓存」，避免每页重复预下载（2026-12-23）。
  async function verifyPut(cache, url, expectLen) {
    try {
      var hit = await cache.match(url);
      if (!hit) return false;
      var buf = await hit.arrayBuffer();
      return buf.byteLength === expectLen;
    } catch (e) { return false; }
  }

  // 把一个文件下进缓存（已有则跳过）；onProgress(loaded,total) 按字节汇报（两文件合计由调用方聚合）
  // 返回 false = 本环境缓存不可用（caches 缺失/写入读回失败），调用方应停止缓存路径。
  async function fetchToCache(url, onProgress) {
    var cache;
    try { cache = await caches.open(CACHE_NAME); }
    catch (e) { markCacheBroken(); return false; }
    if (await cache.match(url)) {
      if (onProgress) onProgress(1, 1, url);
      return true;
    }
    var resp = await fetch(url, { mode: 'cors', credentials: 'omit' });
    if (!resp.ok) throw new Error('download ' + url + ' -> ' + resp.status);
    var total = Number(resp.headers.get('content-length')) || 0;
    if (!resp.body || !resp.body.getReader) {
      var buf = await resp.arrayBuffer();
      try { await cache.put(url, new Response(buf)); } catch (e) { markCacheBroken(); return false; }
      if (!(await verifyPut(cache, url, buf.byteLength))) { markCacheBroken(); return false; }
      if (onProgress) onProgress(buf.byteLength, total || buf.byteLength, url);
      return true;
    }
    var reader = resp.body.getReader();
    var parts = [], got = 0;
    for (;;) {
      var r = await reader.read();
      if (r.done) break;
      parts.push(r.value); got += r.value.length;
      if (onProgress) onProgress(got, total, url);
    }
    var out = new Uint8Array(got), at = 0;
    parts.forEach(function (p) { out.set(p, at); at += p.length; });
    // 注意：GitHub Pages 对模型文件开 gzip，content-length 是压缩后大小、流里是
    // 解压后字节，got 恒大于 total——旧条件 got===total 永不成立、缓存永远写不进，
    // 导致每次打开都重下（2026-12-22 l 实测+复现后定位）。完整性只看 got>=total。
    if (!total || got >= total) {
      try { await cache.put(url, new Response(out.slice())); } catch (e) { markCacheBroken(); return false; }
      if (!(await verifyPut(cache, url, got))) { markCacheBroken(); return false; }
    }
    return true;
  }

  // 两文件顺序下载并聚合进度：onProgress(frac 0..1)
  // 缓存留不住的环境直接返回 false 不下网络（口语页改走引擎内存下载，只在真用时下一次）。
  async function ensureCached(onProgress) {
    if (cacheBroken()) return false;
    await persistStorage();
    var done = 0;
    var per = {};
    function agg(url, loaded, total) {
      per[url] = total > 0 ? Math.min(1, loaded / total) : 0;
      var sum = 0, n = 0;
      urls().forEach(function (u) { if (per[u] != null) { sum += per[u]; n++; } });
      if (onProgress) onProgress(n ? (done + sum) / urls().length : 0);
    }
    for (var i = 0; i < urls().length; i++) {
      var ok = await fetchToCache(urls()[i], function (l, t, u) { agg(u, l, t); });
      if (!ok) return false;
      done++;
    }
    if (onProgress) onProgress(1);
    return cached();
  }

  // 页面有没有口语版入口（l 2026-12-21 定）：有入口才预下载——完整版跟读页带
  // 入口、用户大概率会点进去；拆卖的纯跟读版没有入口，不白耗用户 52MB 流量。
  // 判断读页面本身：指向口语页的链接（href 含 speak/）或显式标记
  // [data-spk-entry] / window.SPK_ENTRY，不写死页面名单。
  function hasSpeakEntry() {
    try {
      if (window.SPK_ENTRY) return true;
      if (document.querySelector('[data-spk-entry]')) return true;
      var links = document.querySelectorAll('a[href]');
      for (var i = 0; i < links.length; i++) {
        var h = links[i].getAttribute('href') || '';
        if (/(^|\/)speak\/?($|\?)/.test(h)) return true;
      }
      return false;
    } catch (e) { return false; }
  }

  // 跨页面下载锁：多个跟读页同时开着时只让一个下，其余跳过（日志实证：同机
  // 6 分钟内两整份 52MB 并行重下）。锁 10 分钟过期，防一页关掉后锁死。
  var LOCK_KEY = 'pron-dl-lock';
  function takeLock() {
    try {
      var t = Number(localStorage.getItem(LOCK_KEY) || 0);
      if (t && Date.now() - t < 10 * 60 * 1000) return false;
      localStorage.setItem(LOCK_KEY, String(Date.now()));
      return true;
    } catch (e) { return true; }
  }
  function dropLock() { try { localStorage.removeItem(LOCK_KEY); } catch (e) { /* 忽略 */ } }

  // 预加载（跟读页用）：无口语入口直接不下；低优先级、静默失败；省流模式/2G 跳过
  function preload() {
    try {
      if (cacheBroken()) return;
      if (!hasSpeakEntry()) return;
      var conn = navigator.connection || {};
      if (conn.saveData) return;
      if (/2g/.test(conn.effectiveType || '')) return;
      cached().then(function (has) {
        if (has) return;
        if (!takeLock()) return;
        var run = function () { ensureCached(null).then(dropLock, dropLock); };
        if ('requestIdleCallback' in window) requestIdleCallback(run, { timeout: 8000 });
        else setTimeout(run, 3000);
      });
    } catch (e) { /* 静默 */ }
  }

  // 口语页进度条：JS 注入的悬浮小条（不改页面布局/样式文件），只在下载期间出现
  function pill() {
    var el = document.getElementById('pron-pill');
    if (el) return el;
    el = document.createElement('div');
    el.id = 'pron-pill';
    el.setAttribute('style', 'position:fixed;left:50%;transform:translateX(-50%);bottom:18px;z-index:9999;' +
      'background:rgba(30,30,30,.88);color:#fff;font-size:13px;line-height:1.5;padding:8px 14px;' +
      'border-radius:999px;max-width:88vw;text-align:center;');
    document.body.appendChild(el);
    return el;
  }
  function pillShow(text) { var el = pill(); el.style.display = ''; el.textContent = text; }
  function pillHide() { var el = document.getElementById('pron-pill'); if (el) el.style.display = 'none'; }
  function pillError(onRetry) {
    var el = pill();
    el.style.display = '';
    el.innerHTML = '';
    var span = document.createElement('span');
    span.textContent = '评分模型下载失败，请重试。';
    var btn = document.createElement('button');
    btn.textContent = '重试下载';
    btn.setAttribute('style', 'margin-left:8px;font-size:13px;padding:2px 10px;border-radius:999px;border:0;background:#fff;color:#222;');
    btn.addEventListener('click', function () { pillHide(); onRetry && onRetry(); });
    el.appendChild(span); el.appendChild(btn);
  }

  window.PronLoader = {
    MODEL_URL: MODEL_URL, BUNDLE_URL: BUNDLE_URL, CACHE_NAME: CACHE_NAME,
    cached: cached, ensureCached: ensureCached, preload: preload, hasSpeakEntry: hasSpeakEntry, cacheBroken: cacheBroken,
    pillShow: pillShow, pillHide: pillHide, pillError: pillError,
  };
})();
