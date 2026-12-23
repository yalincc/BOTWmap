// Passed only to the original voice modules. Retain the existing Mac keys
// without overriding Storage, Audio or the browser's global preferences.
((mac) => {
  'use strict';
  const voice = 'botwmap.voice.cfg.v1';
  const memories = 'botwmap.vm.cfg.v1';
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
    setItem(key, value) { localStorage.setItem(keyFor(key), value); }
  };

  if (mac.mini) return;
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
