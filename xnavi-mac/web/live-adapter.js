// This fetch parameter is private to the map's live module. The public
// map API, drawing, follow mode and navigation continue to come from app/.
((mac) => {
  'use strict';
  let waiting = false;
  let applyingRemote = false;
  let lastWrite = -Infinity;

  function reconcileTarget(target) {
    const map = window.__botwMap;
    if (!map?.live || performance.now() - lastWrite < 1800) return;
    const local = LIVE.currentTarget();
    // Local navigation remembers the original marker for path-start routing.
    // Clear that stale selection without echoing a clear to the other device.
    if (local?.origX == null || (target && local.x === target.x && local.y === target.y)) return;
    applyingRemote = true;
    try {
      LIVE.clearNav();
      map.live.tgt = target || null;
      window.dispatchEvent(new CustomEvent('botw:navchange'));
    } finally {
      applyingRemote = false;
    }
  }

  // Reuse the map's own generation check and applySync. Never fall back to
  // the upstream binary save endpoint, even when a save is incomplete.
  let status;
  function showProgress(sample) {
    if (!mac.desktop) return;
    if (!status) {
      const header = document.querySelector('#settingsBox .sb-head');
      if (!header) return;
      status = document.createElement('div');
      status.id = 'macProgress';
      status.className = 'st-group';
      header.after(status);
    }
    let text = sample.progressStatus;
    if (text == null) text = '未开启';
    else if (text && sample.progressGen) text += '，保留上次进度';
    else if (!text) {
      const applied = sample.progressGen && sample.progressGen === window.__botwMap?.live?.progGen;
      const counts = window.__saveCounts;
      text = applied && counts ? '已同步 · 宝箱 ' + counts.chest + ' · 克洛格 ' +
        counts.explore?.korok + ' · 神庙 ' + counts.explore?.shrine : '正在同步';
    }
    const label = '存档进度（只读）  ' + text;
    if (status.textContent !== label) status.textContent = label;
  }

  async function position(url, init) {
    // Let the map go offline immediately. During loading, wait for a valid
    // sample on the next request instead of triggering a 30-second backoff.
    for (;;) {
      if (waiting) await new Promise(resolve => setTimeout(resolve, 1000));
      const response = await window.fetch(url, init);
      if (!response.ok) return response;
      const sample = await response.clone().json();
      showProgress(sample);
      if (sample.ok) {
        waiting = false;
        reconcileTarget(sample.target);
        return response;
      }
      if (sample.app !== 'xnavi') return response;
      if (!waiting) {
        waiting = true;
        return response;
      }
    }
  }

  mac.liveFetch = async (resource, init) => {
    const url = new URL(resource, location.href);
    if (url.origin === location.origin) {
      if (url.pathname === '/pos') return position(url, init);
      if (url.pathname === '/progress' && (!init?.method || init.method === 'GET')) {
        const response = await window.fetch(url, init);
        if (!response.ok) throw new Error('No saved progress available');
        return response;
      }
      if (url.pathname === '/target') {
        if (applyingRemote) return new Response(null, { status: 204 });
        lastWrite = performance.now();
        return window.fetch(url, init);
      }
    }
    // Fail locally before the progress loader can request a fallback file.
    throw new Error('Unsupported Mac map request');
  };

  mac.liveReady = () => {
    window.BOTW_SET_DISPLAY_SYNC?.(false);
    const el = document.getElementById('liveStatus');
    if (!el) return;
    const refresh = () => {
      const text = el.querySelector('.live-txt');
      if (text && el.classList.contains('off') && !window.__hoverCoord &&
          text.textContent !== '等待游戏定位') text.textContent = '等待游戏定位';
    };
    refresh();
    new MutationObserver(refresh).observe(el, { childList: true, subtree: true });
  };
})(window.XnaviMac);
