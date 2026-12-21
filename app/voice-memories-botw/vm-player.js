/* ============================================================================
 * BOTWmap · 声之记忆（Voice Memories · 125 条）独立可插拔模块（对齐 TOTKmap）
 * ----------------------------------------------------------------------------
 * 设计原则：
 *   1. 底栏「🎙 声之记忆」弹出独立悬浮设置面板（自动触发/范围/地图标点/隐藏已听/导出/重置），
 *      点击地图标点弹出塞尔达金色主题剧情卡（支持播放、标为已听、🧭 一键实时导航）。
 *   2. 坐标系用 BOTWmap 地图 mx/my（与 /pos 的 L.mx/L.my 同系），HUD 显示公式：
 *      gameX = mx/2 - 6000, gameY = 5000 - my/2；距离（米）= hypot(dmx, dmy) * 0.5。
 *   3. 地图标点走 Canvas _extDraw / extHits，高对比金色圆标 + 悬停高亮 + 标题提示。
 *   4. 进度独立 localStorage['botwmap.vm.done.v1']，绝不进 progress.sav。
 *   5. 播放时与 VoiceNav 互斥；手机首次触摸解锁自动播放；音频已裁剪片头静音实现秒响。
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
    triggerDist: 35,       // 触发半径（游戏米）：15 / 35 / 60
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
  var ui = { bottomBtn: null, card: null, settingsModal: null };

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
    if (typeof window !== 'undefined') {
      if (window.UI && typeof window.UI.toast === 'function') { window.UI.toast(msg); return; }
      if (window.BOTW_APP && typeof window.BOTW_APP.toast === 'function') { window.BOTW_APP.toast(msg); return; }
    }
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

  /* Blob URL 缓存（以 url 为 key，避免本地失败污染线上回退；并发去重） */
  var audioCache = {};
  var audioPending = {};
  function loadBlobUrl(url) {
    if (audioCache[url]) return Promise.resolve(audioCache[url]);
    if (audioPending[url]) return audioPending[url];
    audioPending[url] = fetch(url, { cache: 'force-cache' })
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.blob(); })
      .then(function (blob) {
        var bu = URL.createObjectURL(blob);
        audioCache[url] = bu;
        return bu;
      })
      .catch(function () { return null; })
      .then(function (bu) { delete audioPending[url]; return bu; });
    return audioPending[url];
  }
  function preload(item) {
    if (!item || !item.id) return;
    var urls = getAudioUrls(item);
    if (urls.length) loadBlobUrl(urls[0]);
    var idx = DATA.indexOf(item);
    if (idx >= 0 && DATA[idx + 1]) {
      var nu = getAudioUrls(DATA[idx + 1]);
      if (nu.length) loadBlobUrl(nu[0]);
    }
  }

  /* ---------------- 手机端首次触摸解锁自动播放 ---------------- */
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

  /* ---------------- 播放（对齐 TOTKmap 错误分级与防竞态） ---------------- */
  function stopPlayback() {
    playGen++;
    if (autoCloseTimer) { clearTimeout(autoCloseTimer); autoCloseTimer = null; }
    autoCloseOnEnd = false; isPlayingNow = false;
    if (currentAudio) {
      try { currentAudio.onplaying = null; currentAudio.onended = null; currentAudio.onerror = null; currentAudio.pause(); currentAudio.currentTime = 0; } catch (e) {}
      currentAudio = null;
    }
    setVoiceNavPaused(false);
    updateCardPlayState('');
  }

  function playItem(item, autoClose) {
    if (!item) return;
    stopPlayback();
    autoCloseOnEnd = !!autoClose; currentItem = item; isPlayingNow = true;
    setVoiceNavPaused(true);
    updateCardPlayState(tr('正在加载语音…', 'Loading audio…'));
    var urls = getAudioUrls(item), myGen = playGen;

    function tryPlayIdx(idx) {
      if (myGen !== playGen) return;
      if (idx >= urls.length) {
        currentAudio = null; isPlayingNow = false; setVoiceNavPaused(false);
        updateCardPlayState(tr('语音加载失败（请检查网络）', 'Audio unavailable (check network)'));
        return;
      }
      var url = urls[idx], isOnline = url.indexOf('http') === 0;
      var advanced = false;
      function fallbackNext() {
        if (advanced || myGen !== playGen) return;
        advanced = true;
        currentAudio = null;
        tryPlayIdx(idx + 1);
      }

      loadBlobUrl(url).then(function (bu) {
        if (myGen !== playGen) return;
        var src = bu || url;
        try {
          var audio = sharedAudio || new Audio();
          audio.muted = false;
          audio.src = src;
          currentAudio = audio;
          audio.onplaying = function () {
            if (myGen !== playGen) return;
            updateCardPlayState(isOnline ? tr('在线语音播放中', 'Playing online audio') : tr('语音播放中', 'Playing audio'));
          };
          audio.onended = function () {
            if (myGen !== playGen || currentAudio !== audio) return;
            currentAudio = null; isPlayingNow = false; setVoiceNavPaused(false);
            if (!doneMap[item.id]) setDone(item.id, true);
            updateCardPlayState(tr('播放完毕', 'Finished'));
            if (autoCloseOnEnd) {
              autoCloseTimer = setTimeout(function () {
                autoCloseTimer = null;
                if (!isPlayingNow && ui.card && !ui.card.classList.contains('vm-hidden')) closeCard();
              }, 900);
            }
          };
          audio.onerror = function () {
            if (myGen !== playGen || currentAudio !== audio) return;
            fallbackNext();
          };
          var p = audio.play();
          if (p && typeof p.catch === 'function') {
            p.catch(function (err) {
              if (myGen !== playGen || currentAudio !== audio) return;
              if (err && err.name === 'AbortError') return;
              if (err && err.name === 'NotAllowedError') {
                currentAudio = null; isPlayingNow = false; setVoiceNavPaused(false);
                updateCardPlayState(tr('请点击播放', 'Tap ▶ to play'));
                return;
              }
              fallbackNext();
            });
          }
        } catch (e) { fallbackNext(); }
      });
    }
    tryPlayIdx(0);
  }

  function togglePlayCurrent() {
    if (!currentItem) return;
    if (isPlayingNow) stopPlayback(); else playItem(currentItem, false);
  }

  /* ---------------- 地图标点（Canvas _extDraw / extHits，对齐 TOTKmap 高对比金色圆标） ---------------- */
  function paint(ctx) {
    if (!map || !cfg.autoTrigger || !cfg.layerVisible) return;
    var scale = map.view.scale, pad = 60;
    var x0 = Math.max(0, (-pad - map.view.x) / scale), y0 = Math.max(0, (-pad - map.view.y) / scale);
    var x1 = Math.min(map.MW, (map.w + pad - map.view.x) / scale), y1 = Math.min(map.MH, (map.h + pad - map.view.y) / scale);
    var size = (window.CardLayout && window.CardLayout.markerSize) ? window.CardLayout.markerSize(scale) : 24;
    var baseRad = Math.max(7, Math.min(13, size * 0.48));
    var hoverId = (map.hoverExt && map.hoverExt.type === 'vm' && map.hoverExt.item) ? map.hoverExt.item.id : null;
    var activeId = (currentItem && ui.card && !ui.card.classList.contains('vm-hidden')) ? currentItem.id : null;

    for (var i = 0; i < DATA.length; i++) {
      var it = DATA[i];
      if (it.mx == null || it.my == null) continue;
      if (it.mx < x0 || it.mx > x1 || it.my < y0 || it.my > y1) continue;
      var done = !!doneMap[it.id];
      if (cfg.hideDonePins && done) continue;

      var sx = map.view.x + it.mx * scale, sy = map.view.y + it.my * scale;
      var isHover = (it.id === hoverId || it.id === activeId);
      var rad = isHover ? baseRad * 1.18 : baseRad;

      ctx.save();
      if (done) ctx.globalAlpha = isHover ? 0.8 : 0.45;
      ctx.shadowColor = isHover ? 'rgba(245,197,66,0.75)' : 'rgba(0,0,0,0.55)';
      ctx.shadowBlur = isHover ? 12 : 6;
      ctx.shadowOffsetY = isHover ? 0 : 2;
      ctx.beginPath();
      ctx.arc(sx, sy, rad, 0, Math.PI * 2);
      ctx.fillStyle = done ? '#94a3b8' : '#f5c542';
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.shadowOffsetY = 0;
      ctx.lineWidth = isHover ? 2.4 : 1.8;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();

      ctx.fillStyle = done ? '#1e293b' : '#0f172a';
      ctx.font = '700 ' + Math.max(10, Math.round(rad * 1.15)) + 'px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('✦', sx, sy + 0.5);
      ctx.restore();
      if (map.registerIconBox) map.registerIconBox(sx, sy, rad, rad);
    }
  }

  function hit(mx, my) {
    if (!map || !cfg.autoTrigger || !cfg.layerVisible) return null;
    var tol = 15 / map.view.scale, best = null, bd = 1e18;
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
    return best ? {
      type: 'vm',
      item: best,
      _r: best,
      _p: best.id,
      _name: (isEn() ? best.title_en : best.title_zh) || best.no
    } : null;
  }

  function registerMap() {
    if (mapRegistered || typeof window === 'undefined') return;
    map = window.__botwMap || null;
    if (!map) { setTimeout(registerMap, 60); return; }
    map._extDraw.push(paint);
    map.extHits.push(hit);
    mapRegistered = true;
    redraw();
  }
  function redraw() { if (map && typeof map.draw === 'function') map.draw(); }

  /* ---------------- 完成态 ---------------- */
  function setDone(id, flag) {
    if (!BY_ID[id]) return false;
    if (flag) { if (!doneMap[id]) doneMap[id] = true; } else delete doneMap[id];
    saveJson(LS_DONE, doneMap); syncUI(); redraw();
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
      var dx = (it.mx - pos.mx) * 0.5, dy = (it.my - pos.my) * 0.5;
      var d = Math.sqrt(dx * dx + dy * dy);
      if (d <= triggerDist && d < bestDist) { bestDist = d; best = it; }
    }
    if (best) {
      triggeredAt[best.id] = now;
      setDone(best.id, true);
      playResonanceChime();
      openCard(best, true);
      toast(tr('🎙 声之记忆解锁：' + (best.title_zh || best.title_en) + ' (' + getDoneCount() + '/' + DATA.length + ')',
               '🎙 Voice Memory Unlocked: ' + best.title_en + ' (' + getDoneCount() + '/' + DATA.length + ')'));
      return best;
    }
    return null;
  }

  /* ---------------- 一键实时导航（接入 BOTWmap LIVE.navigate） ---------------- */
  function navigateToItem(item) {
    if (!item) return;
    var live = typeof window !== 'undefined' ? window.LIVE : null;
    var name = (isEn() ? item.title_en : (item.title_zh || item.title_en)) + ' [' + item.no + ']';
    if (live && typeof live.navigate === 'function') {
      live.navigate({
        id: item.id,
        cat: 'vm',
        name: name,
        en: item.title_en + ' [' + item.no + ']',
        px: [item.mx, item.my]
      });
    } else {
      toast(tr('启动 xnavi 后可开启实时语音指路', 'Start xnavi for live guidance'));
    }
  }

  /* ---------------- 剧情卡（独立浮层，对齐 TOTKmap） ---------------- */
  function hideOtherPopups() {
    try {
      var ic = document.getElementById('infoCard');
      if (ic) ic.classList.add('vm-hidden-tmp');
      toggleSettingsPanel(false);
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
    if (isPlayingNow) stopPlayback();
    hideOtherPopups();
    currentItem = item; renderCardContent();
    ui.card.classList.remove('vm-hidden');
    redraw();
    preload(item);
    if (autoPlay) playItem(item, true);
    else updateCardPlayState('');
  }
  function closeCard() {
    if (!ui.card || ui.card.classList.contains('vm-hidden')) return;
    stopPlayback();
    ui.card.classList.add('vm-hidden');
    restoreOtherPopups();
    redraw();
  }
  function jumpToOffset(delta) {
    if (!currentItem || !DATA.length) return;
    var idx = DATA.indexOf(currentItem);
    if (idx < 0) return;
    var target = DATA[(idx + delta + DATA.length) % DATA.length];
    if (map && target.mx != null && target.my != null) {
      var vy = (window.CardLayout && window.CardLayout.focusY) ? window.CardLayout.focusY(map, { withCard: true }) : (map.h / 2);
      map.view.x = map.w / 2 - target.mx * map.view.scale;
      map.view.y = vy - target.my * map.view.scale;
      if (map.pulseAt) map.pulseAt(target.mx, target.my);
    }
    openCard(target, false);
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
    var placeText = en ? (it.place_en || '') : (it.place_zh || it.place_en || '');
    var transcript = en ? (it.transcript_en || '') : (it.transcript_zh || it.transcript_en || '');
    /* 与 map.gameCoord(px) 保持一致：gx = (mx - 12000) / 2, gz = (my - 10000) / 2；it.gz 在 vm-data.js 中实为海拔高度 Y */
    var gx = it.mx != null ? Math.round((it.mx - 12000) / 2) : null;
    var gz = it.my != null ? Math.round((it.my - 10000) / 2) : null;
    var gy = (it.gz != null && it.gz !== '') ? Math.round(it.gz) : null;
    var coordStr = window.fmtCoord ? window.fmtCoord(gx, gz, gy) : ('X ' + (gx != null ? gx : '--') + ' · Z ' + (gz != null ? gz : '--') + (gy != null ? ' · Y ' + gy : ''));

    ui.card.innerHTML =
      '<div class="vm-c-head">' +
        '<div class="vm-c-avatar">✦</div>' +
        '<div class="vm-c-meta">' +
          '<div class="vm-c-role">' + esc(tr('塞尔达公主', 'Princess Zelda') + ' · ' + it.no) + '</div>' +
          '<div class="vm-c-title">' + esc(titleText) + '</div>' +
          '<div class="vm-c-sub">📍 ' + esc(placeText) + ' &nbsp;|&nbsp; ' + esc(coordStr) + '</div>' +
        '</div>' +
        '<div class="vm-c-acts">' +
          '<button type="button" class="vm-c-nav" id="vmCardPrev" title="' + esc(tr('上一个', 'Prev')) + '">‹</button>' +
          '<button type="button" class="vm-c-nav" id="vmCardNext" title="' + esc(tr('下一个', 'Next')) + '">›</button>' +
          '<button type="button" class="vm-c-close" id="vmCardClose" title="' + esc(tr('关闭', 'Close')) + '">×</button>' +
        '</div>' +
      '</div>' +
      '<div class="vm-c-body"><div class="vm-c-transcript">' + esc(transcript) + '</div></div>' +
      '<div class="vm-c-foot">' +
        '<button type="button" class="vm-play-btn" id="vmPlayBtn">' + (isPlayingNow ? tr('⏸ 暂停', '⏸ Pause') : tr('▶ 播放', '▶ Play')) + '</button>' +
        '<div class="vm-c-status" id="vmPlayStatus"></div>' +
        '<button type="button" class="vm-act-btn' + (done ? ' vm-is-done' : '') + '" id="vmMarkDoneBtn">' +
          (done ? tr('✓ 已听', '✓ Done') : tr('○ 标为已听', '○ Mark Done')) + '</button>' +
        '<button type="button" class="vm-act-btn" id="vmNavBtn">' + tr('🧭 导航', '🧭 Nav') + '</button>' +
      '</div>';
    ui.card.querySelector('#vmCardPrev').onclick = function () { jumpToOffset(-1); };
    ui.card.querySelector('#vmCardNext').onclick = function () { jumpToOffset(1); };
    ui.card.querySelector('#vmCardClose').onclick = closeCard;
    ui.card.querySelector('#vmPlayBtn').onclick = togglePlayCurrent;
    ui.card.querySelector('#vmMarkDoneBtn').onclick = function () { setDone(it.id, !doneMap[it.id]); };
    ui.card.querySelector('#vmNavBtn').onclick = function () { navigateToItem(it); };
  }

  /* ---------------- 独立悬浮设置面板（对齐 TOTKmap） ---------------- */
  function anchorSettingsModal() {
    var modal = ui.settingsModal;
    if (!modal || modal.dataset.dragged === '1') return;
    if (window.innerWidth <= 768) {
      modal.style.left = '';
      modal.style.top = '';
      modal.style.bottom = '';
      return;
    }
    var anchor = ui.bottomBtn || document.getElementById('vmBottomBtn');
    if (!anchor) return;
    var r = anchor.getBoundingClientRect();
    var w = modal.offsetWidth || 274;
    modal.style.left = Math.max(8, Math.min(r.left, window.innerWidth - w - 8)) + 'px';
    modal.style.top = 'auto';
    modal.style.bottom = '58px';
  }

  function toggleSettingsPanel(forceOpen) {
    var modal = ui.settingsModal;
    if (!modal) return;
    var willOpen = (typeof forceOpen === 'boolean') ? forceOpen : modal.classList.contains('vm-hidden');
    modal.classList.toggle('vm-hidden', !willOpen);
    if (willOpen) {
      // 与主站底栏面板互斥：收起设置面板与语音导航面板
      var sb = document.getElementById('settingsBox');
      if (sb) sb.classList.add('hidden');
      var vb = document.getElementById('voiceBox');
      if (vb) vb.classList.add('hidden');
      if (ui.card && !ui.card.classList.contains('vm-hidden')) closeCard();
      anchorSettingsModal();
      syncUI();
    }
  }

  function initSettingsDrag() {
    var modal = ui.settingsModal;
    var head = modal ? modal.querySelector('#vmSetHead') : null;
    if (!head || !modal) return;
    var dragging = false, sx = 0, sy = 0, ox = 0, oy = 0;
    function down(e) {
      if (e.target && e.target.closest && e.target.closest('.vm-set-close')) return;
      dragging = true;
      sx = e.clientX; sy = e.clientY;
      var rect = modal.getBoundingClientRect();
      ox = rect.left; oy = rect.top;
      if (e.preventDefault) e.preventDefault();
    }
    function move(e) {
      if (!dragging) return;
      modal.dataset.dragged = '1';
      var w = modal.offsetWidth, h = modal.offsetHeight;
      var nx = Math.max(4, Math.min(ox + e.clientX - sx, window.innerWidth - w - 4));
      var ny = Math.max(4, Math.min(oy + e.clientY - sy, window.innerHeight - h - 4));
      modal.style.left = nx + 'px'; modal.style.top = ny + 'px'; modal.style.bottom = 'auto';
    }
    function up() { dragging = false; }
    head.addEventListener('mousedown', down);
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
    head.addEventListener('touchstart', function (e) { if (e.touches && e.touches[0]) down(e.touches[0]); }, { passive: true });
    document.addEventListener('touchmove', function (e) { if (e.touches && e.touches[0]) move(e.touches[0]); }, { passive: true });
    document.addEventListener('touchend', up);
  }

  function mountSettingsModal() {
    if (document.getElementById('vmSettingsModal')) {
      ui.settingsModal = document.getElementById('vmSettingsModal');
      return;
    }
    var modal = document.createElement('div');
    modal.id = 'vmSettingsModal';
    modal.className = 'vm-hidden';
    modal.innerHTML =
      '<div class="vm-set-head" id="vmSetHead">' +
        '<span class="vm-set-head-title" id="vmSetHeadTitle">🎙 声之记忆</span>' +
        '<button type="button" class="vm-set-close" id="vmSetClose" title="关闭">×</button>' +
      '</div>' +
      '<div class="vm-set-body">' +
        '<div class="vm-set-desc" id="vmSetHint">实机跑图走近记忆点时自动弹卡并播放角色独白</div>' +
        '<div class="vm-set-row vm-set-row-top">' +
          '<span class="vm-set-lbl" id="vmSetAutoLbl">自动触发</span>' +
          '<div class="st-options" id="vmAutoOpts">' +
            '<button type="button" class="st-opt" data-v="on" id="vmAutoOn">开启</button>' +
            '<button type="button" class="st-opt" data-v="off" id="vmAutoOff">关闭</button>' +
          '</div>' +
          '<button type="button" class="vm-set-link" id="vmSetExportBtn">导出记录</button>' +
        '</div>' +
        '<div id="vmSetDetailWrap">' +
          '<div class="vm-set-row">' +
            '<span class="vm-set-lbl" id="vmSetRangeLbl">触发范围</span>' +
            '<div class="st-options" id="vmRangeBtns">' +
              '<button type="button" class="st-opt" data-dist="15" id="vmDist15">近 15m</button>' +
              '<button type="button" class="st-opt" data-dist="35" id="vmDist35">中 35m</button>' +
              '<button type="button" class="st-opt" data-dist="60" id="vmDist60">远 60m</button>' +
            '</div>' +
          '</div>' +
          '<div class="vm-set-row">' +
            '<span class="vm-set-lbl" id="vmSetLayerLbl">地图标点</span>' +
            '<div class="st-options" id="vmLayerOpts">' +
              '<button type="button" class="st-opt" data-v="on" id="vmLayerOn">开启</button>' +
              '<button type="button" class="st-opt" data-v="off" id="vmLayerOff">关闭</button>' +
            '</div>' +
          '</div>' +
          '<div class="vm-set-row">' +
            '<span id="vmSetProg" style="white-space:nowrap">已听 <span class="vm-set-cnt">0/125</span></span>' +
            '<button type="button" class="st-opt" id="vmSetHideDoneBtn">隐藏已听</button>' +
            '<button type="button" class="vm-set-link" id="vmSetResetBtn">重置已听</button>' +
          '</div>' +
        '</div>' +
      '</div>';
    document.body.appendChild(modal);
    ui.settingsModal = modal;

    modal.querySelector('#vmSetClose').addEventListener('click', function () { toggleSettingsPanel(false); });
    modal.querySelector('#vmAutoOn').addEventListener('click', function () {
      if (cfg.autoTrigger) return;
      cfg.autoTrigger = true; saveJson(LS_CFG, cfg); redraw(); syncUI();
    });
    modal.querySelector('#vmAutoOff').addEventListener('click', function () {
      if (!cfg.autoTrigger) return;
      cfg.autoTrigger = false; saveJson(LS_CFG, cfg); closeCard(); redraw(); syncUI();
    });
    modal.querySelector('#vmLayerOn').addEventListener('click', function () {
      if (!cfg.layerVisible) setLayerVisible(true, true);
    });
    modal.querySelector('#vmLayerOff').addEventListener('click', function () {
      if (cfg.layerVisible) setLayerVisible(false, true);
    });
    var rbs = modal.querySelectorAll('#vmRangeBtns .st-opt');
    for (var i = 0; i < rbs.length; i++) {
      rbs[i].addEventListener('click', function () {
        cfg.triggerDist = Number(this.getAttribute('data-dist')) || 35;
        saveJson(LS_CFG, cfg); syncUI();
        toast(tr('触发范围 ' + cfg.triggerDist + 'm', 'Trigger range ' + cfg.triggerDist + 'm'));
      });
    }
    modal.querySelector('#vmSetHideDoneBtn').addEventListener('click', function () {
      cfg.hideDonePins = !cfg.hideDonePins;
      saveJson(LS_CFG, cfg); redraw(); syncUI();
    });
    modal.querySelector('#vmSetExportBtn').addEventListener('click', exportRecords);
    modal.querySelector('#vmSetResetBtn').addEventListener('click', function () {
      resetProgress();
      toast(tr('已重置声之记忆进度', 'Voice Memories progress reset'));
    });

    // 点面板外自动关闭
    document.addEventListener('click', function (e) {
      if (!ui.settingsModal || ui.settingsModal.classList.contains('vm-hidden')) return;
      if (ui.settingsModal.contains(e.target)) return;
      if (ui.bottomBtn && (e.target === ui.bottomBtn || ui.bottomBtn.contains(e.target))) return;
      toggleSettingsPanel(false);
    });
    initSettingsDrag();
  }

  /* ---------------- UI 挂载与状态同步 ---------------- */
  function syncUI() {
    var en = isEn();
    var done = getDoneCount();
    if (ui.bottomBtn) {
      var on = !!(cfg.autoTrigger && cfg.layerVisible);
      ui.bottomBtn.classList.toggle('vm-on', on);
      var t = ui.bottomBtn.querySelector('.vm-btn-text');
      if (t) t.textContent = en ? 'Memories' : '声之记忆';
      ui.bottomBtn.title = en
        ? 'Voice Memories settings (' + done + '/' + DATA.length + ' heard)'
        : ('声之记忆设置（已听 ' + done + '/' + DATA.length + '）');
    }
    if (ui.settingsModal) {
      var m = ui.settingsModal;
      m.querySelector('#vmSetHeadTitle').textContent = en ? '🎙 Voice Memories' : '🎙 声之记忆';
      m.querySelector('#vmSetAutoLbl').textContent = en ? 'Auto Trigger' : '自动触发';
      m.querySelector('#vmSetHint').textContent = en
        ? 'Auto-play Zelda\'s memories when walking near trigger spots'
        : '实机跑图走近记忆点时自动弹卡并播放角色独白';
      m.querySelector('#vmAutoOn').textContent = en ? 'On' : '开启';
      m.querySelector('#vmAutoOff').textContent = en ? 'Off' : '关闭';
      m.querySelector('#vmAutoOn').classList.toggle('sel', !!cfg.autoTrigger);
      m.querySelector('#vmAutoOff').classList.toggle('sel', !cfg.autoTrigger);
      var dw = m.querySelector('#vmSetDetailWrap');
      if (dw) {
        dw.style.opacity = cfg.autoTrigger ? '1' : '0.42';
        dw.style.pointerEvents = cfg.autoTrigger ? '' : 'none';
      }
      m.querySelector('#vmSetRangeLbl').textContent = en ? 'Range' : '触发范围';
      m.querySelector('#vmDist15').textContent = en ? '15m' : '近 15m';
      m.querySelector('#vmDist35').textContent = en ? '35m' : '中 35m';
      m.querySelector('#vmDist60').textContent = en ? '60m' : '远 60m';
      var curD = Number(cfg.triggerDist) || 35;
      var rbs = m.querySelectorAll('#vmRangeBtns .st-opt');
      for (var i = 0; i < rbs.length; i++) {
        rbs[i].classList.toggle('sel', Number(rbs[i].getAttribute('data-dist')) === curD);
      }
      m.querySelector('#vmSetLayerLbl').textContent = en ? 'Map Pins' : '地图标点';
      m.querySelector('#vmLayerOn').textContent = en ? 'On' : '开启';
      m.querySelector('#vmLayerOff').textContent = en ? 'Off' : '关闭';
      m.querySelector('#vmLayerOn').classList.toggle('sel', !!cfg.layerVisible);
      m.querySelector('#vmLayerOff').classList.toggle('sel', !cfg.layerVisible);
      var bHide = m.querySelector('#vmSetHideDoneBtn');
      bHide.classList.toggle('sel', !!cfg.hideDonePins);
      bHide.textContent = en ? 'Hide Done' : '隐藏已听';
      m.querySelector('#vmSetProg').innerHTML =
        (en ? 'Collected ' : '已听 ') + '<span class="vm-set-cnt">' + done + '/' + DATA.length + '</span>';
      m.querySelector('#vmSetExportBtn').textContent = en ? 'Export' : '导出记录';
      m.querySelector('#vmSetResetBtn').textContent = en ? 'Reset' : '重置已听';
    }
  }

  function setLayerVisible(flag, showTip) {
    cfg.layerVisible = !!flag;
    saveJson(LS_CFG, cfg); syncUI(); redraw();
    if (showTip) {
      toast(cfg.layerVisible
        ? tr('已显示声之记忆标点（已听 ' + getDoneCount() + '/' + DATA.length + '）', 'Voice Memories shown (' + getDoneCount() + '/' + DATA.length + ')')
        : tr('已隐藏声之记忆标点', 'Voice Memories hidden'));
    }
  }

  function mountUI() {
    if (!document.getElementById('vmBottomBtn')) {
      var btn = document.createElement('button');
      btn.type = 'button'; btn.id = 'vmBottomBtn'; btn.className = 'tool';
      btn.title = tr('声之记忆设置', 'Voice Memories settings');
      btn.innerHTML = '<span class="ico">🎙</span><span class="label vm-btn-text"></span>';
      btn.onclick = function (e) {
        if (e && e.stopPropagation) e.stopPropagation();
        toggleSettingsPanel();
      };
      (document.querySelector('.bottom-bar') || document.body).appendChild(btn);
      ui.bottomBtn = btn;
    }
    if (!document.getElementById('vmCard')) {
      var card = document.createElement('div');
      card.id = 'vmCard'; card.className = 'vm-card vm-hidden';
      document.body.appendChild(card);
      ui.card = card;
    }
    mountSettingsModal();

    // 与主站设置/语音按钮互斥
    ['btnSettings', 'btnVoice'].forEach(function (id) {
      var el = document.getElementById(id);
      if (el) el.addEventListener('click', function () { toggleSettingsPanel(false); });
    });

    // 当主站 #infoCard 打开时自动收起剧情卡
    if (typeof MutationObserver === 'function') {
      var ic = document.getElementById('infoCard');
      if (ic) {
        var mo = new MutationObserver(function () {
          if (ui.card && !ui.card.classList.contains('vm-hidden') && !ic.classList.contains('hidden') && !ic.classList.contains('vm-hidden-tmp')) {
            closeCard();
          }
        });
        mo.observe(ic, { attributes: true, attributeFilter: ['class'] });
      }
    }

    // 监听语言切换
    if (typeof window !== 'undefined' && window.I18N && typeof window.I18N.onChange === 'function') {
      window.I18N.onChange(function () {
        syncUI();
        if (currentItem && ui.card && !ui.card.classList.contains('vm-hidden')) renderCardContent();
      });
    }

    bindAutoplayUnlock();
    syncUI();
  }

  /* ---------------- 导出 / 重置 / 初始化 ---------------- */
  function exportRecords() {
    try {
      var payload = { exportedAt: new Date().toISOString(), collected: getDoneCount(), total: DATA.length, doneIds: Object.keys(doneMap) };
      var blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = 'botwmap-voice-memories.json'; a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
      toast(tr('已导出声之记忆收集记录', 'Voice Memories record exported'));
    } catch (e) {}
  }

  function resetProgress() {
    doneMap = {}; triggeredAt = {};
    saveJson(LS_DONE, doneMap);
    syncUI(); redraw();
    if (currentItem && ui.card && !ui.card.classList.contains('vm-hidden')) renderCardContent();
  }

  function init(opts) {
    opts = opts || {};
    var src = opts.data || (typeof window !== 'undefined' ? window.BOTW_VM_DATA : []) || [];
    DATA = Array.isArray(src) ? src : [];
    BY_ID = {};
    for (var i = 0; i < DATA.length; i++) BY_ID[DATA[i].id] = DATA[i];
    if (typeof document !== 'undefined') mountUI();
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
    toggleSettingsPanel: toggleSettingsPanel,
    setDone: setDone,
    isDone: isDone,
    getDoneCount: getDoneCount,
    isPlaying: function () { return isPlayingNow; },
    stop: stopPlayback,
    setLayerVisible: setLayerVisible,
    getData: function () { return DATA; },
    getById: function (id) { return BY_ID[id] || null; },
    getConfig: function () { return mergeCfg(cfg); },
    setConfig: function (patch) {
      if (patch && typeof patch === 'object') { for (var k in DEFAULT_CFG) if (patch[k] !== undefined) cfg[k] = patch[k]; saveJson(LS_CFG, cfg); syncUI(); redraw(); }
      return mergeCfg(cfg);
    },
    exportRecords: exportRecords,
    resetProgress: resetProgress
  };
});
