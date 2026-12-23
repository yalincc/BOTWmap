// Loaded synchronously by the local map server, before the upstream scripts.
(() => {
  'use strict';
  const mini = new URLSearchParams(location.search).get('mini') === '1';
  const local = location.hostname === '127.0.0.1';
  window.XnaviMac = { mini, local, desktop: local && !mini };
})();
