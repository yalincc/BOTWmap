/* ============ 旷野之息互动地图 · Live 实时层 ============
 *
 * 对接本地追踪服务（跨域模式，页面可在在线部署站 https://botw.yalin.site/ 打开）：
 *   GET  /pos     玩家位置 + 目标 + 配置（600ms 轮询）
 *   POST /target  设置 / 清除导航目标
 *   POST /config  把当前图层勾选同步给服务
 *   data/progress_points.json  存档收集进度（本地 Python 版服务重建；在线版走上传存档）
 *
 * 能力：
 *   1. 玩家位置红点 + 移动轨迹
 *   2. 点击标注 →「🧭 导航」→ 金色引导线 + 距离
 *   3. 存档收集进度吸收式合并：存档已收集的标注自动写回本地完成集合（持久化，离线可见）
 *   4. 统计面板统一为一套「收集进度」（存档同步 + 手动标记叠加）
 *   5. 服务离线时全站静默降级，普通地图功能不受影响
 */
'use strict';

// 本地追踪服务地址（v3.2.2 端口自愈 + 多端口发现，PLAN-PORT-FAILOVER）：
//   凡由 xnavi 静态托管的 /botw/ 离线页（PC 本机 127.0.0.1 / 手机局域网 / HTTPS 隧道）
//   一律直接用同源 location.origin（跳过 5 端口盲扫，对齐 TOTKmap）；
//   其余场景（在线公网站）→ 在 127.0.0.1 的 8766~8770 中发现 xnavi（见 discoverLiveAPI）。
const LIVE_MIRROR = (location.pathname.indexOf('/botw/') === 0);
let LIVE_API = LIVE_MIRROR ? location.origin : 'http://127.0.0.1:8766';

