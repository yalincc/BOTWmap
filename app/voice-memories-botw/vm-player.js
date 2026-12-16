/* ============================================================================
 * BOTWmap · 声之记忆（Voice Memories · 125 条）独立可插拔模块
 * ----------------------------------------------------------------------------
 * 照搬 TOTKmap voice-memories 范式，按 BOTW 特点精简：
 *   - 单一讲述者（塞尔达）、单层地面：无三角色分支、无天空/地底切换
 *   - 坐标系用 BOTWmap 地图 mx/my（与 /pos 的 L.mx/L.my 同系），非 TOTK 口径
 *   - 地图标点走 Canvas _extDraw/extHits，不依赖 Leaflet
 *   - 播放形态：日语原声 + 官方简中字幕（台词正文 OCR 自官方 App 视频）
 *   - 进度独立 localStorage['botwmap.vm.done.v1']，绝不进 progress.sav
 *   - 播放时与 VoiceNav 互斥；手机首次触摸解锁自动播放
 *   - 两级音频回退：本地 -> 线上站；无包保留字幕，不回退机械 TTS
 * 卸载：删 app/voice-memories-botw/ 目录 + 移除 index.html 三行引入即可。
 * ============================================================================ */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.BOTW_VM = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var LS_DONE = 'botwmap.vm.done.v1';
  var LS_CFG = 'botwmap.vm.cfg.v1';
  var DEFAULT_ONLINE_ROOT = 'https://botw.yalin.site/voice-memories-botw/';
  var TRIGGER_COOLDOWN_MS = 18000;

  var DEFAULT_CFG = {
    layerVisible: false,   // 地图是否显示声之记忆标点
    autoTrigger: true,     // 实机跑图接近时自动共鸣播报
    triggerDist: 35,       // 触发半径（游戏米）：15/35/60
    hideDonePins: false
  };

  var DATA = [], BY_ID = {};
  var doneMap = loadJson(LS_DONE, {});
  var cfg = mergeCfg(loadJson(LS_CFG, {}));
  var map = null, mapRegistered = false;
  var currentItem = null, currentAudio = null;
  var sharedAudio = (typeof Audio !== 'undefined') ? new Audio() : null;
  var playGen = 0, autoCloseTimer = null, autoCloseOnEnd = false, isPlayingNow = false;
  var audioCtx = null, autoplayUnlocked = false;
  var triggeredAt = {};
  var SILENT_WAV = 'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';
  var ui = { bottomBtn: null, card: null };

  /* ---------------- 工具 ---------------- */
  function isEn() {
    return typeof window !== 'undefined' && window.I18N && typeof window.I18N.getLang === 'function'
      ? window.I18N.getLang() === 'en' : false;
  }
  function tr(zh, en) { return isEn() ? en : zh; }
  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function loadJson(key, fb) {
    try { var r = localStorage.getItem(key); if (!r) return fb; var p = JSON.parse(r); return (p && typeof p === 'object') ? p : fb; }
    catch (e) { return fb; }
  }
  function saveJson(key, val) { try { localStorage.setItem(key, JSON.stringify(val)); } catch (e) {} }
  function mergeCfg(saved) {
    var out = {}; for (var k in DEFAULT_CFG) out[k] = DEFAULT_CFG[k];
    if (saved && typeof saved === 'object') for (var k2 in DEFAULT_CFG) if (saved[k2] !== undefined) out[k2] = saved[k2];
    return out;
  }
  function toast(msg) {
    if (typeof window !== 'undefined' && window.BOTW_APP && typeof window.BOTW_APP.toast === 'function') window.BOTW_APP.toast(msg);
  }
  function getDoneCount() { var n = 0; for (var i = 0; i < DATA.length; i++) if (doneMap[DATA[i].id]) n++; return n; }
  function normBase(b) { b = String(b || '').trim(); if (b && b.charAt(b.length - 1) !== '/') b += '/'; return b; }

  /* 音频地址：本地 voice-memories-botw/audio-ja/ -> 线上站，不回退机械 TTS */
  function getAudioUrls(item) {
    var urls = [];
    var customBase = normBase(cfg.audioBase || (typeof window !== 'undefined' && window.BOTW_VM_AUDIO_BASE) || '');
    if (customBase) {
      urls.push(customBase + 'audio-ja/' + item.id + '.webm');
    } else {
      urls.push('voice-memories-botw/audio-ja/' + item.id + '.webm');
      var onlineRoot = normBase((typeof window !== 'undefined' && window.BOTW_VM_ONLINE_BASE) || DEFAULT_ONLINE_ROOT);
      var same = false;
      try { same = typeof location !== 'undefined' && new URL(onlineRoot).host === location.host; } catch (e) {}
      if (onlineRoot && !same) urls.push(onlineRoot + 'audio-ja/' + item.id + '.webm');
    }
    return urls;
  }

  /* Blob URL 缓存：先 fetch 完整数据（本地仅几 ms）再播，消除首次播放的缓冲延迟；
     缓存后重复听/切条瞬时。并发去重：同一 id 只发一次 fetch。 */
  var audioCache = {};       // id -> blobUrl（成功）
  var audioPending = {};     // id -> Promise<blobUrl|null>
  function loadBlobUrl(url, id, myGen) {
    if (audioCache[id]) return Promise.resolve(audioCache[id]);
    if (audioPending[id]) return audioPending[id];
    audioPending[id] = fetch(url, { cache: 'force-cache' })
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.blob(); })
      .then(function (blob) {
        var bu = URL.createObjectURL(blob);
        audioCache[id] = bu;
        return bu;
      })
      .catch(function () { return null; })
      .then(function (bu) { delete audioPending[id]; return bu; });
    return audioPending[id];
  }
  /* 预热：卡片打开/触发时提前把当前条+下一条拉进缓存，点播放时已就绪 */
  function preload(item) {
    if (!item || !item.id) return;
    var urls = getAudioUrls(item);
    if (urls.length) loadBlobUrl(urls[0], item.id, 0);
    var idx = DATA.indexOf(item);
    if (idx >= 0 && DATA[idx + 1]) {
      var nx = DATA[idx + 1], nu = getAudioUrls(nx);
      if (nu.length) loadBlobUrl(nu[0], nx.id, 0);
    }
  }

  function bindAutoplayUnlock() {
    if (typeof document === 'undefined' || autoplayUnlocked) return;
    function unlock() {
      if (autoplayUnlocked) return;
      autoplayUnlocked = true;
      try {
        var AC = window.AudioContext || window.webkitAudioContext;
        if (AC) { if (!audioCtx) audioCtx = new AC(); if (audioCtx.state === 'suspended') audioCtx.resume(); }
      } catch (e) {}
      if (sharedAudio) {
        try {
          sharedAudio.muted = true; sharedAudio.src = SILENT_WAV;
          var up = sharedAudio.play();
          if (up && typeof up.then === 'function') up.then(function () { sharedAudio.pause(); sharedAudio.muted = false; })
            .catch(function () { sharedAudio.muted = false; });
          else { sharedAudio.pause(); sharedAudio.muted = false; }
        } catch (e) { sharedAudio.muted = false; }
      }
      document.removeEventListener('pointerdown', unlock, true);
      document.removeEventListener('touchstart', unlock, true);
      document.removeEventListener('click', unlock, true);
    }
    document.addEventListener('pointerdown', unlock, true);
    document.addEventListener('touchstart', unlock, true);
    document.addEventListener('click', unlock, true);
  }

  function playResonanceChime() {
    if (typeof window === 'undefined') return;
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      if (!audioCtx) audioCtx = new AC();
      if (audioCtx.state === 'suspended') audioCtx.resume();
      var now = audioCtx.currentTime, notes = [523.25, 659.25, 783.99, 1046.5];
      for (var i = 0; i < notes.length; i++) {
        var osc = audioCtx.createOscillator(), gain = audioCtx.createGain();
        osc.type = 'triangle'; osc.frequency.setValueAtTime(notes[i], now + i * 0.08);
        gain.gain.setValueAtTime(0.0001, now + i * 0.08);
        gain.gain.linearRampToValueAtTime(0.14, now + i * 0.08 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.08 + 0.45);
        osc.connect(gain); gain.connect(audioCtx.destination);
        osc.start(now + i * 0.08); osc.stop(now + i * 0.08 + 0.48);
      }
    } catch (e) {}
  }

  function setVoiceNavPaused(flag) {
    if (typeof window !== 'undefined' && window.VoiceNav) {
      if (flag && typeof window.VoiceNav.stop === 'function') { try { window.VoiceNav.stop(); } catch (e) {} }
      if (typeof window.VoiceNav.setPaused === 'function') { try { window.VoiceNav.setPaused(!!flag); } catch (e) {} }
    }
  }

  /* ---------------- 播放 ---------------- */
  function stopPlayback() {
    playGen++;
    if (autoCloseTimer) { clearTimeout(autoCloseTimer); autoCloseTimer = null; }
    autoCloseOnEnd = false; isPlayingNow = false;
    if (currentAudio) {
      try { currentAudio.onplaying = null; currentAudio.onended = null; currentAudio.onerror = null; currentAudio.pause(); currentAudio.currentTime = 0; } catch (e) {}
      currentAudio = null;
    }
    setVoiceNavPaused(false);
    updateCardPlayState(tr('点击播放', 'Ready'));
  }

  function playItem(item, autoClose) {
    if (!item) return;
    stopPlayback();
    autoCloseOnEnd = !!autoClose; currentItem = item; isPlayingNow = true;
    setVoiceNavPaused(true);
    updateCardPlayState(tr('正在加载语音…', 'Loading audio…'));
    var urls = getAudioUrls(item), myGen = playGen;
    function startAudio(src, isOnline) {
      if (myGen !== playGen) return;
      try {
        var audio = sharedAudio || new Audio();
        audio.muted = false; audio.src = src; currentAudio = audio;
        audio.onplaying = function () { if (myGen !== playGen) return; updateCardPlayState(isOnline ? tr('在线语音播放中', 'Playing online audio') : tr('语音播放中', 'Playing audio')); };
        audio.onended = function () {
          if (myGen !== playGen || currentAudio !== audio) return;
          currentAudio = null; isPlayingNow = false; setVoiceNavPaused(false);
          if (!doneMap[item.id]) setDone(item.id, true);
          updateCardPlayState(tr('播放完毕', 'Finished'));
          if (autoCloseOnEnd) autoCloseTimer = setTimeout(function () { autoCloseTimer = null; if (!isPlayingNow && ui.card && !ui.card.classList.contains('vm-hidden')) closeCard(); }, 1200);
        };
        audio.onerror = function () { if (myGen === playGen) tryPlayIdx(idxGuard + 1); };
        var p = audio.play();
        if (p && typeof p.catch === 'function') p.catch(function () { if (myGen === playGen) tryPlayIdx(idxGuard + 1); });
      } catch (e) { tryPlayIdx(idxGuard + 1); }
    }
    var idxGuard = 0;
    function tryPlayIdx(idx) {
      if (myGen !== playGen) return;
      idxGuard = idx;
      if (idx >= urls.length) {
        currentAudio = null; isPlayingNow = false; setVoiceNavPaused(false);
        updateCardPlayState(tr('语音加载失败（请检查网络）', 'Audio unavailable (check network)'));
        return;
      }
      var url = urls[idx], isOnline = url.indexOf('http') === 0;
      /* 先 fetch 成 Blob（本地仅几 ms，且会缓存），再一次性播放，消除首次缓冲延迟。
         缓存命中时 loadBlobUrl 立即 resolve，几乎零延迟。失败则直接用原 URL 回退。 */
      loadBlobUrl(url, item.id, myGen).then(function (bu) {
        if (myGen !== playGen) return;
        if (bu) startAudio(bu, isOnline);
        else startAudio(url, isOnline);
      });
    }
    tryPlayIdx(0);
  }

  function togglePlayCurrent() {
    if (!currentItem) return;
    if (isPlayingNow) stopPlayback(); else playItem(currentItem, false);
  }

  /* ---------------- 地图标点（Canvas _extDraw / extHits） ---------------- */
  function paint(ctx) {
    if (!map || !cfg.layerVisible) return;
    var scale = map.view.scale, pad = 60;
    var x0 = Math.max(0, (-pad - map.view.x) / scale), y0 = Math.max(0, (-pad - map.view.y) / scale);
    var x1 = Math.min(map.MW, (map.w + pad - map.view.x) / scale), y1 = Math.min(map.MH, (map.h + pad - map.view.y) / scale);
    var size = (window.CardLayout && window.CardLayout.markerSize) ? window.CardLayout.markerSize(scale) : 22;
    var rad = Math.max(4, size / 2 - 2);
    for (var i = 0; i < DATA.length; i++) {
      var it = DATA[i];
      if (it.mx == null || it.my == null) continue;
      if (it.mx < x0 || it.mx > x1 || it.my < y0 || it.my > y1) continue;
      if (cfg.hideDonePins && doneMap[it.id]) continue;
      var sx = map.view.x + it.mx * scale, sy = map.view.y + it.my * scale;
      ctx.save();
      ctx.beginPath(); ctx.arc(sx, sy, rad, 0, Math.PI * 2);
      ctx.fillStyle = doneMap[it.id] ? 'rgba(150,150,150,.55)' : 'rgba(234,194,126,.92)';
      ctx.fill(); ctx.lineWidth = 1.4; ctx.strokeStyle = 'rgba(255,255,255,.85)'; ctx.stroke();
      if (!doneMap[it.id]) {
        ctx.fillStyle = '#3a2a12'; ctx.font = 'bold ' + Math.max(9, Math.round(rad)) + 'px sans-serif';
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText('✦', sx, sy + 0.5);
      }
      ctx.restore();
      if (map.registerIconBox) map.registerIconBox(sx, sy, rad, rad);
    }
  }

  function hit(mx, my) {
    if (!map || !cfg.layerVisible) return null;
    var tol = 14 / map.view.scale, best = null, bd = 1e18;
    for (var i = 0; i < DATA.length; i++) {
      var it = DATA[i];
      if (it.mx == null || it.my == null) continue;
      if (cfg.hideDonePins && doneMap[it.id]) continue;
      var dx = it.mx - mx, dy = it.my - my;
      if (Math.abs(dx) <= tol && Math.abs(dy) <= tol) {
        var d = dx * dx + dy * dy;
        if (d < bd) { bd = d; best = it; }
      }
    }
    return best ? { type: 'vm', item: best, _name: (isEn() ? best.title_en : best.title_zh) || best.no } : null;
  }

  function registerMap() {
    if (mapRegistered || typeof window === 'undefined') return;
    map = window.__botwMap || null;
    if (!map) { setTimeout(registerMap, 60); return; }
    map._extDraw.push(paint);
    map.extHits.push(hit);
    mapRegistered = true;
  }
  function redraw() { if (map && typeof map.draw === 'function') map.draw(); }

  /* ---------------- 完成态 ---------------- */
  function setDone(id, flag) {
    if (!BY_ID[id]) return false;
    if (flag) { if (!doneMap[id]) { doneMap[id] = true; } } else delete doneMap[id];
    saveJson(LS_DONE, doneMap); syncUI(); syncSettingsUI(); redraw();
    if (currentItem && currentItem.id === id) renderCardContent();
    return true;
  }
  function isDone(id) { return !!doneMap[id]; }

  /* ---------------- 触发（feedPos 收地图 mx/my，游戏米距离） ---------------- */
  function feedPos(pos) {
    if (!pos || !pos.located || pos.mx == null || pos.my == null) return null;
    if (!cfg.autoTrigger) return null;
    var now = Date.now(), best = null, bestDist = Infinity;
    var triggerDist = Number(cfg.triggerDist) || 35;
    for (var i = 0; i < DATA.length; i++) {
      var it = DATA[i];
      if (it.mx == null || it.my == null) continue;
      if (doneMap[it.id]) continue;
      if (triggeredAt[it.id] && now - triggeredAt[it.id] < TRIGGER_COOLDOWN_MS) continue;
      var dx = (it.mx - pos.mx) * 0.5, dy = (it.my - pos.my) * 0.5;  // 地图像素 -> 游戏米
      var d = Math.sqrt(dx * dx + dy * dy);
      if (d <= triggerDist && d < bestDist) { bestDist = d; best = it; }
    }
    if (best) {
      triggeredAt[best.id] = now;
      setDone(best.id, true);
      playResonanceChime();
      openCard(best, true);
      toast(tr('🎙 声之记忆解锁：' + (best.title_zh || best.title_en) + ' (' + getDoneCount() + '/' + DATA.length + ')',
               '🎙 Voice Memory: ' + best.title_en + ' (' + getDoneCount() + '/' + DATA.length + ')'));
      return best;
    }
    return null;
  }

  /* ---------------- 剧情卡（独立浮层） ---------------- */
  function hideOtherPopups() {
    try {
      var ic = document.getElementById('infoCard');
      if (ic) ic.classList.add('vm-hidden-tmp');
    } catch (e) {}
  }
  function restoreOtherPopups() {
    try {
      var ic = document.getElementById('infoCard');
      if (ic) ic.classList.remove('vm-hidden-tmp');
    } catch (e) {}
  }

  function openCard(item, autoPlay) {
    if (!item || !ui.card) return;
    hideOtherPopups();
    currentItem = item; renderCardContent();
    ui.card.classList.remove('vm-hidden');
    preload(item);  /* 预热当前+下一条音频，消除试听延迟 */
    if (autoPlay) playItem(item, true);
    else updateCardPlayState(isPlayingNow ? tr('播放中', 'Playing') : tr('点击播放', 'Ready'));
  }
  function closeCard() {
    stopPlayback();
    if (ui.card) ui.card.classList.add('vm-hidden');
    restoreOtherPopups();
  }
  function updateCardPlayState(statusText) {
    if (!ui.card) return;
    var btn = ui.card.querySelector('#vmPlayBtn'), st = ui.card.querySelector('#vmPlayStatus');
    if (btn) btn.textContent = isPlayingNow ? tr('⏸ 暂停', '⏸ Pause') : tr('▶ 播放', '▶ Play');
    if (st && statusText != null) st.textContent = statusText;
  }
  function renderCardContent() {
    if (!ui.card || !currentItem) return;
    var it = currentItem, done = !!doneMap[it.id], en = isEn();
    var titleText = en ? it.title_en : (it.title_zh || it.title_en);
    var placeText = it.place_en || '';
    var transcript = en ? (it.transcript_en || '') : (it.transcript_zh || it.transcript_en || '');
    var coordStr = (it.mx != null ? Math.round(it.mx / 2 - 12000) : '?') + ', ' + (it.my != null ? Math.round(5000 - it.my / 2) : '?') + ', ' + (it.gz != null ? it.gz : '?');
    ui.card.innerHTML =
      '<div class="vm-c-head">' +
        '<div class="vm-c-avatar">✦</div>' +
        '<div class="vm-c-meta">' +
          '<div class="vm-c-role">' + esc(tr('塞尔达公主', 'Princess Zelda') + ' · ' + it.no) + '</div>' +
          '<div class="vm-c-title">' + esc(titleText) + '</div>' +
          '<div class="vm-c-sub">📍 ' + esc(placeText) + ' &nbsp;|&nbsp; ' + esc(coordStr) + '</div>' +
        '</div>' +
        '<button type="button" class="vm-c-close" id="vmCardClose" title="' + esc(tr('关闭', 'Close')) + '">×</button>' +
      '</div>' +
      '<div class="vm-c-body"><div class="vm-c-transcript">' + esc(transcript) + '</div></div>' +
      '<div class="vm-c-foot">' +
        '<button type="button" class="vm-play-btn" id="vmPlayBtn">' + (isPlayingNow ? tr('⏸ 暂停', '⏸ Pause') : tr('▶ 播放', '▶ Play')) + '</button>' +
        '<div class="vm-c-status" id="vmPlayStatus">' + esc(tr('点击播放', 'Ready')) + '</div>' +
        '<button type="button" class="vm-act-btn' + (done ? ' vm-is-done' : '') + '" id="vmMarkDoneBtn">' +
          (done ? tr('✓ 已听', '✓ Done') : tr('○ 标为已听', '○ Mark Done')) + '</button>' +
      '</div>';
    ui.card.querySelector('#vmCardClose').onclick = closeCard;
    ui.card.querySelector('#vmPlayBtn').onclick = togglePlayCurrent;
    ui.card.querySelector('#vmMarkDoneBtn').onclick = function () { setDone(it.id, !doneMap[it.id]); };
  }

  /* ---------------- UI 挂载 ---------------- */
  function syncUI() {
    if (ui.bottomBtn) {
      var t = ui.bottomBtn.querySelector('.vm-btn-text');
      if (t) t.textContent = tr('声之记忆', 'Voice Memories');
      ui.bottomBtn.classList.toggle('vm-on', cfg.layerVisible);
    }
  }
  function mountUI() {
    if (!document.getElementById('vmBottomBtn')) {
      var btn = document.createElement('button');
      btn.type = 'button'; btn.id = 'vmBottomBtn'; btn.className = 'tool';
      btn.title = tr('声之记忆', 'Voice Memories');
      btn.innerHTML = '<span class="ico">✦</span><span class="label vm-btn-text"></span>';
      btn.onclick = toggleLayer;
      (document.querySelector('.bottom-bar') || document.body).appendChild(btn);
      ui.bottomBtn = btn;
    }
    if (!document.getElementById('vmCard')) {
      var card = document.createElement('div');
      card.id = 'vmCard'; card.className = 'vm-card vm-hidden';
      document.body.appendChild(card);
      ui.card = card;
    }
    bindAutoplayUnlock();
    syncUI();
  }
  function toggleLayer() {
    cfg.layerVisible = !cfg.layerVisible;
    saveJson(LS_CFG, cfg); syncUI(); redraw(); syncSettingsUI();
    toast(cfg.layerVisible ? tr('已显示声之记忆标点', 'Voice Memories shown') : tr('已隐藏声之记忆标点', 'Voice Memories hidden'));
  }

  /* ---------------- 设置面板（挂在 #settingsBox 的 #stVmGroup） ---------------- */
  function syncSettingsUI() {
    var g = typeof document !== 'undefined' ? document.getElementById('stVmGroup') : null;
    if (!g) return;
    /* 与上面设置组统一：选中=.sel（金框加粗），未选=默认白。一次性动作按钮用 .st-act 不参与选中。 */
    var sel = function (id, on) { var el = g.querySelector(id); if (el) el.classList.toggle('sel', !!on); };
    sel('#stVmTrigger', cfg.autoTrigger);
    sel('#stVmPins', cfg.layerVisible);
    sel('#stVmHideDone', cfg.hideDonePins);
    var trig = g.querySelector('#stVmTrigger');
    if (trig) trig.textContent = cfg.autoTrigger ? tr('开启', 'On') : tr('关闭', 'Off');
    var pins = g.querySelector('#stVmPins');
    if (pins) pins.textContent = cfg.layerVisible ? tr('开启', 'On') : tr('关闭', 'Off');
    var dbs = g.querySelectorAll('#stVmDistOpts .st-opt');
    for (var i = 0; i < dbs.length; i++) {
      dbs[i].classList.toggle('sel', Number(dbs[i].getAttribute('data-dist')) === Number(cfg.triggerDist));
    }
    var c = g.querySelector('#stVmDone');
    if (c) c.textContent = getDoneCount();
    var cc = g.querySelector('#stVmCount');
    if (cc) cc.textContent = getDoneCount() + '/' + DATA.length;
  }

  function mountSettingsUI() {
    var g = document.getElementById('stVmGroup');
    if (!g || g.dataset.bound) return;
    g.dataset.bound = '1';
    var bind = function (id, fn) { var el = g.querySelector(id); if (el) el.addEventListener('click', fn); };
    bind('#stVmTrigger', function () {
      cfg.autoTrigger = !cfg.autoTrigger; saveJson(LS_CFG, cfg);
      if (!cfg.autoTrigger) closeCard();
      syncSettingsUI();
      toast(cfg.autoTrigger ? tr('已开启自动触发', 'Auto trigger on') : tr('已关闭自动触发', 'Auto trigger off'));
    });
    var dbs = g.querySelectorAll('#stVmDistOpts .st-opt');
    for (var i = 0; i < dbs.length; i++) {
      (function (btn) {
        btn.addEventListener('click', function () {
          cfg.triggerDist = Number(btn.getAttribute('data-dist')) || 35;
          saveJson(LS_CFG, cfg); syncSettingsUI();
          toast(tr('触发距离 ' + cfg.triggerDist + 'm', 'Trigger distance ' + cfg.triggerDist + 'm'));
        });
      })(dbs[i]);
    }
    bind('#stVmPins', function () { toggleLayer(); });
    bind('#stVmHideDone', function () {
      cfg.hideDonePins = !cfg.hideDonePins; saveJson(LS_CFG, cfg); redraw(); syncSettingsUI();
    });
    bind('#stVmExport', exportRecords);
    bind('#stVmReset', function () {
      resetProgress(); syncSettingsUI();
      toast(tr('已重置声之记忆进度', 'Voice Memories progress reset'));
    });
    syncSettingsUI();
  }

  /* ---------------- 导出 / 初始化 ---------------- */
  function exportRecords() {
    try {
      var payload = { exportedAt: new Date().toISOString(), collected: getDoneCount(), total: DATA.length, doneIds: Object.keys(doneMap) };
      var blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = 'botwmap-voice-memories.json'; a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
    } catch (e) {}
  }

  function init(opts) {
    opts = opts || {};
    var src = opts.data || (typeof window !== 'undefined' ? window.BOTW_VM_DATA : []) || [];
    DATA = Array.isArray(src) ? src : [];
    BY_ID = {};
    for (var i = 0; i < DATA.length; i++) BY_ID[DATA[i].id] = DATA[i];
    if (typeof document !== 'undefined') { mountUI(); mountSettingsUI(); }
    registerMap();
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { init(); });
    else setTimeout(function () { init(); }, 0);
  }

  return {
    init: init,
    feedPos: feedPos,
    openCard: function (id, autoPlay) { var it = typeof id === 'string' ? BY_ID[id] : id; if (it) openCard(it, !!autoPlay); },
    closeCard: closeCard,
    setDone: setDone,
    isDone: isDone,
    getDoneCount: getDoneCount,
    isPlaying: function () { return isPlayingNow; },
    stop: stopPlayback,
    setLayerVisible: function (f) { cfg.layerVisible = !!f; saveJson(LS_CFG, cfg); syncUI(); redraw(); },
    getData: function () { return DATA; },
    getById: function (id) { return BY_ID[id] || null; },
    getConfig: function () { return mergeCfg(cfg); },
    setConfig: function (patch) {
      if (patch && typeof patch === 'object') { for (var k in DEFAULT_CFG) if (patch[k] !== undefined) cfg[k] = patch[k]; saveJson(LS_CFG, cfg); syncUI(); redraw(); }
      return mergeCfg(cfg);
    },
    exportRecords: exportRecords,
    resetProgress: function () { doneMap = {}; triggeredAt = {}; saveJson(LS_DONE, doneMap); syncUI(); syncSettingsUI(); redraw(); }
  };
});
