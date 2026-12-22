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

  async function cached() {
    try {
      var cache = await caches.open(CACHE_NAME);
      for (var i = 0; i < urls().length; i++) {
        if (!(await cache.match(urls()[i]))) return false;
      }
      return true;
    } catch (e) { return false; }
  }

  // 把一个文件下进缓存（已有则跳过）；onProgress(loaded,total) 按字节汇报（两文件合计由调用方聚合）
  async function fetchToCache(url, onProgress) {
    var cache = await caches.open(CACHE_NAME);
    if (await cache.match(url)) {
      if (onProgress) onProgress(1, 1, url);
      return true;
    }
    var resp = await fetch(url, { mode: 'cors', credentials: 'omit' });
    if (!resp.ok) throw new Error('download ' + url + ' -> ' + resp.status);
    var total = Number(resp.headers.get('content-length')) || 0;
    if (!resp.body || !resp.body.getReader) {
      var buf = await resp.arrayBuffer();
      await cache.put(url, new Response(buf));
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
      try { await cache.put(url, new Response(out.slice())); } catch (e) { /* 配额不足：本次不用缓存 */ }
    }
    return true;
  }

  // 两文件顺序下载并聚合进度：onProgress(frac 0..1)
  async function ensureCached(onProgress) {
    var done = 0;
    var per = {};
    function agg(url, loaded, total) {
      per[url] = total > 0 ? Math.min(1, loaded / total) : 0;
      var sum = 0, n = 0;
      urls().forEach(function (u) { if (per[u] != null) { sum += per[u]; n++; } });
      if (onProgress) onProgress(n ? (done + sum) / urls().length : 0);
    }
    for (var i = 0; i < urls().length; i++) {
      await fetchToCache(urls()[i], function (l, t, u) { agg(u, l, t); });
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

  // 预加载（跟读页用）：无口语入口直接不下；低优先级、静默失败；省流模式/2G 跳过
  function preload() {
    try {
      if (!hasSpeakEntry()) return;
      var conn = navigator.connection || {};
      if (conn.saveData) return;
      if (/2g/.test(conn.effectiveType || '')) return;
      cached().then(function (has) {
        if (has) return;
        var run = function () { ensureCached(null).catch(function () { /* 静默 */ }); };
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
    cached: cached, ensureCached: ensureCached, preload: preload, hasSpeakEntry: hasSpeakEntry,
    pillShow: pillShow, pillHide: pillHide, pillError: pillError,
  };
})();
