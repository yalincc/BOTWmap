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

  async function position(url, init) {
    // Let the map go offline immediately. During loading, wait for a valid
    // sample on the next request instead of triggering a 30-second backoff.
    for (;;) {
      if (waiting) await new Promise(resolve => setTimeout(resolve, 1000));
      const response = await window.fetch(url, init);
      if (!response.ok) return response;
      const sample = await response.clone().json();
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
      if (url.pathname === '/target') {
        if (applyingRemote) return new Response(null, { status: 204 });
        lastWrite = performance.now();
        return window.fetch(url, init);
      }
    }
    // Fail locally before the progress loader can request a fallback file.
    throw new Error('Mac live map supports only position and navigation');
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
