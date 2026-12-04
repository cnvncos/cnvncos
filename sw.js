/* 零缓存 service worker —— 只为了让站点满足「可安装」条件。
 *
 * 铁律：**不要**在这里加 cache / precache / 离线兜底。
 *   本站依赖 Supabase 与高德，离线无意义；加了缓存会导致发版后用户长期看旧页面。
 *   这个文件的唯一职责是「存在且有 fetch 监听」。
 */

self.addEventListener('install', function () {
  self.skipWaiting();
});

self.addEventListener('activate', function (event) {
  event.waitUntil(self.clients.claim());
});

// 空监听：不调用 respondWith，请求原样走网络，既不读也不写缓存
self.addEventListener('fetch', function () {});
