/* 主屏入口 + 三页「⋯ 更多」菜单。
 *
 * ── SW ──
 *   Android Chrome 判定「可安装」的条件之一是注册带 fetch 监听的 SW。
 *   本站依赖 Supabase / 高德，离线用不了；sw.js 故意零缓存，避免发版后
 *   用户长期拿到旧页面（连 Ctrl+F5 都刷不掉）。
 *
 * ── 「更多设置」菜单 ──
 *   三页右上角常驻一个文字按钮「更多设置」（桌面/手机都显示）。
 *   全站开关「二次确认（防止误删）」永远在第一项，读写 common.js 的
 *   cos_settings_v1，三页共用；新页面只要引 common.js + pwa.js 即自动获得。
 *   其余菜单项来自原按钮（DOM 保留并隐藏）：既有事件绑定在原节点上，
 *   真删会连带坏掉。菜单项点击时 .click() 原按钮，文案每次打开现读，
 *   所以「隐藏↔显示」会跟着状态变；布局项文案固定「切换布局」。点完自动关菜单。
 *   日历：切换布局、一列/二列（互斥只显示能切的那个）、隐藏日历/清单
 *        （沿用原互斥）、导出/导入/清空(红)。
 *   手机端日历：省掉一列/二列、隐藏日历/清单（手机版固定单列 + 抽屉清单，
 *        那两组按钮本来就被 CSS 隐藏，放菜单里点了也没效果）。
 *   首页 / 地图：除全站开关外只有手机端「加到主屏」（桌面与 App 内都不给）。
 *
 * ── 主屏入口显示条件 ──
 *   只在「手机设备 + 手机版布局」给入口：桌面浏览器打开（非触屏）不给，
 *   日历手动切到电脑布局也不给（用户 2026-12-05 拍板）。
 *   App 内（Capacitor WebView，Capacitor.isNativePlatform()）一律不给
 *   （用户 2026-12-14 拍板）：App 本身就是装好的，再加主屏没意义。
 *   设备判定沿用日历 detectDeviceClass 口径：触屏 + screen.width<700；
 *   非触屏一律电脑，窗口拉窄不误判。
 *
 * ── 主屏按钮行为 ──
 *   未添加 → 二次确认 → 系统安装框 / iOS 图文引导 / 其他浏览器图文引导；
 *   已添加 → 弹切换框「取消标记 / 重新添加」（用户 2026-12-05 拍板）：
 *     浏览器不给查询/删除主屏图标的接口，网页只能清自己的标记，
 *     真删图标要用户在桌面长按手动删；切换框里明确说明这一点。
 *   判断「已添加」只能近似：本机标记 + 是否 App 全屏。已知边界：只装了
 *   「cos小工具」时从 App 内进日历页会误判（浏览器无查询接口）。
 */
