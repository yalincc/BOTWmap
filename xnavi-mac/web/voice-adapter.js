// Passed only to the original voice modules. Retain the existing Mac keys
// without overriding Storage, Audio or the browser's global preferences.
((mac) => {
  'use strict';
  const voice = 'botwmap.voice.cfg.v1';
  const memories = 'botwmap.vm.cfg.v1';
  const heard = 'botwmap.vm.done.v1';
  let syncing = false;
  function keyFor(key) {
    return key === memories ? 'botwmap.vm.cfg.position.v1' : key;
  }
  mac.voiceStorage = {
    getItem(key) {
      let value;
      try { value = localStorage.getItem(keyFor(key)); } catch {}
      const defaults = key === memories ? { autoTrigger: false }
        : key === voice && !mac.local ? { enabled: false } : null;
      if (!defaults) return value;
      let saved;
      try { saved = JSON.parse(value); } catch {}
      return JSON.stringify({ ...defaults, ...saved });
    },
    setItem(key, value) {
      // setConfig/setDone also save. Never echo a partial update to another tab.
      if (!syncing) localStorage.setItem(keyFor(key), value);
    }
  };

  if (mac.mini) return;

  function coordinateMemories(vm) {
    const feed = vm.feedPos;
    let owner = false;
    let request;

    function sync(key) {
      syncing = true;
      try {
        if (!key || key === keyFor(memories)) {
          const cfg = JSON.parse(mac.voiceStorage.getItem(memories));
          if (!cfg.autoTrigger && vm.getConfig().autoTrigger) vm.closeCard();
          vm.setConfig(cfg);
        }
        if (!key || key === heard) {
          const done = JSON.parse(localStorage.getItem(heard) || '{}') || {};
          for (const { id } of vm.getData()) {
            if (vm.isDone(id) !== !!done[id]) vm.setDone(id, !!done[id]);
          }
        }
      } catch (error) {
        console.warn('无法同步声之记忆设置', error);
      } finally {
        syncing = false;
      }
    }

    // Lock the automatic trigger, before the chime, card and heard flag.
    // Keep it when the game is focused. A waiting tab takes over on close.
    vm.feedPos = pos => owner ? feed(pos) : null;
    function join() {
      if (request) return;
      request = new AbortController();
      const { signal } = request;
      navigator.locks.request('xnavi-mac.voice-memories', { signal }, async () => {
        if (signal.aborted) return;
        sync();
        owner = true;
        await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
      }).catch(error => {
        if (error.name !== 'AbortError') console.warn('声之记忆自动播放不可用', error);
      });
    }
    function leave() {
      owner = false;
      request?.abort();
      request = null;
      vm.stop();
    }
    window.addEventListener('storage', event => {
      if (event.storageArea === localStorage &&
          (!event.key || event.key === heard || event.key === keyFor(memories))) sync(event.key);
    });
    window.addEventListener('pagehide', leave);
    window.addEventListener('pageshow', () => { sync(); join(); });
    document.addEventListener('freeze', leave);
    document.addEventListener('resume', () => { sync(); join(); });
    join();
  }

  document.addEventListener('DOMContentLoaded', () => {
    if (mac.desktop && window.BOTW_VM && navigator.locks) coordinateMemories(window.BOTW_VM);
  }, { once: true });

  document.addEventListener('DOMContentLoaded', () => setTimeout(() => {
    if (!mac.local) {
      // Upstream reset defaults enable narration. Mobile is silent by default.
      for (const id of ['stReset', 'vnResetBtn']) {
        document.getElementById(id)?.addEventListener('click', () => {
          window.VoiceNav?.setEnabled(false);
        });
      }
    }
    const hint = document.getElementById('vmSetHint');
    if (!hint) return;
    const describe = () => {
      const text = '靠近记忆点时自动弹卡并播放日语原声，附中文字幕';
      if (window.I18N?.getLang?.() !== 'en' && hint.textContent !== text) hint.textContent = text;
    };
    describe();
    new MutationObserver(describe).observe(hint, { childList: true });
  }, 0), { once: true });
})(window.XnaviMac);
