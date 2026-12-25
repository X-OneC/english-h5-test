// Pronunciada 模型组合预加载（l 2026-12-21 定版；2026-12-23 改分片续传）：
// ①跟读页/完整版路径停留时后台预下载（静默、saveData/2G 不抢流量），页面一打开就
//   起步（旧版等 requestIdleCallback 起步晚、整份下完才入缓存，中途切页全作废——
//   2026-12-23 日志实证：跟读页下了 13~16MB 中断、口语页又整份重下）；
// ②分片续传：每 4MB 一片、下完一片存一片（独立 chunks 缓存），跨页面/跨次打开
//   都能接着下；全部到齐后组装成整份写入主缓存，引擎按 URL 直接命中；
// ③口语页打开先查缓存，有则直接初始化、无则接着下并显示进度，下完自动初始化；
// ④只下一次：模型与语言包都进 Cache Storage（缓存名与 pronunciada 官方
//   WASM 包 index.mjs 内的 CACHE 常量对齐，createScorer 会直接命中）。
// 模型源：同源托管（2026-12-21 l 23:11 紧急修：HF 源国内下不动、真机卡 0%）。
// 模型文件就放在本脚本同目录的 models/ 下：页面能打开，模型就能下。
//（缓存按 URL 命中，换源后会重新下载一次，属预期）。
// 2026-12-23 接阿里云 OSS（l 拍板）：下载走 OSS 私有桶的 30 分钟签名地址
// （ECS 带宽实测 300–400KB/s、全程 2 分 45 秒，突破不了；OSS 目标 10–30 秒）。
// 关键解耦：缓存键与引擎取址永远用下面的规范 URL（MODEL_URL/BUNDLE_URL，
// 与旧版一字不变，老用户已缓存的 62MB 继续命中）；签名地址只在 loader
// 内部发网络请求用、绝不进 Cache Storage——引擎（vendor index.mjs 的
// download()）按传入 URL 原样查缓存，若把每次都不同的签名地址传给它，
// 「只下一次」会被打碎。领签失败自动回退规范 URL 同源直下（ECS 文件保留）。
'use strict';
(function () {
  var SCRIPT_BASE = (document.currentScript && document.currentScript.src)
    ? document.currentScript.src.replace(/[^/]*$/, '') : '';
  var MODEL_URL = SCRIPT_BASE + 'models/model.onnx';            // 约 52MB，全语言共用
  var BUNDLE_URL = SCRIPT_BASE + 'models/pronunciada-en.bin';    // 英语语言包
  var CACHE_NAME = 'pronunciada-1';                      // 与官方 index.mjs 的 CACHE 对齐，勿改
  var CHUNK_CACHE = 'pron-chunks-1';                     // 分片暂存（组装后清空）
  var CHUNK = 4 * 1024 * 1024;                           // 4MB 一片

  function urls() { return [MODEL_URL, BUNDLE_URL]; }

  // ===== OSS 签名取址（2026-12-23）：向 ECS 上的签名服务领短时地址 =====
  // 签名服务由 nginx 反代在站点根 /api/model-sign（RAM 角色签发、按 IP 限频）。
  // 必须用根绝对路径：旧版按脚本目录剥 speak/ 推导，在子目录部署（如
  // /test-v3/speak/）下会拼成 /test-v3/api/model-sign → 404、领签全废回退
  // ECS 慢速直下（2026-12-25 l 真机实锤：下载卡 5%）。
  var SIGN_API = '/api/model-sign';
  var SIGN_MARGIN = 5 * 60 * 1000;               // 过期前 5 分钟视为不可用
  var signCache = null;                          // {model:{url,size}, bundle:{url,size}, expiresAt(ms)}
  var signPromise = null;
  function getSign(force) {
    if (force) signCache = null;
    else if (signCache && signCache.expiresAt - Date.now() > SIGN_MARGIN) return Promise.resolve(signCache);
    if (signPromise) return signPromise;
    signPromise = (async function () {
      try {
        var resp = await fetch(SIGN_API, { mode: 'cors', credentials: 'omit' });
        if (!resp.ok) throw new Error('sign ' + resp.status);
        var j = await resp.json();
        if (!j.model || !j.model.url || !j.bundle || !j.bundle.url) throw new Error('sign shape');
        signCache = {
          model: j.model, bundle: j.bundle,
          expiresAt: j.expiresAt ? j.expiresAt * 1000 : Date.now() + 25 * 60 * 1000,
        };
        return signCache;
      } catch (e) { signCache = null; return null; }
      finally { signPromise = null; }
    })();
    return signPromise;
  }
  function signEntryFor(sign, url) {
    if (!sign) return null;
    return url === MODEL_URL ? sign.model : (url === BUNDLE_URL ? sign.bundle : null);
  }
  // 本次网络请求实际用的地址：有签名用签名，没有（服务未就绪/领签失败）回退规范 URL。
  async function downloadUrlFor(url, forceSign) {
    var entry = signEntryFor(await getSign(forceSign), url);
    if (entry) statSrc = 'oss';
    return entry ? entry.url : url;
  }

  // ===== 下载埋点（2026-12-23 l 令「自己想办法测试、或者埋点」）：下载结果以
  // 信标回传站点 /api/model-stat（nginx 单独记日志），Muse 读日志对账真实
  // 时长与来源，不再让用户开控制台配合测试。埋点失败绝不影响下载本身。
  var STAT_API = '/api/model-stat';   // 同 SIGN_API：根绝对路径，勿按脚本目录推导
  var statSrc = 'ecs';                       // 本页任一文件走过签名地址即记 oss
  var statSent = {};
  function stat(q) {
    if (statSent[q]) return; statSent[q] = 1;
    try {
      var u = STAT_API + '?' + q + '&ua=' + encodeURIComponent((navigator.userAgent || '').slice(0, 60));
      if (navigator.sendBeacon) navigator.sendBeacon(u);
      else fetch(u, { mode: 'no-cors', credentials: 'omit', keepalive: true }).catch(function () {});
    } catch (e) { /* 静默 */ }
  }
  // 签名服务回包里带的文件大小（部署时核定的常量）：省掉一次 HEAD，
  // 且 HEAD 一个 GET 签名地址在 OSS 上口径不稳，不依赖它。
  async function knownSize(url) {
    var entry = signEntryFor(await getSign(false), url);
    return entry && entry.size ? Number(entry.size) : 0;
  }
  // 分片缓存键必须用 query 不能用 fragment：Cache API 会剥掉 URL 的 # 片段，
  // 13 片会塌成同一个键互相覆盖（2026-12-23 本地实测：组装长度对不上）。
  function chunkKey(url, i) { return url + '?pronchunk=' + i; }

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
      stat('ev=hit');   // 命中也上报（stat 内部按页去重）：证明「只下一次」在真实访问里成立
      return true;
    } catch (e) { return false; }
  }

  // 写入后读回校验：put 不报错不等于落盘（配额回收/策略清理都会让 match 读不到）。
  // 读回长度对不上就打标「本环境不保留缓存」，避免每页重复预下载（2026-12-23）。
  // 大文件（>16MB）只验存在不整份读回（2026-12-23 review 修正）：整份读回
  // 要再占一份 52MB 内存，叠加组装缓冲与引擎加载，低端机峰值过高有被杀
  // 页面风险；大文件的完整性已由分片逐片长度校验 + 组装总长对账在写入前
  // 保证，这里防的是「put 静默没落盘」，存在性检查足够。
  async function verifyPut(cache, url, expectLen) {
    try {
      var hit = await cache.match(url);
      if (!hit) return false;
      if (expectLen > 16 * 1024 * 1024) return true;
      var buf = await hit.arrayBuffer();
      return buf.byteLength === expectLen;
    } catch (e) { return false; }
  }

  // 整份流式下载入主缓存（分片不可用时的回退路径：HEAD 失败/服务器不回 206）。
  // 返回 false = 本环境缓存不可用，调用方应停止缓存路径。
  async function fetchWhole(url, onProgress) {
    var cache;
    try { cache = await caches.open(CACHE_NAME); }
    catch (e) { markCacheBroken(); return false; }
    if (await cache.match(url)) {
      if (onProgress) onProgress(1, 1, url);
      return true;
    }
    var dl = await downloadUrlFor(url, false);
    var resp = await fetch(dl, { mode: 'cors', credentials: 'omit' });
    if (resp.status === 403 && dl !== url) {           // 签名过期：重领一次再下
      dl = await downloadUrlFor(url, true);
      resp = await fetch(dl, { mode: 'cors', credentials: 'omit' });
    }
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
    // 注意：gzip 托管下 content-length 是压缩后大小、流里是解压后字节，got 恒大于
    // total——完整性只看 got>=total（2026-12-22 定位的旧坑，勿改回 ===）。
    if (!total || got >= total) {
      try { await cache.put(url, new Response(out)); } catch (e) { markCacheBroken(); return false; }
      if (!(await verifyPut(cache, url, got))) { markCacheBroken(); return false; }
    }
    return true;
  }

  // 分片续传：缺哪片下哪片，每片落 chunks 缓存；全齐后组装进主缓存并清片。
  // onProgress(loadedBytes, totalBytes, url)，loaded 含此前已下好的片。
  async function fetchChunked(url, onProgress) {
    var main;
    try { main = await caches.open(CACHE_NAME); }
    catch (e) { markCacheBroken(); return false; }
    if (await main.match(url)) {
      if (onProgress) onProgress(1, 1, url);
      return true;
    }
    var total = await knownSize(url);                   // 签名回包带大小，免 HEAD
    var dl = await downloadUrlFor(url, false);          // 实际下载地址（签名或回退规范 URL）
    if (!total) {
      try {
        var hr = await fetch(dl, { method: 'HEAD', mode: 'cors', credentials: 'omit' });
        if (hr.ok) total = Number(hr.headers.get('content-length')) || 0;
      } catch (e) { /* HEAD 不通走回退 */ }
    }
    if (!total) return fetchWhole(url, onProgress);
    var cc;
    try { cc = await caches.open(CHUNK_CACHE); }
    catch (e) { markCacheBroken(); return false; }
    var n = Math.ceil(total / CHUNK), i, have = 0;
    var missing = [];
    for (i = 0; i < n; i++) {
      if (await cc.match(chunkKey(url, i))) have++;
      else missing.push(i);
    }
    if (onProgress) onProgress(Math.min(total, have * CHUNK), total, url);
    // 4 路并行下缺片（l 2026-12-23 定：压下载时长，目标 10–30 秒；单路顺序下
    // 吃不满带宽）。任一片回非 206 说明服务器不支持分片，停并行走整份回退。
    var CONC = 4, cursor = 0, fallback = false, broken = false;
    // 进度按字节实时报：整片完成才跳格的话，第一片落下前一直显示 0%，用户会
    // 以为卡死（2026-12-23 l 真机截图实锤：下了半分钟还 0%）。completed 是已
    // 落片字节，inflight 是各路在途字节，合计即实时进度。
    var completed = 0;
    for (i = 0; i < n; i++) { if (missing.indexOf(i) === -1) completed += Math.min(CHUNK, total - i * CHUNK); }
    var inflight = {};
    function report() {
      if (!onProgress) return;
      var sum = completed;
      for (var k in inflight) sum += inflight[k];
      onProgress(Math.min(total, sum), total, url);
    }
    var signRefreshed = false;                          // 一轮下载最多重领一次签名
    async function worker() {
      while (!fallback && !broken) {
        var idx = missing[cursor++];
        if (idx === undefined) return;
        var start = idx * CHUNK, end = Math.min(total, start + CHUNK) - 1;
        var range = { Range: 'bytes=' + start + '-' + end };
        var resp = await fetch(dl, { headers: range, mode: 'cors', credentials: 'omit' });
        if (resp.status === 403 && dl !== url && !signRefreshed) {
          // 签名在下载途中过期：重领后只重试本片，分片键按规范 URL 不受影响
          signRefreshed = true;
          dl = await downloadUrlFor(url, true);
          resp = await fetch(dl, { headers: range, mode: 'cors', credentials: 'omit' });
        }
        if (resp.status !== 206) { fallback = true; return; }
        var buf;
        if (resp.body && resp.body.getReader) {
          var reader = resp.body.getReader(), parts = [], got = 0;
          for (;;) {
            var r = await reader.read();
            if (r.done) break;
            parts.push(r.value); got += r.value.length;
            inflight[idx] = got; report();
          }
          var out = new Uint8Array(got), at2 = 0;
          parts.forEach(function (p) { out.set(p, at2); at2 += p.length; });
          buf = out.buffer;
        } else {
          buf = await resp.arrayBuffer();
        }
        delete inflight[idx];
        if (buf.byteLength !== end - start + 1) throw new Error('chunk size mismatch ' + url + ' #' + idx);
        try { await cc.put(chunkKey(url, idx), new Response(buf)); }
        catch (e) { broken = true; return; }
        have++;
        completed += buf.byteLength;
        report();
      }
    }
    var workers = [];
    for (i = 0; i < Math.min(CONC, missing.length); i++) workers.push(worker());
    await Promise.all(workers);
    if (broken) { markCacheBroken(); return false; }
    if (fallback) return fetchWhole(url, onProgress);   // 不支持分片，回退整份
    var out = new Uint8Array(total), at = 0;
    for (i = 0; i < n; i++) {
      var hit = await cc.match(chunkKey(url, i));
      if (!hit) throw new Error('chunk lost ' + url + ' #' + i);
      var b = new Uint8Array(await hit.arrayBuffer());
      out.set(b, at); at += b.byteLength;
    }
    if (at !== total) throw new Error('assemble mismatch ' + url);
    try { await main.put(url, new Response(out)); } catch (e) { markCacheBroken(); return false; }
    if (!(await verifyPut(main, url, total))) { markCacheBroken(); return false; }
    for (i = 0; i < n; i++) { try { await cc.delete(chunkKey(url, i)); } catch (e) { /* 忽略 */ } }
    if (onProgress) onProgress(total, total, url);
    return true;
  }

  // 两文件顺序下载并聚合进度：onProgress(frac 0..1)
  // 缓存留不住的环境直接返回 false 不下网络（口语页改走引擎内存下载，只在真用时下一次）。
  async function ensureCached(onProgress) {
    if (cacheBroken()) return false;
    await persistStorage();
    if (await cached()) { stat('ev=hit'); return true; }   // 已缓存：记一次命中，不走网络
    var statT0 = Date.now();
    var done = 0;
    var per = {};
    function agg(url, loaded, total) {
      per[url] = total > 0 ? Math.min(1, loaded / total) : 0;
      // 总进度 = 两文件各自完成率之和 / 文件数。旧公式又加了一遍 done，
      // 第二个文件下到 44% 时总进度报出 122%（2026-12-23 l 真机实锤）。
      var sum = 0;
      urls().forEach(function (u) { sum += per[u] || 0; });
      if (onProgress) onProgress(Math.min(1, sum / urls().length));
    }
    for (var i = 0; i < urls().length; i++) {
      var ok = await fetchChunked(urls()[i], function (l, t, u) { agg(u, l, t); });
      if (!ok) return false;
      done++;
    }
    if (onProgress) onProgress(1);
    var okAll = await cached();
    if (okAll) stat('ev=done&sec=' + ((Date.now() - statT0) / 1000).toFixed(1) + '&src=' + statSrc);
    return okAll;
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
  // 6 分钟内两整份 52MB 并行重下）。锁的释放方式见 acquireDownload。
  // 分片续传后锁的语义放宽：持锁页关掉，下一页凭已存分片接着下，不浪费。
  var LOCK_KEY = 'pron-dl-lock';
  function dropLock() { try { localStorage.removeItem(LOCK_KEY); } catch (e) { /* 忽略 */ } }
  // 取下载锁，成功返回释放函数、被占用返回 null（Promise）。
  // 优先 Web Locks：页面关掉锁自动释放——旧版时间戳锁关页不释放，重开的页面
  // 被自己留下的锁挡满 10 分钟、续传无从谈起（2026-12-23 本地实测实锤）。
  // 不支持 Web Locks 的环境回退时间戳锁：25 秒过期 + 8 秒心跳续期，关页后
  // 最多 25 秒下一页就能接上。
  function acquireDownload() {
    if (navigator.locks && navigator.locks.request) {
      return new Promise(function (resolve) {
        var settled = false;
        navigator.locks.request(LOCK_KEY, { ifAvailable: true }, function (lock) {
          if (!lock) { settled = true; resolve(null); return Promise.resolve(); }
          return new Promise(function (holdRelease) {
            settled = true;
            resolve(function () { holdRelease(); });
          });
        }).catch(function () { if (!settled) resolve(null); });
      });
    }
    try {
      var t = Number(localStorage.getItem(LOCK_KEY) || 0);
      if (t && Date.now() - t < 25 * 1000) return Promise.resolve(null);
      localStorage.setItem(LOCK_KEY, String(Date.now()));
      var iv = setInterval(function () {
        try { localStorage.setItem(LOCK_KEY, String(Date.now())); } catch (e) { /* 忽略 */ }
      }, 8000);
      return Promise.resolve(function () { clearInterval(iv); dropLock(); });
    } catch (e) {
      return Promise.resolve(function () { /* 无痕等环境：无锁直下 */ });
    }
  }

  // 预加载（跟读页用）：无口语入口直接不下；静默失败；省流模式/2G 跳过。
  // 起步时机（2026-12-23 改）：页面 load 后约 0.8 秒就开下——旧版等空闲回调，
  // 跟读页停留时间本就不长，等空闲等于没下完就走人。
  function preload() {
    try {
      if (cacheBroken()) return;
      if (!hasSpeakEntry()) return;
      var conn = navigator.connection || {};
      if (conn.saveData) return;
      if (/2g/.test(conn.effectiveType || '')) return;
      cached().then(function (has) {
        if (has) return;
        var started = false;
        var attempt = function (n) {
          acquireDownload().then(function (release) {
            if (!release) {
              // 别的页面正在下：30 秒后回看，还没齐就接手（对方可能已关页）
              if (n < 2) setTimeout(function () {
                cached().then(function (h) { if (!h) attempt(n + 1); });
              }, 30000);
              return;
            }
            ensureCached(null).then(release, release);
          });
        };
        var run = function () {
          if (started) return; started = true;
          attempt(0);
        };
        if (document.readyState === 'complete') setTimeout(run, 800);
        else window.addEventListener('load', function () { setTimeout(run, 800); });
        // 兜底：load 事件异常不来时 6 秒后也起步（分片不怕重复起步，缺片才下）
        setTimeout(run, 6000);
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
    getSign: getSign,
    pillShow: pillShow, pillHide: pillHide, pillError: pillError,
  };
})();
