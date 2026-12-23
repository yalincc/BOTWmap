// Loaded only by the loopback, position-only desktop map. Native preferences
// remain authoritative even when this tab is closed or another tab is open.
(() => {
  'use strict';
  const box = document.getElementById('settingsBox');
  const mirror = document.getElementById('btnMirror');
  if (!box || !mirror || !window.XnaviMac.desktop) return;

  const section = document.createElement('section');
  section.id = 'macPanel';
  section.className = 'st-group hidden';
  section.innerHTML = `
    <button type="button" class="st-fold" aria-expanded="false" aria-controls="macPair">
      <strong>手机或平板访问</strong><span data-pair-status></span>
    </button>
    <div id="macPair" class="hidden">
      <p>手机或平板与 Mac 连接同一 Wi-Fi。仅在可信网络使用，持有链接的人可查看位置和设置导航目标。连接使用明文 HTTP。</p>
      <button type="button" class="st-opt sel" data-enable>开启共享并显示二维码</button>
      <div data-credentials class="hidden">
        <img alt="本次配对二维码" draggable="false">
        <textarea readonly rows="3" spellcheck="false" aria-label="手机或平板配对地址"></textarea>
        <button type="button" class="st-opt sel" data-copy>复制链接</button>
      </div>
      <button type="button" class="st-opt hidden" data-action="stopSharing">关闭共享</button>
      <p data-result role="status"></p>
    </div>
    <div class="st-inline">
      <button type="button" class="st-fold" aria-expanded="false" aria-controls="macOptions">
        <strong>Mac 悬浮小地图</strong><span data-status></span>
      </button>
      <button type="button" class="st-opt" data-action="visibility"></button>
    </div>
    <div id="macOptions" class="hidden">
      <label>显示模式<select class="st-zoom-sel" name="mode">
        <option value="auto">自动 · 单屏显示，多屏隐藏</option>
        <option value="show">始终显示</option><option value="hide">始终隐藏</option>
      </select></label>
      <p data-description></p>
      <label>所在屏幕<select class="st-zoom-sel" name="screen"></select></label>
      <label>窗口位置<select class="st-zoom-sel" name="corner">
        <option value="tr">右上角</option><option value="br">右下角</option>
        <option value="bl">左下角</option><option value="tl">左上角</option>
      </select></label>
      <label>窗口形状<select class="st-zoom-sel" name="shape">
        <option value="circle">圆形</option><option value="square">方形</option>
      </select></label>
      <label>窗口大小<input type="range" min="220" max="440" step="10" name="size"><output></output></label>
      <label>不透明度<input type="range" min="50" max="100" name="opacity"><output></output></label>
      <label>鼠标穿透<input type="checkbox" name="passthrough"></label>
      <p>鼠标移到小窗边缘，在小窗右上方点击齿轮。开启穿透后，只有齿轮接收点击。</p>
      <div class="st-options">
        <button type="button" class="st-opt st-act" data-action="reset">重置小窗</button>
      </div>
    </div>`;
  const find = selector => section.querySelector(selector);
  const fold = find('[aria-controls=macOptions]'), options = find('#macOptions');
  const quick = find('[data-action=visibility]'), status = find('[data-status]');
  const screen = find('[name=screen]');
  let current, screenKey, busy = false, reading = false, version = 0;
  let timer, dragging;

  const pairFold = find('[aria-controls=macPair]'), pair = find('#macPair');
  const enable = find('[data-enable]'), credentials = find('[data-credentials]');
  const address = find('#macPair textarea'), qr = find('#macPair img'), result = find('[data-result]');
  let pairRequest = 0, displayedVersion, loading = false;

  function clearPair() {
    pairRequest++;
    loading = false;
    displayedVersion = null;
    qr.removeAttribute('src');
    address.value = '';
    credentials.classList.add('hidden');
    result.textContent = '';
  }

  function setPairOpen(open) {
    pairFold.setAttribute('aria-expanded', String(open));
    pair.classList.toggle('hidden', !open);
    clearPair();
    if (open) {
      box.scrollTop = 0;
      updatePair(current);
    }
  }

  function updatePair(state) {
    const ready = !!state?.prefs;
    pairFold.disabled = !ready;
    find('[data-pair-status]').textContent = !ready ? '暂不可用' : state.sharing ? '已开启 · 查看二维码' : '未开启';
    if (!ready) { setPairOpen(false); return; }
    if (pair.classList.contains('hidden')) return;
    if (displayedVersion && displayedVersion !== state.pairingVersion) clearPair();
    if (!state.sharing && address.value) clearPair();
    find('[data-action=stopSharing]').classList.toggle('hidden', !state.sharing);
    enable.classList.toggle('hidden', loading || (state.sharing && !!address.value));
    enable.textContent = state.sharing ? '查看二维码和链接' : '开启共享并显示二维码';
    if (state.sharing && !loading && !displayedVersion && state.pairingVersion) requestPair('view');
  }

  async function requestPair(action) {
    if (loading || busy) return;
    if (!current.pairingVersion) {
      result.textContent = '请重启新版定位器。旧版二维码在 Mac 弹窗里显示。';
      return send('mobile');
    }
    const request = ++pairRequest;
    const epoch = current.pairingVersion;
    loading = true;
    enable.classList.add('hidden');
    result.textContent = '正在获取本次配对信息…';
    try {
      const response = await fetch('/mac-panel', {
        method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: 'webPair', value: action })
      });
      if (!response.ok) throw new Error();
      const data = await response.json();
      if (request !== pairRequest) return;
      if (!data.accepted || !data.link || data.pairingVersion !== epoch) throw new Error();
      displayedVersion = epoch;
      address.value = data.link;
      qr.classList.toggle('hidden', !data.png);
      if (data.png) qr.src = 'data:image/png;base64,' + data.png;
      credentials.classList.remove('hidden');
      result.textContent = (data.png ? '扫码或复制完整链接。' : '二维码暂不可用，请复制链接。') + '关闭共享后链接失效。';
    } catch {
      if (request !== pairRequest) return;
      displayedVersion = epoch;
      result.textContent = '无法获取配对信息。请检查 Wi-Fi，并关闭已打开的 Mac 配对弹窗后重试。';
      enable.classList.remove('hidden');
    } finally {
      if (request === pairRequest) {
        loading = false;
        refresh();
      }
    }
  }

  pairFold.addEventListener('click', () => setPairOpen(pair.classList.contains('hidden')));
  enable.addEventListener('click', () => requestPair(current.sharing ? 'view' : 'enable'));
  find('[data-copy]').addEventListener('click', async () => {
    if (!address.value) return;
    address.select();
    try {
      await navigator.clipboard.writeText(address.value);
      result.textContent = '已复制完整配对链接，请勿转发给他人。';
    } catch {
      result.textContent = document.execCommand('copy') ? '已复制配对链接。' : '已选中链接，请按 ⌘C 复制。';
    }
  });

  function showValue(input) {
    input.nextElementSibling.textContent = input.value + (input.name === 'size' ? ' pt' : '%');
  }

  function render(state) {
    if (!section.isConnected) {
      box.querySelector('.sb-head').after(section);
      section.classList.remove('hidden');
    }
    current = state;
    updatePair(state);
    const ready = !!state.prefs;
    fold.disabled = !ready;
    quick.disabled = !!state.starting;
    mirror.classList.toggle('mac-ready', ready);
    mirror.classList.toggle('on', !!state.sharing);
    options.classList.toggle('hidden', !ready || fold.getAttribute('aria-expanded') !== 'true');
    if (!ready) {
      status.textContent = state.stopped ? '已退出' : '启动中…';
      quick.textContent = state.stopped ? '重新启动' : '请稍候';
      return;
    }
    const { prefs, screens, visible, temporary } = state;
    const auto = prefs.mode === 'auto';
    status.textContent = screens.length + ' 屏 · ' + (visible ? '已显示' : '已隐藏');
    quick.textContent = (auto ? '暂时' : '') + (visible ? '隐藏' : '显示');
    find('[data-description]').textContent = temporary
      ? '临时切换中。接入或拔掉显示器后恢复自动判断。'
      : auto ? '连接或拔掉显示器时自动切换。' : '连接或拔掉显示器时保持此设置。';
    const key = JSON.stringify([screens, prefs.screen]);
    if (key !== screenKey) {
      screenKey = key;
      screen.replaceChildren(new Option('跟随游戏', 'auto'));
      screens.forEach((s, i) => screen.add(new Option((i + 1) + ' · ' + s.name, s.id)));
      if (prefs.screen !== 'auto' && !screens.some(s => s.id === prefs.screen)) {
        screen.add(new Option('指定屏幕已断开 · 暂时跟随游戏', prefs.screen));
      }
    }
    options.querySelectorAll('[name]').forEach(input => {
      if (input === dragging) return;
      if (input.type === 'checkbox') input.checked = prefs[input.name] === 'on';
      else input.value = prefs[input.name];
      if (input.type === 'range') showValue(input);
    });
  }

  function schedule() {
    clearTimeout(timer);
    if (!document.hidden && (current?.starting || !box.classList.contains('hidden'))) {
      timer = setTimeout(refresh, 850);
    }
  }

  async function refresh() {
    if (busy || reading) return;
    reading = true;
    const stamp = version;
    try {
      const response = await fetch('/mac-panel', { cache: 'no-store' });
      if (response.status === 404) {
        setPairOpen(false);
        section.remove();
        mirror.classList.remove('mac-ready');
        current = null;
        return;
      }
      if (!response.ok) throw new Error();
      const state = await response.json();
      if (stamp === version && (state.prefs || state.starting || state.stopped)) render(state);
    } catch {
      if (section.isConnected) {
        setPairOpen(false);
        status.textContent = '连接中断';
        find('[data-pair-status]').textContent = '连接中断';
      }
    } finally {
      reading = false;
      schedule();
    }
  }

  async function send(key, value = '') {
    if (busy) return;
    busy = true;
    version++;
    const controls = [...section.querySelectorAll('button, select, input')];
    controls.forEach(el => { el.disabled = true; });
    try {
      const response = await fetch('/mac-panel', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key, value })
      });
      if (!response.ok) throw new Error();
      const state = await response.json();
      if (state.accepted === false) throw new Error();
      current = state;
    } catch {
      UI.toast('未能更新小窗，请检查定位器或关闭配对窗口后重试');
    } finally {
      busy = false;
      controls.forEach(el => { el.disabled = false; });
      if (current) render(current);
      schedule();
    }
  }

  fold.addEventListener('click', () => {
    const expanded = fold.getAttribute('aria-expanded') !== 'true';
    fold.setAttribute('aria-expanded', String(expanded));
    options.classList.toggle('hidden', !expanded);
  });
  section.querySelectorAll('[data-action]').forEach(button => {
    button.addEventListener('click', () => {
      const action = button.dataset.action;
      if (action !== 'visibility') return send(action);
      if (current.stopped) return send('restart');
      send('visibility', current.visible ? 'hide' : 'show');
    });
  });
  options.addEventListener('input', e => {
    if (e.target.type === 'range') {
      dragging = e.target;
      showValue(dragging);
    }
  });
  options.addEventListener('change', e => {
    const input = e.target;
    dragging = null;
    send(input.name, input.type === 'checkbox' ? (input.checked ? 'on' : 'off') : input.value);
  });
  options.addEventListener('pointercancel', () => { dragging = null; });
  mirror.title = '手机或平板访问 · 查看二维码和链接';
  mirror.addEventListener('click', e => {
    // Handle pairing before the upstream mirror listener can run.
    e.stopImmediatePropagation();
    if (box.classList.contains('hidden')) document.getElementById('btnSettings').click();
    setPairOpen(true);
  }, true);
  new MutationObserver(() => {
    if (!box.classList.contains('hidden')) refresh();
    else { setPairOpen(false); schedule(); }
  }).observe(box, { attributes: true, attributeFilter: ['class'] });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) clearPair();
    else refresh();
  });
  window.addEventListener('pagehide', clearPair);
  refresh();
})();
