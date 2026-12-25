/* shared/nocopy.js — 全站复制摩擦层（2026-12-25 l 定：产品页不给复制）
   覆盖 read 站三类页：口语页 speak、跟读页（正页 + flow）、书架页 combo。
   机制：document 级拦 contextmenu / copy / cut / dragstart / selectstart，
   桌面端再拦 Ctrl/Cmd+C / X / A；CSS 侧的 user-select / touch-callout 由各页
   全局 * 规则承担（模板层已同步），本文件是 JS 兜底（华为浏览器不认
   user-select 时靠 selectstart + contextmenu 掐掉选字与系统菜单）。
   边界：本站页面没有任何输入元素；inField 放行 input/textarea/可编辑区，
   以后真出现输入框也不误伤。只 preventDefault 这五类事件 + 三个快捷键，
   不碰 click / touch / scroll，滑动切句、点读、按钮、滚动不受影响。 */
(function () {
  'use strict';
  if (window.__SPK_NOCOPY__) return;
  window.__SPK_NOCOPY__ = true;
  function inField(ev) {
    var t = ev.target;
    return !!(t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable));
  }
  ['contextmenu', 'copy', 'cut', 'dragstart', 'selectstart'].forEach(function (type) {
    document.addEventListener(type, function (ev) {
      if (inField(ev)) return;
      ev.preventDefault();
    }, false);
  });
  document.addEventListener('keydown', function (ev) {
    if (inField(ev)) return;
    if (!(ev.ctrlKey || ev.metaKey) || ev.altKey) return;
    var k = (ev.key || '').toLowerCase();
    if (k === 'c' || k === 'x' || k === 'a') ev.preventDefault();
  }, false);
})();