const LIVE = (() => {
  let map = null;
  let lastPosKey = null;      // 玩家位置指纹（防无效重绘）
  let lastDrawKey = null;
  let cfgSent = null;         // 已同步给服务的类别签名
  let progLoading = false, progPending = false, lastProgFetch = 0;
  const K_FOLLOW = 'botwmap.follow.v1';
  let follow = false;
  try { follow = localStorage.getItem(K_FOLLOW) !== '0'; } catch (e) {}

  /* V1.5.0 手机镜像面板：显示可复制的局域网链接 + 第三方二维码（api.qrserver.com） */
  let mirrorShown = false, lastLanUrl = null;

  /* V1.4.4 URL 上下文（xnavi 导航程序打开地图时带参，见《BOTWmap导航配合接口协议 v1》）：
   *   ?follow=1 → 导航启动，强制开启视图跟随并持久化（用户手动设置让位于导航启动意图）
   *   ?game=    → 导航当前识别的游戏（botw/totk），进度口径选择与提示参考 */
  const _sp = new URLSearchParams(location.search);
  const K_LIVE_KNOWN = 'botwmap.liveKnown.v1';
  let liveKnown = LIVE_MIRROR || _sp.get('follow') === '1';
  try { if (localStorage.getItem(K_LIVE_KNOWN) === '1') liveKnown = true; } catch (e) {}
  if (_sp.get('follow') === '1') {
    follow = true;
    try {
      localStorage.setItem(K_FOLLOW, '1');
      localStorage.setItem(K_LIVE_KNOWN, '1');
    } catch (e) {}
  }
  function markLiveKnown() {
    if (!liveKnown) {
      liveKnown = true;
      try { localStorage.setItem(K_LIVE_KNOWN, '1'); } catch (e) {}
    }
  }
  const urlGame = _sp.get('game');   // 'botw' | 'totk' | null
  let progWarned = false;            // TOTK 口径/格式不符提示只弹一次，不刷屏

  // 小地图浮窗模式 (?mini=1) + 跨窗口/跨源对等显示设置同步 (/ui-prefs)
  // 严格区分浮窗 (?mini=1) 与窄屏 PC 浏览器：不再用 innerWidth <= 760 误判。
  const isMiniWindow = _sp.get('mini') === '1';
  let lastUiPrefsGen = -1, lastUiPrefsFetch = 0, uiPrefsInit = false, uiPrefsFetching = false, uiPrefsPushTimer = null;
  let lastMiniCleanMode = null;
  let applyCleanModeFn = null;
  let uiPrefsSyncEnabled = (() => {
    if (!isMiniWindow) return true;
    const s = _sp.get('sync');
    if (s === '0') return false;
    if (s === '1') return true;
    try { return localStorage.getItem('botwmap.syncDisplay.v1') !== '0'; } catch (e) { return true; }
  })();

  if (isMiniWindow) {
    const initMini = () => {
      document.body.classList.add('botw-mini-mode');
      if (_sp.get('shape') === 'circle') document.body.classList.add('botw-mini-circle');
      const sb = document.getElementById('sidebar');
      const sc = document.getElementById('sideCollapse');
      if (sb) { sb.classList.add('collapsed'); sb.classList.remove('open'); }
      document.body.classList.add('sidebar-collapsed');
      if (sc) sc.textContent = (window.I18N && window.I18N.t('side.expand')) || '展开 ›';
      const st = document.createElement('style');
      st.textContent = [
        'body.botw-mini-mode #toast,body.botw-mini-mode #mirrorPanel,body.botw-mini-mode #coordReadout,body.botw-mini-mode #liveStatus,body.botw-mini-mode #btnMirror{display:none!important}',
        'body.botw-mini-mode #infoCard,body.botw-mini-mode #chestCard,body.botw-mini-mode #equipCard,body.botw-mini-mode #questCard,body.botw-mini-mode #campCard{top:8px!important;max-height:calc(100vh - 20px)!important;max-height:calc(100dvh - 20px)!important}',
        'body.botw-mini-mode .mob-expand-btn,body.botw-mini-mode #cardRegion,body.botw-mini-mode #cardTower,body.botw-mini-mode #cardCoord,body.botw-mini-mode #cardMeta,body.botw-mini-mode .tk-kv-coord{display:none!important}',
        'body.botw-mini-mode #sidebar .side-head,body.botw-mini-mode #sidebar #statsCollapse,body.botw-mini-mode #sidebar .save-upload,body.botw-mini-mode #sidebar .side-foot{display:none!important}',
        'body.botw-mini-mode #sidebar .side-tabs{padding:6px 8px 4px!important;gap:6px!important}',
        'body.botw-mini-mode #sidebar .search-wrap{padding:4px 8px!important}',
        'body.botw-mini-mode #sidebar .layer-actions{padding:4px 8px 6px!important;gap:4px!important}',
        'body.botw-mini-mode #sidebar .layer-list{padding:4px 6px 8px!important}',
        'body.botw-mini-mode #zoomControls{right:8px!important;bottom:8px!important}',
        'body.botw-mini-mode .bottom-bar{left:50%!important;transform:translateX(-50%)!important;bottom:8px!important;padding:3px 6px!important;gap:2px!important}',
        'body.botw-mini-mode.botw-mini-circle .bottom-bar{bottom:14px!important}',
        'body.botw-mini-mode .bottom-bar .tool{flex:none!important;white-space:nowrap!important;padding:4px 7px!important;font-size:11px!important}'
      ].join('');
      document.head.appendChild(st);
    };
    if (document.body) initMini();
    else document.addEventListener('DOMContentLoaded', initMini);
  }
  window.BOTW_SET_OVERLAY_SHAPE = function (shape) {
    if (document.body) document.body.classList.toggle('botw-mini-circle', shape === 'circle');
  };
  window.BOTW_SET_DISPLAY_SYNC = function (on) {
    uiPrefsSyncEnabled = !!on;
    try { localStorage.setItem('botwmap.syncDisplay.v1', uiPrefsSyncEnabled ? '1' : '0'); } catch (e) {}
    if (uiPrefsSyncEnabled) {
      uiPrefsInit = false;
      lastUiPrefsGen = -1;
      lastUiPrefsFetch = 0;
    }
  };

  /* ---------- 隐藏界面（只留地图 + 底部居中真实三维坐标/恢复胶囊） + 圆形细圆环 ---------- */
  const CLEAN_KEY = 'botwmap.cleanmode.v1';
  const CLEAN_CSS = [
    'body.clean-mode #sidebar,body.clean-mode #sideCollapse,body.clean-mode #sideMask,body.clean-mode .bottom-bar,body.clean-mode #zoomControls,body.clean-mode #coordReadout,body.clean-mode #liveStatus,body.clean-mode #collectBar,body.clean-mode #hoverName,body.clean-mode #toast{display:none!important}',
    'body.clean-mode #mapArea{position:fixed!important;inset:0!important;width:100vw!important;height:100vh!important;margin:0!important}',
    '#cleanBottomDock{position:fixed!important;bottom:10px!important;left:50%!important;transform:translateX(-50%)!important;z-index:1000!important;display:inline-flex!important;align-items:center!important;gap:6px!important;padding:3px 6px 3px 11px!important;border-radius:999px!important;background:rgba(16,18,22,.82)!important;color:#f3e5b8!important;border:1px solid rgba(232,217,168,.38)!important;box-shadow:0 4px 14px rgba(0,0,0,.4)!important;backdrop-filter:blur(4px)!important;white-space:nowrap!important}',
    'body.botw-mini-circle #cleanBottomDock{bottom:16px!important}',
    'body:not(.clean-mode) #cleanBottomDock{display:none!important}',
    '#cleanCoordBar{font:600 12px/1.35 ui-monospace,SFMono-Regular,Consolas,monospace!important;letter-spacing:.2px!important;pointer-events:none!important}',
    '#cleanRestoreBtn{display:inline-flex!important;align-items:center!important;justify-content:center!important;width:24px!important;height:24px!important;padding:0!important;border:1px solid rgba(232,217,168,.28)!important;border-radius:50%!important;background:rgba(232,217,168,.12)!important;color:#f3e5b8!important;font-size:13px!important;line-height:1!important;cursor:pointer!important;transition:background .15s!important}',
    '#cleanRestoreBtn:hover{background:rgba(232,217,168,.28)!important}',
    'body.botw-mini-circle::after{content:""!important;position:fixed!important;inset:0!important;border-radius:50%!important;border:2px solid rgba(234,194,126,.78)!important;box-shadow:inset 0 0 14px rgba(0,0,0,.48)!important;pointer-events:none!important;z-index:1100!important}'
  ].join('');
  let cleanCoordEl = null;
  function ensureCleanBottomDock(onToggle) {
    let dock = document.getElementById('cleanBottomDock');
    let rbtn = document.getElementById('cleanRestoreBtn');
    if (!dock) {
      dock = document.createElement('div');
      dock.id = 'cleanBottomDock';
      cleanCoordEl = document.createElement('span');
      cleanCoordEl.id = 'cleanCoordBar';
      cleanCoordEl.textContent = (window.I18N && window.I18N.t('map.unlocated')) || '未定位';
      rbtn = document.createElement('button');
      rbtn.id = 'cleanRestoreBtn';
      rbtn.type = 'button';
      rbtn.textContent = '👁';
      rbtn.title = (window.I18N && window.I18N.t('map.cleanRestore')) || '恢复界面';
      dock.appendChild(cleanCoordEl);
      dock.appendChild(rbtn);
      document.body.appendChild(dock);
    } else {
      cleanCoordEl = document.getElementById('cleanCoordBar');
    }
    if (rbtn && onToggle && !rbtn._bound) {
      rbtn._bound = true;
      rbtn.addEventListener('click', onToggle);
    }
    return cleanCoordEl;
  }
  function updateCleanCoord(L) {
    const el = document.getElementById('cleanCoordBar');
    if (!el) return;
    if (!L || !L.online || L.gx == null) {
      el.textContent = (window.I18N && window.I18N.t('map.unlocated')) || '未定位';
      return;
    }
    el.textContent = window.fmtCoord ? window.fmtCoord(L.gx, L.gz, L.gy) : `X ${Math.round(L.gx)} · Z ${Math.round(L.gz)} · Y ${Math.round(L.gy)}`;
  }
  function initCleanMode() {
    const btn = document.getElementById('btnClean');
    if (!btn) return;
    const st = document.createElement('style');
    st.textContent = CLEAN_CSS;
    document.head.appendChild(st);
    let on = false;
    try { on = localStorage.getItem(CLEAN_KEY) === '1'; } catch (e) {}
    const apply = () => {
      document.body.classList.toggle('clean-mode', on);
      if (map && typeof map._resize === 'function') setTimeout(() => map._resize(), 30);
    };
    applyCleanModeFn = (nextOn) => {
      on = !!nextOn;
      apply();
      try { localStorage.setItem(CLEAN_KEY, on ? '1' : '0'); } catch (e) {}
    };
    const toggle = () => {
      on = !on;
      apply();
      try { localStorage.setItem(CLEAN_KEY, on ? '1' : '0'); } catch (e) {}
      if (isMiniWindow) {
        lastMiniCleanMode = on;
        if (!window._botwApplyingUiPrefs) {
          try { window.dispatchEvent(new CustomEvent('botw-ui-prefs-changed')); } catch (e) {}
        }
      }
    };
    ensureCleanBottomDock(toggle);
    apply();
    btn.addEventListener('click', toggle);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initCleanMode);
  else initCleanMode();

  const CAT_CN = {};                        // 类别 key -> 中文名
  const DONE_TYPES = { shrine: 'shrine', tower: 'tower', seed: 'korok', memory: 'memory', beast: 'beast' };

  function init(m) {
    map = m;
    m.data.categories.forEach(c => { if (c.cn) CAT_CN[c.key] = c.cn; });
    CAT_CN.chest = '宝箱';
    map.live = {
      mx: null, my: null, gx: 0, gy: 0, gz: 0,
      online: false, verified: false,
      heading: null, camFacing: null, lastMx: null, lastMy: null,
      trail: [], tgt: null, tdist: null, counts: null, progGen: '',
    };
    map.liveDone = new Set();

    const b = document.getElementById('btnFollow');
    if (b) {
      b.classList.toggle('on', follow);
      b.addEventListener('click', () => {
        follow = !follow;
        try { localStorage.setItem(K_FOLLOW, follow ? '1' : '0'); } catch (e) {}
        b.classList.toggle('on', follow);
        if (!map.live.online) { liveKnown = true; lastProbeAt = 0; probeNow(); startProbing(); }
        if (follow && map.live.mx != null) { centerOnPlayer({ pull: true }); map.draw(); }
        UI.toast(follow ? '已开启：视图跟随玩家' : '已关闭跟随');
      });
    }

    const bMirror = document.getElementById('btnMirror');
    if (bMirror) bMirror.addEventListener('click', () => {
      if (!map.live.online) { liveKnown = true; lastProbeAt = 0; probeNow(); startProbing(); }
      toggleMirror();
    });
    const stEl = document.getElementById('liveStatus');
    if (stEl) {
      stEl.style.cursor = 'pointer';
      stEl.addEventListener('click', () => {
        if (!map.live.online) {
          liveKnown = true;
          lastProbeAt = 0;
          probeNow();
          startProbing();
        }
      });
    }
    const cMirror = document.getElementById('mirrorClose');
    if (cMirror) cMirror.addEventListener('click', hideMirror);
    const cpBtn = document.getElementById('mirrorCopy');
    if (cpBtn) cpBtn.addEventListener('click', copyMirrorUrl);

    const cbStop = document.getElementById('collectStop');
    if (cbStop) cbStop.addEventListener('click', () => { stopCollectMode(); UI.toast('已结束收集模式'); });

    updateStatus();
    // 仅当已知存在本地 xnavi（URL 含 ?follow=1 / 局域网镜像 / 历史曾连上过）时才在首屏自动探测端口，
    // 避免普通公网访客首屏产生 11 个 127.0.0.1 ERR_CONNECTION_REFUSED 报错
    if (liveKnown) {
      discoverLiveAPI().then(found => {
        if (found) { markLiveKnown(); loadProgress(); startPolling(); return; }
        startProbing();
      });
    }
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && liveKnown) {
        if (map.live.online) loadProgress();
        else probeNow();
      }
    });
  }

  /* ---------- 屏幕常亮（Wake Lock）：跟随定位轮询期间防息屏 ----------
   * 浏览器规定 Wake Lock 仅在 secure context（https/localhost）可用：
   *   - http 局域网镜像页：navigator.wakeLock 不存在 → 静默跳过（零副作用），
   *     防息屏走 certs/ 自签证书 https 模式（v3.1.0）或系统「自动锁定」设置；
   *   - 仅在 live 轮询活跃（跟随定位中）时持锁，离线退避即释放，避免无谓耗电；
   *   - 页面隐藏时系统自动释放锁 → 回前台（visibilitychange）自动重新申请。
   * 修复：certs/README.md 承诺的「屏幕保持常亮」此前从未实现（无调用代码）。 */
  let wakeLock = null;
  async function requestWakeLock() {
    try {
      if (!('wakeLock' in navigator) || wakeLock || document.hidden) return;
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    } catch (e) { /* 用户拒绝或系统限制：静默，不打扰 */ }
  }
  function releaseWakeLock() {
    if (wakeLock) { try { wakeLock.release(); } catch (e) {} wakeLock = null; }
  }
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && pollingActive) requestWakeLock();
  });

  /* ---------- 端口发现（v3.2.2，PLAN-PORT-FAILOVER） ----------
   * xnavi 独占绑定 8766~8770（8766 被占时自动落后端口），网页无状态全扫：
   * 依次探各口 /pos，认准身份字段（app=="xnavi"），取第一个 ok:true 的在线口；
   * 无在线者但有指纹命中 → 记为候补（显示离线）；全无 → 保持离线。
   * 节奏（替代旧 30s 静默轮询）：页面加载探一次；切回标签页/点击页面立即探；
   * 30s 兜底一探。在线后恢复 600ms 轮询（不变）。 */
  const LIVE_PORTS = [8766, 8767, 8768, 8769, 8770];
  let lastProbeAt = 0;
  function probePort(port) {
    return new Promise(resolve => {
      const ctl = ('AbortController' in window) ? new AbortController() : null;
      const timer = ctl ? setTimeout(() => ctl.abort(), 900) : null;
      fetch('http://127.0.0.1:' + port + '/pos?who=web', { cache: 'no-store', signal: ctl && ctl.signal })
        .then(r => r.ok ? r.json() : null)
        .then(j => {
          if (timer) clearTimeout(timer);
          if (!j) { resolve(null); return; }
          if (j.app === 'xnavi') { resolve({ port: port, ok: !!j.ok, rank: 2, uiPrefsGen: typeof j.uiPrefsGen === 'number' ? j.uiPrefsGen : -1 }); return; }
          // 旧版核心（v3.2.1 及以前无指纹字段）：按 /pos 形状兼容识别，
          // 避免新版网页 + 未升级核心的组合失联（rank 低，指纹命中优先）
          if (!j.app && typeof j.gx === 'number' && typeof j.verified === 'boolean') {
            resolve({ port: port, ok: !!j.ok, rank: 1 });
            return;
          }
          resolve(null);
        })
        .catch(() => { if (timer) clearTimeout(timer); resolve(null); });
    });
  }
  async function discoverLiveAPI() {
    if (LIVE_MIRROR) return true;   // 镜像同源页：无需发现
    let fallback = null;
    for (let i = 0; i < LIVE_PORTS.length; i++) {
      const hit = await probePort(LIVE_PORTS[i]);
      if (hit && hit.ok) { LIVE_API = 'http://127.0.0.1:' + LIVE_PORTS[i]; markLiveKnown(); return true; }
      if (hit && (!fallback || hit.rank > fallback.rank)) fallback = hit;   // 指纹优先于旧版兼容
    }
    if (fallback) {
      LIVE_API = 'http://127.0.0.1:' + fallback.port;
      if (typeof fallback.uiPrefsGen === 'number' && fallback.uiPrefsGen >= 0) {
        handleUiPrefsGen(fallback.uiPrefsGen);
      }
    }
    return false;
  }
  function probeNow() {
    if (pollingActive) return;                  // 在线轮询中无需探测
    const now = Date.now();
    if (now - lastProbeAt < 2000) return;       // 事件节流 2s
    lastProbeAt = now;
    discoverLiveAPI().then(found => {
      if (found && !pollingActive) { stopProbing(); startPolling(); loadProgress(); }
    });
  }
  function startProbing() {
    if (!probeTimer) probeTimer = setInterval(probeNow, 30000);   // 30s 兜底
  }
  function stopProbing() {
    if (probeTimer) { clearInterval(probeTimer); probeTimer = null; }
  }

  /* ---------- 轮询退避（V1.6.5）：定位器（xnavi live）未开时 600ms 轮询会刷屏
     ERR_CONNECTION_REFUSED——连续失败 3 次即停，转入 30s 兜底探测，恢复后自动重启轮询 ---------- */
  let pollTimer = null, pollingActive = false, probeTimer = null, progressTimer = null, failCnt = 0;
  // V1.8.1：PC 与手机局域网镜像统一 80ms 串行轮询 + 可配置刷新率上限（默认 60Hz，与屏幕/游戏 120~360Hz 解耦）
  const POLL_MS = 80;
  const SMOOTH_RATE = 20;      // 时间无关指数平滑速率（60Hz 下等价于旧 alpha≈0.28）
  function getMinFrameMs() {
    const cap = (window.BOTW_ADV && typeof window.BOTW_ADV.getFpsCap === 'function')
      ? window.BOTW_ADV.getFpsCap()
      : 60;
    return cap > 0 ? Math.max(0, (1000 / cap) - 1.2) : 0;
  }
  const smooth = {
    rafId: 0,
    hasTarget: false,
    firstFixPending: false,
    lastDrawAt: 0,
    lastStepAt: 0,
    targetMx: 0,
    targetMy: 0,
    targetHeading: null,
    targetCamFacing: null
  };

  function lerpAngle(cur, target, alpha) {
    let diff = ((target - cur + 540) % 360) - 180;
    return ((cur + diff * alpha) % 360 + 360) % 360;
  }

  function stopAnimLoop() {
    if (smooth.rafId) {
      cancelAnimationFrame(smooth.rafId);
      smooth.rafId = 0;
    }
    smooth.hasTarget = false;
    smooth.lastDrawAt = 0;
    smooth.lastStepAt = 0;
  }

  function startAnimLoop() {
    if (smooth.rafId) return;
    function frame(now) {
      smooth.rafId = 0;
      const L = map && map.live;
      if (!L || !L.online || !smooth.hasTarget) return;

      // 刷新率上限节流（默认 60Hz，可在「更多高级设置」调整至 30/60/90/120/跟随显示器）
      const minFrameMs = getMinFrameMs();
      if (minFrameMs > 0 && smooth.lastDrawAt && (now - smooth.lastDrawAt) < minFrameMs && !smooth.firstFixPending) {
        smooth.rafId = requestAnimationFrame(frame);
        return;
      }

      const dx = smooth.targetMx - (L.mx != null ? L.mx : smooth.targetMx);
      const dy = smooth.targetMy - (L.my != null ? L.my : smooth.targetMy);
      let dh = 0;
      if (typeof smooth.targetHeading === 'number') {
        if (typeof L.heading !== 'number') L.heading = smooth.targetHeading;
        dh = ((smooth.targetHeading - L.heading + 540) % 360) - 180;
      }
      let dc = 0;
      if (typeof smooth.targetCamFacing === 'number') {
        if (typeof L.camFacing !== 'number') L.camFacing = smooth.targetCamFacing;
        dc = ((smooth.targetCamFacing - L.camFacing + 540) % 360) - 180;
      }

      const settled = Math.abs(dx) < 0.05 && Math.abs(dy) < 0.05 && Math.abs(dh) < 0.2 && Math.abs(dc) < 0.2;
      if (settled && !smooth.firstFixPending) {
        // 精准落位并自动休眠（静止时 0 CPU/GPU，等下次 /pos 变化再唤醒）
        L.mx = smooth.targetMx;
        L.my = smooth.targetMy;
        if (typeof smooth.targetHeading === 'number') L.heading = smooth.targetHeading;
        if (typeof smooth.targetCamFacing === 'number') L.camFacing = smooth.targetCamFacing;
        smooth.lastStepAt = 0;
        return;
      }

      const dt = smooth.lastStepAt ? Math.min(0.1, Math.max(0.008, (now - smooth.lastStepAt) / 1000)) : (1 / 60);
      smooth.lastStepAt = now;
      smooth.lastDrawAt = now;
      const alpha = 1 - Math.exp(-SMOOTH_RATE * dt);

      L.mx = (L.mx != null ? L.mx : smooth.targetMx) + dx * alpha;
      L.my = (L.my != null ? L.my : smooth.targetMy) + dy * alpha;
      if (typeof smooth.targetHeading === 'number') {
        L.heading = lerpAngle(L.heading, smooth.targetHeading, alpha);
      }
      if (typeof smooth.targetCamFacing === 'number') {
        L.camFacing = lerpAngle(L.camFacing, smooth.targetCamFacing, alpha);
      }
      if (follow) {
        centerOnPlayer(smooth.firstFixPending ? { pull: true } : null);
      }
      smooth.firstFixPending = false;
      map.draw({ dynamicOnly: true });

      smooth.rafId = requestAnimationFrame(frame);
    }
    smooth.rafId = requestAnimationFrame(frame);
  }

  function scheduleNextPoll(delay) {
    if (!pollingActive) return;
    if (pollTimer) clearTimeout(pollTimer);
    pollTimer = setTimeout(runPoll, delay);
  }
  async function runPoll() {
    pollTimer = null;
    if (!pollingActive) return;
    const t0 = performance.now();
    await poll();
    if (!pollingActive) return;
    const elapsed = performance.now() - t0;
    scheduleNextPoll(Math.max(0, POLL_MS - elapsed));
  }
  function startPolling() {
    if (pollingActive) return;
    pollingActive = true;
    failCnt = 0;
    stopProbing();
    scheduleNextPoll(0);
    requestWakeLock();
  }
  function stopPolling() {
    pollingActive = false;
    if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; }
    stopAnimLoop();
    releaseWakeLock();
    startProbing();
  }

  /* ---------- 玩家位置轮询 ---------- */
  async function poll() {
    let p = null;
    try {
      const r = await fetch(LIVE_API + '/pos?who=web&t=' + Date.now(), { cache: 'no-store' });
      if (r.ok) p = await r.json();
    } catch (e) { p = null; }

    /* V1.6.5：连续失败 3 次 → 停轮询转 30s 探测（定位器未开时不刷 ERR_CONNECTION_REFUSED） */
    const online = !!(p && p.ok);
    if (!online) {
      failCnt++;
      if (failCnt >= 3 && pollingActive) stopPolling();
    } else {
      failCnt = 0;
      markLiveKnown();
    }

    const L = map.live;
    L.online = online;
    // V1.5.0：服务端返回 lanUrl（局域网手机镜像入口）→ 刷新面板（变化时才更新 DOM）
    const lanUrl = (p && typeof p.lanUrl === 'string' && p.lanUrl) ? p.lanUrl : '';
    if (lanUrl !== lastLanUrl) { lastLanUrl = lanUrl; renderMirror(lanUrl); }
    if (L.online) {
      // 朝向：若服务提供 heading 优先；否则由独立累积锚点推算运动朝向，静止平滑保持
      if (typeof p.heading === 'number' && !isNaN(p.heading)) {
        smooth.targetHeading = p.heading;
        L.lastMx = p.mx;
        L.lastMy = p.my;
      } else if (L.lastMx == null || L.lastMy == null) {
        L.lastMx = p.mx;
        L.lastMy = p.my;
      } else {
        const dx = p.mx - L.lastMx;
        const dy = p.my - L.lastMy;
        const d = Math.hypot(dx, dy);
        if (d > 120) {
          // 传送大跳变：重置锚点，不改朝向
          L.lastMx = p.mx;
          L.lastMy = p.my;
        } else if (d >= 2.0) {
          // 累积位移 >= 2.0px（约 1.0 米）：更新朝向并推进锚点，兼顾走路转向与静止防抖
          smooth.targetHeading = Math.atan2(dy, dx) * 180 / Math.PI;
          L.lastMx = p.mx;
          L.lastMy = p.my;
        }
      }
      // 视野扇形：有真实相机角时同步，否则清空（从 PC 切回模拟器时回退到运动朝向）
      if (typeof p.camFacing === 'number' && !isNaN(p.camFacing)) {
        smooth.targetCamFacing = p.camFacing;
      } else if (p.hasCam === false) {
        smooth.targetCamFacing = null;
        L.camFacing = null;
      }

      /* V1.7.2：首次定位成功记为一次「拉近」机会（之后跟随只平移，不再干预用户缩放） */
      const firstFix = (L.mx == null);
      const jumpDist = firstFix ? 0 : Math.hypot(p.mx - L.mx, p.my - L.my);
      if (firstFix || jumpDist > 150) {
        // 首次定位或传送大跳变：直接落位，不拖影
        L.mx = p.mx;
        L.my = p.my;
        if (typeof smooth.targetHeading === 'number') L.heading = smooth.targetHeading;
        if (typeof smooth.targetCamFacing === 'number') L.camFacing = smooth.targetCamFacing;
        if (firstFix) smooth.firstFixPending = true;
      }
      smooth.targetMx = p.mx;
      smooth.targetMy = p.my;
      smooth.hasTarget = true;
      const needPos = L.mx == null || Math.abs(smooth.targetMx - L.mx) >= 0.05 || Math.abs(smooth.targetMy - L.my) >= 0.05;
      const needH = typeof smooth.targetHeading === 'number' &&
        (typeof L.heading !== 'number' || Math.abs(((smooth.targetHeading - L.heading + 540) % 360) - 180) >= 0.2);
      const needC = typeof smooth.targetCamFacing === 'number' &&
        (typeof L.camFacing !== 'number' || Math.abs(((smooth.targetCamFacing - L.camFacing + 540) % 360) - 180) >= 0.2);
      if (smooth.firstFixPending || needPos || needH || needC) {
        startAnimLoop();
      }

      L.gx = p.gx; L.gy = p.gy; L.gz = p.gz;
      L.verified = !!p.verified;
      // 目标变更后 1.8s 内忽略服务端滞后一帧的旧 target 回显，防刚点导航即被旧目标打断重播
      if (Date.now() >= targetMutateUntil) {
        L.tgt = (p.target && typeof p.target.x === 'number') ? p.target : null;
      }
      L.tdist = L.tgt ? Math.hypot(L.tgt.x - p.mx, L.tgt.y - p.my) * 0.5 : null;
      checkKorokPathRelay();
      checkNavTargetDone();
      feedVoice(null);
      /* 声之记忆软钩子：未加载 vm-player.js 时静默跳过；喂地图 mx/my（与标点同系） */
      if (window.BOTW_VM && typeof window.BOTW_VM.feedPos === 'function') {
        try { window.BOTW_VM.feedPos({ mx: p.mx, my: p.my, located: !!L.verified }); } catch (e) {}
      }
      const key = Math.round(p.mx) + ',' + Math.round(p.my);
      if (key !== lastPosKey) {
        lastPosKey = key;
        L.trail.push([p.mx, p.my]);
        if (L.trail.length > 600) L.trail.shift();
        if (follow && jumpDist > 150) { centerOnPlayer(null); }
      }
      if (uiPrefsInit) syncConfig();
    } else {
      lastPosKey = null;
      stopAnimLoop();
      if (failCnt >= 5) {
        L.heading = null;
        L.camFacing = null;
        L.lastMx = null;
        L.lastMy = null;
        smooth.targetHeading = null;
        smooth.targetCamFacing = null;
      }
    }
    // 进度代次变化（xnavi 检测到新存档后更新 progressGen → 通知网页只读一次 /progress）
    // 移出 L.online，即使暂停定位也能实时同步存档进度
    if (p && typeof p.progressGen === 'string' && p.progressGen && p.progressGen !== map.live.progGen) {
      const now = Date.now();
      if (progLoading) {
        progPending = true;
      } else if (now - lastProgFetch > 1000) {
        lastProgFetch = now;
        loadProgress();
      }
    }
    // 跨窗口 / 跨在线本地源对等显示设置同步（移出 L.online，只要连上 core 即生效）
    if (p && typeof p.uiPrefsGen === 'number') {
      handleUiPrefsGen(p.uiPrefsGen);
    }
    updateStatus();
    tickCollectMode();
    const dk = (L.online ? '1' : '0') + (L.verified ? 'v' : '') +
               (L.mx != null ? Math.round(L.mx / 2) + ':' + Math.round(L.my / 2) : '') +
               (L.heading != null ? 'h' + Math.round(L.heading / 4) : '') +
               (L.camFacing != null ? 'c' + Math.round(L.camFacing / 3) : '') +
               (L.tgt ? 't' : '') + (L.tdist != null ? Math.round(L.tdist / 10) : '');
    if (dk !== lastDrawKey) {
      lastDrawKey = dk;
      map.draw({ dynamicOnly: true });
    }
  }

  function handleUiPrefsGen(srvGen) {
    if (!uiPrefsSyncEnabled) {
      uiPrefsInit = true;
      return;
    }
    const nowUP = Date.now();
    if (!uiPrefsInit) {
      if (srvGen > 0) {
        if (uiPrefsFetching) return;
        uiPrefsFetching = true;
        lastUiPrefsFetch = nowUP;
        fetch(LIVE_API + '/ui-prefs?t=' + nowUP, { cache: 'no-store' })
          .then(r => r.ok ? r.json() : null)
          .then(res => {
            uiPrefsInit = true;
            if (res && res.ok && res.data) {
              lastUiPrefsGen = typeof res.updatedAt === 'number' ? res.updatedAt : srvGen;
              applyRemoteUiPrefs(res.data);
            } else {
              lastUiPrefsGen = srvGen;
            }
          })
          .catch(() => {})
          .finally(() => { uiPrefsFetching = false; });
      } else {
        uiPrefsInit = true;
        lastUiPrefsGen = 0;
        pushUiPrefs(collectUiPrefs());
      }
      return;
    }
    if (srvGen > 0 && srvGen !== lastUiPrefsGen && !uiPrefsFetching && nowUP - lastUiPrefsFetch > 500) {
      uiPrefsFetching = true;
      lastUiPrefsFetch = nowUP;
      fetch(LIVE_API + '/ui-prefs?t=' + nowUP, { cache: 'no-store' })
        .then(r => r.ok ? r.json() : null)
        .then(res => {
          if (res && res.ok && res.data) {
            lastUiPrefsGen = typeof res.updatedAt === 'number' ? res.updatedAt : srvGen;
            applyRemoteUiPrefs(res.data);
          } else {
            lastUiPrefsGen = srvGen;
          }
        })
        .catch(() => {})
        .finally(() => { uiPrefsFetching = false; });
    }
  }

  function collectUiPrefs() {
    const out = {};
    if (window.BOTW_SETTINGS && window.BOTW_SETTINGS.s) out.settings = window.BOTW_SETTINGS.s;
    if (window.BOTW_ADV && window.BOTW_ADV.s) out.adv = window.BOTW_ADV.s;
    if (map && map.regionStyle) out.regionStyle = Object.assign({}, map.regionStyle);
    if (map && map.enabled) out.enabled = [...map.enabled];
    if (map && map.matIds) out.matIds = [...map.matIds];
    try { out.sideTab = localStorage.getItem('botwmap.sideTab.v1') || 'explore'; } catch (e) {}
    if (window.QuestData && typeof window.QuestData.getLayers === 'function') out.questLayers = window.QuestData.getLayers();
    if (window.ChestPanel && typeof window.ChestPanel.getLayers === 'function') out.chestLayers = window.ChestPanel.getLayers();
    if (window.EquipPanel && typeof window.EquipPanel.getLayers === 'function') out.equipLayers = window.EquipPanel.getLayers();
    if (window.CampPanel && typeof window.CampPanel.getLayers === 'function') out.campLayers = window.CampPanel.getLayers();
    // 跨端同步手动标记方案（含主地图 + 宝箱 + 任务 + 装备 4 组手动层）与自定义图钉标记
    if (window.BOTW_MANUAL_PROFILES && typeof window.BOTW_MANUAL_PROFILES.getState === 'function') {
      out.manualProfiles = window.BOTW_MANUAL_PROFILES.getState();
    }
    if (map && map.manualDone) out.manualDone = [...map.manualDone];
    if (window.ChestPanel && typeof window.ChestPanel.getManualDone === 'function') out.chestManualDone = window.ChestPanel.getManualDone();
    if (window.QuestDone && typeof window.QuestDone.getManualDone === 'function') out.questManualDone = window.QuestDone.getManualDone();
    if (window.EquipPanel && window.EquipPanel.EquipDone && typeof window.EquipPanel.EquipDone.getManualDone === 'function') out.equipManualDone = window.EquipPanel.EquipDone.getManualDone();
    if (map && Array.isArray(map.customMarkers)) out.customMarkers = map.customMarkers;
    if (isMiniWindow) {
      out.miniCleanMode = !!(document.body && document.body.classList.contains('clean-mode'));
      lastMiniCleanMode = out.miniCleanMode;
    } else if (typeof lastMiniCleanMode === 'boolean') {
      out.miniCleanMode = lastMiniCleanMode;
    }
    return out;
  }

  function applyRemoteUiPrefs(data) {
    if (!data || typeof data !== 'object' || !map) return;
    window._botwApplyingUiPrefs = true;
    try {
      if (data.settings && window.BOTW_SETTINGS) {
        window.BOTW_SETTINGS.s = Object.assign({}, window.BOTW_SETTINGS.D, data.settings);
        if (data.settings.hideCats) {
          window.BOTW_SETTINGS.s.hideCats = Object.assign({}, window.BOTW_SETTINGS.D.hideCats, data.settings.hideCats);
        }
        try { localStorage.setItem('botwmap.settings.v1', JSON.stringify(window.BOTW_SETTINGS.s)); } catch (e) {}
        if (window.UI && typeof window.UI.applySettingsToMap === 'function') window.UI.applySettingsToMap();
      }
      if (data.adv && typeof data.adv === 'object' && window.BOTW_ADV && typeof window.BOTW_ADV.applyState === 'function') {
        window.BOTW_ADV.applyState(data.adv);
      }
      if (data.regionStyle && typeof data.regionStyle === 'object') {
        map.regionStyle = Object.assign({}, map.regionStyle || {}, data.regionStyle);
        try { localStorage.setItem('botwmap.style.v3', JSON.stringify(map.regionStyle)); } catch (e) {}
      }
      if (Array.isArray(data.enabled)) {
        const cleanEnabled = (typeof ACTIVE_CATS !== 'undefined')
          ? data.enabled.filter(k => ACTIVE_CATS.has(k))
          : data.enabled;
        map.enabled = new Set(cleanEnabled);
        try { localStorage.setItem('botwmap.layers.v1', JSON.stringify([...map.enabled])); } catch (e) {}
        document.querySelectorAll('#layerList .lrow[data-cat]').forEach(r => {
          r.classList.toggle('on', map.enabled.has(r.dataset.cat));
        });
        if (map.enabled.has('seed') && window.UI && typeof window.UI.ensureKoroksLoaded === 'function') {
          window.UI.ensureKoroksLoaded();
        }
      }
      if (data.questLayers && window.QuestData && typeof window.QuestData.applyLayers === 'function') {
        window.QuestData.applyLayers(data.questLayers);
      }
      if (data.chestLayers && window.ChestPanel && typeof window.ChestPanel.applyLayers === 'function') {
        window.ChestPanel.applyLayers(data.chestLayers);
      }
      if (data.equipLayers && window.EquipPanel && typeof window.EquipPanel.applyLayers === 'function') {
        window.EquipPanel.applyLayers(data.equipLayers);
      }
      if (data.campLayers && window.CampPanel && typeof window.CampPanel.applyLayers === 'function') {
        window.CampPanel.applyLayers(data.campLayers);
      }
      if (data.manualProfiles && window.BOTW_MANUAL_PROFILES && typeof window.BOTW_MANUAL_PROFILES.applyRemoteState === 'function') {
        window.BOTW_MANUAL_PROFILES.applyRemoteState(data.manualProfiles);
      } else {
        if (Array.isArray(data.manualDone)) {
          map.manualDone = new Set(data.manualDone);
          if (map.dedupeManualDone) map.dedupeManualDone();
          try { localStorage.setItem('botwmap.manualDone.v1', JSON.stringify([...map.manualDone])); } catch (e) {}
        }
        if (Array.isArray(data.chestManualDone) && window.ChestPanel && typeof window.ChestPanel.applyManualDone === 'function') {
          window.ChestPanel.applyManualDone(data.chestManualDone);
        }
        if (Array.isArray(data.questManualDone) && window.QuestDone && typeof window.QuestDone.applyManualDone === 'function') {
          window.QuestDone.applyManualDone(data.questManualDone);
          if (window._questRefreshRows) window._questRefreshRows();
        }
        if (Array.isArray(data.equipManualDone) && window.EquipPanel && window.EquipPanel.EquipDone && typeof window.EquipPanel.EquipDone.applyManualDone === 'function') {
          window.EquipPanel.EquipDone.applyManualDone(data.equipManualDone);
        }
      }
      if (Array.isArray(data.customMarkers)) {
        map.customMarkers = data.customMarkers;
        try { localStorage.setItem('botwmap.custom.v1', JSON.stringify(map.customMarkers)); } catch (e) {}
      }
      if ((data.sideTab === 'explore' || data.sideTab === 'material') && typeof window._applySideTab === 'function') {
        window._applySideTab(data.sideTab);
      }
      if (Array.isArray(data.matIds)) {
        try { localStorage.setItem('botwmap.matLayers.v1', JSON.stringify(data.matIds)); } catch (e) {}
        if (data.matIds.length > 0 && !map.MATS && window.UI && typeof window.UI.ensureMaterialsLoaded === 'function') {
          const ids = data.matIds.slice();
          window.UI.ensureMaterialsLoaded().then(() => {
            if (!map.MATS) return;
            map.matIds = new Set(ids.filter(i => Number.isInteger(i) && map.MATS.materials[i]));
            document.querySelectorAll('#layerList .mat-item').forEach(r => r.classList.toggle('on', map.matIds.has(+r.dataset.matid)));
            if (window.UI && typeof window.UI.updateLayerList === 'function') window.UI.updateLayerList();
            if (typeof map.draw === 'function') map.draw();
          });
        } else {
          map.matIds = new Set(data.matIds);
          document.querySelectorAll('#layerList .mat-item').forEach(r => r.classList.toggle('on', map.matIds.has(+r.dataset.matid)));
        }
      }
      if (typeof data.miniCleanMode === 'boolean') {
        lastMiniCleanMode = data.miniCleanMode;
        if (isMiniWindow && typeof applyCleanModeFn === 'function') {
          applyCleanModeFn(data.miniCleanMode);
        }
      }
      if (window.UI && typeof window.UI.updateLayerList === 'function') window.UI.updateLayerList();
      if (window.UI && typeof window.UI.renderStats === 'function') window.UI.renderStats();
      if (typeof window.__syncLayerBtns === 'function') window.__syncLayerBtns();
      if (typeof map.draw === 'function') map.draw();
    } finally {
      window._botwApplyingUiPrefs = false;
    }
  }

  function pushUiPrefs(prefs) {
    if (!prefs || typeof prefs !== 'object') return;
    fetch(LIVE_API + '/ui-prefs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ updatedAt: Date.now(), data: prefs })
    }).then(r => r.ok ? r.json() : null)
      .then(res => {
        if (res && res.ok && typeof res.updatedAt === 'number') lastUiPrefsGen = res.updatedAt;
      }).catch(() => {});
  }

  window.addEventListener('botw-ui-prefs-changed', () => {
    if (!uiPrefsSyncEnabled || window._botwApplyingUiPrefs) return;
    if (uiPrefsPushTimer) clearTimeout(uiPrefsPushTimer);
    uiPrefsPushTimer = setTimeout(() => {
      if (!uiPrefsSyncEnabled || window._botwApplyingUiPrefs) return;
      pushUiPrefs(collectUiPrefs());
    }, 200);
  });

  /* ---------- 状态胶囊（底栏正上方居中：状态灯 + 游戏三维坐标 / 离线悬停坐标） ---------- */
  function updateStatus() {
    updateCleanCoord(map && map.live);
    const el = document.getElementById('liveStatus');
    if (!el) return;
    const L = map.live;
    let txt, cls;
    if (!L.online) {
      txt = window.__hoverCoord ? ('离线 · ' + window.__hoverCoord) : '离线 · 可上传存档';
      cls = 'off';
    } else if (!L.verified) {
      txt = '定位中… 请移动角色';
      cls = 'warn';
    } else {
      txt = (window.fmtCoord ? window.fmtCoord(L.gx, L.gz, L.gy) : `X ${Math.round(L.gx)} · Z ${Math.round(L.gz)} · Y ${Math.round(L.gy)}`) +
            (L.tdist != null ? ` · 目标 ${Math.round(L.tdist)}m` : '');
      cls = 'on';
    }
    if (el.dataset.txt !== txt || el.dataset.cls !== cls) {
      el.dataset.txt = txt;
      el.dataset.cls = cls;
      el.className = 'live-status ' + cls;
      el.innerHTML = '<span class="live-dot"></span><span class="live-txt"></span>';
      el.lastChild.textContent = txt;
    }
  }
  window._botwRefreshStatus = updateStatus;

  /* ---------- 图层勾选 → 服务配置（悬浮窗读取同一份） ---------- */
  function syncConfig() {
    const cats = [...map.enabled].map(k => CAT_CN[k]).filter(Boolean);
    const sig = cats.slice().sort().join(',');
    if (sig === cfgSent) return;
    cfgSent = sig;
    fetch(LIVE_API + '/config', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cats }),
    }).catch(() => { cfgSent = null; });
  }

  /* ---------- 存档进度加载（标点就近匹配 + 计数） ---------- */
  // 优先从本地追踪服务 /progress 实时拉取（游戏内保存后自动更新）；
  // 服务不可用时降级到静态文件（旧 Python 版/本地构建产物）。
  async function loadProgress(manual) {
    if (progLoading) { progPending = true; return; }
    progLoading = true;
    try {
      let progJson = null;
      const r = await fetch(LIVE_API + '/progress?t=' + Date.now(), { cache: 'no-store' });
      if (r.ok) {
        progJson = await r.json();
        applyProgress(progJson);
      } else {
        const r2 = await fetch('../data/progress_points.json?t=' + Date.now(), { cache: 'no-store' });
        if (r2.ok) applyProgress(await r2.json());
      }
      // 新版 xnavi：/progress 已包含全量 sync 载荷，网页直接渲染（零二进制解析、零加载大表）
      if (progJson && progJson.sync && typeof SAVE_UPLOAD !== 'undefined' && SAVE_UPLOAD.applySync) {
        try {
          SAVE_UPLOAD.applySync(progJson.sync, progJson.counts, progJson.hardMode);
        } catch (eSync) {
          console.warn('[live] applySync 失败:', eSync);
        }
      } else if (typeof SAVE_UPLOAD !== 'undefined' && SAVE_UPLOAD.applySave) {
        // 兼容老版 xnavi：/progress 无 sync 字段时降级拉取 /save 二进制
        try {
          const rSave = await fetch(LIVE_API + '/save?t=' + Date.now(), { cache: 'no-store' });
          if (rSave.ok) {
            const buf = await rSave.arrayBuffer();
            SAVE_UPLOAD.applySave(buf, 'game_data.sav', !manual);
          }
        } catch (eSave) {
          console.warn('[live] 降级拉取 /save 失败:', eSave);
        }
      }
    } catch (e) { /* 离线时静默 */ } finally {
      progLoading = false;
      if (progPending) {
        progPending = false;
        setTimeout(() => loadProgress(false), 50);
      }
    }
  }

  function applyProgress(j) {
    // V1.4.4 格式防御（线上 Bug3）：xnavi /progress 按当前游戏分两种口径——
    //   BOTW = points 数组；TOTK = doneIds/mapped/counts（无 points）。
    // 若不判格式，TOTK 口径会被当成"空进度"应用，把所有已收集标记误清为未完成。
    // 标准：无 points 数组 → 不应用、保留现状、提示一次。
    if (!j || !Array.isArray(j.points)) {
      if (!progWarned) {
        progWarned = true;
        UI.toast(urlGame === 'totk'
          ? '当前 xnavi 识别为 TOTK，进度请查看 totk 地图'
          : '进度数据格式不符（非 BOTW 口径），已保留当前进度');
      }
      return;
    }
    map.live.pointsLoaded = true;    // points 口径已成功应用 → saveLoaded 判定依据（map.js）
    const points = j.points;
    // 已完成点的索引：
    //   1. doneById（优先）：p.t + ':' + p.en —— korok(900)/tower(15)/beast(4) 均与 mk.id 100% 精确一致，
    //      彻底免疫坐标校准/偏移与相邻串标（Debug #63：v1.9.4 校准 900 克洛格坐标后旧 8px 距离匹配漏 216 + 串 2）。
    //   2. grid（兜底，128px 格 + 8px 半径）：仅用于 p.en 为空或与 mk.id 不同名的类型（16 个 DLC 神庙、23 个回忆）；
    //      korok 严禁回落坐标兜底，杜绝相邻克洛格（如 Seed356/Seed357 仅隔 5.71px）串标。
    const CELL = 128;
    const doneById = new Set();
    const grid = new Map();
    for (const p of points) {
      if (!p.done) continue;
      if (p.en) doneById.add(p.t + ':' + p.en);
      if (p.t === 'korok') continue;
      const gk = Math.floor(p.x / CELL) + '_' + Math.floor(p.y / CELL);
      if (!grid.has(gk)) grid.set(gk, []);
      grid.get(gk).push(p);
    }
    const done = new Set();
    for (const mk of map.markers) {
      const t = DONE_TYPES[mk.cat];
      let hit = false;
      if (t) {
        if (doneById.has(t + ':' + mk.id)) {
          hit = true;
        } else if (t !== 'korok') {
          const cx = Math.floor(mk.px[0] / CELL), cy = Math.floor(mk.px[1] / CELL);
          for (let dx = -1; dx <= 1 && !hit; dx++) {
            for (let dy = -1; dy <= 1 && !hit; dy++) {
              const arr = grid.get((cx + dx) + '_' + (cy + dy));
              if (!arr) continue;
              for (const p of arr) {
                if (p.t === t && Math.hypot(p.x - mk.px[0], p.y - mk.px[1]) <= 8) {
                  hit = true; break;
                }
              }
            }
          }
        }
      }
      if (hit) {
        done.add(mk.id);
      } else if (!t && map.doneSet.has(mk.id)) {
        // Q13：存档未覆盖的类别（宝箱/EX 宝箱/材料/自定义等）——服务器无判据，
        // 本地手动标记为准（doneSet 持久化），不再被每次同步抹掉；
        // 五大可收集类仍严格以存档为准（设计初衷不变）
        done.add(mk.id);
      }
    }
    /* V1.7.2：/progress 只负责 5 类可收集点（神庙/塔/克洛格/回忆/神兽）的判定；
       其余类别（讨伐 BOSS、宝箱、任务、武器图鉴等）由存档解析（/save → applySave）注入，
       原样继承 —— 旧实现直接 map.liveDone = done 整体替换，每 2s 轮询都会把刚同步进来的
       讨伐标记抹掉（历史上全靠本地 doneSet 兜底侥幸保住，属于隐性依赖）。 */
    const next = new Set(done);
    if (map.liveDone) {
      for (const id of map.liveDone) {
        if (next.has(id)) continue;
        const mk = byId(id);
        if (mk && !DONE_TYPES[mk.cat]) next.add(id);   // 非 5 类：继承存档解析结果
      }
    }
    const changed = map.liveDone.size !== next.size;
    map.liveDone = next;
    // 存档层更新后与手动层自动去重（仅移除存档已完成的重复项，绝不覆盖其余手动标记）
    if (map.dedupeManualDone && map.dedupeManualDone()) {
      try { localStorage.setItem('botwmap.manualDone.v1', JSON.stringify([...map.manualDone])); } catch (e) {}
    }
    // 吸收式合并：存档已收集 → 写回本地完成集合（持久化，离线打开也保留；以存档为准）
    let grew = false;
    for (const id of next) {
      if (!map.doneSet.has(id)) { map.doneSet.add(id); grew = true; }
    }
    if (grew) UI.persistDone();
    map.live.counts = j.counts || null;
    map.live.progGen = j.generated || '';
    if (changed || grew) { map.draw(); UI.renderStats(); UI.updateLayerList(); }
  }

  /* ---------- 视图跟随玩家 ---------- */
  /* V1.7.2：跟随只负责「平移」，不再改动缩放。
   * 旧实现每次位置更新都执行 缩放 = max(当前缩放, 0.55)，0.55 相当于全图适配的 ~1222%，
   * 于是用户主动缩到 100% / 200% 想看大范围，下一 tick 就被硬拽回跟随级别。
   * 现在只有「刚开启跟随」或「首次定位成功」时做一次性拉近（且仅当当前比可读阈值更远），
   * 之后用户缩放多少就保持多少。 */
  const FOLLOW_MIN_SCALE = 0.55;   // 一次性拉近的目标缩放（能看清地形的档位）
  function centerOnPlayer(opts) {
    const L = map.live;
    if (L.mx == null) return;
    const pull = !!(opts && opts.pull);
    let s = map.view.scale;
    if (pull && s < FOLLOW_MIN_SCALE) s = FOLLOW_MIN_SCALE;
    map.view.x = map.w / 2 - L.mx * s;
    const vy = (window.CardLayout && window.CardLayout.focusY) ? window.CardLayout.focusY(map) : (map.h / 2);
    map.view.y = vy - L.my * s;
    map.view.scale = s;
  }

  /* ---------- 克洛格路径起点解析与二段接力（97 条追花 / 树桩赛跑：先导起点，到达起点 <=20m 自动切终点） ---------- */
  let _kpMap = null;
  const pathReachedStart = new Set(); // 已到达起点的路径克洛格 id（进入阶段 2：指向终点 mk.px）
  const PATH_RELAY_M = 20;

  function getKorokPathItem(id) {
    if (!id || typeof window === 'undefined' || !window.KOROK_PATHS || !Array.isArray(window.KOROK_PATHS.items)) return null;
    if (!_kpMap) {
      _kpMap = new Map();
      window.KOROK_PATHS.items.forEach(it => { if (it && it.id) _kpMap.set(it.id, it); });
    }
    return _kpMap.get(id) || null;
  }

  function resolveNavPoint(mk) {
    if (!mk || !mk.px) return null;
    let px = mk.px;
    let voiceType = mk.cat || '';
    let isPathStart = false;
    let startTag = '';
    if (mk.cat === 'seed') {
      const kp = getKorokPathItem(mk.id);
      if (kp && Array.isArray(kp.path) && kp.path.length >= 2) {
        if (!pathReachedStart.has(mk.id)) {
          px = kp.path[kp.path.length - 1];
          isPathStart = true;
          const hintEn = String(kp.hint_en || '').toLowerCase();
          const isFlower = hintEn.indexOf('flower') >= 0 || kp.type === '追花';
          voiceType = isFlower ? 'korok_flower' : 'korok_race';
          startTag = isFlower ? '追花起点' : '赛跑起点';
        }
      }
    }
    return { x: px[0], y: px[1], voiceType, isPathStart, startTag };
  }

  /* 阶段 1 -> 阶段 2 自动接力：玩家抵达路径克洛格起点 (<=20m) 后，导航线自动切换指向终点 mk.px */
  function checkKorokPathRelay() {
    if (!curId || !map || !map.live || !map.live.online || map.live.mx == null) return;
    const mk = byId(curId);
    if (!mk || mk.cat !== 'seed' || pathReachedStart.has(mk.id)) return;
    const kp = getKorokPathItem(mk.id);
    if (!kp || !Array.isArray(kp.path) || kp.path.length < 2) return;
    const startPx = kp.path[kp.path.length - 1];
    const dStart = Math.hypot(startPx[0] - map.live.mx, startPx[1] - map.live.my) * 0.5;
    if (dStart <= PATH_RELAY_M) {
      pathReachedStart.add(mk.id);
      if (navTgt) navTgt = { x: mk.px[0], y: mk.px[1], origX: mk.px[0], origY: mk.px[1], name: mk.name || mk.en || '' };
      // 立即更新本地绘制目标，无需等下一帧 /pos 回显
      map.live.tgt = { name: mk.name || mk.en || '', x: mk.px[0], y: mk.px[1], type: 'seed' };
      map.live.tdist = Math.hypot(mk.px[0] - map.live.mx, mk.px[1] - map.live.my) * 0.5;
      postTarget(mk, '已到达起点 · 引导线已切换至终点');
    }
  }

  function lookupHeight(id, x, y) {
    if (typeof window !== 'undefined' && window.BOTW_HEIGHTS && typeof window.BOTW_HEIGHTS.lookup === 'function') {
      return window.BOTW_HEIGHTS.lookup(id, [x, y]);
    }
    return null;
  }

  function notifyNavChange() {
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      try { window.dispatchEvent(new CustomEvent('botw:navchange')); } catch (e) {}
    }
  }

  /* ---------- 语音导航软钩子（零耦合：未加载 voice-nav.js 时静默跳过） ---------- */
  function feedVoice(ev, mkOverride) {
    if (typeof window === 'undefined' || !window.VoiceNav || typeof window.VoiceNav.feed !== 'function') return;
    if (ev === 'clear' || ev === 'all_done') {
      window.VoiceNav.feed({ event: ev });
      return;
    }
    const L = map && map.live;
    const player = (L && L.online && L.mx != null)
      ? { x: L.mx, y: L.my, z: (typeof L.gy === 'number' && isFinite(L.gy)) ? L.gy : null, located: true }
      : null;
    let target = null;
    if (mkOverride && mkOverride.px) {
      const rp = resolveNavPoint(mkOverride);
      target = {
        id: mkOverride.id || '',
        name: mkOverride.name || mkOverride.en || '',
        x: rp.x,
        y: rp.y,
        z: lookupHeight(mkOverride.id, rp.x, rp.y),
        type: rp.voiceType,
      };
    } else if (L && L.tgt && typeof L.tgt.x === 'number') {
      const mk = curId ? byId(curId) : null;
      const rp = mk ? resolveNavPoint(mk) : null;
      const tx = L.tgt.x, ty = L.tgt.y;
      target = {
        id: curId || '',
        name: L.tgt.name || (mk ? (mk.name || mk.en || '') : ''),
        x: tx,
        y: ty,
        z: lookupHeight(curId || '', tx, ty),
        type: (rp && rp.voiceType) || L.tgt.type || '',
      };
    }
    window.VoiceNav.feed({ player, target, event: ev || null });
  }

  /* ---------- 导航目标 ---------- */
  let navTgt = null;   // v1.4.0：本地记录的手动导航目标（用于再次点击停止导航）
  let targetMutateUntil = 0;  // 修改/清除目标后 1.8s 内屏蔽 /pos 旧目标回显

  function isSameTarget(px) {
    if (!px || px.length < 2) return false;
    const cur = currentTarget();
    if (!cur) return false;
    if (Math.abs(cur.x - px[0]) < 2 && Math.abs(cur.y - px[1]) < 2) return true;
    if (cur.origX != null && Math.abs(cur.origX - px[0]) < 2 && Math.abs(cur.origY - px[1]) < 2) return true;
    return false;
  }

  /* 当前单点导航目标若已被标记完成（手动/存档同步）→ 自动停止导航 */
  function checkNavTargetDone() {
    if (mode) return;  // 收集模式由 tickCollectMode 负责自动续导下一个
    const cur = currentTarget();
    if (!cur) return;
    // 1. 宝箱层完成检查（存档同步或手动勾选）
    if (window.ChestPanel && typeof window.ChestPanel.isDone === 'function' && window.ChestPanel.isDone([cur.x, cur.y])) {
      clearNav();
      return;
    }
    // 2. 主标点完成检查
    if (curId) {
      const mk = byId(curId);
      if (mk && map && map._mkDone && map._mkDone(mk)) {
        clearNav();
      }
    }
  }

  function navigate(mk) {
    if (!map.live.online) { UI.toast('服务未连接，无法导航'); return; }
    // 收集模式中导航其他类别标注 → 退出收集模式（当前引导线保留）
    if (mode && mk.cat !== mode.cat) stopCollectMode();
    if (mk.id !== curId) pathReachedStart.delete(mk.id);
    curId = mk.id || null;
    /* V1.7.6：单点导航也进入卡片伴随 —— 目标是呀哈哈就按 50/60 弹收卡。
       navFollow 内部按当前真实距离判定，不会把「离开 60m 收卡」弄失效。 */
    navFollow(mk);
    if (mode) {
      /* 用户手动导航 = 主观选择 → 原地 30m 内不被就近切走（走开后自动恢复动态就近） */
      if (mode.cat === 'seed' && map.live.mx != null) mode.pin = { x: map.live.mx, y: map.live.my };
      if (mode.cat !== 'seed') mode.arrivedMem = distM(mk) <= ARRIVE_M_MEM;
      renderCollectBar();
    }
    const rp = resolveNavPoint(mk);
    navTgt = { x: rp.x, y: rp.y, origX: mk.px[0], origY: mk.px[1], name: mk.name || mk.en || '' };
    targetMutateUntil = Date.now() + 1800;
    map.live.tgt = { name: mk.name || mk.en || '', x: rp.x, y: rp.y, type: rp.voiceType || mk.cat || '' };
    map.live.tdist = (map.live.mx != null) ? Math.hypot(rp.x - map.live.mx, rp.y - map.live.my) * 0.5 : null;
    const baseName = mk.name || mk.en || '目标';
    const toastMsg = rp.isPathStart
      ? ('已设置导航：' + baseName + '（' + rp.startTag + '）')
      : ('已设置导航：' + baseName);
    postTarget(mk, toastMsg);
    feedVoice('start_nav', mk);
    notifyNavChange();
    if (map && map.draw) map.draw();
  }

  function clearNav() {
    targetMutateUntil = Date.now() + 1800;
    fetch(LIVE_API + '/target', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clear: true }),
    }).catch(() => {});
    navTgt = null;
    curId = null;
    pathReachedStart.clear();
    if (map && map.live) {
      map.live.tgt = null;
      map.live.tdist = null;
    }
    resetCard();          // 停止导航 → 收卡、停止跟随
    feedVoice('clear');
    notifyNavChange();
    if (UI && UI.refreshNavButton) UI.refreshNavButton();
    if (map && map.draw) map.draw();
  }

  /* v1.4.0：导航/停止切换 —— 同一目标再次点击 = 停止导航（标记与材料点通用） */
  function toggleNav(mk) {
    if (!mk || !mk.px) return;
    if (!map.live.online) { UI.toast('服务未连接，无法导航'); return; }
    const rp = resolveNavPoint(mk);
    const x = rp ? rp.x : mk.px[0];
    const y = rp ? rp.y : mk.px[1];
    if (isSameTarget([x, y]) || isSameTarget(mk.px)) {
      clearNav();
      UI.toast('已停止导航：' + (mk.name || mk.en || '目标'));
    } else {
      navigate(mk);
    }
    if (UI && UI.refreshNavButton) UI.refreshNavButton();
  }
  function currentTarget() { return navTgt || (map && map.live && map.live.tgt) || null; }

  /* ---------- 收集模式（克洛格 连续自动导航 + 自动弹卡） ----------
   * V1.7.6 重构，对齐 TOTKmap explore-auto 的成熟玩法（BOTW 无高度，全按平面算，1px = 0.5m）：
   *   - 驱动：沿用既有 600ms /pos 轮询，每帧用「实时坐标」重算最近未完成点
   *           → 走路绕路、骑马跑偏、神庙传送，全靠下一次计算覆盖，不需要识别传送
   *   - 切点：最近点比当前目标近 15m 以上才切（防两卡中线来回闪跳）
   *   - 弹卡：≤50m 弹出该标点解谜卡，>60m 收起（50/60 之间是迟滞带）
   *   - 弹卡资格：收集模式 + 已完成过至少 1 个目标。第一颗的选择权在用户，系统不弹
   *   - 让位：用户正在看材料 / 任务 / 宝箱 / 装备 / 别类标点卡时不弹，关掉后仍在内圈补弹
   *   - 保护：用户手动点选（收集 / 导航）的标点，原地 30m 内不被就近切走；走/传出 30m 自动解除
   *   - 续导：当前目标完成（手动勾选 / 存档同步）→ 立刻取最近未完成点，≤50m 弹卡，>50m 收卡
   *   - 回忆（memory）沿用旧口径：15m 仅提示、不弹卡、不切点（数量少，不值得上这套）
   *   - 退出：横幅「结束」/ 手动导航其他类别标注 / 服务离线自动暂停（恢复后继续）
   */
  // 照片回忆 13 个（tier='photo'，含最终 #17）才进收集自动队列；EX / 英杰 / 大师剑自动获得不排队
  function isPhotoMemory(mk) {
    return !!(mk.extra && mk.extra.tier === 'photo');
  }
  const ARRIVE_M = 50;        // 呀哈哈：进入 50m 弹卡
  const LEAVE_M = 60;         // 呀哈哈：离开 60m 收卡
  const ARRIVE_M_MEM = 15;    // 回忆：仅到达提示
  const SWITCH_HYST = 15;     // 切点防抖：更近点必须再近 15m 才抢
  const PIN_RELEASE = 30;     // 手动保护释放位移
  let mode = null;            // 收集模式 { cat, done, pin, arrivedMem }（队列/切点/续导）
  let curId = null;           // 当前导航目标标记 id
  /* V1.7.6 统一规则：自动弹卡不再挂在收集模式上，而是挂「当前导航目标」——
     任何入口（收集模式 / 单点导航 / 续导 / 自动切点）把目标设成呀哈哈，
     到 50m 就弹卡、到 60m 就收卡。收集模式只负责找最近、切点、续导。 */
  let cardNav = { id: null, arrived: false, autoId: null, flipLock: false };
  let offlineAt = 0;          // 本次掉线起点（掉线 >3s 收掉自动卡，避免卡死）

  /* 玩家到标点的平面距离（游戏米；路径类克洛格按起点算） */
  function distM(mk) {
    const L = map.live;
    if (!mk || !mk.px || !L || L.mx == null) return Infinity;
    const rp = resolveNavPoint(mk);
    return Math.hypot(rp.x - L.mx, rp.y - L.my) * 0.5;
  }
  /* 标点短名：呀哈哈用 No.xxx（与地图标签、卡片标题同口径） */
  function mkLabel(mk) {
    if (!mk) return '目标';
    if (mk.cat === 'seed') return 'No.' + (mk.extra && mk.extra.korok_no ? mk.extra.korok_no : String(mk.id).replace(/\D/g, ''));
    return mk.name || mk.en || '目标';
  }

  /* ---------- 状态诊断条（地址带 ?dbg=1 才出现，平时零开销） ---------- */
  const DBG = _sp.get('dbg') === '1';
  let _dbgEl = null;
  function dbgUpdate() {
    if (!DBG) return;
    if (!_dbgEl) {
      _dbgEl = document.createElement('div');
      _dbgEl.id = 'liveDbg';
      _dbgEl.style.cssText = 'position:fixed;left:8px;bottom:8px;z-index:99999;pointer-events:none;' +
        'background:rgba(0,0,0,.75);color:#9f9;font:12px/1.6 Consolas,"Courier New",monospace;' +
        'padding:6px 10px;border-radius:6px;white-space:pre;max-width:62vw';
      document.body.appendChild(_dbgEl);
    }
    const L = map.live;
    const cur = curId ? byId(curId) : null;
    const tracked = cardNav.id ? byId(cardNav.id) : null;
    const d = tracked ? distM(tracked) : (cur ? distM(cur) : Infinity);
    _dbgEl.textContent = [
      '在线 ' + (L.online ? '√' : '×') + '  锁定 ' + (L.verified ? '√' : '×') +
        '  掉线 ' + (offlineAt ? Math.round((Date.now() - offlineAt) / 1000) + 's' : '0'),
      '模式 ' + (mode ? mode.cat : '单点导航') +
        '  跟踪 ' + (tracked ? mkLabel(tracked) : '-') + '  ' + (isFinite(d) ? Math.round(d) + 'm' : '?'),
      '到达 ' + (cardNav.arrived ? '√' : '×') +
        '  完成 ' + (tracked && map._mkDone(tracked) ? '√' : '×') +
        '  卡 ' + (cardNav.autoId ? 'auto' : '-'),
      '本页已记完成 ' + (mode && mode.done ? mode.done.size : 0) +
        '  剩余未收集 ' + (mode ? collectPool(mode.cat).length : '-'),
    ].join('\n');
  }

  function isItemDone(mk) {
    if (!mk) return true;
    if (mk.cat === 'chest') {
      return !!(window.ChestPanel && window.ChestPanel.isDone && mk.px && window.ChestPanel.isDone(mk.px));
    }
    return map._mkDone(mk);
  }
  function collectPool(cat) {
    const out = [];
    if (cat === 'chest') {
      const list = (window.ChestPanel && window.ChestPanel.collectItems) ? window.ChestPanel.collectItems() : [];
      for (const mk of list) {
        if (isItemDone(mk)) continue;
        if (mode && mode.done && mode.done.has(mk.id)) continue;
        out.push(mk);
      }
      return out;
    }
    for (const mk of map.markers) {
      if (mk.cat !== cat) continue;
      if (cat === 'memory' && !isPhotoMemory(mk)) continue;  // EX / 英杰 / 大师剑不进自动队列
      if (map._mkDone(mk)) continue;                      // 已收集（存档同步 / 手动勾选）
      /* 本会话已确认完成的：存档同步每 20s 会重建完成集合、把手动勾的抹掉，
         这里兜一层，队列不会回头指回刚收完的那颗（刷新页面即失效，不写盘） */
      if (mode && mode.done && mode.done.has(mk.id)) continue;
      out.push(mk);
    }
    return out;
  }
  function nearestIn(pool) {
    const L = map.live;
    const px = L.mx != null ? L.mx : map.MW / 2;
    const py = L.my != null ? L.my : map.MH / 2;
    let best = null, bd = Infinity;
    for (const mk of pool) {
      const rp = resolveNavPoint(mk);
      const d = Math.hypot(rp.x - px, rp.y - py);
      if (d < bd) { bd = d; best = mk; }
    }
    return best;
  }
  function collectCounts(cat) {
    // 回忆按照片 13 个现算（存档逐点已同步到标记）；克洛格用服务返回的 900 总数；宝箱按当前已勾选子类现算
    const c = map.live.counts || {};
    if (cat === 'seed' && c.korok) return c.korok;
    if (cat === 'chest') {
      const list = (window.ChestPanel && window.ChestPanel.collectItems) ? window.ChestPanel.collectItems() : [];
      let d = 0;
      for (const mk of list) { if (isItemDone(mk)) d++; }
      return [d, list.length];
    }
    let t = 0, d = 0;
    for (const mk of map.markers) {
      if (mk.cat !== cat) continue;
      if (cat === 'memory' && !isPhotoMemory(mk)) continue;
      t++;
      if (map._mkDone(mk)) d++;
    }
    return [d, t];
  }
  let _idMap = null;
  function byId(id) {
    if (!id) return null;
    if (typeof id === 'string' && id.startsWith('chest:')) {
      const code = id.slice(6);
      const e = window.ChestPanel && window.ChestPanel.findByCode && window.ChestPanel.findByCode(code);
      if (e) {
        const it = e.item || {};
        return {
          id: 'chest:' + e.code,
          code: e.code,
          name: it.contentCn || it.en || it.content || '宝箱',
          en: it.en || '',
          px: [e.pt[0], e.pt[1]],
          cat: 'chest',
          entry: e
        };
      }
      return null;
    }
    if (!_idMap) { _idMap = new Map(); map.markers.forEach(mk => _idMap.set(mk.id, mk)); }
    return _idMap.get(id) || null;
  }
  function postTarget(mk, toastTxt) {
    const rp = resolveNavPoint(mk);
    fetch(LIVE_API + '/target', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: mk.name || mk.en || '', x: rp.x, y: rp.y, type: rp.voiceType || mk.cat || '' }),
    }).then(r => r.json()).then(() => {
      if (toastTxt) UI.toast(toastTxt);
    }).catch(() => { if (toastTxt) UI.toast('导航设置失败'); });
  }
  function startCollectMode(cat, mk) {
    if (!map.live.online) { UI.toast('服务未连接，无法开启收集模式'); return; }
    if (mode) stopCollectMode();
    const pool = collectPool(cat);
    if (!pool.length) { UI.toast('🎉 ' + (CAT_CN[cat] || cat) + '已全部收集完成'); return; }
    const near = nearestIn(pool);
    let first = null;
    if ((cat === 'seed' || cat === 'chest') && mk && !isItemDone(mk)) first = mk;  // 克洛格 / 宝箱：点哪个导航哪个
    if (!first) first = near;                                                      // 回忆：最近的未收集
    mode = {
      cat,
      arrivedMem: false,        // 回忆模式：到达提示只弹一次
      done: new Set(),          // 本会话已确认完成的标点（防存档同步抹回后队列原地打转）
      /* 手动点选的标点若不是最近的 → 原地 30m 内保护它，不被就近切走 */
      pin: ((cat === 'seed' || cat === 'chest') && near && first.id !== near.id && map.live.mx != null)
        ? { x: map.live.mx, y: map.live.my } : null,
    };
    navTgt = null;   // 进入收集模式：手动导航目标让位于自动队列
    curId = first.id;
    UI.toast('🧭 收集模式开启 · 目标：' + mkLabel(first) + '（剩余 ' + pool.length + ' 个）');
    postTarget(first, '');
    feedVoice('start_auto', first);
    navFollow(first);    // 卡片伴随切到这颗（呀哈哈且在 50m 内会立即弹）
    renderCollectBar();
    if (window.ChestPanel && window.ChestPanel.syncCollectBtn) window.ChestPanel.syncCollectBtn();
    map.draw();
  }
  function stopCollectMode() {
    if (!mode) return;
    mode = null;
    offlineAt = 0;
    resetCard();                      // 显式「结束」→ 收卡并停止跟随（导航线保留）
    renderCollectBar();               // 隐藏横幅
    if (UI && UI.syncCollectBtn) UI.syncCollectBtn();
    if (window.ChestPanel && window.ChestPanel.syncCollectBtn) window.ChestPanel.syncCollectBtn();
  }
  function isModeActive(cat) { return !!(mode && mode.cat === cat); }

  /* ---------- 自动弹卡：绑「当前导航目标」（V1.7.6 统一规则） ---------- */

  /* 弹出标点卡（让位失败返回 false，下一帧会补弹） */
  function tryShowCardNow(mk) {
    if (!mk || mk.cat !== 'seed' || !UI.showMarkerCard) return false;
    if (!UI.showMarkerCard(mk)) return false;      // 让位：用户正在看别的卡
    cardNav.autoId = mk.id;
    return true;
  }
  /* 收起系统自己弹的卡（用户手动开的卡不动） */
  function closeAutoCard() {
    const id = cardNav.autoId;
    cardNav.autoId = null;
    if (id && UI.hideMarkerCard) UI.hideMarkerCard(id);
  }
  /* 停止卡片伴随（连同自己弹的卡一起收掉） */
  function resetCard() {
    closeAutoCard();
    cardNav = { id: null, arrived: false, autoId: null, flipLock: false };
  }
  /* 导航目标变化 → 跟随这颗（非呀哈哈不弹卡） */
  function navFollow(mk) {
    resetCard();
    if (!mk || mk.cat !== 'seed') return;
    cardNav.id = mk.id;
    if (map.live.mx != null && distM(mk) <= ARRIVE_M) {
      if (tryShowCardNow(mk)) cardNav.arrived = true;
    }
  }

  /* 林克箭头是否压住了自动卡（压住 → 让内核落到镜像侧） */
  function autoCardOverlapped() {
    if (!cardNav.autoId) return false;
    if (window.innerWidth <= 760) return false;                 // 手机：底部抽屉，不参与翻转
    if (!UI.isAutoCardShowing || !UI.isAutoCardShowing()) return false;
    const L = map.live;
    if (L.mx == null || !map.m2s) return false;
    const card = document.getElementById('infoCard');
    if (!card) return false;
    const sp = map.m2s([L.mx, L.my]);
    const c = map.canvas.getBoundingClientRect();
    const px = c.left + sp[0], py = c.top + sp[1];
    const r = card.getBoundingClientRect();
    const M = 28;   // 箭头半径 + 余量
    return px > r.left - M && px < r.right + M && py > r.top - M && py < r.bottom + M;
  }

  /* 卡片伴随状态机（每 600ms 一次，与收集模式解耦） */
  function tickCard() {
    if (!cardNav.id) return;
    const mk = byId(cardNav.id);
    if (!mk) { resetCard(); return; }                             // 目标失效
    const L = map.live;
    if (!L.online) {                                              // 掉线：>3s 收卡，恢复后重弹
      if (!offlineAt) offlineAt = Date.now();
      else if (Date.now() - offlineAt > 3000) {
        closeAutoCard();
        cardNav.arrived = false;
      }
      return;
    }
    offlineAt = 0;
    if (map._mkDone(mk)) { resetCard(); return; }                 // 目标完成 → 收卡、停跟随
    const d = distM(mk);
    if (d <= ARRIVE_M) {
      if (!cardNav.arrived) { if (tryShowCardNow(mk)) cardNav.arrived = true; }
    } else if (d > LEAVE_M && cardNav.arrived) {
      cardNav.arrived = false;
      closeAutoCard();
    }
    /* 被林克箭头压住 → 镜像到另一侧。
       锁按「本次被压」算：翻完还压着就不再翻（防两位置来回跳），人离开卡片后解锁。 */
    if (cardNav.autoId) {
      if (autoCardOverlapped()) {
        if (!cardNav.flipLock) {
          cardNav.flipLock = true;
          if (UI.relayoutInfoCard) UI.relayoutInfoCard();
        }
      } else if (cardNav.flipLock) {
        cardNav.flipLock = false;
      }
    }
  }

  /* 续导：当前目标完成 / 失效 → 立刻取最近未完成点 */
  function advanceCollect(prev) {
    if (!mode) return;
    const pool = collectPool(mode.cat);
    if (!pool.length) {                                          // 该类别全部收集完成
      UI.toast('🎉 ' + (CAT_CN[mode.cat] || mode.cat) + '已全部收集完成');
      feedVoice('all_done');
      fetch(LIVE_API + '/target', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clear: true }),
      }).catch(() => {});
      stopCollectMode();
      return;
    }
    const wasDone = !!(prev && isItemDone(prev));
    const next = nearestIn(pool);
    if (!next) return;
    const d = distM(next);
    curId = next.id;
    mode.pin = null;
    postTarget(next, '');
    feedVoice('next_target', next);
    if (wasDone) {
      UI.toast('已收集：' + mkLabel(prev) + ' · 前往下一个：' + mkLabel(next) +
        (isFinite(d) ? ' · ' + Math.round(d) + 'm' : ''));
    }
    if (mode.cat === 'seed') {
      /* 刚完成的那张卡已过期 → 收起（用户自己点开的也收，收集链继续走） */
      if (prev && UI.hideMarkerCard) UI.hideMarkerCard(prev.id);
      navFollow(next);          // 卡片伴随切到新目标：≤50m 立刻弹，>50m 保持收起
    } else if (d <= ARRIVE_M_MEM) {
      mode.arrivedMem = true;
      UI.toast('已到达：' + mkLabel(next) + ' · 收集后自动前往下一个');
    }
    renderCollectBar();
    map.draw();
  }

  // 每轮轮询的状态机（600ms 一次，全靠当前实时坐标重算）
  function tickCollectMode() {
    if (DBG) dbgUpdate();
    tickCard();                       // ① 卡片伴随：与收集模式解耦，先跑
    if (!mode) return;                // ② 以下是收集模式专属（队列/切点/续导）
    const L = map.live;
    if (!L.online) { renderCollectBar(); return; }                // 离线暂停，恢复后继续
    const pool = collectPool(mode.cat);
    if (!pool.length) { advanceCollect(null); return; }            // 交给续导统一收尾（含提示/退出）

    /* 当前目标以本地 curId 为准（服务端 /pos 的目标回显有一帧滞后，不能拿来判完成） */
    const cur = byId(curId);
    if (!cur || isItemDone(cur)) {
      /* 本会话记住这颗已完成：存档同步每 20s 重建完成集合会把手动勾的抹掉，
         抹掉后它又成了最近点，队列会原地打转（Bug 1 的根因） */
      if (cur) mode.done.add(cur.id);
      advanceCollect(cur);
      return;
    }

    const SEED = mode.cat === 'seed';
    const DYNAMIC_NEAR = SEED || mode.cat === 'chest';
    const d = distM(cur);

    // 1) 手动保护释放：走 / 传出 30m 后恢复动态就近
    if (mode.pin && L.mx != null) {
      const moved = Math.hypot(L.mx - mode.pin.x, L.my - mode.pin.y) * 0.5;
      if (moved >= PIN_RELEASE) mode.pin = null;
    }

    // 2) 就近切点（呀哈哈 / 宝箱）：出现比当前目标近 15m 以上的未完成点 → 切过去
    if (DYNAMIC_NEAR && !mode.pin && L.mx != null) {
      const best = nearestIn(pool);
      if (best && best.id !== curId) {
        const db = distM(best);
        if (db + SWITCH_HYST < d) {
          curId = best.id;
          postTarget(best, '');
          feedVoice('switch_near', best);
          navFollow(best);        // 卡片跟着换目标（旧的收掉，近的弹出来）
          renderCollectBar();
          map.draw();
          return;
        }
      }
    }

    // 3) 回忆 / 宝箱：到达提示（呀哈哈的弹收卡已在 tickCard 里）
    if (!SEED) {
      if (d <= ARRIVE_M_MEM) {
        if (!mode.arrivedMem) { mode.arrivedMem = true; UI.toast('已到达：' + mkLabel(cur) + ' · 收集后自动前往下一个'); }
      } else if (d > ARRIVE_M_MEM * 1.5) {
        mode.arrivedMem = false;
      }
    }
    renderCollectBar();
  }

  function renderCollectBar() {
    const bar = document.getElementById('collectBar');
    if (!bar) return;
    if (!mode) { bar.classList.add('hidden'); return; }
    bar.classList.remove('hidden');
    document.getElementById('collectBarCat').textContent = CAT_CN[mode.cat] || mode.cat;
    const [d, t] = collectCounts(mode.cat);
    document.getElementById('collectBarProg').textContent = '已收集 ' + d + '/' + t;
    const curEl = document.getElementById('collectBarCur');
    bar.classList.remove('arrived', 'paused');
    if (!map.live.online) {
      bar.classList.add('paused');
      curEl.textContent = '离线暂停中…（恢复连接后继续）';
    } else {
      const cur = byId(curId);
      const dm = cur ? distM(cur) : Infinity;
      const dt = isFinite(dm) ? ' · ' + Math.round(dm) + 'm' : '';
      const arrived = (mode.cat === 'seed') ? (cardNav.id === curId && cardNav.arrived) : !!mode.arrivedMem;
      if (arrived && cur && !map._mkDone(cur)) {
        bar.classList.add('arrived');
        curEl.textContent = (mode.cat === 'seed' ? '已到达 50m 内 · 收集后自动续导' : '已到达 · 收集后自动前往下一个') + dt;
      } else {
        curEl.textContent = cur ? '目标：' + mkLabel(cur) + dt : '正在定位目标…';
      }
    }
    if (UI && UI.syncCollectBtn) UI.syncCollectBtn();
  }

  /* ---------- 手机镜像面板（V1.5.0） ---------- */
  function toggleMirror() {
    const b = document.getElementById('btnMirror');
    const el = document.getElementById('mirrorPanel');
    if (!b || !el) return;
    if (mirrorShown) { hideMirror(); return; }
    mirrorShown = true;
    el.classList.remove('hidden');
    b.classList.add('on');
    if (!lastLanUrl) UI.toast('未检测到本地定位服务，请先启动定位程序');
  }
  function hideMirror() {
    mirrorShown = false;
    const el = document.getElementById('mirrorPanel');
    const b = document.getElementById('btnMirror');
    if (el) el.classList.add('hidden');
    if (b) b.classList.remove('on');
  }
  function renderMirror(url) {
    const el = document.getElementById('mirrorPanel');
    if (!el) return;
    const input = document.getElementById('mirrorUrl');
    const img = document.getElementById('mirrorQr');
    if (!input || !img) return;
    if (!url) {
      input.value = '';
      img.removeAttribute('src');
      img.style.display = 'none';
      return;
    }
    input.value = url;
    img.style.display = '';
    img.onerror = () => { img.style.display = 'none'; };
    img.src = 'https://api.qrserver.com/v1/create-qr-code/?size=240x240&margin=6&data=' + encodeURIComponent(url);
  }
  function copyMirrorUrl() {
    const input = document.getElementById('mirrorUrl');
    if (!input || !input.value) { UI.toast('暂无可复制的链接'); return; }
    input.focus();
    input.select();
    input.setSelectionRange(0, 99999);
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    UI.toast(ok ? '链接已复制 · 手机需与电脑在同一 WiFi' : '复制失败，请长按选择复制');
  }

  /* ---------- 清除移动轨迹（V1.7.2 设置面板「清除」按钮） ---------- */
  function clearTrail() {
    if (!map || !map.live || !Array.isArray(map.live.trail)) return 0;
    const n = map.live.trail.length;
    map.live.trail.length = 0;
    if (map.draw) map.draw();
    return n;
  }

  /* ---------- 画布绘制（V1.7.2 拆为「线层」与「玩家层」两段） ----------
   * 旧实现是一个 drawLive 混装轨迹 + 引导线 + 玩家 + 距离文字，且 rad 变量声明在
   * if/else 块内、却在块外引用 → 只要存在导航目标（L.tgt 且 L.tdist 非空）就抛
   * ReferenceError，把 map.draw() 整条链的后半段（任务/装备/宝箱/营地图层）全部带走。
   * 现在拆成两段，由 map.draw() 挂到不同层：
   *   _drawLiveRoutes = 线（玩家轨迹 + 导航引导线/目标环）→ 画在图标之下
   *   _drawLivePlayer = 图标（玩家箭头/圆点 + 距离文字）→ 画在所有图标之上
   * rad 提到函数作用域顶层，块内不再重复声明，从根上消除这类跨块引用错误。 */

  /* 线层：移动轨迹 + 导航引导线 */
  function drawLiveRoutes(ctx) {
    const L = this.live;
    if (!L) return;
    const w = this.w, h = this.h;

    // 移动轨迹（虚线淡红）
    // V1.7.2：设置面板新增「移动轨迹 显示/隐藏/清除」。用 !== false 判定而非 === true，
    // 这样即使老缓存里没有 liveTrail 字段也照常显示（不会因缓存缺键而突然不画）。
    const trailOn = !window.BOTW_SETTINGS || window.BOTW_SETTINGS.s.liveTrail !== false;
    if (trailOn && L.trail.length > 1) {
      ctx.save();
      ctx.lineWidth = 2;
      ctx.strokeStyle = 'rgba(255,90,90,.5)';
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      let started = false;
      for (const [mx, my] of L.trail) {
        const [sx, sy] = this.m2s([mx, my]);
        if (sx < -50 || sy < -50 || sx > w + 50 || sy > h + 50) continue;
        if (!started) { ctx.moveTo(sx, sy); started = true; }
        else ctx.lineTo(sx, sy);
      }
      ctx.stroke();
      ctx.restore();
    }

    if (L.mx == null) return;
    const [px, py] = this.m2s([L.mx, L.my]);
    if (px < -40 || py < -40 || px > w + 40 || py > h + 40) return;

    // 目标引导线（金色虚线 + 目标环）—— 与玩家保持同一视野判定
    if (L.tgt) {
      const [tx, ty] = this.m2s([L.tgt.x, L.tgt.y]);
      ctx.save();
      ctx.lineWidth = 1.6;
      ctx.setLineDash([7, 5]);
      ctx.strokeStyle = 'rgba(255,183,3,.92)';
      ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(tx, ty); ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath(); ctx.arc(tx, ty, 6, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255,183,3,.28)'; ctx.fill();
      ctx.lineWidth = 2; ctx.stroke();
      ctx.restore();
    }
  }

  /* 玩家层：位置图标 + 目标距离 */
  function drawLivePlayer(ctx) {
    const L = this.live;
    if (!L || L.mx == null) return;
    const w = this.w, h = this.h;
    const [px, py] = this.m2s([L.mx, L.my]);
    if (px < -40 || py < -40 || px > w + 40 || py > h + 40) return;

    // 玩家点半径（箭头 / 圆点各一套，均在函数作用域顶层声明，供距离文字复用）
    let rad = L.verified ? 8 : 6;
    const radDot = L.verified ? 7 : 5;

    // 玩家位置：优先走高级设置统一渲染器（视野扇形 + 自定义箭头/阴影），缺失时回退内置逻辑
    // 视野扇形统一：有真实相机角用 camFacing（PC 版），否则回退到运动朝向 heading（模拟器）
    const fovAngle = (typeof L.camFacing === 'number') ? L.camFacing : L.heading;
    if (window.BOTW_ADV && typeof window.BOTW_ADV.drawPlayer === 'function') {
      rad = window.BOTW_ADV.drawPlayer(ctx, px, py, {
        verified: !!L.verified,
        heading: L.heading,
        fovAngle: fovAngle,
      }) || rad;
    } else {
      if (typeof fovAngle === 'number') {
        const fovRad = 82;
        const halfCone = 38 * Math.PI / 180;
        ctx.save();
        ctx.translate(px, py);
        ctx.rotate(fovAngle * Math.PI / 180);
        const grad = ctx.createRadialGradient(0, 0, 2, 0, 0, fovRad);
        grad.addColorStop(0, 'rgba(255, 251, 230, 0.56)');
        grad.addColorStop(0.45, 'rgba(255, 248, 214, 0.28)');
        grad.addColorStop(0.85, 'rgba(255, 248, 214, 0.08)');
        grad.addColorStop(1, 'rgba(255, 248, 214, 0)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.arc(0, 0, fovRad, -halfCone, halfCone);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }

      ctx.save();
      if (typeof L.heading === 'number') {
        ctx.translate(px, py);
        ctx.rotate(L.heading * Math.PI / 180);
        ctx.shadowColor = 'rgba(255,50,50,.85)';
        ctx.shadowBlur = 10;
        ctx.beginPath();
        ctx.moveTo(rad * 1.5, 0);                 // 前方尖端（指向运动/朝向方向）
        ctx.lineTo(-rad * 0.9, rad * 0.85);        // 右翼
        ctx.lineTo(-rad * 0.4, 0);                 // 尾部内凹
        ctx.lineTo(-rad * 0.9, -rad * 0.85);       // 左翼
        ctx.closePath();
        ctx.fillStyle = '#ff3b3b';
        ctx.fill();
        ctx.shadowBlur = 0;
        ctx.lineWidth = 1.8;
        ctx.strokeStyle = '#ffffff';
        ctx.stroke();
      } else {
        ctx.shadowColor = 'rgba(255,60,60,.85)';
        ctx.shadowBlur = 10;
        ctx.fillStyle = '#ff3b3b';
        ctx.beginPath();
        ctx.arc(px, py, radDot, 0, Math.PI * 2);
        ctx.fill();
        ctx.shadowBlur = 0;
        ctx.lineWidth = 2;
        ctx.strokeStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(px, py, radDot + 2.5, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
    }

    // 目标距离
    if (L.tgt && L.tdist != null) {
      const txt = Math.round(L.tdist) + 'm';
      ctx.font = '600 12px "PingFang SC","Microsoft YaHei",sans-serif';
      ctx.textAlign = 'left'; ctx.textBaseline = 'bottom';
      ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(8,12,8,.85)';
      ctx.strokeText(txt, px + rad + 6, py - rad - 4);
      ctx.fillStyle = '#ffd166';
      ctx.fillText(txt, px + rad + 6, py - rad - 4);
    }
  }

  if (typeof BotwMap !== 'undefined') {
    BotwMap.prototype._drawLiveRoutes = drawLiveRoutes;
    BotwMap.prototype._drawLivePlayer = drawLivePlayer;
    /* 兼容旧 map.js（网页/脚本缓存混合期）：旧代码只认 _drawLive，退回玩家层，
       至少保证玩家位置可见；新版 map.js 优先用上面两个拆开的方法。 */
    BotwMap.prototype._drawLive = drawLivePlayer;
  }

  return { init, navigate, clearNav, toggleNav, currentTarget, isSameTarget, resolveNavPoint, checkKorokPathRelay, checkNavTargetDone, centerOnPlayer, startCollectMode, stopCollectMode, isModeActive, clearTrail, loadProgress };
})();

(function () {
  const m = window.__botwMap;
  if (m) LIVE.init(m);
  else {
    // main.js 尚未执行完：等一小帧再挂
    const t = setInterval(() => {
      const mm = window.__botwMap;
      if (mm) { clearInterval(t); LIVE.init(mm); }
    }, 50);
    setTimeout(() => clearInterval(t), 5000);
  }
})();