(function () {
  /* ───────── 一、service worker ───────── */
  (function registerSw() {
    if (!('serviceWorker' in navigator)) return;
    var h = location.hostname;
    var localOk = h === 'localhost' || h === '127.0.0.1' || h === '[::1]';
    if (location.protocol !== 'https:' && !localOk) return;   // file:// 跳过
    window.addEventListener('load', function () {
      navigator.serviceWorker
        .register('/sw.js', { scope: '/', updateViaCache: 'none' })
        .catch(function () { /* 静默失败 */ });
    });
  })();

  /* ───────── 二、页面身份 ───────── */
  var APP = (function () {
    var p = (location.pathname || '/').replace(/\/+$/, '') || '/';
    if (/^\/calendar(\/|$)/.test(p)) return { id: '/calendar/', name: 'cos日历', kind: 'cal' };
    if (/^\/mua(\/|$)/.test(p)) return { id: '/mua/', name: 'cos地图', kind: 'mua' };
    if (/^\/note(\/|$)/.test(p)) return { id: '/note/', name: '笔记', kind: 'note' };
    return { id: '/', name: 'cos小工具', kind: 'home' };
  })();

  var ua = navigator.userAgent;
  var isIOS = /iPad|iPhone|iPod/.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

  /* 设备判定：与日历 detectDeviceClass 同口径——非触屏一律电脑，拉窄窗口不误判 */
  function isTouchDevice() {
    try { if (navigator.maxTouchPoints > 0) return true; } catch (e) {}
    try { if ('ontouchstart' in window) return true; } catch (e) {}
    try { if (window.matchMedia && matchMedia('(pointer: coarse)').matches) return true; } catch (e) {}
    return false;
  }
  function isPhoneDevice() {
    if (!isTouchDevice()) return false;
    var sw = (screen && screen.width) || window.innerWidth || 0;
    return sw < 700;
  }
  /* 是否运行在 cos小工具 App 内（Capacitor WebView 壳）：App 本身就是装好的，不需要「加到主屏」 */
  function isInApp() {
    try {
      return !!(window.Capacitor && typeof Capacitor.isNativePlatform === 'function' && Capacitor.isNativePlatform());
    } catch (e) { return false; }
  }
  /* 主屏入口只在手机设备给；日历还要求是手机版布局（手动切电脑版就收起）；App 内一律不给 */
  function showHomeEntry() {
    if (isInApp()) return false;
    if (!isPhoneDevice()) return false;
    if (APP.kind === 'cal' && !document.body.classList.contains('mobile')) return false;
    return true;
  }

  var deferred = null;
  var cssDone = false;
  var modalEl = null;
  var toastEl = null, toastTimer = null;
  var menuEl = null;

  /* 已添加判断 */
  function flagKey() { return 'pwa_home_v1:' + APP.id; }
  function isMarked() { try { return localStorage.getItem(flagKey()) === '1'; } catch (e) { return false; } }
  function markInstalled() { try { localStorage.setItem(flagKey(), '1'); } catch (e) { /* 隐私模式 */ } }
  function unmarkInstalled() { try { localStorage.removeItem(flagKey()); } catch (e) { /* 隐私模式 */ } }
  function isStandalone() {
    try {
      if (window.matchMedia('(display-mode: standalone)').matches) return true;
      if (window.matchMedia('(display-mode: minimal-ui)').matches) return true;
    } catch (e) { /* 老浏览器 */ }
    return window.navigator.standalone === true;
  }
  function isAdded() { return isMarked() || isStandalone(); }

  /* ── 样式 ── */
  function injectCss() {
    if (cssDone) return;
    cssDone = true;
    var st = document.createElement('style');
    st.id = 'pwaCss';
    st.textContent = [
      '.pwa-mask{position:fixed;inset:0;background:rgba(15,23,42,.55);display:flex;align-items:center;justify-content:center;padding:18px;z-index:2600}',
      '.pwa-mask[hidden]{display:none}',
      '.pwa-card{width:100%;max-width:340px;background:#fff;color:#1e293b;border-radius:14px;box-shadow:0 18px 50px rgba(15,23,42,.32);padding:20px 18px 14px;font-size:14px;line-height:1.6;text-align:left}',
      '.pwa-card h4{margin:0 0 8px;font-size:16px;font-weight:700;color:#0f172a}',
      '.pwa-card p{margin:0;color:#475569}',
      '.pwa-card .pwa-tip{margin-top:10px;color:#64748b;font-size:12px;line-height:1.55}',
      '.pwa-card ol{margin:10px 0 0;padding-left:20px;color:#475569}',
      '.pwa-card ol li{margin:6px 0}',
      '.pwa-acts{display:flex;gap:10px;justify-content:flex-end;margin-top:16px}',
      '.pwa-btn{border:1px solid #cbd5e1;background:#fff;color:#334155;border-radius:9px;padding:9px 16px;font-size:14px;font-family:inherit;cursor:pointer;line-height:1.2}',
      '.pwa-btn:hover{border-color:#94a3b8}',
      '.pwa-btn.p{background:#DB2777;border-color:#DB2777;color:#fff}',
      '.pwa-btn.p:hover{background:#BE185D;border-color:#BE185D}',
      '.pwa-toast{position:fixed;left:50%;bottom:76px;transform:translateX(-50%) translateY(8px);z-index:2700;background:rgba(15,23,42,.93);color:#fff;font-size:13px;line-height:1.5;padding:10px 16px;border-radius:10px;box-shadow:0 10px 28px rgba(15,23,42,.3);opacity:0;pointer-events:none;transition:opacity .18s,transform .18s;max-width:min(86vw,420px);text-align:center}',
      '.pwa-toast.on{opacity:1;transform:translateX(-50%) translateY(0)}',
      /* 更多菜单：小号按钮 + 绝对定位面板，不抢主按钮视觉 */
      '#moreBtn{padding:5px 8px;font-size:12px;line-height:1;min-height:0;font-weight:500;letter-spacing:0;opacity:.8;white-space:nowrap}',
      '#moreBtn:hover{opacity:1}',
      '.pwa-more{position:fixed;z-index:2500;min-width:150px;max-width:min(88vw,240px);background:#fff;color:#334155;border:1px solid #e2e8f0;border-radius:11px;box-shadow:0 14px 40px rgba(15,23,42,.22);padding:6px;font-size:13px;line-height:1.4;max-height:70vh;overflow:auto}',
      '.pwa-more[hidden]{display:none}',
      'html.dark .pwa-more{background:#1e293b;color:#cbd5e1;border-color:#475569}',
      '.pwa-more button{display:block;width:100%;text-align:left;border:0;background:transparent;color:inherit;font:inherit;font-size:13px;padding:9px 11px;border-radius:7px;cursor:pointer;white-space:nowrap}',
      '.pwa-more button:hover,.pwa-more button:focus{background:#f1f5f9;outline:none}',
      'html.dark .pwa-more button:hover,html.dark .pwa-more button:focus{background:#334155}',
      '.pwa-more button.danger{color:#dc2626}',
      'html.dark .pwa-more button.danger{color:#fca5a5}',
      '.pwa-more hr{border:0;border-top:1px solid #e2e8f0;margin:5px 4px}',
      'html.dark .pwa-more hr{border-top-color:#475569}'
    ].join('');
    (document.head || document.documentElement).appendChild(st);
  }

  function toast(msg, ms) {
    injectCss();
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.className = 'pwa-toast';
      toastEl.setAttribute('role', 'status');
      document.body.appendChild(toastEl);
    }
    toastEl.textContent = msg;
    void toastEl.offsetWidth;
    toastEl.classList.add('on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.classList.remove('on'); }, ms || 2400);
  }

  function closeModal() {
    if (modalEl) { modalEl.hidden = true; modalEl.innerHTML = ''; }
  }

  function openModal(html, bind) {
    injectCss();
    if (!modalEl) {
      modalEl = document.createElement('div');
      modalEl.className = 'pwa-mask';
      modalEl.hidden = true;
      modalEl.addEventListener('click', function (e) {
        if (e.target === modalEl) closeModal();
      });
      document.body.appendChild(modalEl);
    }
    modalEl.innerHTML = '<div class="pwa-card" role="dialog" aria-modal="true">' + html + '</div>';
    modalEl.hidden = false;
    bind(modalEl.querySelector('.pwa-card'));
  }

  function openConfirm() {
    openModal(
      '<h4>把「' + APP.name + '」加到主屏？</h4>' +
      '<p>以后从主屏点开就是全屏，不用再输网址。</p>' +
      (isIOS ? '<div class="pwa-tip">iPhone 不能一键添加，确认后我会告诉你在哪儿点。</div>' : '') +
      '<div class="pwa-acts">' +
      '<button type="button" class="pwa-btn" data-x="1">取消</button>' +
      '<button type="button" class="pwa-btn p" data-ok="1">添加</button>' +
      '</div>',
      function (card) {
        card.querySelector('[data-x]').onclick = closeModal;
        card.querySelector('[data-ok]').onclick = doInstall;
      }
    );
  }

  function openIosGuide() {
    openModal(
      '<h4>在 iPhone 上添加「' + APP.name + '」</h4>' +
      '<ol>' +
      '<li>点屏幕底部中间的「分享」按钮（方框带向上箭头）</li>' +
      '<li>在弹出的菜单里往下滑，选「添加到主屏幕」</li>' +
      '<li>右上角点「添加」</li>' +
      '</ol>' +
      '<div class="pwa-tip">必须用 Safari 打开。若是在微信里点开的，先点右上「…」→「在 Safari 中打开」。</div>' +
      '<div class="pwa-acts"><button type="button" class="pwa-btn p" data-x="1">知道了</button></div>',
      function (card) { card.querySelector('[data-x]').onclick = closeModal; }
    );
  }

  /* 安卓自带浏览器（如 vivo）不主动给安装事件，弹图文引导教从浏览器菜单添加 */
  function openBrowserGuide() {
    openModal(
      '<h4>用浏览器菜单把「' + APP.name + '」放到主屏</h4>' +
      '<ol>' +
      '<li>点浏览器底部或右上角的「菜单」按钮（通常是三条线或一个点）</li>' +
      '<li>在菜单里找「添加到桌面」或「添加到主屏幕」，点它</li>' +
      '<li>按提示确认，桌面上就会出现入口</li>' +
      '</ol>' +
      '<div class="pwa-tip">不同浏览器的菜单位置和叫法不一样；若找不到，换 Chrome 打开本页再试。</div>' +
      '<div class="pwa-acts"><button type="button" class="pwa-btn p" data-x="1">知道了</button></div>',
      function (card) { card.querySelector('[data-x]').onclick = closeModal; }
    );
  }

  /* 已添加态：给「取消标记 / 重新添加」二选一。网页无权删主屏图标，话术说清。 */
  function openToggle() {
    openModal(
      '<h4>「' + APP.name + '」已加到主屏</h4>' +
      '<p>网页没法直接删主屏图标。桌上找不到的话，可以先取消这里的标记再重新添加；真要删图标，得在手机桌面长按图标手动删。</p>' +
      '<div class="pwa-acts">' +
      '<button type="button" class="pwa-btn" data-x="1">取消</button>' +
      '<button type="button" class="pwa-btn" data-clear="1">取消标记</button>' +
      '<button type="button" class="pwa-btn p" data-again="1">重新添加</button>' +
      '</div>',
      function (card) {
        card.querySelector('[data-x]').onclick = closeModal;
        card.querySelector('[data-clear]').onclick = function () {
          unmarkInstalled();
          closeModal();
          toast('已取消主屏标记，下次点「加到主屏」可重新走添加', 3200);
        };
        card.querySelector('[data-again]').onclick = function () {
          unmarkInstalled();
          doInstall();
        };
      }
    );
  }

  function doInstall() {
    closeModal();
    if (deferred) {
      var ev = deferred;
      deferred = null;
      try {
        ev.prompt();
        ev.userChoice.then(function (res) {
          if (res && res.outcome === 'accepted') {
            markInstalled();
            toast('已添加到主屏');
          }
        }).catch(function () { /* 忽略 */ });
      } catch (e) {
        toast('没能唤起安装，请从浏览器菜单选「添加到主屏幕」', 4000);
      }
      return;
    }
    if (isIOS) { openIosGuide(); return; }
    openBrowserGuide();
  }

  function onPwaClick() {
    injectCss();
    if (isAdded()) { openToggle(); return; }
    openConfirm();
  }

  /* ───────── 三、更多菜单 ───────── */
  function $(id) { return document.getElementById(id); }

  // 全站设置：放在公共层 cos_settings_v1，所有页面共用；以后新页面引 common.js + pwa.js 即有
  function confirmDeleteOn() {
    try { return !!(window.Cal && typeof Cal.getSetting === 'function' && Cal.getSetting('confirmDelete', false) === true); }
    catch (e) { return false; }
  }
  function toggleConfirmDelete() {
    if (!(window.Cal && typeof Cal.setSetting === 'function')) return;
    Cal.setSetting('confirmDelete', !confirmDeleteOn());
  }
  var SETTING_LABEL = function () {
    return (confirmDeleteOn() ? '☑ ' : '☐ ') + '二次确认（防止误删）';
  };

  // 菜单项来源：原按钮（DOM 保留但隐藏）。文案现读，状态现判。
  // { id, label, danger?, sep? }；id='__pwa__' 走主屏逻辑，id='__confirm__' 切全站设置。
  function menuItems() {
    // 全站设置项：三页都有（桌面也显示），顺序固定在最前
    var items = [{ id: '__confirm__', label: SETTING_LABEL() }];
    items.push({ sep: true });
    // 加载画面：只给 App 内（存本机、与账号无关，网页端没有意义），v1.13
    if (isInApp()) items.push({ id: '__loading__', label: '自定义加载画面' });
    if (APP.kind === 'cal') {
      var mb = $('mobileBtn');
      if (mb) items.push({ id: 'mobileBtn', label: mb.textContent || '切换布局' });

      var inMobile = document.body.classList.contains('mobile');
      if (!inMobile) {
        // 一列 / 二列：只显示「能切过去的那个」
        var b1 = $('calCol1Btn'), b2 = $('calCol2Btn');
        if (b1 && b2) {
          var cur2 = b2.classList.contains('on');
          items.push({ id: cur2 ? 'calCol1Btn' : 'calCol2Btn', label: cur2 ? '一列显示' : '两列显示' });
        }
        // 隐藏日历 / 隐藏清单：沿用原互斥（syncViewToggles 把当前不可用的那个 display:none）
        var cb = $('toggleCalBtn'), sb = $('toggleSideBtn');
        if (cb && cb.style.display !== 'none') items.push({ id: 'toggleCalBtn', label: (cb.title || '隐藏日历') });
        if (sb && sb.style.display !== 'none') items.push({ id: 'toggleSideBtn', label: (sb.title || '隐藏清单') });
      }
      // 活动字号：隐藏按钮由日历页提供，文案现读（含当前偏移）
      var cf = $('chipFontBtn');
      if (cf) items.push({ id: 'chipFontBtn', label: cf.textContent || '活动字号' });
      items.push({ sep: true });
      if ($('exportBtn')) items.push({ id: 'exportBtn', label: '导出' });
      if ($('importBtn')) items.push({ id: 'importBtn', label: '导入' });
      if ($('resetBtn')) items.push({ id: 'resetBtn', label: '清空所有计划', danger: true });
    }
    // 桌面浏览器 / 日历电脑布局：不给主屏入口（首页地图若因此一项全空，⋯ 也一并隐藏）
    if (showHomeEntry()) {
      if (items.length) items.push({ sep: true });
      items.push({ id: '__pwa__', label: '加到主屏' });
    }
    // 去掉重复分隔线和末尾多余的分隔线：某一项缺失时会连出两条，
    // 菜单里就是一条空横线（2026-12-14 修）
    var out = [];
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      if (it.sep && (!out.length || out[out.length - 1].sep)) continue;
      out.push(it);
    }
    if (out.length && out[out.length - 1].sep) out.pop();
    return out;
  }

  /* ── 加载画面（v1.13，仅 App 内）：自定义启动图片/视频，只存 App 私有目录 ── */
  var lpMask = null;
  // 注意：遮罩用内联 style.display 控制，不能用 hidden 属性——
  // hidden 只是 UA 的 display:none，会被内联 display:flex 覆盖，导致面板关不掉（v1.13 修复）。
  function closeLoadingPicker() { if (lpMask) lpMask.style.display = 'none'; }
  function refreshLoadingState() {
    var el = document.getElementById('lpState');
    if (!el) return;
    el.textContent = '当前：读取中…';
    try {
      Capacitor.nativePromise('CosLoading', 'get', {}).then(function (r) {
        var t = (r && r.type) || 'none';
        el.textContent = '当前：' + (t === 'video' ? '自定义视频' : (t === 'image' ? '自定义图片' : '默认 cos 图标'));
      }).catch(function () { el.textContent = '当前：默认 cos 图标'; });
    } catch (e) { el.textContent = '当前：默认 cos 图标'; }
  }
  function bufToB64(buf) {
    var bytes = new Uint8Array(buf), bin = '', STEP = 0x8000;
    for (var i = 0; i < bytes.length; i += STEP) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + STEP));
    }
    return btoa(bin);
  }
  function pickLoadingMedia(isVideo) {
    var inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = isVideo ? 'video/*' : 'image/*';
    inp.style.display = 'none';
    document.body.appendChild(inp);
    inp.onchange = function () {
      var f = inp.files && inp.files[0];
      document.body.removeChild(inp);
      if (!f) return;
      var limit = isVideo ? 200 * 1024 * 1024 : 50 * 1024 * 1024;
      if (f.size > limit) { toast(isVideo ? '视频不能超过 200MB' : '图片不能超过 50MB'); return; }
      var mime = f.type || (isVideo ? 'video/mp4' : 'image/jpeg');
      saveLoadingFile(f, mime);
    };
    inp.click();
  }
  // 分块上传：每块 4MB，避免大视频一次性 base64 把 WebView 内存打爆（v1.14）
  async function saveLoadingFile(f, mime) {
    var CHUNK = 4 * 1024 * 1024;
    var saved = 0;
    try {
      toast('正在保存…', 60000);
      await Capacitor.nativePromise('CosLoading', 'begin', { mime: mime, total: f.size });
      for (var off = 0; off < f.size; off += CHUNK) {
        var blob = f.slice(off, Math.min(off + CHUNK, f.size));
        var ab = await blob.arrayBuffer();
        await Capacitor.nativePromise('CosLoading', 'append', { data: bufToB64(ab) });
        saved += ab.byteLength;
        toast('正在保存… ' + Math.round(saved * 100 / f.size) + '%', 60000);
      }
      await Capacitor.nativePromise('CosLoading', 'finish', {});
      toast('已保存，下次打开 App 生效', 3000);
      refreshLoadingState();
    } catch (e) {
      // 老版本 App（v1.13）没有 begin/append：小文件回退到单块 setMedia，至少还能用
      var legacyLimit = /^video\//.test(mime) ? 20 * 1024 * 1024 : 5 * 1024 * 1024;
      if (f.size <= legacyLimit) {
        try {
          var ab2 = await f.arrayBuffer();
          await Capacitor.nativePromise('CosLoading', 'setMedia', { data: bufToB64(ab2), mime: mime });
          toast('已保存，下次打开 App 生效', 3000);
          refreshLoadingState();
          return;
        } catch (e3) { /* 继续走下面的失败提示 */ }
      }
      try { await Capacitor.nativePromise('CosLoading', 'abort', {}); } catch (e2) { /* 清理失败无妨 */ }
      toast((e && (e.message || e.error)) || '保存失败', 3500);
    }
  }
  function openLoadingPicker() {
    if (!isInApp()) return;
    if (!lpMask) {
      lpMask = document.createElement('div');
      lpMask.style.cssText = 'position:fixed;inset:0;z-index:99999;background:rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center;padding:18px';
      lpMask.innerHTML =
        '<div style="background:#fff;border-radius:16px;max-width:340px;width:100%;padding:18px 16px 14px;box-shadow:0 12px 40px rgba(0,0,0,.25)">' +
          '<div style="font-weight:800;font-size:15px;color:#2b2b33;margin-bottom:6px">自定义加载画面</div>' +
          '<div style="font-size:12px;color:#8a8a96;line-height:1.65;margin-bottom:10px">启动 App 时显示的图片或视频。只保存在本机，不上传云端、与账号无关。</div>' +
          '<div id="lpState" style="font-size:12px;color:#5d5d6b;background:#f6f4f7;border-radius:10px;padding:9px 11px;margin-bottom:12px">当前：默认 cos 图标</div>' +
          '<button type="button" data-lp="img" style="width:100%;margin-bottom:8px;padding:10px;border:0;border-radius:10px;background:#f2eef4;color:#3b3b46;font-size:13px;font-weight:600">选择图片（不超过 50MB）</button>' +
          '<button type="button" data-lp="vid" style="width:100%;margin-bottom:8px;padding:10px;border:0;border-radius:10px;background:#f2eef4;color:#3b3b46;font-size:13px;font-weight:600">选择视频（不超过 200MB）</button>' +
          '<button type="button" data-lp="reset" style="width:100%;margin-bottom:8px;padding:10px;border:0;border-radius:10px;background:#f2eef4;color:#3b3b46;font-size:13px;font-weight:600">恢复默认（cos 图标）</button>' +
          '<button type="button" data-lp="close" style="width:100%;padding:10px;border:0;border-radius:10px;background:#e0356b;color:#fff;font-size:13px;font-weight:700">关闭</button>' +
          '<div style="font-size:11px;color:#b0aeb8;margin-top:10px;text-align:center">选择后下次打开 App 生效</div>' +
        '</div>';
      document.body.appendChild(lpMask);
      lpMask.addEventListener('click', function (e) {
        if (e.target === lpMask) { closeLoadingPicker(); return; }
        var b = e.target && e.target.getAttribute ? e.target.getAttribute('data-lp') : null;
        if (!b) return;
        if (b === 'close') { closeLoadingPicker(); return; }
        if (b === 'img') { pickLoadingMedia(false); return; }
        if (b === 'vid') { pickLoadingMedia(true); return; }
        if (b === 'reset') {
          Capacitor.nativePromise('CosLoading', 'clear', {}).then(function () {
            toast('已恢复默认加载画面', 3000);
            refreshLoadingState();
          }).catch(function () { toast('操作失败', 3000); });
        }
      });
    }
    lpMask.style.display = 'flex';
    refreshLoadingState();
  }

  // 返回键 / 边缘滑动时先关加载画面弹窗（注册到公共层，后注册优先）
  setTimeout(function () {
    try {
      if (window.Cal && typeof Cal.registerSwipeBack === 'function') {
        Cal.registerSwipeBack(function () {
          if (lpMask && lpMask.style.display !== 'none') { closeLoadingPicker(); return true; }
          return false;
        });
      }
    } catch (e) { /* 公共层没就绪就算了，点遮罩也能关 */ }
  }, 0);

  function closeMenu() {
    if (menuEl) menuEl.hidden = true;
  }

  function placeMenu(btn) {
    if (!menuEl) return;
    var r = btn.getBoundingClientRect();
    menuEl.style.visibility = 'hidden';
    menuEl.hidden = false;
    var w = menuEl.offsetWidth, h = menuEl.offsetHeight;
    var left = Math.min(Math.max(8, r.right - w), Math.max(8, window.innerWidth - w - 8));
    var top = r.bottom + 6;
    if (top + h > window.innerHeight - 8) top = Math.max(8, r.top - h - 6);
    menuEl.style.left = left + 'px';
    menuEl.style.top = top + 'px';
    menuEl.style.visibility = '';
  }

  function openMenu(btn) {
    injectCss();
    var list = menuItems();
    if (!menuEl) {
      menuEl = document.createElement('div');
      menuEl.className = 'pwa-more';
      menuEl.hidden = true;
      menuEl.setAttribute('role', 'menu');
      menuEl.addEventListener('click', function (e) {
        var el = e.target && e.target.closest ? e.target.closest('button[data-target]') : null;
        if (!el) return;
        var target = el.getAttribute('data-target');
        closeMenu();                       // 点完立刻收起
        if (target === '__pwa__') { onPwaClick(); return; }
        if (target === '__confirm__') {
          toggleConfirmDelete();
          toast(confirmDeleteOn() ? '已开启二次确认（删除前先问一句）' : '已关闭二次确认（点一下直接删，可撤回）');
          return;
        }
        if (target === '__loading__') { openLoadingPicker(); return; }
        var orig = $(target);
        if (orig) orig.click();
      });
      document.body.appendChild(menuEl);
    }
    menuEl.innerHTML = list.map(function (it) {
      if (it.sep) return '<hr>';
      return '<button type="button" role="menuitem" data-target="' + it.id + '"' +
        (it.danger ? ' class="danger"' : '') + '>' + it.label + '</button>';
    }).join('');
    placeMenu(btn);
  }

  function mountMenu() {
    var btn = $('moreBtn');
    if (!btn) return;
    // 三页都常驻「更多设置」：里面有全站二次确认开关，桌面也显示（主屏入口仍只给手机）
    btn.hidden = false;
    btn.addEventListener('click', function (e) {
      e.stopPropagation();
      if (menuEl && !menuEl.hidden) { closeMenu(); return; }
      openMenu(btn);
    });
    document.addEventListener('click', function (e) {
      if (menuEl && !menuEl.hidden && !menuEl.contains(e.target) && e.target !== btn) closeMenu();
    });
    window.addEventListener('resize', closeMenu);
    window.addEventListener('scroll', closeMenu, true);
  }

  /* ───────── 四、挂载 ───────── */
  function mount() {
    var b = $('pwaAddBtn');
    if (b) {
      b.hidden = true;                 // 界面上不显示，DOM 保留给事件绑定
      b.addEventListener('click', onPwaClick);
    }
    mountMenu();
  }

  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault();
    deferred = e;
  });

  window.addEventListener('appinstalled', function () {
    markInstalled();
    deferred = null;
    toast('已添加到主屏');
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mount);
  } else {
    mount();
  }
})();
