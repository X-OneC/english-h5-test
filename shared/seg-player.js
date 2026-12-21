/* shared/seg-player.js — 精灵图单词/片段播放器（公共组件，迁移第一步试点，2026-12-21）
   设计依据：edu-products english-readalong/h5-template《公共组件设计-2026-12-21》§3.1。
   机制正本：跟读版 p001-flow（及原始 p001 页）的单词播放——精灵图 words.mp3 灌进
   专用 <audio> 元素预加载，点词时 seek 到「段首 - LEAD」落进段前静音间隙（解码
   预卷只吃静音、不吃首音节），50ms 轮询到段尾即停。本组件把这套机制原样收拢：
   每条精灵图一个专用元素、pad 即跟读版 LEAD 口径（由页面 create 时传入，两页
   共用一个定版数，不许各写一个），UI 状态经 onState(key, playing) 回调交回页面，
   页面自己的仲裁（speak 的 stopAllPlayback / 跟读的 playToken）保留不动。
   不认识课程数据、不碰判定。接口见设计文档 §3.1。 */
(function () {
  'use strict';
  function create(opts) {
    opts = opts || {};
    var pad = typeof opts.pad === 'number' ? opts.pad : 0.2;
    var onState = typeof opts.onState === 'function' ? opts.onState : function () {};
    var els = {};   // src -> 该精灵图的专用 Audio 元素（创建即 preload='auto'）
    var token = 0;  // 与跟读版 playToken 同职：作废在途的 seek 回调
    var cur = null; // { key, src, end, el }
    function elFor(src) {
      if (!els[src]) { var a = new Audio(); a.preload = 'auto'; a.src = src; els[src] = a; }
      return els[src];
    }
    function notify(key, on) { try { onState(key, on); } catch (e) { /* 回调异常不许拖垮播放 */ } }
    function halt() {
      token++;
      if (cur) { var k = cur.key; cur = null; notify(k, false); }
      Object.keys(els).forEach(function (s) { try { els[s].pause(); } catch (e) { /* 忽略 */ } });
    }
    function tryPlay(a) {
      var p = a.play();
      if (p) p.catch(function () { a.addEventListener('canplay', function () { a.play(); }, { once: true }); });
    }
    function seekPlay(a, t, tk) {
      var go = function () { if (tk !== token) return; a.currentTime = Math.max(0, t); tryPlay(a); };
      if (a.readyState >= 1) go(); else a.addEventListener('loadedmetadata', go, { once: true });
    }
    // 与跟读版 tick 同款：50ms 轮询，播到段尾 end 即停（段尾后是静音间隙，不串邻词）
    setInterval(function () { if (cur && els[cur.src] && els[cur.src].currentTime >= cur.end) halt(); }, 50);
    return {
      // 后来者优先：起播新段先停上一段（halt 内已通知旧 key 关闭）
      play: function (key, src, start, end) {
        halt();
        var a = elFor(src);
        cur = { key: key, src: src, end: end, el: a };
        a.onended = function () { if (cur && cur.el === a) halt(); };
        notify(key, true);
        seekPlay(a, start - pad, token);
      },
      stop: function () { halt(); },
      stopAll: function () { halt(); },
      isPlaying: function () { return !!(cur && els[cur.src] && !els[cur.src].paused); },
      preload: function (src) { elFor(src); },
    };
  }
  window.SegPlayer = { create: create };
})();
