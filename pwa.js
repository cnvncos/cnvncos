/* 主屏入口用：注册一个「零缓存」service worker。
 *
 * 为什么需要它：
 *   Android Chrome 判定一个站点「可安装」（真 App 窗口打开、而不是书签快捷方式）
 *   的条件之一，是页面注册了带 fetch 监听的 service worker。
 *   没有 SW 时，「添加到主屏幕」只是加了个书签，点开仍然是浏览器界面。
 *
 * 为什么不缓存：
 *   本站依赖 Supabase 与高德，离线本来就用不了；一旦缓存，改版后用户会长期
 *   拿到旧页面（连 Ctrl+F5 都刷不掉），这是比「离线可用」大得多的代价。
 *   所以 sw.js 故意不写任何 cache 逻辑，只做「存在」这一件事。
 *
 * 注册失败不影响页面任何功能（见 pwa.js）。
 */
(function () {
  if (!('serviceWorker' in navigator)) return;
  var h = location.hostname;
  var localOk = h === 'localhost' || h === '127.0.0.1' || h === '[::1]';
  if (location.protocol !== 'https:' && !localOk) return;   // file:// 等直接跳过，不留报错
  window.addEventListener('load', function () {
    navigator.serviceWorker
      .register('/sw.js', { scope: '/', updateViaCache: 'none' })
      .catch(function () { /* 静默失败 */ });
  });
})();
