/* ============ 旷野之息互动地图 · UI 逻辑 ============ */
'use strict';

const UI = (() => {
  let map = null;
  let searchIndex = null;

  const $ = id => document.getElementById(id);

  function init(m) {
    map = m;
    if (window.I18N && typeof window.I18N.updateDOM === 'function') {
      window.I18N.updateDOM();
    }
    const btnSave = document.getElementById('btnSaveLoad');
    if (btnSave && window.I18N) btnSave.textContent = window.I18N.t('save.loadBtn');
    buildLayerList();
    buildSearchIndex();
    wireTools();
    initStyle();
    map._onSelect = onSelect;
    map._onCoord = onCoord;
    map._onModeChange = onModeChange;
    map._onCustomChange = () => { saveCustom(); renderStats(); };
    // 记录最近一次点地图的位置（canvas 相对），信息卡以此为锚点放置
    map.canvas.addEventListener('click', e => {
      const r = map.canvas.getBoundingClientRect();
      map._lastClick = { sx: e.clientX - r.left, sy: e.clientY - r.top };
      /* 用户自己点了地图 → 锚点回到点击位置，不再复用上次定位锚点 */
      if (window.CardLayout) window.CardLayout.clearAnchor();
    });
    initCardDrag();
    initSideTabs();
    initStatsCollapse();
    initAnnouncement();
    initMatSearch();
    watchCardSize();
  }

  /* ---------- 按需加载：材料数据（materials.js）与克洛格详情（koroks.js + korok_paths.js） ---------- */
  let _matLoadPromise = null;
  function ensureMaterialsLoaded() {
    if (map && map.MATS) return Promise.resolve(map.MATS);
    if (_matLoadPromise) return _matLoadPromise;
    _matLoadPromise = window.loadScriptOnce('js/materials.js?v=20261107').then(() => {
      if (map && map.initMaterials) map.initMaterials();
      try {
        const ml = JSON.parse(localStorage.getItem('botwmap.matLayers.v1') || '[]');
        if (map && map.MATS) {
          ml.forEach(i => { if (Number.isInteger(i) && map.MATS.materials[i]) map.matIds.add(i); });
        }
      } catch (e) {}
      buildMatLayerGroup();
      initMatSearch();
      buildSearchIndex();
      updateLayerList();
      if (map) map.draw();
      return map ? map.MATS : null;
    }).catch(() => { _matLoadPromise = null; return null; });
    return _matLoadPromise;
  }

  let _korokLoadPromise = null;
  function ensureKoroksLoaded() {
    if (typeof BOTW_KOROKS !== 'undefined' && typeof KOROK_PATHS !== 'undefined') {
      if (map && map.initKoroks) map.initKoroks();
      return Promise.resolve(true);
    }
    if (_korokLoadPromise) return _korokLoadPromise;
    _korokLoadPromise = Promise.all([
      window.loadScriptOnce('js/koroks.js?v=20261107'),
      window.loadScriptOnce('js/korok_paths.js?v=20261107')
    ]).then(() => {
      if (map && map.initKoroks) map.initKoroks();
      return true;
    }).catch(() => { _korokLoadPromise = null; return false; });
    return _korokLoadPromise;
  }

  /* ---------- 侧栏 Tab（v1.1.7）：探索/材料切换，CSS 显隐不重建 DOM，状态记忆 ---------- */
  function initSideTabs() {
    const sidebar = $('sidebar');
    const tabs = document.querySelectorAll('.side-tab');
    if (!sidebar || !tabs.length) return;
    const applyTab = tab => {
      sidebar.dataset.tab = tab;
      tabs.forEach(t => {
        const on = t.dataset.tab === tab;
        t.classList.toggle('active', on);
        t.setAttribute('aria-selected', on ? 'true' : 'false');
      });
      try { localStorage.setItem('botwmap.sideTab.v1', tab); } catch (e) {}
      if (!window._botwApplyingUiPrefs) {
        try { window.dispatchEvent(new CustomEvent('botw-ui-prefs-changed')); } catch (e) {}
      }
      if (tab === 'material') {
        ensureMaterialsLoaded().then(() => {
          document.querySelectorAll('#layerList img.lg-ic-mat[data-src]').forEach(img => {
            img.src = img.dataset.src;
            img.removeAttribute('data-src');
          });
        });
      }
    };
    let saved = null;
    try { saved = localStorage.getItem('botwmap.sideTab.v1'); } catch (e) {}
    if (saved === 'explore' || saved === 'material') applyTab(saved);
    tabs.forEach(t => t.addEventListener('click', () => applyTab(t.dataset.tab)));
    window._applySideTab = applyTab;  // v1.2.0：探索搜索命中材料时联动切换
  }

  /* ---------- 探索度（v1.2.1 内嵌折叠面板）：点击展开/收起完整统计，面板自身滚动不截断 ---------- */
  let syncStatsToggle = null;
  function initStatsCollapse() {
    const wrap = $('statsCollapse');
    const toggle = $('statsToggle');
    const panel = $('statsPanel');
    if (!toggle || !panel) return;
    const KEY = 'botwmap.statsOpen.v1';
    let open = false;
    try { if (localStorage.getItem(KEY) === '1') open = true; } catch (e) {}
    const apply = () => {
      panel.classList.toggle('hidden', !open);
      if (wrap) wrap.classList.toggle('collapsed', !open);
      const title = (window.I18N && window.I18N.t) ? I18N.t('stats.title', '探索度').replace(/^[▤\s▾▸]+/, '') : '探索度';
      const titleEl = toggle.querySelector('.stats-title-txt');
      if (titleEl) titleEl.textContent = title;
      else toggle.textContent = (open ? '▾ ' : '▸ ') + title;
      toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    };
    syncStatsToggle = apply;
    toggle.addEventListener('click', () => {
      open = !open;
      try { localStorage.setItem(KEY, open ? '1' : '0'); } catch (e) {}
      apply();
      if (open) renderStats();
    });
    apply();
    if (open) renderStats();
  }

  /* ---------- 材料 tab 搜索（v1.1.8）：仅搜 74 种材料，命中即展开大类+勾选+飞分布中心 ---------- */
  function initMatSearch() {
    const input = $('matSearchInput');
    const box = $('matSearchResults');
    if (!input || !box || !map.MATS || input._matSearchBound) return;
    input._matSearchBound = true;
    let timer = null;
    const doMatSearch = () => {
      const q = input.value.trim().toLowerCase();
      if (!q) { box.classList.add('hidden'); box.innerHTML = ''; return; }
      const hits = map.MATS.materials
        .filter(m => (m.cn || '').toLowerCase().includes(q) || (m.en || '').toLowerCase().includes(q))
        .slice(0, 40);
      if (!hits.length) {
        box.innerHTML = '<div class="sr-item"><span class="sr-meta">无结果</span></div>';
      } else {
        box.innerHTML = hits.map(m => `
          <div class="sr-item" data-mat="${m.id}">
            <span class="sr-name">${esc(m.cn)}</span>
            <span class="sr-meta">${m.cat} · ${m.count}点</span>
          </div>`).join('');
        box.querySelectorAll('.sr-item[data-mat]').forEach(el => {
          el.addEventListener('click', () => {
            const mm = map.MATS.materials[+el.dataset.mat];
            if (mm) {
              if (!map.matIds.has(mm.id)) { map.matIds.add(mm.id); saveMatLayers(); updateLayerList(); }
              if (window._matSetOpenCat) window._matSetOpenCat(mm.cat);
              const targetRow = document.querySelector('#layerList .mat-item[data-matid="' + mm.id + '"]');
              if (targetRow) { targetRow.scrollIntoView({ block: 'center', behavior: 'smooth' }); targetRow.classList.add('on'); }
              const pts = map.matPointsBy[mm.id];
              if (pts && pts.length) {
                let ax = 0, ay = 0;
                const n = Math.min(pts.length, 2000);
                for (let i = 0; i < n; i++) { ax += pts[i][0]; ay += pts[i][1]; }
                ax /= n; ay /= n;
                map.view.scale = Math.min(Math.max(map.view.scale, 0.35), map.maxScale);
                map.view.x = map.w / 2 - ax * map.view.scale;
                const vy = (window.CardLayout && window.CardLayout.focusY) ? window.CardLayout.focusY(map) : (map.h / 2);
                map.view.y = vy - ay * map.view.scale;
              }
              map.draw();
              map._selectMaterial(mm.id);
              if (window.closeMobileSidebar) window.closeMobileSidebar();
            }
            box.classList.add('hidden'); box.innerHTML = '';
            input.blur();
          });
        });
      }
      box.classList.remove('hidden');
    };
    input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(doMatSearch, 90); });
    input.addEventListener('focus', () => { if (input.value) doMatSearch(); });
    input.addEventListener('keydown', e => {
      if (e.key === 'Escape') { box.classList.add('hidden'); box.innerHTML = ''; input.blur(); }
    });
    document.addEventListener('click', e => {
      if (!e.target.closest('#matSearchWrap')) { box.classList.add('hidden'); box.innerHTML = ''; }
    });
  }

  /* ---------- 克洛格类型配色与灯箱（v1.1.1，P3 第二标记复用同色表） ---------- */
  const KOROK_TYPE_COLORS = {
    lift_rock: '#e8b04a', magnesis: '#6fb9ff', balloon: '#ff9ad5',
    fairy_light: '#7dffa0', rock_circle: '#b18cff', shoot_target: '#ff5252',
    race: '#ffd166', offering: '#ff8c42', flower_trail: '#9be564',
    color_flower: '#4dd6c8', dive: '#6ad0ff', push_rock: '#c9a227',
    leaves: '#7cbf5a', ice: '#a8d8ff', other: '#9aa5a0'
  };
  window.KOROK_TYPE_COLORS = KOROK_TYPE_COLORS;
  const KOROK_ITEMS = (typeof BOTW_KOROKS !== 'undefined' && BOTW_KOROKS.items) ? BOTW_KOROKS.items : [];

  function openLightbox(src, alt) {
    const lb = $('imgLightbox'), img = $('lbImg'), meta = $('lbMeta');
    if (!lb || !img) return;
    img.onload = () => {
      if (meta) meta.textContent = '原图分辨率 ' + img.naturalWidth + ' × ' + img.naturalHeight + '（这就是源站图的最高分辨率）';
    };
    img.src = src; img.alt = alt || '';
    if (meta) meta.textContent = '';
    lb.classList.remove('hidden');
  }
  function closeLightbox() {
    const lb = $('imgLightbox'), img = $('lbImg'), meta = $('lbMeta');
    if (!lb) return;
    lb.classList.add('hidden');
    if (img) img.src = '';
    if (meta) meta.textContent = '';
  }

  /* ---------- 信息卡拖拽（按住头部移动） ----------
     V1.6.3：坐标系归一改走 window.initCardDrag 统一内核（原来裸写视口坐标，
     而卡片定位原点在 #mapArea → 抓起来下移一个顶栏高度 56px）。 */
  function initCardDrag() {
    var card = $('infoCard');
    if (!card) return;
    var head = card.querySelector('.card-head');
    if (!head) return;
    window.initCardDrag(card, { handle: head });
  }

  /* V1.6.3 修复：卡片拖动统一内核（quest/equip/chest/info 四卡共用；手机底部抽屉不拖）。
     ★ 根因修复（V1.6.1 遗留）：原实现写 `X - offX - h.x`，而 toHost(0,0) 返回的是
       **负的**宿主原点 {x:-hr.left, y:-hr.top}，减两次等于加回去 → 按下瞬间卡片
       下移 2×56=112px，指针脱离卡片 → mouseup 落到 canvas → click 判定「点在外面」
       把卡片关掉，表现为「拖不动 / 拖完就没了」。
       现在直接 toHost(鼠标位置 - 抓取偏移)，由内核一次性归一，不再手工加减符号。
     ★ 拖动后写 card.dataset.manual='1'，模块 positionCard 见 manual 即跳过避让重算；
       下次 openCard / 定位跳转清除 manual 重新避让。
     ★ card._dragged：拖动刚结束的这一次 click 要被各卡的「点空白关闭」逻辑忽略。
     opts.handle：只有该元素能起拖（探索卡只认 .card-head）；不传 = 整卡可拖。 */
  window.initCardDrag = function (card, opts) {
    if (!card || card._dragInit) return;
    card._dragInit = true;
    opts = opts || {};
    var handle = opts.handle || card;
    /* 整卡可拖时：触屏只允许从 .tk-grip 抓手起拖，其余区域留给内容滚动
       （卡片 overflow-y:auto，加 touch-action:none 会连滚动一起废掉） */
    var touchGuard = !opts.handle;
    if (!handle) return;

    handle.addEventListener('pointerdown', function (e) {
      if (e.target.closest('.tk-close, .card-close, .mob-expand-btn, .btn, button, .co-link, a, input, select, textarea, label, .st-opt, .st-chip, .st-fold')) return;
      if (touchGuard && e.pointerType === 'touch' && !e.target.closest('.tk-grip, .card-head')) return;
      /* ★ V1.6.4 修复（老大实测「装备卡所有位置点无法定位」根因）：
         原实现 pointerdown 立即 preventDefault + setPointerCapture，
         真实点击卡片内非按钮内容（获取点位行 / 营地武器链 / 流程点）时，
         click 被重定向到卡片本体，行监听器永远收不到（合成 el.click() 绕过
         指针系统，所以 verify 一直全绿——盲区）。
         改为「移动超 5px 才起拖」：按下只记起点；真拖起来再捕获+禁选中。 */
      var sx0 = e.clientX, sy0 = e.clientY, pid = e.pointerId, started = false;
      var offX = 0, offY = 0, r0 = null;

      var move = function (ev) {
        if (!started) {
          if (Math.abs(ev.clientX - sx0) + Math.abs(ev.clientY - sy0) < 5) return;
          started = true;
          r0 = card.getBoundingClientRect();
          offX = sx0 - r0.left; offY = sy0 - r0.top;   /* 用按下点算偏移，move 中途换算不抖 */
          try { card.setPointerCapture(pid); } catch (err) {}
          card.style.userSelect = 'none';
          card._dragged = true;
        }
        ev.preventDefault();
        /* ★ 宿主坐标归一：left/top 相对卡片定位容器 #mapArea，不是视口 */
        var p = window.CardLayout
          ? window.CardLayout.toHost(ev.clientX - offX, ev.clientY - offY)
          : { x: ev.clientX - offX, y: ev.clientY - offY, w: window.innerWidth, h: window.innerHeight };
        /* ★ 整卡不出容器：按卡片实际尺寸夹取（原实现用 w-60 / h-50，
           350px 宽的卡可以被拖到只剩 60px 露在可视区，等于「拖丢了」） */
        var cw = card.offsetWidth || 300, ch = card.offsetHeight || 320;
        var maxLeft = Math.max(8, p.w - cw - 8);
        var maxTop = Math.max(8, p.h - ch - 8);
        var left = Math.min(Math.max(8, p.x), maxLeft);
        var top = Math.min(Math.max(8, p.y), maxTop);
        card.style.left = left + 'px'; card.style.top = top + 'px';
        card.style.right = 'auto'; card.style.bottom = 'auto';
        card.classList.add('mob-dragged');
        card.dataset.manual = '1';
      };
      var up = function () {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        window.removeEventListener('pointercancel', up);
        if (started) {
          try { card.releasePointerCapture(pid); } catch (err) {}
          card.style.userSelect = '';
        }
        /* 延到本次 click 之后再清除，否则关闭逻辑还是会吃掉这一下 */
        setTimeout(function () { card._dragged = false; }, 0);
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', up);
    });
  };

  /* ---------- 图层列表 ---------- */
  const VIRTUAL_CATS = {
    shrine_dlc: { key: 'shrine_dlc', cn: 'DLC 神庙', en: 'DLC Shrines' },
    airoctarock: { key: 'airoctarock', cn: '天空八爪怪', en: 'Sky Octorok' }
  };
  function isMasterMode() {
    return !!(window.EnemyTiers && window.EnemyTiers.isMasterMode && window.EnemyTiers.isMasterMode());
  }
  const CAT_LABEL_ZH = { memory: '照片记忆', lynel: '人马', talus: '岩石巨人' };
  const CAT_LABEL_EN = { memory: 'Memories', lynel: 'Lynel', talus: 'Stone Talus' };
  const K_GROUP_COLLAPSE = 'botwmap.groupCollapsed.v1';
  let collapsedGroups = {};
  try {
    const rawCg = JSON.parse(localStorage.getItem(K_GROUP_COLLAPSE) || 'null');
    if (rawCg && typeof rawCg === 'object') collapsedGroups = rawCg;
  } catch (e) {}
  function saveCollapsedGroups() {
    try { localStorage.setItem(K_GROUP_COLLAPSE, JSON.stringify(collapsedGroups)); } catch (e) {}
  }
  function applyCollapsedState() {
    const wrap = $('layerList');
    if (!wrap) return;
    wrap.querySelectorAll('.lg-group:not([data-group="材料"])').forEach(grp => {
      const gn = grp.dataset.group;
      grp.classList.toggle('collapsed', !!(gn && collapsedGroups[gn]));
    });
  }

  function buildLayerList() {
    const wrap = $('layerList');
    wrap.innerHTML = '';
    const byKey = Object.assign({}, VIRTUAL_CATS);
    map.data.categories.forEach(c => byKey[c.key] = c);
    for (const [group, keys] of Object.entries(CAT_GROUP)) {
      const grp = document.createElement('div');
      grp.className = 'lg-group';
      grp.dataset.group = group;
      const g = document.createElement('div');
      g.className = 'lg';
      const gLabel = document.createElement('span');
      gLabel.textContent = group;
      const gBtn = document.createElement('button');
      gBtn.type = 'button';
      gBtn.className = 'lg-btn';
      gBtn.dataset.group = group;
      gBtn.title = '一键勾选 / 取消本组全部图层';
      g.appendChild(gLabel);
      g.appendChild(gBtn);
      grp.appendChild(g);
      const lrows = document.createElement('div');
      lrows.className = 'lrows';
      grp.appendChild(lrows);
      wrap.appendChild(grp);
      for (const key of keys) {
        const cat = byKey[key];
        if (!cat) continue;
        const cfg = CAT_CFG[key] || {};
        const total = map.data.markers.filter(mk => mk.cat === key).length;
        const row = document.createElement('div');
        row.className = 'lrow' + (map.enabled.has(key) ? ' on' : '');
        row.dataset.cat = key;
        if (key === 'airoctarock' && !isMasterMode()) row.style.display = 'none';
        const dispName = CAT_LABEL_ZH[key] || cat.cn;
        row.innerHTML = `
          ${cfg.icon ? `<img class="lg-ic" src="assets/icons/${cfg.icon}" alt="" loading="lazy">` : `<span class="dot" style="background:${cfg.color || '#888'}"></span>`}
          <span class="lname">${dispName}</span>
          <span class="lprog" id="prog_${key}"></span>
        `;
        row.title = '点击整行切换显示 / 隐藏';
        row.addEventListener('click', () => {
          if (map.enabled.has(key)) map.enabled.delete(key); else map.enabled.add(key);
          if (key === 'seed' && map.enabled.has('seed')) ensureKoroksLoaded();
          row.classList.toggle('on', map.enabled.has(key));
          saveLayers();
          updateLayerList();
          map.draw();
          renderStats();
        });
        lrows.appendChild(row);
      }
    }
    // 分组标题折叠/展开 + 分组一键勾选 / 清空
    wrap.addEventListener('click', e => {
      const btn = e.target.closest('.lg-btn');
      if (btn) {
        const gname = btn.dataset.group;
        if (gname === '收集') {
          const keys = CAT_GROUP['收集'] || [];
          const chestSubs = isMasterMode() ? ['normal', 'dlc', 'hard'] : ['normal', 'dlc'];
          const chestOn = window.ChestPanel ? chestSubs.every(s => window.ChestPanel.isOn(s)) : true;
          const allOn = keys.every(k => map.enabled.has(k)) && chestOn;
          keys.forEach(k => { if (allOn) map.enabled.delete(k); else map.enabled.add(k); });
          if (map.enabled.has('seed')) ensureKoroksLoaded();
          wrap.querySelectorAll('.lrow[data-cat]').forEach(r => {
            if (keys.includes(r.dataset.cat)) r.classList.toggle('on', !allOn);
          });
          if (window.ChestPanel && typeof window.ChestPanel.setAll === 'function') window.ChestPanel.setAll(!allOn);
          saveLayers(); updateLayerList(); syncExtGroupBtns(); map.draw(); renderStats();
          return;
        }
        const keys = (CAT_GROUP[gname] || []).filter(k => k !== 'airoctarock' || isMasterMode());
        if (!keys.length) return;
        const allOn = keys.length > 0 && keys.every(k => map.enabled.has(k));
        keys.forEach(k => { if (allOn) map.enabled.delete(k); else map.enabled.add(k); });
        if (map.enabled.has('seed')) ensureKoroksLoaded();
        wrap.querySelectorAll('.lrow[data-cat]').forEach(r => {
          if (keys.includes(r.dataset.cat)) r.classList.toggle('on', !allOn);
        });
        saveLayers(); updateLayerList(); map.draw(); renderStats();
        return;
      }
      const head = e.target.closest('.lg');
      if (head) {
        const grp = head.closest('.lg-group');
        const gn = grp && grp.dataset.group;
        if (grp && gn && gn !== '材料') {
          const next = !grp.classList.contains('collapsed');
          grp.classList.toggle('collapsed', next);
          collapsedGroups[gn] = next;
          saveCollapsedGroups();
        }
      }
    });
    $('checkAll').addEventListener('click', () => setAllLayers(true));
    $('uncheckAll').addEventListener('click', () => setAllLayers(false));
    // 任何图层行 / 组按钮点击后，补刷新外部模块组（装备/收集/任务）的按钮文字与真实计数
    wrap.addEventListener('click', () => { setTimeout(() => { syncExtGroupBtns(); updateLayerList(); }, 0); });
    buildMatLayerGroup();
    applyCollapsedState();
    updateLayerList();
  }

  /* 材料追踪组（v1.1.0）：6 类分组 + 74 种材料单材料行（v1.2.0 起整行点击，带官方图标） */
  function buildMatLayerGroup() {
    const wrap = $('layerList');
    let grp = wrap.querySelector('.lg-group[data-group="材料"]');
    if (!grp) {
      grp = document.createElement('div');
      grp.className = 'lg-group';
      grp.dataset.group = '材料';
      const g = document.createElement('div');
      g.className = 'lg';
      const gLabel = document.createElement('span');
      gLabel.textContent = (window.I18N && window.I18N.getLang() === 'en') ? window.I18N.t('group.材料', 'Materials') : '材料 · 采集';
      const gBtn = document.createElement('button');
      gBtn.type = 'button';
      gBtn.className = 'lg-btn';
      gBtn.dataset.group = '材料';
      gBtn.title = '全选 / 清空所有材料';
      gBtn.textContent = (window.I18N && window.I18N.getLang() === 'en') ? 'Select' : '全选本组';
      g.appendChild(gLabel);
      g.appendChild(gBtn);
      grp.appendChild(g);
      const lrows0 = document.createElement('div');
      lrows0.className = 'lrows';
      grp.appendChild(lrows0);
      wrap.appendChild(grp);
    }
    if (!map.MATS || grp._matBuilt) return;
    grp._matBuilt = true;
    const gBtn = grp.querySelector('.lg-btn');
    const lrows = grp.querySelector('.lrows');
    const isMatTab = ($('sidebar') && $('sidebar').dataset.tab === 'material');
    // 6 大类默认全部展开（v1.1.8：材料已独立成 tab，去掉手风琴互斥）；点大类行独立展开/收起
    window._matSetOpenCat = (cat) => {
      lrows.querySelectorAll('.mat-cat-body').forEach(b => {
        if (b.dataset.cat === cat) b.style.display = '';
      });
      lrows.querySelectorAll('.mat-cat-head').forEach(h => {
        const body = lrows.querySelector('.mat-cat-body[data-cat="' + h.dataset.cat + '"]');
        h.querySelector('.mat-tri').textContent = (body && body.style.display !== 'none') ? '▼' : '▶';
      });
    };
    for (const cat of MAT_GROUPS) {
      const list = map.MATS.materials.map((m, i) => [m, i]).filter(([m]) => m.cat === cat);
      if (!list.length) continue;
      const cfg = MAT_CAT_CFG[cat] || {};
      const totalCount = list.reduce((s, [m]) => s + m.count, 0);
      const catHead = document.createElement('div');
      catHead.className = 'lrow mat-cat-head';
      catHead.dataset.cat = cat;
      catHead.style.cursor = 'pointer';
      catHead.innerHTML = `
        <span class="mat-tri" style="width:12px;display:inline-block">▼</span>
        <span class="lname">${cat}</span>
        <span class="lprog">${list.length}种 / ${totalCount}点</span>
        <button type="button" class="mat-cat-btn" data-cat="${cat}" style="margin-left:6px;background:none;border:1px solid var(--line);color:var(--text-dim);font-size:11px;padding:1px 8px;border-radius:8px;cursor:pointer">全选</button>`;
      lrows.appendChild(catHead);
      const catBody = document.createElement('div');
      catBody.className = 'mat-cat-body';
      catBody.dataset.cat = cat;
      lrows.appendChild(catBody);
      // 点大类行（非全选按钮）独立展开/收起，不影响其他大类
      catHead.addEventListener('click', (e) => {
        if (e.target.closest('.mat-cat-btn')) return;
        const show = catBody.style.display === 'none';
        catBody.style.display = show ? '' : 'none';
        catHead.querySelector('.mat-tri').textContent = show ? '▼' : '▶';
      });
      for (const [m, id] of list) {
        const row = document.createElement('div');
        row.className = 'lrow mat-item' + (map.matIds.has(id) ? ' on' : '');
        row.style.whiteSpace = 'nowrap';
        row.dataset.matid = id;
        row.dataset.cat = cat;
        row.innerHTML = `
          <img class="lg-ic lg-ic-mat" ${isMatTab ? `src="assets/materials/${m.entry}.webp"` : `data-src="assets/materials/${m.entry}.webp"`} alt="" loading="lazy">
          <span class="lname">${m.cn}</span>
          <span class="lprog">${m.count}</span>`;
        row.addEventListener('click', () => {
          const mid = +row.dataset.matid;
          if (map.matIds.has(mid)) map.matIds.delete(mid); else map.matIds.add(mid);
          row.classList.toggle('on', map.matIds.has(mid));
          saveMatLayers(); updateLayerList(); map.draw();
        });
        catBody.appendChild(row);
      }
    }
    gBtn.addEventListener('click', () => {
      const all = map.matIds.size === map.MATS.materials.length;
      if (all) map.matIds.clear(); else map.MATS.materials.forEach((_, i) => map.matIds.add(i));
      lrows.querySelectorAll('.mat-item').forEach(r => r.classList.toggle('on', !all));
      saveMatLayers(); updateLayerList(); map.draw();
    });
    lrows.querySelectorAll('.mat-cat-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const cat = btn.dataset.cat;
        const ids = map.MATS.materials.map((m, i) => [m, i]).filter(([m]) => m.cat === cat).map(([, i]) => i);
        const on = ids.every(i => map.matIds.has(i));
        ids.forEach(i => { if (on) map.matIds.delete(i); else map.matIds.add(i); });
        lrows.querySelectorAll('.mat-item').forEach(r => {
          const m = map.MATS.materials[+r.dataset.matid];
          if (m.cat === cat) r.classList.toggle('on', !on);
        });
        saveMatLayers(); updateLayerList(); map.draw();
      });
    });
  }

  const MAT_GROUPS = ['植物', '蘑菇', '水果', '昆虫', '鱼', '矿物'];

  /* V1.6.6：全选 / 清空 —— 联动全部图层模块（原先只清 marker 层，装备/宝箱/任务/营地纹丝不动）
     材料（74 种 13524 点）不参与：一键全开会很卡，它本来也是按需勾选的性质 */
  function setAllLayers(on) {
    if (on) {
      map.data.categories.forEach(c => map.enabled.add(c.key));
      Object.keys(VIRTUAL_CATS).forEach(k => map.enabled.add(k));
      ensureKoroksLoaded();
    }
    else map.enabled.clear();
    document.querySelectorAll('#layerList .lrow[data-cat]').forEach(r => r.classList.toggle('on', on));
    saveLayers();
    const call = (obj, fn) => { try { if (obj && typeof obj[fn] === 'function') obj[fn](on); } catch (e) {} };
    call(window.EquipPanel, 'setAll');
    call(window.ChestPanel, 'setAll');
    call(window.CampPanel, 'setAll');
    if (window.QuestData && typeof window.QuestData.setAll === 'function') {
      try {
        window.QuestData.setAll(on);
        document.querySelectorAll('#layerList .lrow[data-qcat]').forEach(r => r.classList.toggle('on', on));
      } catch (e) {}
    }
    updateLayerList(); map.draw(); renderStats();
  }

  /* V1.6.6：装备 / 宝箱 / 任务三组是各自模块建的，历史上从没人给它们的组按钮写过文字
     （ui.js 只管 CAT_GROUP 四组 + 材料），导致按钮一直是个空白扁圆 —— 这里统一补上并随状态更新 */
  function syncExtGroupBtns() {
    const wrap = $('layerList');
    if (!wrap) return;
    applyCollapsedState();
    const master = isMasterMode();
    const defs = [
      {
        group: '收集',
        items: [
          () => map.enabled.has('seed'),
          () => map.enabled.has('memory'),
          () => !!(window.ChestPanel && window.ChestPanel.isOn('normal')),
          () => !!(window.ChestPanel && window.ChestPanel.isOn('dlc')),
        ].concat(master ? [() => !!(window.ChestPanel && window.ChestPanel.isOn('hard'))] : [])
      },
      {
        group: '装备',
        items: [
          () => !!(window.EquipPanel && window.EquipPanel.isOn('weapon')),
          () => !!(window.EquipPanel && window.EquipPanel.isOn('shield')),
          () => !!(window.EquipPanel && window.EquipPanel.isOn('armor')),
          () => !!(window.CampPanel && window.CampPanel.isOn('hot')),
        ]
      },
      {
        group: '任务',
        items: [
          () => !!(window.QuestData && window.QuestData.isOn('main')),
          () => !!(window.QuestData && window.QuestData.isOn('side')),
          () => !!(window.QuestData && window.QuestData.isOn('shrine')),
          () => !!(window.QuestData && window.QuestData.isOn('dlc')),
        ]
      },
    ];
    defs.forEach(d => {
      const btn = wrap.querySelector('.lg-btn[data-group="' + d.group + '"]');
      if (!btn) return;
      const total = d.items.length;
      const on = d.items.filter(fn => fn()).length;
      const isEn = window.I18N && window.I18N.getLang() === 'en';
      if (isEn) {
        btn.textContent = on === total ? 'Clear' : (on === 0 ? 'Select' : 'Select (' + on + '/' + total + ')');
      } else {
        btn.textContent = on === total ? '清空本组' : (on === 0 ? '全选本组' : '全选（' + on + '/' + total + '）');
      }
      btn.style.opacity = on === total ? '1' : '0.75';
    });
  }
  window.__syncLayerBtns = syncExtGroupBtns;

  function updateLayerList() {
    const isEn = window.I18N && window.I18N.getLang() === 'en';
    const wrap = $('layerList');
    const master = isMasterMode();
    // 大师模式专属行显隐同步（天空八爪怪 + 大师模式宝箱）
    if (wrap) {
      const airRow = wrap.querySelector('.lrow[data-cat="airoctarock"]');
      if (airRow) airRow.style.display = master ? '' : 'none';
      const chHardRow = wrap.querySelector('.lrow[data-cat="chest_hard"]');
      if (chHardRow) chHardRow.style.display = master ? '' : 'none';
    }
    // 真实统计左侧栏全部非材料可见图层（含探索/收集/任务/装备/设施/强敌/普通怪物）
    const visRows = wrap ? wrap.querySelectorAll('.lg-group:not([data-group="材料"]) .lrow') : [];
    let shown = 0, total = 0;
    visRows.forEach(r => {
      if (r.style.display === 'none') return;
      total++;
      if (r.classList.contains('on')) shown++;
    });
    $('layerCount').textContent = shown + '/' + total + (isEn ? ' Layers' : ' 图层');
    // 分组按钮状态
    const byKey = Object.assign({}, VIRTUAL_CATS);
    map.data.categories.forEach(c => byKey[c.key] = c);
    const allCats = map.data.categories.concat(Object.values(VIRTUAL_CATS));

    const GROUP_EN = { '探索': 'Explore', '收集': 'Collectibles', '任务': 'Quests', '装备': 'Equipment', '设施地点': 'Facilities', '强敌·Boss': 'Bosses', '普通怪物': 'Monsters' };
    wrap.querySelectorAll('.lg-group[data-group]').forEach(grp => {
      const gname = grp.dataset.group;
      const glabel = grp.querySelector('.lg span');
      if (glabel && gname) {
        if (isEn) {
          glabel.textContent = (window.I18N && window.I18N.t('group.' + gname, '')) || GROUP_EN[gname] || gname;
        } else {
          glabel.textContent = gname === '材料' ? '材料 · 采集' : gname;
        }
      }
    });

    for (const [group, keys] of Object.entries(CAT_GROUP)) {
      if (group === '收集') continue; // 「收集」组由 syncExtGroupBtns 统一算 5 项（含宝箱 3 子类）
      const btn = wrap.querySelector(`.lg-btn[data-group="${group}"]`);
      if (!btn) continue;
      const visKeys = keys.filter(k => k !== 'airoctarock' || master);
      const on = visKeys.filter(k => map.enabled.has(k)).length;
      if (isEn) {
        btn.textContent = on === visKeys.length ? 'Clear' : (on === 0 ? 'Select' : `Select (${on}/${visKeys.length})`);
      } else {
        btn.textContent = on === visKeys.length ? '清空本组' : (on === 0 ? '全选本组' : `全选（${on}/${visKeys.length}）`);
      }
      btn.style.opacity = on === visKeys.length ? '1' : '0.75';
    }
    syncExtGroupBtns();
    // 更新每行的名称
    wrap.querySelectorAll('.lrow[data-cat]').forEach(r => {
      const c = byKey[r.dataset.cat];
      if (c) {
        const dispName = isEn ? (CAT_LABEL_EN[c.key] || c.en || c.cn) : (CAT_LABEL_ZH[c.key] || c.cn);
        const nameEl = r.querySelector('.lname');
        if (nameEl) nameEl.textContent = dispName;
      }
    });
    // 进度
    for (const cat of allCats) {
      const el = $('prog_' + cat.key);
      if (!el) continue;
      // v1.2.1：只显示地图标注总数，完成度看探索度卡片（gamesir 风格）
      let cnt;
      if (cat.key === 'memory') cnt = memoryDoneTotal()[1];
      else if (cat.key === 'shrine') cnt = shrineLayerCount(false)[1];
      else if (cat.key === 'shrine_dlc') cnt = shrineLayerCount(true)[1];
      else cnt = catCount(cat.key)[1];
      el.textContent = cnt;
      el.style.color = 'var(--text-dim)';
    }
    syncExtGroupBtns();
    // 材料组按钮 + 行统计
    if (map.MATS) {
      const mbtn = wrap.querySelector('.lg-btn[data-group="材料"]');
      if (mbtn) {
        const total = map.MATS.materials.length;
        const on = map.matIds.size;
        mbtn.textContent = isEn
          ? (on === total ? 'Clear' : (on === 0 ? 'Select' : `Select (${on}/${total})`))
          : (on === total ? '清空本组' : (on === 0 ? '全选本组' : `全选（${on}/${total}）`));
        mbtn.style.opacity = on === total ? '1' : '0.75';
      }
      for (const cat of MAT_GROUPS) {
        const el = $('mprog_' + cat);
        if (!el) continue;
        const list = map.MATS.materials.filter(m => m.cat === cat);
        const n = list.length;
        const total = list.reduce((sum, m) => sum + m.count, 0);
        el.textContent = n ? (isEn ? `${n} types · ${total} pts` : `${n}种 · ${total}点`) : '';
      }
    }
  }

  /* ---------- 统计面板 ---------- */
  // 复苏神庙：剧情地点，无存档 flag，不计入神庙收集统计
  function isResurrection(mk) {
    return mk.cat === 'shrine' && mk.extra && mk.extra.icon === 'shrine_resurrection.png';
  }
  // 神庙分图层计数（isDlc=false 本篇 120 / isDlc=true DLC 16）
  function shrineLayerCount(isDlc) {
    let t = 0, d = 0;
    for (const mk of map.data.markers) {
      if (mk.cat !== 'shrine' || isResurrection(mk)) continue;
      if (!!(mk.extra && mk.extra.is_dlc) !== isDlc) continue;
      t++;
      if (map._mkDone(mk)) d++;
    }
    return [d, t];
  }
  // 某类别的 [已完成, 总数]（已完成 = 本地标记 ∪ 存档进度，与地图标点判定一致）
  function catCount(key) {
    let t = 0, d = 0;
    for (const mk of map.data.markers) {
      if (mk.cat !== key) continue;
      if (isResurrection(mk)) continue;
      t++;
      if (map._mkDone(mk)) d++;
    }
    return [d, t];
  }
  // 回忆分层统计：照片12（不含最终）/ 最终1（照片13）/ 主线自动5（英杰4+大师剑1）/ DLC EX5
  function memoryCounts() {
    const PHOTO_MEMNOS = [1, 3, 5, 7, 8, 9, 11, 12, 13, 14, 15, 16, 17];
    const r = { photo: [0, 0], final: [0, 0], auto: [0, 0], dlc: [0, 0] };
    for (const mk of map.data.markers) {
      if (mk.cat !== 'memory') continue;
      const ex = mk.extra || {};
      const tier = ex.tier || (ex.memory_no == null ? 'dlc'
        : (PHOTO_MEMNOS.indexOf(ex.memory_no) >= 0 ? 'photo' : 'auto'));
      const isFinalMem = tier === 'final' || (tier === 'photo' && ex.photoNo === 13);
      const bucket = isFinalMem ? r.final
                   : tier === 'photo' ? r.photo
                   : tier === 'auto' ? r.auto : r.dlc;
      bucket[1]++;
      if (map._mkDone(mk)) bucket[0]++;
    }
    return r;
  }
  // 回忆类别合计 [已完成, 总数]：与统计面板同口径（有存档 counts 以存档为准，否则按标点完成）
  function memoryDoneTotal() {
    // 图层进度口径：只统计 13 个照片回忆（照片12 + 最终1）；主线自动 / DLC 不标注、不计数
    const m = memoryCounts();
    const lc = map.live && map.live.counts;
    const savedOf = k => (lc && lc[k]) ? lc[k][0] : null;
    const photo = savedOf('memory_photo') != null ? savedOf('memory_photo') : m.photo[0];
    const final = savedOf('memory_final') != null ? savedOf('memory_final') : m.final[0];
    return [photo + final, m.photo[1] + m.final[1]];
  }
  const BOSS_NAME_EN = {
    '西诺克斯': 'Hinox',
    '岩石巨人': 'Stone Talus',
    '莫尔德拉吉克': 'Molduga'
  };
  function syncSaveButton(synced) {
    const btn = document.getElementById('btnSaveLoad');
    if (!btn) return;
    const isEn = window.I18N && window.I18N.getLang() === 'en';
    btn.classList.toggle('synced', !!synced);
    if (synced) {
      btn.textContent = isEn ? '✓ Save Synced · Reload' : '✓ 存档已同步 · 重新加载';
    } else if (window.I18N && typeof window.I18N.t === 'function') {
      btn.textContent = window.I18N.t('save.loadBtn');
    } else {
      btn.textContent = '📂 加载存档';
    }
  }

  function renderStats() {
    const isEn = window.I18N && window.I18N.getLang() === 'en';
    const lc = map.live && map.live.counts;
    const synced = !!(lc || window.__saveCounts || window.__saveUploaded);
    syncSaveButton(synced);
    let html = '';

    /* TOTKmap V2.6.0 风格：分组双列纯数字网格，字号对齐上方大分类标题(14px)与分类行(13px) */
    const groupHtml = (title, items) => {
      if (!items.length) return '';
      let sumD = 0, sumT = 0;
      items.forEach(it => {
        if (it[1] != null && it[2]) { sumD += Number(it[1]) || 0; sumT += Number(it[2]) || 0; }
      });
      const pctStr = sumT > 0 ? Math.floor(sumD / sumT * 100) + '%' : '';
      const isDone = sumT > 0 && sumD >= sumT;
      const rows = items.map(([n, d, t], i) => {
        const col2 = i % 2 === 1 ? ' col2' : '';
        if (d == null) {
          return `<div class="prog-row pending${col2}"><span class="pr-name" title="${esc(n)}">${esc(n)}</span><span class="pr-val">${isEn ? 'Pending' : '待接'}</span></div>`;
        }
        const done = Number(d) || 0, total = Number(t) || 0;
        const rowDone = total > 0 && done >= total ? ' done' : '';
        return `<div class="prog-row${rowDone}${col2}"><span class="pr-name" title="${esc(n)}">${esc(n)}</span><span class="pr-val">${done}/${total}</span></div>`;
      }).join('');
      return `<div class="prog-group">` +
        `<div class="prog-group-title${isDone ? ' done' : ''}"><span class="pgt-name">${title}</span>${pctStr ? `<span class="pgt-pct">${pctStr}</span>` : ''}</div>` +
        `<div class="prog-grid">${rows}</div></div>`;
    };

    /* —— 探索（存档优先，本地标点兜底）—— */
    const exp = [];
    const scE = (window.__saveCounts && window.__saveCounts.explore) || {};
    [['shrine', isEn ? 'Shrines' : '神庙', 'shrine'], ['tower', isEn ? 'Towers' : '希卡塔', 'tower'], ['beast', isEn ? 'Divine Beasts' : '神兽', 'beast']].forEach(([key, name, lck]) => {
      const saved = (lc && lc[lck]) ? lc[lck] : (scE[lck] != null ? [scE[lck], null] : null);
      const [d, t] = saved && saved[1] != null ? saved : catCount(key);
      if (t) exp.push([name, d, t]);
    });
    const kSaved = (lc && lc.korok) ? lc.korok : (scE.korok != null ? [scE.korok, null] : null);
    const [kd, kt] = kSaved && kSaved[1] != null ? kSaved : catCount('seed');
    if (kt) exp.push([isEn ? 'Koroks' : '克洛格', kd, kt]);
    const m = memoryCounts();
    const mSaved = k => (lc && lc[k]) ? lc[k][0] : (scE[k] != null ? scE[k] : null);
    const photoDone = mSaved('memory_photo') != null ? mSaved('memory_photo') : m.photo[0];
    const finalDone = mSaved('memory_final') != null ? mSaved('memory_final') : m.final[0];
    if (m.photo[1] || photoDone) exp.push([isEn ? 'Captured Memories' : '照片记忆', photoDone, 12]);
    if (m.final[1] || finalDone) exp.push([isEn ? 'Final Memory' : '最终回忆', finalDone, 1]);
    html += groupHtml(isEn ? 'Exploration' : '探索', exp);

    /* —— 任务（4 类；QuestData/QuestDone 由任务板块提供）—— */
    const QD = window.QuestDone, QDD = window.QuestData;
    if (QD && QDD && QDD.QUESTS) {
      const qrows = [
        ['main', isEn ? 'Main Quests' : '主线挑战'],
        ['side', isEn ? 'Side Quests' : '支线任务'],
        ['shrine', isEn ? 'Shrine Quests' : '神庙挑战'],
        ['dlc', isEn ? 'DLC Quests' : 'DLC 任务']
      ].map(([cat, name]) => {
        let t = 0, d = 0;
        QDD.QUESTS.forEach(q => { if (QDD.inRow(cat, q)) { t++; if (QD.isDone(q.key)) d++; } });
        return t ? [name, d, t] : null;
      }).filter(Boolean);
      if (qrows.length) html += groupHtml(isEn ? 'Quests' : '任务', qrows);
    }

    /* —— 收集 / 讨伐（随存档同步出现；localStorage 展示缓存兜底）—— */
    const sc = window.__saveCounts;
    if (sc) {
      const col = [];
      if (sc.chest != null) col.push([isEn ? 'Chests' : '宝箱', sc.chest, 1312]);
      if (sc.weapon != null) col.push([isEn ? 'Weapons Obtained' : '武器获得', sc.weapon, sc.weaponTotal]);
      if (sc.pb != null) col.push([isEn ? 'Compendium · Equipment' : '图鉴·装备', sc.pb, sc.pbTotal]);
      if (sc.pbMat != null) col.push([isEn ? 'Compendium · Materials' : '图鉴·材料', sc.pbMat, 112]);
      if (sc.pbEnemy != null) col.push([isEn ? 'Compendium · Monsters' : '图鉴·怪物', sc.pbEnemy, sc.pbEnemyTotal || 84]);
      html += groupHtml(isEn ? 'Collection' : '收集', col);
      if (sc.enemy && sc.enemy.length) {
        html += groupHtml(isEn ? 'Subjugation' : '讨伐', sc.enemy.map(e => [isEn ? (BOSS_NAME_EN[e.name] || e.en || e.name) : e.name, e.done, e.total]));
      }
    }
    $('statsPanel').innerHTML = html;
  }

  /* ---------- 版本更新公告弹窗（每版首开自动弹一次，底部可随时回看） ---------- */
  const APP_VERSION = '2.0.0';
  const K_SEEN_VER = 'botwmap.seenVer.v1';
  const ANNOUNCEMENTS = [
    {
      ver: 'v2.0.0',
      date: '2026-12-30',
      zh: [
        '优化自定义语音包导入，支持最多10个语音包'
      ],
      en: [
        'Improved custom voice pack import, supporting up to 10 packs'
      ]
    },
    {
      ver: 'v1.9.11',
      date: '2026-12-28',
      zh: [
        '修复存在已完成装备时地图武器图标无法完整显示的bug'
      ],
      en: [
        'Fixed weapon icons not fully displaying when completed equipment exists'
      ]
    },
    {
      ver: 'v1.9.10',
      date: '2026-12-28',
      zh: [
        '新增 Wiki 图鉴互通，详情卡增加「图鉴 ↗」链接'
      ],
      en: [
        'Added Wiki Compendium link ("Wiki ↗") in detail cards'
      ]
    },
    {
      ver: 'v1.9.9',
      date: '2026-12-25',
      zh: [
        '新增导入自定义语音包（.zip），支持本地离线保存与删除',
        '支持自由切换任意角色语音包，缺失词条自动回退内置语音'
      ],
      en: [
        'Added custom voice pack (.zip) import with offline local storage and delete',
        'Switch between any character voice pack with automatic fallback for missing clips'
      ]
    },
    {
      ver: 'v1.9.8',
      date: '2026-12-22',
      zh: [
        '修复四个英杰之诗 DLC 误标大精灵蒂拉接取的问题',
        '补齐四处英杰石碑、16 座 DLC 神庙与关键试练坐标',
        '完善《Ex 英杰们的诗篇》全流程指引与幻影战位置'
      ],
      en: [
        'Fixed all 4 Champion\'s Ballad DLC quests pointing to Great Fairy Tera',
        'Added 4 Hero reliefs, 16 DLC shrines, and key trial coordinates',
        'Completed EX The Champions\' Ballad flow guide and blight battle locations'
      ]
    },
    {
      ver: 'v1.9.7',
      date: '2026-12-22',
      zh: [
        '升级三条龙轨迹为官方精确航线',
        '新增 488 个龙掉落落点开关',
        '新增龙详情卡，可查看前置与推荐刷点'
      ],
      en: [
        'Upgraded all 3 dragon routes to official RomFS flight rails',
        'Added toggle for 488 dragon material drop target points',
        'Added dragon detail card with prerequisites and recommended farming spots'
      ]
    },
    {
      ver: 'v1.9.6',
      date: '2026-12-21',
      zh: [
        '统一全站坐标显示格式为 X · Z · Y，修复部分错误标点',
        '完成 125 条声之记忆坐标与高度校对，优化卡片体验'
      ],
      en: [
        'Unified coordinate format to X · Z · Y and fixed misplaced markers',
        'Audited all 125 Voice Memories coordinates/heights and improved card UX'
      ]
    },
    {
      ver: 'v1.9.5',
      date: '2026-12-21',
      zh: [
        '修复 216 个克洛格存档同步漏标与相邻串标问题',
        '修正海拉鲁猜谜试练答案错误和武器迷任务翻译错误'
      ],
      en: [
        'Fixed 216 Korok Seeds missing or cross-matching during save sync',
        'Fixed Riddles of Hyrule answer error and Weapon Connoisseur naming errors'
      ]
    },
    {
      ver: 'v1.9.4',
      date: '2026-12-21',
      zh: [
        '校准全部 900 个克洛格真实坐标，消除最多 17m 偏移',
        '同步修正 900 个克洛格海拔高度，修复城堡等处串层'
      ],
      en: [
        'Aligned all 900 Korok Seed coordinates to exact romfs positions (fixing up to 17m drift)',
        'Synced exact Y heights for all 900 Koroks, fixing elevation errors such as Hyrule Castle'
      ]
    },
    {
      ver: 'v1.9.3',
      date: '2026-12-20',
      zh: [
        '以 romfs 官方简中重建全部 152 条任务并校对',
        '修正 EX/寻宝宝箱与神庙挑战真实坐标',
        '任务卡优化，完善任务流程地点',
        '更新帮助 FAQ 页，加入 xnavi 下载地址'
      ],
      en: [
        'Rebuilt and proofread all 152 quests from official romfs Chinese text',
        'Fixed real coordinates for EX/treasure chests and shrine challenge targets',
        'Improved quest card layout and flow locations',
        'Updated Help & FAQ with xnavi download links'
      ]
    },
    {
      ver: 'v1.9.2',
      date: '2026-12-19',
      zh: [
        '新增设置「游戏模式」单选，分离大师与普通模式',
        '修复大师模式世界等级与怪物位阶整体少算一档',
        '同步地图 4 族黄金怪与人马，拆分「天空八爪怪」独立分类'
      ],
      en: [
        'Added Game Mode toggle (Normal / Master Mode), separating both rule sets',
        'Fixed Master Mode world level and enemy tiers being off by one rank',
        'Synced Golden enemies and Lynels on the map; split Sky Octorok into its own category'
      ]
    },
    {
      ver: 'v1.9.1',
      date: '2026-12-18',
      zh: [
        '优化离线地图连接逻辑'
      ],
      en: [
        'Improved offline map connection logic'
      ]
    },
    {
      ver: 'v1.9.0',
      date: '2026-12-16',
      zh: [
        '新增声之记忆 125 条（塞尔达日配原声 + 官方简中台词）',
        '支持实机跑图接近自动共鸣播报、地图标点与一键导航',
        '底栏新增独立声之记忆设置浮窗，PC 与手机双端适配'
      ],
      en: [
        'Added 125 Voice Memories (Japanese voice + official transcripts)',
        'Added proximity auto-play, map pins, and one-tap live navigation',
        'Added standalone Voice Memories settings panel for desktop & mobile'
      ]
    },
    {
      ver: 'v1.8.9',
      date: '2026-12-10',
      zh: [
        '新增神庙已通关但挑战未点亮卡片提示',
        '修复未隐藏已完成任务时的绘制报错'
      ],
      en: [
        'Added shrine quest hint when the shrine is already cleared',
        'Fixed canvas rendering error for completed quests'
      ]
    },
    {
      ver: 'v1.8.8',
      date: '2026-12-09',
      zh: [
        '新增手动标记完成的多端同步优化',
        '浮窗、网页及平板手机多端实时同步操作',
        '设置页优化弹窗，新增手动标记管理设置'
      ],
      en: [
        'Added cross-device sync for manual completion marks',
        'Real-time sync across overlay, browser, tablet, and mobile',
        'Improved settings popup placement and added manual mark profile management'
      ]
    },
    {
      ver: 'v1.8.7',
      date: '2026-12-09',
      zh: [
        '加速宝箱与克洛格实时存档同步并新增可升级宝箱标注',
        '支持浮窗小地图与隐藏界面点击弹卡并精简卡片排版',
        '修复 iPad 底部裁切并清理锅子等已下线分类旧缓存'
      ],
      en: [
        'Faster live save sync for chests & Koroks, plus scalable weapon chest tiers',
        'Enable click-to-open cards in mini overlay & clean mode with slimmer layout',
        'Fixed iPad bottom clipping and purged retired category cache entries'
      ]
    },
    {
      ver: 'v1.8.6',
      date: '2026-12-09',
      zh: [
        '升级网页与浮窗双向同步，改导航语音默认静音',
        '重构左侧栏 7 大组分类与默认勾选，支持折叠',
        '更换大精灵泉与女神像图标'
      ],
      en: [
        'Upgraded two-way sync between browser and overlay; overlay voice muted by default',
        'Reorganized sidebar into 7 collapsible groups with cleaner defaults',
        'Refreshed Great Fairy Fountain and Goddess Statue icons'
      ]
    },
    {
      ver: 'v1.8.5',
      date: '2026-12-08',
      zh: [
        '优化神庙卡片任务行显示官方挑战名并补全 42 座互跳',
        '补齐 16 座 DLC 神庙与卡亚·米瓦神庙的试炼名',
        '汉化 40 余处商店与旅馆中文名称并修正两处错标'
      ],
      en: [
        'Show official Shrine Quest names on Shrine cards with 42/42 links',
        'Added missing trial names for 16 DLC Shrines and Kaya Wan Shrine',
        'Localized 40+ shops and inns to Chinese and fixed two mislabels'
      ]
    },
    {
      ver: 'v1.8.4',
      date: '2026-12-07',
      zh: [
        '新增 DLC 神庙橙色图标与独立显示开关',
        '统一 DLC 橙色、大师模式红色与普通黄色渐进配色',
        '更新公告弹窗精简为仅展示最新 3 个版本'
      ],
      en: [
        'Added orange DLC Shrine icon and independent filter toggle',
        'Unified color progression: Yellow (Normal), Orange (DLC), Red (Master)',
        'Trimmed changelog popup to show only the latest 3 versions'
      ]
    },
    {
      ver: 'v1.8.3',
      date: '2026-12-07',
      zh: [
        '存档修改器支持自动发现导航端口，端口被占用时不再断连',
        '补齐更新公告、隐藏界面与小窗展开按钮的英文界面翻译',
        '存档上传指引补充大师模式 6/7 号槽位说明',
        '装备卡片定位营地刷点与当前世界档位保持同步'
      ],
      en: [
        'Save Editor now auto-discovers xnavi ports when port 8766 is busy',
        'Completed English localization for Changelog, Clean UI, and mini-map controls',
        'Added Master Mode slot 6/7 tip in the save upload guide',
        'Equipment card camp lookup now aligns with active world-tier camp data'
      ]
    },
    {
      ver: 'v1.8.2',
      date: '2026-12-03',
      zh: [
        '去掉顶栏改为全屏地图 + 底部浮动工具栏（标记 / 语音 / 设置），左侧栏全端统一把手展开',
        '修复 80ms 高频轮询下低速移动箭头不转向问题，并统一视野扇形逻辑',
        '新增游戏内小地图浮窗纯净模式与主浏览器全分类同步（含材料 / 宝箱 / 装备 / 营地）',
        '世界等级分数改为玩家通用「隐藏分（÷5）」并按官方前 10 次 / Boss 1 次封顶规则计算'
      ],
      en: [
        'Replaced top bar with full-screen map + bottom floating bar and unified sidebar handle',
        'Fixed heading arrow lock at low walking speeds and unified FOV cone rendering',
        'Added mini-map overlay clean mode and full category sync (including materials, chests, gear, camps)',
        'Updated World Level score to community Hidden Score (÷5) with official per-enemy caps'
      ]
    }
  ];
  let syncAnnouncementFn = null;
  function initAnnouncement() {
    const modal = $('changelogModal');
    const body = $('changelogBody');
    const titleEl = $('clTitle');
    const ackBtn = $('clAck');
    const closeBtn = $('clClose');
    const openBtn = $('btnChangelog');
    if (!modal || !body) return;

    const renderBody = () => {
      const isEn = window.I18N && window.I18N.getLang() === 'en';
      if (titleEl) titleEl.textContent = isEn ? '🎉 What\'s New' : '🎉 版本更新公告';
      if (ackBtn) ackBtn.textContent = isEn ? 'Got it' : '我知道了';
      if (openBtn) {
        openBtn.textContent = isEn ? '📢 Changelog' : '📢 更新公告';
        openBtn.title = isEn ? 'View version changelog' : '查看版本更新公告';
      }
      body.innerHTML = ANNOUNCEMENTS.slice(0, 3).map(a => {
        const items = (isEn ? a.en : a.zh).map(t => `<li>${esc(t)}</li>`).join('');
        return `<div class="cl-ver"><div class="cl-ver-head"><span class="cl-ver-tag">${esc(a.ver)}</span><span class="cl-ver-date">${esc(a.date)}</span></div><ul class="cl-list">${items}</ul></div>`;
      }).join('');
    };
    syncAnnouncementFn = renderBody;

    const open = () => { renderBody(); modal.classList.remove('hidden'); };
    const close = () => {
      modal.classList.add('hidden');
      try { localStorage.setItem(K_SEEN_VER, APP_VERSION); } catch (e) {}
    };

    if (openBtn) openBtn.addEventListener('click', open);
    if (closeBtn) closeBtn.addEventListener('click', close);
    if (ackBtn) ackBtn.addEventListener('click', close);
    modal.addEventListener('click', e => { if (e.target === modal) close(); });
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && !modal.classList.contains('hidden')) close();
    });

    renderBody();
    let seen = '';
    try { seen = localStorage.getItem(K_SEEN_VER) || ''; } catch (e) {}
    if (seen !== APP_VERSION) open();
  }
  function pct(a, b, short) {
    if (!b) return short ? '' : '0%';
    return Math.round(a / b * 100) + '%';
  }

  /* ---------- 搜索 ---------- */
  function buildSearchIndex() {
    const BOSS_CATS = ['lynel', 'hinox', 'talus', 'molduga'];
    searchIndex = map.data.markers
      .filter(mk => ACTIVE_CATS.has(mk.cat) && mk.name && mk.name.length < 60)
      .map(mk => {
        let searchName = mk.name;
        if (BOSS_CATS.indexOf(mk.cat) >= 0) {
          const sib = map.data.markers.filter(x => x.cat === mk.cat);
          const idx = sib.indexOf(mk);
          if (idx >= 0) searchName = '#' + (idx + 1) + ' ' + mk.name;
        }
        return {
          id: mk.id, mk: mk, cat: mk.cat, name: mk.name, searchName: searchName, en: mk.en,
          region: mk.region, tower: mk.tower, px: mk.px,
          catCn: (map.data.categories.find(c => c.key === mk.cat) || {}).cn || mk.cat,
          catEn: (map.data.categories.find(c => c.key === mk.cat) || {}).en || mk.cat,
        };
      });
    // 材料追踪（v1.1.0）：74 种材料并入搜索
    if (map.MATS) {
      map.MATS.materials.forEach(m => {
        searchIndex.push({
          mat: m, cat: m.cat, name: m.cn, searchName: m.cn, en: m.en,
          catCn: '材料·' + m.cat,
          catEn: 'Material · ' + (MAT_CAT_CFG[m.cat] && MAT_CAT_CFG[m.cat].en ? MAT_CAT_CFG[m.cat].en : m.cat),
          px: null
        });
      });
    }
    // 任务板块（V1.6.0）：147 个任务并入搜索（quest.js 提供 __questSearch）
    if (window.__questSearch) {
      window.__questSearch.forEach(t => {
        searchIndex.push({
          quest: t.q, cat: t.cat, name: t.name, searchName: t.searchName || t.name, en: t.en,
          catCn: t.catCn,
          catEn: 'Quest · ' + (window.QuestData && window.QuestData.catName ? window.QuestData.catName(t.q.cat) : t.catCn),
          px: (t.pts && t.pts[0]) || null, region: t.q.region || '',
        });
      });
    }
    // 装备板块（V1.6.0）：武器/防具并入搜索（equip.js 提供 __equipSearch）
    if (window.__equipSearch) {
      window.__equipSearch.forEach(t => {
        searchIndex.push({
          equip: t.e, cat: t.kind, name: t.name, searchName: t.searchName || t.name, en: t.en,
          catCn: t.catCn,
          catEn: 'Equip · ' + (t.e && t.e.kind ? (t.e.kind === 'weapon' ? 'Weapon' : t.e.kind === 'shield' ? 'Shield' : 'Armor') : t.catCn),
          px: t.pts || null, region: t.region || '',
        });
      });
    }
    // 宝箱板块（V1.8.0）：1,312 个宝箱（含 N-/D-/M- 编号）并入搜索
    if (window.__chestSearch) {
      window.__chestSearch.forEach(t => {
        searchIndex.push({
          chest: t.entry, chestCode: t.code, chestSub: t.sub,
          cat: 'chest_' + t.sub, name: t.name, searchName: t.searchName, en: t.en,
          catCn: t.catCn, catEn: t.catEn,
          px: t.px || null, region: ''
        });
      });
    }
    // 供 quest.js 在移除旧任务标点后重建索引（防御性保留）
    window._rebuildSearch = buildSearchIndex;
    const input = $('searchInput');
    if (input && !input._searchBound) {
      input._searchBound = true;
      let timer = null;
      input.addEventListener('input', () => {
        if (!map.MATS) ensureMaterialsLoaded().then(() => { if (input.value) doSearch(input.value); });
        clearTimeout(timer);
        timer = setTimeout(() => doSearch(input.value), 90);
      });
      input.addEventListener('focus', () => {
        if (!map.MATS) ensureMaterialsLoaded();
        if (input.value) doSearch(input.value);
      });
      document.addEventListener('click', e => {
        if (!e.target.closest('.search-wrap')) hideResults();
      });
    }
  }

  function doSearch(q) {
    q = q.trim();
    if (!q) { hideResults(); return; }
    const ql = q.toLowerCase();
    const cleanNum = ql.startsWith('#') ? ql.slice(1).trim() : null;
    // 支持纯数字宝箱编号（如 0987 / 987）精准直达
    const chestCodeMatch = /^(\d{1,4})$/.exec(q);
    let exactChestCode = null;
    if (chestCodeMatch) {
      exactChestCode = chestCodeMatch[1].padStart(4, '0');
    }
    const hits = [];
    if (exactChestCode) {
      const exactIt = searchIndex.find(it => it.chestCode === exactChestCode);
      if (exactIt) hits.push(exactIt);
    }
    for (const it of searchIndex) {
      if (hits.length >= 40) break;
      if (exactChestCode && it.chestCode === exactChestCode) continue;
      const nm = (it.name || '').toLowerCase();
      const snm = (it.searchName || '').toLowerCase();
      const en = (it.en || '').toLowerCase();
      let match = nm.includes(ql) || snm.includes(ql) || en.includes(ql) ||
          (it.region && it.region.includes(q)) || (it.tower && it.tower.includes(q));
      if (!match && cleanNum) {
        if (snm.includes('#' + cleanNum)) match = true;
      }
      if (match) hits.push(it);
    }
    const box = $('searchResults');
    const isEn = window.I18N && window.I18N.getLang() === 'en';
    if (!hits.length) {
      box.innerHTML = '<div class="sr-item"><span class="sr-meta">' + (isEn ? 'No results' : '无结果') + '</span></div>';
    } else {
      box.innerHTML = hits.map(h => {
        const displayName = h.chest
          ? (h.chestCode + ' ' + (isEn ? (h.en || h.name) : h.name))
          : (isEn ? (h.en || h.searchName || h.name) : (h.searchName || h.name));
        const catMeta = isEn ? (h.catEn || h.catCn) : h.catCn;
        const regionMeta = h.region ? (' · ' + esc(h.region)) : '';
        const isDoneItem = h.chest
          ? !!(window.ChestPanel && window.ChestPanel.isDone && window.ChestPanel.isDone(h.px))
          : (h.mat || h.quest || h.equip ? false : map._mkDone(h.mk));
        const dataAttr = h.mat ? ('data-mat="' + h.mat.id + '"')
          : h.quest ? ('data-quest="' + h.quest.key + '"')
          : h.equip ? ('data-equip="' + h.equip.id + '"')
          : h.chest ? ('data-chest="' + esc(h.chestCode) + '"')
          : ('data-id="' + h.id + '"');
        return `
        <div class="sr-item ${isDoneItem ? 'done' : ''}" ${dataAttr}>
          <span class="sr-name">${esc(displayName)}</span>
          <span class="sr-meta">${catMeta}${regionMeta}</span>
        </div>`;
      }).join('');
      // 宝箱命中（V1.8.0）：自动开启对应宝箱子图层 → 定位脉冲 → 打开宝箱卡
      box.querySelectorAll('.sr-item[data-chest]').forEach(el => {
        el.addEventListener('click', () => {
          const entry = window.ChestPanel && window.ChestPanel.findByCode && window.ChestPanel.findByCode(el.dataset.chest);
          if (entry && window.ChestPanel) {
            if (window.ChestPanel.ensureSubOn) window.ChestPanel.ensureSubOn(entry.sub);
            if (window.ChestPanel.locate) window.ChestPanel.locate(entry.pt);
            if (window.SpotMark) window.SpotMark.set(entry.pt);
            window.ChestPanel.openCard(entry);
          }
          hideResults();
          $('searchInput').blur();
        });
      });
      // 任务命中（V1.6.0）：打开任务卡 + 定位 + 确保对应分类勾选可见
      box.querySelectorAll('.sr-item[data-quest]').forEach(el => {
        el.addEventListener('click', () => {
          const t = window.__questSearch.find(x => x.q.key === el.dataset.quest);
          if (t && window.QuestPanel) {
            if (!window.QuestPanel.isOn(t.q.cat)) window.QuestPanel.toggle(t.q.cat);
            window.QuestPanel.locate(t.q);
            window.QuestPanel.openCard(t.q);
          }
          hideResults();
          $('searchInput').blur();
        });
      });
      // 装备命中（V1.6.0）：打开装备卡 + 定位 + 确保对应分类勾选可见
      box.querySelectorAll('.sr-item[data-equip]').forEach(el => {
        el.addEventListener('click', () => {
          const t = window.__equipSearch && window.__equipSearch.find(x => x.e.id === el.dataset.equip);
          if (t && window.EquipPanel) {
            if (!window.EquipPanel.isOn(t.kind)) window.EquipPanel.toggle(t.kind);
            window.EquipPanel.locate(t.e);
            window.EquipPanel.openCard(t.e);
          }
          hideResults();
          $('searchInput').blur();
        });
      });
      // 材料命中：自动启用对应类目 → 飞到分布中心 → 选中材料（高亮全部点）
      box.querySelectorAll('.sr-item[data-mat]').forEach(el => {
        el.addEventListener('click', () => {
          const m = map.MATS.materials[+el.dataset.mat];
          if (m) {
            if (window._applySideTab) window._applySideTab('material');  // v1.2.0：命中材料自动切到材料 tab
            if (!map.matIds.has(m.id)) { map.matIds.add(m.id); saveMatLayers(); updateLayerList(); }
            // 手风琴联动：展开对应大类 + 滚到该条目
            if (window._matSetOpenCat) window._matSetOpenCat(m.cat);
            const targetRow = document.querySelector('#layerList .mat-item[data-matid="' + m.id + '"]');
            if (targetRow) { targetRow.scrollIntoView({ block: 'center', behavior: 'smooth' }); targetRow.classList.add('on'); }
            const pts = map.matPointsBy[m.id];
            if (pts && pts.length) {
              let ax = 0, ay = 0;
              const n = Math.min(pts.length, 2000);
              for (let i = 0; i < n; i++) { ax += pts[i][0]; ay += pts[i][1]; }
              ax /= n; ay /= n;
              map.view.scale = Math.min(Math.max(map.view.scale, 0.35), map.maxScale);
              map.view.x = map.w / 2 - ax * map.view.scale;
              const vy = (window.CardLayout && window.CardLayout.focusY) ? window.CardLayout.focusY(map) : (map.h / 2);
              map.view.y = vy - ay * map.view.scale;
            }
            map.draw();
            map._selectMaterial(m.id);
            if (window.closeMobileSidebar) window.closeMobileSidebar();
          }
          hideResults();
          $('searchInput').blur();
        });
      });
      box.querySelectorAll('.sr-item[data-id]').forEach(el => {
        el.addEventListener('click', () => {
          const mk = map.data.markers.find(x => x.id === el.dataset.id);
          if (mk) {
            // 先确定缩放，再计算视口偏移
            map.view.scale = Math.min(Math.max(map.view.scale, 1.2), map.maxScale);
            map.view.x = map.w / 2 - mk.px[0] * map.view.scale;
            const vy = (window.CardLayout && window.CardLayout.focusY) ? window.CardLayout.focusY(map, { withCard: true }) : (map.h / 2);
            map.view.y = vy - mk.px[1] * map.view.scale;
            map.draw();
            map._selectMarker(mk);
            if (window.closeMobileSidebar) window.closeMobileSidebar();
          }
          hideResults();
          $('searchInput').blur();
        });
      });
    }
    box.classList.remove('hidden');
  }
  function hideResults() { $('searchResults').classList.add('hidden'); }
  function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }

  /* ---------- 信息卡片 ---------- */
  let currentMarker = null;
  let navMk = null;   // v1.4.0：当前卡片对应的导航目标（标记或材料点），用于导航/停止切换

  function onSelect(hit) {
    // 非声之记忆点击（含其他标点与空白处）统一关闭声之记忆卡并恢复主信息卡
    if (!(hit && hit.ext && hit.ext.type === 'vm') && window.BOTW_VM && typeof window.BOTW_VM.closeCard === 'function') {
      window.BOTW_VM.closeCard();
    }
    if (!hit) { currentMarker = null; navMk = null; hideInfo(); return; }
    // V1.6.0 外部图层命中：任务点 → 任务卡片；装备点 → 装备卡片（两卡互斥）
    if (hit.ext) {
      currentMarker = null;
      navMk = null;
      hideInfo();
      if (hit.ext.type === 'quest' && window.QuestPanel) {
        var eqCard = document.getElementById('equipCard');
        if (eqCard) eqCard.classList.add('hidden');
        window.QuestPanel.openCard(hit.ext.quest);
      }
      if (hit.ext.type === 'equip' && window.EquipPanel) {
        if (window.QuestPanel && window.QuestPanel.closeCard) window.QuestPanel.closeCard();
        window.EquipPanel.openCard(hit.ext.equip, hit.ext._p);
      }
      /* 声之记忆标点 → 独立剧情卡（不开主信息卡） */
      if (hit.ext.type === 'vm' && window.BOTW_VM) {
        window.BOTW_VM.openCard(hit.ext.item, false);
      }
      return;
    }
    if (hit.custom) {
      currentMarker = null;
      navMk = null;
      showCustomInfo(hit.custom);
      return;
    }
    if (hit.material) {
      currentMarker = null;
      // 侧栏联动：展开对应大类 + 滚到该条目
      if (window._matSetOpenCat) window._matSetOpenCat(hit.material.cat);
      const targetRow = document.querySelector('#layerList .mat-item[data-matid="' + hit.material.id + '"]');
      if (targetRow) targetRow.scrollIntoView({ block: 'center', behavior: 'smooth' });
      showMaterialCard(hit.material, hit.matPx);
      return;
    }
    currentMarker = hit.marker;
    renderCard();
  }

  /* 基础行（区域/塔域/坐标）与材料专属块（图鉴图/meta/用途）互斥显隐（v1.4.0） */
  function showBaseRows() {
    $('cardRegion').classList.remove('hidden');
    $('cardTower').classList.remove('hidden');
    $('cardCoord').classList.remove('hidden');
  }
  function hideBaseRows() {
    $('cardRegion').classList.add('hidden');
    $('cardTower').classList.add('hidden');
    $('cardCoord').classList.add('hidden');
    if ($('cardWikiLink')) $('cardWikiLink').classList.add('hidden');
  }
  function hideMaterialOnly() {
    $('cardImg').classList.add('hidden');
    $('cardMeta').classList.add('hidden');
    $('cardUsage').classList.add('hidden');
  }

  /* 最近区域：取 BOTW_REGIONS（r1-r3 地名层级）中距该点最近者 */
  function nearestRegion(px) {
    if (!px || !map.regions || !map.regions.length) return '—';
    const isEn = window.I18N && window.I18N.getLang() === 'en';
    let best = null, bd = Infinity;
    for (const r of map.regions) {
      if (!r || !r.px || (r.lv && +r.lv > 3)) continue;
      const dx = r.px[0] - px[0], dy = r.px[1] - px[1];
      const d = dx * dx + dy * dy;
      if (d < bd) { bd = d; best = r; }
    }
    if (!best) return '—';
    return isEn ? (best.en || best.name_en || best.n || '—') : (best.n || '—');
  }
  window.__nearestRegion = nearestRegion;
  /* 材料分布中心（无点击点时作导航/区域兜底） */
  function matCenter(pts) {
    let ax = 0, ay = 0;
    const n = Math.min(pts.length, 2000);
    for (let i = 0; i < n; i++) { ax += pts[i][0]; ay += pts[i][1]; }
    return [Math.round(ax / n), Math.round(ay / n)];
  }
  /* 点击点在全部点位中的序号（第 N / total 个位置） */
  function posLabel(m, pts, matPx) {
    if (!pts.length) return '无固定刷点';
    let best = 0, bd = Infinity;
    for (let i = 0; i < pts.length; i++) {
      const d = (pts[i][0] - matPx[0]) * (pts[i][0] - matPx[0]) + (pts[i][1] - matPx[1]) * (pts[i][1] - matPx[1]);
      if (d < bd) { bd = d; best = i; }
    }
    return '第 ' + (best + 1) + ' / ' + pts.length + ' 个位置';
  }
  /* 材料用途（v1.4.0 仿 TOTK）：类目标签 + 特例 */
  const MAT_UPGRADE_FISH = ['潜行鳟鱼', '铠甲鳟鱼', '大剑鳟鱼', '精力鲈鱼', '远昔骨舌鱼'];
  const MAT_SPECIAL_USAGE = {
    '精灵': '特殊道具（回复生命 / 护身）',
    '静谧公主': '特殊材料（任务 / 防具升级）',
    '毅力胡萝卜': '料理材料（补充精力圈）'
  };
  function matUsage(m) {
    const sp = MAT_SPECIAL_USAGE[m.cn];
    if (sp) return sp;
    if (m.cat === '昆虫') return '防具升级素材';
    if (m.cat === '矿物') return '强化材料（防具 / 珠宝）';
    if (m.cat === '鱼' && MAT_UPGRADE_FISH.indexOf(m.cn) >= 0) return '防具升级素材';
    return '料理材料';
  }

  /* 材料详情卡（v1.4.0 TOTK 风格）：图鉴图 + 区域/坐标/位置 meta + 用途 + 导航（可停止） */
  function showMaterialCard(m, matPx) {
    const isEn = window.I18N && window.I18N.getLang() === 'en';
    const cfg = MAT_CAT_CFG[m.cat] || {};
    $('cardCat').textContent = isEn ? (cfg.en || m.cat) : m.cat;
    $('cardCat').style.borderColor = cfg.color;
    $('cardCat').style.color = cfg.color;
    $('cardName').textContent = window.I18N ? window.I18N.nameOf(m) : m.cn;
    $('cardEn').textContent = isEn ? (m.cn || '') : (m.en || '');
    const headActs = $('cardHeadActs') || document.querySelector('#infoCard .card-head');
    if (headActs) headActs.querySelectorAll('.card-nav').forEach(el => el.remove());
    const tickEl = $('cardDoneTick');
    if (tickEl) tickEl.classList.add('hidden');
    const copyBtn = $('cardCopyBtn');
    if (copyBtn) copyBtn.onclick = (e) => { e.stopPropagation(); const txt = window.I18N ? window.I18N.nameOf(m) : m.cn; if (navigator.clipboard && navigator.clipboard.writeText) { navigator.clipboard.writeText(txt); toast((window.I18N ? window.I18N.t('toast.copied', '已复制：') : '已复制：') + txt); } };
    // 图鉴图（webp；加载失败则隐藏，点击放大灯箱）
    const img = $('cardImg');
    img.src = 'assets/materials/' + m.entry + '.webp';
    img.alt = isEn ? (m.en || m.cn) : m.cn;
    img.onerror = () => img.classList.add('hidden');
    img.onclick = () => openLightbox(img.src, img.alt);
    img.classList.remove('hidden');
    // meta：区域 / 坐标 / 位置
    const pts = map.matPointsBy[m.id] || [];
    const navPoint = matPx || (pts.length ? matCenter(pts) : null);
    $('cardMetaRegion').textContent = matPx ? nearestRegion(matPx) : (isEn ? 'Worldwide' : '全图分布');
    $('cardMetaCoord').textContent = matPx
      ? window.fmtCoord(map.gameCoord(matPx)[0], map.gameCoord(matPx)[1])
      : '—';
    $('cardMetaPos').textContent = matPx ? posLabel(m, pts, matPx) : (m.count ? (isEn ? m.count + ' locations worldwide' : '全图 ' + m.count + ' 个点位') : (isEn ? 'No fixed spawn' : '无固定刷点'));
    $('cardMeta').classList.remove('hidden');
    // 用途
    $('cardUsageVal').textContent = matUsage(m);
    $('cardUsage').classList.remove('hidden');
    hideBaseRows();
    let extra = '';
    if (m.count === 0) extra += '<div class="row fd-row"><span class="fd-l">' + (window.I18N ? window.I18N.t('card.desc', '说明') : '说明') + '</span><span class="fd-v" style="color:#e8b04a">' + (isEn ? 'No fixed spawn (dynamic / habitat only)' : '无固定刷点（动态生成 / 仅栖息地）') + '</span></div>';
    $('cardExtra').innerHTML = extra;
    const wikiLink = $('cardWikiLink');
    if (wikiLink && window.BOTW_COMPENDIUM_URL && m.entry) {
      wikiLink.href = window.BOTW_COMPENDIUM_URL + '/items/' + m.entry;
      wikiLink.classList.remove('hidden');
    } else if (wikiLink) {
      wikiLink.classList.add('hidden');
    }
    $('cardKorok').classList.add('hidden');
    $('cardKorok').innerHTML = '';
    $('cardDone').classList.add('hidden');
    $('cardUndone').classList.add('hidden');
    $('cardDelPin').classList.add('hidden');
    $('cardCollect').classList.add('hidden');
    // 导航（v1.4.0：材料点可导航；再次点击同一目标 = 停止导航）
    const navBtn = $('cardNav');
    if (navPoint) {
      navBtn.classList.remove('hidden');
      navMk = { px: navPoint, name: m.cn, en: m.en || '', cat: 'material' };
      navBtn.onclick = () => LIVE.toggleNav(navMk);
      refreshNavButton();
    } else {
      navBtn.classList.add('hidden');
      navMk = null;
    }
    positionCard();
    $('infoCard').classList.remove('hidden');
  }

  /* 克洛格详情块（简化版）：位置截图（点击放大灯箱）+ 英文解法原文 */
  function renderKorokBlock(mk) {
    const el = $('cardKorok');
    if (mk.cat !== 'seed') { el.classList.add('hidden'); el.innerHTML = ''; return; }
    const korokItems = (typeof BOTW_KOROKS !== 'undefined' && BOTW_KOROKS.items) ? BOTW_KOROKS.items : KOROK_ITEMS;
    if (!korokItems.length) {
      ensureKoroksLoaded().then(() => { if (currentMarker === mk) renderKorokBlock(mk); });
      return;
    }
    const k = korokItems.find(x => x.id === mk.id);
    if (!k) { el.classList.add('hidden'); el.innerHTML = ''; return; }
    const isEn = window.I18N && window.I18N.getLang() === 'en';
    $('cardCat').textContent = isEn ? ('Korok Seed · No.' + k.no) : ('克洛格的果实 · No.' + k.no);
    $('cardCat').style.borderColor = '#ffd700';
    $('cardCat').style.color = '#ffd700';
    let html = '<div class="korok-shot-wrap"><img class="korok-shot" data-src="assets/korok/' + esc(k.img) + '" alt="' + (isEn ? ('Korok No.' + k.no) : ('克洛格 No.' + k.no)) + '"><span class="korok-zoom">' + (window.I18N ? window.I18N.t('card.zoom', '查看原图') : '查看原图') + '</span></div>';
    const hint = isEn ? (k.hint_en || k.hint_cn || '') : (k.hint_cn || k.hint_en || '');
    html += '<div class="row fd-row"><span class="fd-l">' + (window.I18N ? window.I18N.t('card.solution', '解法') : '解法') + '</span><span class="fd-v fd-v-accent">' + esc(hint) + '</span></div>';
    el.innerHTML = html;
    const img = el.querySelector('.korok-shot');
    if (img) {
      img.src = img.dataset.src;   // 打开卡片时才真正加载（懒加载，900 张不会一次全载）
      img.onclick = () => openLightbox(img.src, img.alt);
    }
    el.classList.remove('hidden');
  }

  function renderCard() {
    const mk = currentMarker;
    if (!mk) return;
    const isEn = window.I18N && window.I18N.getLang() === 'en';
    const cat = map.data.categories.find(c => c.key === mk.cat) || {};
    const cfg = CAT_CFG[mk.cat] || {};
    const [gx, gz] = map.gameCoord(mk.px);
    const done = map._mkDone(mk);
    const liveDone = map.liveDone && map.liveDone.has(mk.id);
    const catName = isEn ? (cat.en || cat.cn || mk.cat) : (cat.cn || mk.cat);
    $('cardCat').textContent = catName;
    $('cardCat').style.borderColor = cfg.color;
    $('cardCat').style.color = cfg.color;
    /* V1.6.4：Boss 四族统一标题 #N + 名字（类内序号，方便陈述问题）+ head 加 ‹›/[复制] */
    const BOSS_CATS = ['lynel', 'hinox', 'talus', 'molduga'];
    const isBoss = BOSS_CATS.indexOf(mk.cat) >= 0;
    let bossIdx = -1, bossSib = null;
    const mkName = window.I18N ? window.I18N.nameOf(mk) : mk.name;
    if (isBoss) {
      bossSib = map.data.markers.filter(x => x.cat === mk.cat);
      bossIdx = bossSib.indexOf(mk);
      $('cardName').textContent = '#' + (bossIdx + 1) + ' ' + mkName;
    } else {
      $('cardName').textContent = mkName;
    }
    const subName = isEn ? (mk.cn || '') : (mk.en || '');
    $('cardEn').textContent = (subName && subName !== mkName) ? subName : '';
    /* Boss / 克洛格 head 控件：‹ › 按顺序翻页（跳转视角 + 脉冲 + 选卡） */
    const headActs = $('cardHeadActs') || document.querySelector('#infoCard .card-head');
    if (headActs) {
      headActs.querySelectorAll('.card-nav').forEach(el => el.remove());
      let mkSib = null, mkIdx = -1, loopNav = true;
      if (isBoss) {
        mkSib = bossSib; mkIdx = bossIdx; loopNav = true;
      } else if (mk.cat === 'seed') {
        if (!map._korokSeq) {
          map._korokSeq = map.data.markers
            .filter(x => x.cat === 'seed')
            .sort((a, b) => {
              const na = Number(a.extra && a.extra.korok_no) || Number(String(a.id).replace(/\D/g, '')) || 0;
              const nb = Number(b.extra && b.extra.korok_no) || Number(String(b.id).replace(/\D/g, '')) || 0;
              return na - nb;
            });
        }
        mkSib = map._korokSeq;
        mkIdx = mkSib.indexOf(mk);
        loopNav = false;
      }
      if (mkSib && mkSib.length > 1 && mkIdx >= 0) {
        const jumpTo = (target) => {
          if (!target) return;
          const vy = (window.CardLayout && window.CardLayout.focusY) ? window.CardLayout.focusY(map, { withCard: true }) : (map.h / 2);
          map.view.x = map.w / 2 - target.px[0] * map.view.scale;
          map.view.y = vy - target.px[1] * map.view.scale;
          map.draw();
          if (map.pulseAt) map.pulseAt(target.px[0], target.px[1]);
          map._onSelect({ marker: target });
        };
        const mkPrev = document.createElement('button');
        mkPrev.type = 'button';
        mkPrev.className = 'card-nav tk-icon-btn tk-nav'; mkPrev.textContent = '‹'; mkPrev.title = (window.I18N ? window.I18N.t('card.prev', '上一个') : '上一个') + ' ' + catName;
        if (!loopNav && mkIdx <= 0) mkPrev.disabled = true;
        mkPrev.onclick = (e) => {
          e.stopPropagation();
          if (!loopNav && mkIdx <= 0) return;
          jumpTo(mkSib[(mkIdx - 1 + mkSib.length) % mkSib.length]);
        };
        const mkNext = document.createElement('button');
        mkNext.type = 'button';
        mkNext.className = 'card-nav tk-icon-btn tk-nav'; mkNext.textContent = '›'; mkNext.title = (window.I18N ? window.I18N.t('card.next', '下一个') : '下一个') + ' ' + catName;
        if (!loopNav && mkIdx >= mkSib.length - 1) mkNext.disabled = true;
        mkNext.onclick = (e) => {
          e.stopPropagation();
          if (!loopNav && mkIdx >= mkSib.length - 1) return;
          jumpTo(mkSib[(mkIdx + 1) % mkSib.length]);
        };
        const navAnchor = $('cardMobExpand') || $('cardClose');
        headActs.insertBefore(mkPrev, navAnchor);
        headActs.insertBefore(mkNext, navAnchor);
      }
    }
    const copyBtn = $('cardCopyBtn');
    if (copyBtn) {
      copyBtn.onclick = (e) => {
        e.stopPropagation();
        let txt;
        if (mk.cat === 'seed') {
          const kNo = mk.extra && mk.extra.korok_no ? String(mk.extra.korok_no) : String(mk.id).replace(/\D/g, '');
          txt = (isEn ? 'Korok' : '克洛格') + (kNo ? (' No.' + kNo.padStart(3, '0')) : '');
        } else {
          txt = (isBoss ? '#' + (bossIdx + 1) + ' ' : '') + mkName;
        }
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(txt);
          toast((window.I18N ? window.I18N.t('toast.copied', '已复制：') : '已复制：') + txt);
        }
      };
    }
    const tickEl = $('cardDoneTick');
    if (tickEl) {
      tickEl.classList.toggle('hidden', !done);
      tickEl.title = liveDone
        ? (isEn ? 'Completed (from save file)' : '已完成（来自存档）')
        : (isEn ? 'Completed (manually marked)' : '已完成（手动标记）');
    }
    showBaseRows();
    hideMaterialOnly();
    const dispRegion = isEn && window.I18N ? window.I18N.regionOf(mk.region) : (mk.region || '—');
    const dispTower = isEn && window.I18N ? window.I18N.towerOf(mk.tower) : (mk.tower || '—');
    $('cardRegion').innerHTML = '<span class="fd-l">' + (window.I18N ? window.I18N.t('card.region', '区域') : '区域') + '</span><span class="fd-v">' + esc(dispRegion) + '</span>';
    $('cardTower').innerHTML = '<span class="fd-l">' + (window.I18N ? window.I18N.t('card.tower', '塔域') : '塔域') + '</span><span class="fd-v">' + esc(dispTower) + '</span>';
    const gyH = (window.BOTW_HEIGHTS && window.BOTW_HEIGHTS.lookup) ? window.BOTW_HEIGHTS.lookup(mk.id, mk.px) : null;
    const coordTxt = window.fmtCoord ? window.fmtCoord(gx, gz, gyH) : ('X ' + gx + ' · Z ' + gz + (gyH != null ? ' · Y ' + gyH : ''));
    $('cardCoord').innerHTML = '<span class="fd-l">' + (window.I18N ? window.I18N.t('card.coord', '坐标') : '坐标') + '</span><span class="fd-v fd-num">' + coordTxt + '</span>';
    if (window.CardLayout) {
      window.CardLayout.closeOthersMobile('infoCard');
      window.CardLayout.resetMobileExpand($('infoCard'));
      window.CardLayout.bindMobileExpand($('infoCard'), $('cardMobExpand'));
    }
    renderKorokBlock(mk);
    let extra = '';
    const ex = mk.extra || {};
    if (mk.cat === 'seed' && ex.korok_loc) {
      const dispLoc = isEn && window.I18N ? window.I18N.regionOf(ex.korok_loc) : ex.korok_loc;
      extra += '<div class="row fd-row"><span class="fd-l">' + (window.I18N ? window.I18N.t('card.pos', '位置') : '位置') + '</span><span class="fd-v">' + esc(dispLoc) + '</span></div>';
    }
    if (mk.cat === 'shrine') {
      if (ex.is_dlc) extra += '<div class="row fd-row"><span class="fd-l">' + (window.I18N ? window.I18N.t('card.type', '类型') : '类型') + '</span><span class="fd-v"><span class="q-badge-hard" style="background:rgba(249,115,22,.16);border-color:#f97316;color:#fb923c">' + (window.I18N ? window.I18N.t('card.dlcShrine', '英杰之诗 DLC 神庙') : '英杰之诗 DLC 神庙') + '</span></span></div>';
      if (ex.icon === 'shrine_resurrection.png') extra += '<div class="row fd-row"><span class="fd-l">' + (window.I18N ? window.I18N.t('card.type', '类型') : '类型') + '</span><span class="fd-v fd-v-blue">' + (window.I18N ? window.I18N.t('card.resurrectionShrine', '复苏神庙') : '复苏神庙') + '</span></div>';
      if (ex.type) {
        const dispTrial = isEn && window.I18N ? window.I18N.trialOf(ex.type, mk.en) : ex.type;
        extra += '<div class="row fd-row"><span class="fd-l">' + (isEn ? 'Trial' : '试炼') + '</span><span class="fd-v fd-v-accent">' + esc(dispTrial) + '</span></div>';
      }
      if (ex.treasure) extra += '<div class="row fd-row"><span class="fd-l">' + (window.I18N ? window.I18N.t('card.treasure', '防具') : '防具') + '</span><span class="fd-v">' + esc(ex.treasure) + '</span></div>';
      /* V1.6.5 Q6：神庙卡「前置挑战」行 → 按神庙名反查神庙挑战（quest.name === 神庙名，42/42 全命中），
         中文优先显示官方挑战名 sq.msbtName，英文显示 sq.en，点击打开挑战卡互跳 */
      if (mk.cat === 'shrine') {
        let sq = null;
        (window.__questSearch || []).forEach(function (t) {
          if (!sq && t.q && t.q.cat === 'shrine' && t.q.name === mk.name) sq = t.q;
        });
        if (sq) {
          const sqDisp = isEn ? (sq.en || sq.name) : (sq.msbtName || sq.name);
          extra += '<div class="row fd-row"><span class="fd-l">' + (window.I18N ? window.I18N.t('card.challenge', '任务') : '任务') + '</span><span class="fd-v"><span class="co-link" data-q-open="' + esc(sq.key) + '" title="' + (isEn ? 'Click to open shrine quest card' : '点击打开对应神庙挑战卡') + '">' + esc(sqDisp) + '</span></span></div>';
        }
      }
    }
    if (mk.cat === 'memory' && ex.tier === 'final') extra += '<div class="row fd-row"><span class="fd-l">' + (window.I18N ? window.I18N.t('card.type', '类型') : '类型') + '</span><span class="fd-v fd-v-accent">' + (window.I18N ? window.I18N.t('card.finalMemory', '最终回忆：需找齐 12 张照片后回英帕处激活') : '最终回忆：需找齐 12 张照片后回英帕处激活') + '</span></div>';
    if (mk.cat === 'shrinequest' && ex.quest_en) extra += '<div class="row fd-row"><span class="fd-l">' + (window.I18N ? window.I18N.t('card.quest', '任务') : '任务') + '</span><span class="fd-v">' + esc(isEn ? (ex.quest_en || ex.quest) : (ex.quest || ex.quest_en)) + '</span></div>';
    if (mk.cat === 'objective' && ex.sub) extra += '<div class="row fd-row"><span class="fd-l">' + (window.I18N ? window.I18N.t('card.target', '目标') : '目标') + '</span><span class="fd-v">' + esc(ex.sub) + '</span></div>';
    if (mk.cat === 'beast') extra += '<div class="row fd-row"><span class="fd-l">' + (window.I18N ? window.I18N.t('card.type', '类型') : '类型') + '</span><span class="fd-v fd-v-accent">' + (window.I18N ? window.I18N.t('card.beastBoss', '神兽·讨伐') : '神兽·讨伐') + '</span></div>';
    // 存档同步状态（神庙 / 塔 / 克洛格 / 主线回忆 / 神兽 有存档 flag）
    if (mk.cat === 'shrine' || mk.cat === 'tower' || mk.cat === 'seed' || mk.cat === 'memory' || mk.cat === 'beast' ||
        mk.cat === 'hinox' || mk.cat === 'talus' || mk.cat === 'molduga') {   /* V1.6.4：讨伐三族显示存档态 */
      if (liveDone) extra += '<div class="row fd-row"><span class="fd-l">' + (window.I18N ? window.I18N.t('card.save', '存档') : '存档') + '</span><span class="fd-v" style="color:#7dffa0">' + (window.I18N ? window.I18N.t('card.saveDone', '游戏内已收集 ✓') : '游戏内已收集 ✓') + '</span></div>';
      else if (map.live && map.live.counts) extra += '<div class="row fd-row"><span class="fd-l">' + (window.I18N ? window.I18N.t('card.save', '存档') : '存档') + '</span><span class="fd-v" style="color:#e8b04a">' + (window.I18N ? window.I18N.t('card.saveUndone', '游戏内未收集') : '游戏内未收集') + '</span></div>';
    }
    /* V1.6.5：人马讨伐 + 当前阶段（Q2 老大拍板拆两行；阶段金色加粗醒目；布点档在卡片标题；
       血月次数存档无记录（权威 flag 全集只有任务线/计时器），不显示升档来源） */
    if (mk.cat === 'lynel') {
      const lt = window.__lynelTierOf ? window.__lynelTierOf(mk.name) : null;
      if (lt) {
        extra += '<div class="row fd-row"><span class="fd-l">' + (window.I18N ? window.I18N.t('card.subjugate', '讨伐') : '讨伐') + '</span><span class="fd-v fd-num">' + (isEn ? 'Defeated: ' + lt.total : '已讨伐 ' + lt.total + ' 只') + '</span></div>';
        const dispPhase = isEn && window.I18N ? window.I18N.monsterOf(lt.name[lt.cur]) : lt.name[lt.cur];
        extra += '<div class="row fd-row"><span class="fd-l">' + (window.I18N ? window.I18N.t('card.phase', '阶段') : '阶段') + '</span><span class="fd-v fd-v-accent" style="color:var(--fd-gold);font-weight:700">' + esc(dispPhase) + '</span></div>';
      }
    }
    $('cardExtra').innerHTML = extra;
    $('cardDone').classList.toggle('hidden', done);
    $('cardDone').textContent = window.I18N ? window.I18N.t('card.done', '标记完成') : '标记完成';
    $('cardUndone').classList.toggle('hidden', !done);
    $('cardUndone').textContent = window.I18N ? window.I18N.t('card.undone', '取消标记') : '取消标记';
    $('cardDelPin').classList.add('hidden');
    // 导航按钮（v1.4.0：同一目标再次点击 = 停止导航）
    $('cardNav').classList.remove('hidden');
    navMk = mk;
    $('cardNav').onclick = () => LIVE.toggleNav(mk);
    refreshNavButton();
    // 收集按钮（仅回忆 / 克洛格 显示；live 层注入）
    syncCollectBtn();
    $('cardDone').onclick = () => {
      if (mk.cat === 'memory' && map.saveLoaded()) { toast(window.I18N ? window.I18N.t('toast.memorySync', '回忆以存档为准：游戏中收集后自动同步，无需手动标记') : '回忆以存档为准：游戏中收集后自动同步，无需手动标记'); return; }
      if (!map.manualDone) map.manualDone = new Set();
      map.manualDone.add(mk.id);
      map.doneSet.add(mk.id);
      if (typeof LIVE !== 'undefined' && LIVE.isSameTarget && LIVE.clearNav && LIVE.isSameTarget(mk.px) && !(LIVE.isModeActive && LIVE.isModeActive(mk.cat))) {
        LIVE.clearNav();
      }
      saveManualDone(); saveDone(); renderCard(); map.draw(); updateLayerList(); renderStats(); toast((window.I18N ? window.I18N.t('toast.marked', '已标记完成：') : '已标记完成：') + mkName);
    };
    $('cardUndone').onclick = () => {
      if (mk.cat === 'memory' && map.saveLoaded()) { toast(window.I18N ? window.I18N.t('toast.memorySyncCancel', '回忆以存档为准：请以游戏内收集状态为准') : '回忆以存档为准：请以游戏内收集状态为准'); return; }
      if (map.saveLoaded() && map.liveDone && map.liveDone.has(mk.id)) {
        toast(window.I18N ? window.I18N.t('toast.saveAuthoritative', '该点已在游戏存档中完成，无法手动取消') : '该点已在游戏存档中完成，无法手动取消');
        return;
      }
      if (map.manualDone) map.manualDone.delete(mk.id);
      map.doneSet.delete(mk.id);
      saveManualDone(); saveDone(); renderCard(); map.draw(); updateLayerList(); renderStats(); toast((window.I18N ? window.I18N.t('toast.unmarked', '已取消完成：') : '已取消完成：') + mkName);
    };
    positionCard();
    $('infoCard').classList.remove('hidden');
    positionCard();
  }

  function showCustomInfo(c) {
    const [gx, gz] = map.gameCoord(c.px);
    $('cardCat').textContent = window.I18N ? window.I18N.t('card.customPin', '自定义标记') : '自定义标记';
    $('cardCat').style.borderColor = c.color;
    $('cardCat').style.color = c.color;
    $('cardName').textContent = c.name;
    $('cardEn').textContent = '';
    const headActs = $('cardHeadActs') || document.querySelector('#infoCard .card-head');
    if (headActs) headActs.querySelectorAll('.card-nav').forEach(el => el.remove());
    const tickEl = $('cardDoneTick');
    if (tickEl) tickEl.classList.add('hidden');
    const copyBtn = $('cardCopyBtn');
    if (copyBtn) copyBtn.onclick = (e) => { e.stopPropagation(); if (navigator.clipboard && navigator.clipboard.writeText) { navigator.clipboard.writeText(c.name); toast((window.I18N ? window.I18N.t('toast.copied', '已复制：') : '已复制：') + c.name); } };
    showBaseRows();
    hideMaterialOnly();
    $('cardRegion').innerHTML = '<span class="fd-l">' + (window.I18N ? window.I18N.t('card.region', '区域') : '区域') + '</span><span class="fd-v">' + (window.I18N ? window.I18N.t('card.custom', '自定义') : '自定义') + '</span>';
    $('cardTower').classList.add('hidden');
    $('cardTower').innerHTML = '';
    $('cardCoord').innerHTML = '<span class="fd-l">' + (window.I18N ? window.I18N.t('card.coord', '坐标') : '坐标') + '</span><span class="fd-v fd-num">' + (window.fmtCoord ? window.fmtCoord(gx, gz) : ('X ' + gx + ' · Z ' + gz)) + '</span>';
    $('cardExtra').innerHTML = c.note ? '<div class="row fd-row"><span class="fd-l">' + (window.I18N ? window.I18N.t('card.note', '备注') : '备注') + '</span><span class="fd-v">' + esc(c.note) + '</span></div>' : '';
    $('cardKorok').classList.add('hidden');
    $('cardKorok').innerHTML = '';
    $('cardDone').classList.add('hidden');
    $('cardUndone').classList.add('hidden');
    $('cardDelPin').classList.remove('hidden');
    $('cardNav').classList.add('hidden');
    $('cardCollect').classList.add('hidden');
    $('cardDelPin').onclick = () => {
      map.customMarkers = map.customMarkers.filter(x => x.id !== c.id);
      saveCustom(); hideInfo(); map.draw();
      toast('已删除自定义标记');
    };
    positionCard();
    $('infoCard').classList.remove('hidden');
  }

  /* ---------- 收集按钮（回忆 / 克洛格 连续导航） ---------- */
  function syncCollectBtn() {
    const mk = currentMarker;
    const isCollect = !!(mk && (mk.cat === 'memory' || mk.cat === 'seed'));
    $('cardCollect').classList.toggle('hidden', !isCollect);
    if (!isCollect) return;
    const btn = $('cardCollect');
    const active = LIVE.isModeActive(mk.cat);
    btn.classList.toggle('on', active);
    btn.textContent = active
      ? (window.I18N ? window.I18N.t('card.collecting', '收集中') : '收集中')
      : (window.I18N ? window.I18N.t('card.collect', '收集') : '收集');
    btn.disabled = !(map.live && map.live.online);
    btn.onclick = () => {
      if (active) { LIVE.stopCollectMode(); toast(window.I18N && window.I18N.getLang() === 'en' ? 'Collection mode ended' : '已结束收集模式'); }
      else LIVE.startCollectMode(mk.cat, mk);
      syncCollectBtn();
    };
  }

  /* 导航按钮文案刷新（v1.4.0）：当前卡片目标 == 进行中的导航目标 → 「停止导航」 */
  function refreshNavButton() {
    const btn = $('cardNav');
    if (!btn || btn.classList.contains('hidden')) return;
    const t = (typeof LIVE !== 'undefined' && LIVE.currentTarget) ? LIVE.currentTarget() : null;
    const cur = navMk && navMk.px && t && t.x === navMk.px[0] && t.y === navMk.px[1];
    btn.textContent = cur
      ? (window.I18N ? window.I18N.t('card.navStop', '停止导航') : '停止导航')
      : (window.I18N ? window.I18N.t('card.nav', '导航') : '导航');
  }

  /* ---------- 收集模式自动弹卡（V1.7.6，供 live.js 调用） ----------
   * showMarkerCard：把探索卡切到该标点并显示，返回 true = 已显示；
   *   让位规则：任务 / 宝箱 / 装备卡在显示，或探索卡正显示「材料 / 自定义标记 /
   *   非同类别标点」时拒绝（返回 false），由调用方下一帧再试；
   *   同类别（呀哈哈）卡片可以顶掉——收集链本身就在驱动卡片。
   * hideMarkerCard：只收自己弹的那一张（标点不匹配则不动），避免误收用户的卡。
   * relayoutInfoCard：卡片被林克箭头压住时重排（内核会把林克当第二个避让点 → 落到镜像侧）。
   * autoCardId：非空 = 当前卡是系统自动弹的，positionCard 据此把林克位置当避让点。 */
  let autoCardId = null;

  function playerViewportPoint() {
    const L = map && map.live;
    if (!L || L.mx == null || !map.m2s) return null;
    const c = map.canvas.getBoundingClientRect();
    const p = map.m2s([L.mx, L.my]);
    return { x: c.left + p[0], y: c.top + p[1] };
  }

  function showMarkerCard(mk) {
    if (!mk || !map) return false;
    const busy = ['questCard', 'chestCard', 'equipCard'].some(function (id) {
      const el = document.getElementById(id);
      return el && !el.classList.contains('hidden');
    });
    if (busy) return false;
    const info = $('infoCard');
    const shown = info && !info.classList.contains('hidden');
    if (shown) {
      const sid = currentMarker ? currentMarker.id : null;
      /* 让位：用户正在看任何「不是这张」的卡（材料卡 / 自定义标记 / 别的标点都算；
         只有系统自己弹的旧卡 autoCardId 允许被新目标顶掉） */
      if (sid !== mk.id && sid !== autoCardId) return false;
    }
    autoCardId = mk.id;
    map._selectMarker(mk);
    return true;
  }

  function hideMarkerCard(id) {
    if (!id) return;
    if (!currentMarker || currentMarker.id !== id) return;
    autoCardId = null;
    hideInfo();
  }

  function isAutoCardShowing() {
    const info = $('infoCard');
    if (!autoCardId || !currentMarker || currentMarker.id !== autoCardId) return false;
    return !!(info && !info.classList.contains('hidden'));
  }

  function relayoutInfoCard() {
    const card = $('infoCard');
    if (!card || card.classList.contains('hidden')) return;
    if (card.dataset.manual === '1') return;   // 用户拖过的卡不动
    positionCard();
  }

  /* 卡片内容异步变大（克洛格解谜截图懒加载、长文案换行）→ 自动重排，
     否则位置是按加载前的小尺寸算的，图片一进来下半截就出屏了。 */
  let _cardRO = null;
  function watchCardSize() {
    if (_cardRO || !window.ResizeObserver) return;
    const card = $('infoCard');
    if (!card) return;
    _cardRO = new ResizeObserver(function () {
      const c = $('infoCard');
      if (!c || c.classList.contains('hidden')) return;
      if (c.dataset.manual === '1') return;         // 用户拖过 → 保持手动态位
      if (window.innerWidth <= 760) return;         // 手机底部抽屉交给 CSS
      positionCard();
    });
    _cardRO.observe(card);
  }

  /* V1.6.1 卡片避让统一内核：实现迁至 js/card-layout.js（window.CardLayout）。
     锚点仍是最近一次点击地图位置（无记录用画布中心偏上），避让/夹取/多卡协同全交给内核。 */
  function positionCard() {
    const card = $('infoCard');
    if (!card || !map) return;
    /* 新打开（此刻仍是 hidden）→ 清除手动态重新避让；已显示的卡保持手动态位 */
    if (card.classList.contains('hidden')) {
      card.dataset.manual = '';
      /* 正要打开新卡 → 清掉上次定位锚点，改用地图点击点 */
      if (window.CardLayout) window.CardLayout.clearAnchor();
    }
    if (card.dataset.manual === '1') return;   /* 手动拖过：保持手动态位 */
    if (window.CardLayout) {
      const r = map.canvas.getBoundingClientRect();
      let sx = map.w / 2, sy = map.h * 0.45;
      const a = window.CardLayout.getAnchor();
      if (currentMarker && currentMarker.px && map && map.m2s) {
        const sp = map.m2s(currentMarker.px);
        sx = sp[0]; sy = sp[1];
      } else if (a) {
        sx = a.sx; sy = a.sy;
      } else if (map._lastClick) {
        sx = map._lastClick.sx; sy = map._lastClick.sy;
      }
      /* 自动弹卡：林克既当避让点，也当「偏好方向」的反向端点 ——
         卡片被排到标点的外侧（背离林克那侧），于是人不会被压、引导线也不会被盖 */
      let avoid = null, dir = null;
      if (autoCardId && currentMarker && currentMarker.id === autoCardId) {
        const pp = playerViewportPoint();
        if (pp) {
          avoid = pp;
          const dx = (r.left + sx) - pp.x, dy = (r.top + sy) - pp.y;
          const len = Math.hypot(dx, dy);
          if (len > 1) dir = { x: dx / len, y: dy / len };
        }
      }
      window.CardLayout.placeAll(r.left + sx, r.top + sy, { primary: 'infoCard', avoid: avoid, dir: dir });
      return;
    }
    // 兜底（内核未加载时）：保持原行为
    const vw = window.innerWidth, vh = window.innerHeight;
    if (vw <= 760) { card.style.left = ''; card.style.top = ''; return; }
    card.style.right = 'auto'; card.style.bottom = 'auto';
    const sidebar = document.getElementById('sidebar');
    const guard = (sidebar && !sidebar.classList.contains('collapsed')) ? 312 : 12;
    const r = map.canvas.getBoundingClientRect();
    let ax = r.left + r.width / 2, ay = r.top + r.height * 0.45;
    if (currentMarker && currentMarker.px && map && map.m2s) {
      const sp = map.m2s(currentMarker.px);
      ax = r.left + sp[0]; ay = r.top + sp[1];
    } else if (map._lastClick) {
      ax = r.left + map._lastClick.sx; ay = r.top + map._lastClick.sy;
    }
    const cw = card.offsetWidth || 300;
    const ch = Math.min(card.offsetHeight || 320, vh * 0.7);
    let left = ax + 20, top = ay - ch / 2;
    if (left + cw > vw - 10) left = ax - cw - 20;
    left = Math.max(guard, Math.min(left, vw - cw - 10));
    top = Math.max(10, Math.min(top, vh - 90));
    card.style.left = left + 'px';
    card.style.top = top + 'px';
  }

  function hideInfo() {
    $('infoCard').classList.add('hidden');
    $('cardDelPin').classList.add('hidden');
  }
  function showInfo() { /* refresh current card */ }

  /* ---------- 坐标读数 ---------- */
  function onCoord(game, mpx) {
    const inMap = mpx[0] >= 0 && mpx[1] >= 0 && mpx[0] <= 24000 && mpx[1] <= 20000;
    const txt = inMap ? (window.fmtCoord ? window.fmtCoord(game[0], game[1]) : `X ${game[0]} · Z ${game[1]}`) : 'X -- · Z --';
    window.__hoverCoord = txt;
    if ($('coordReadout')) $('coordReadout').textContent = txt;
    if ((!map || !map.live || !map.live.online) && typeof window._botwRefreshStatus === 'function') {
      window._botwRefreshStatus();
    }
  }

  /* ---------- 工具 ---------- */
  function wireTools() {
    if ($('btnReset')) $('btnReset').addEventListener('click', () => { map.fit(); map.draw(); toast('已回到全图'); });
    $('zoomIn').addEventListener('click', () => { map.zoomAt(map.w / 2, map.h / 2, 1.5); });
    $('zoomOut').addEventListener('click', () => { map.zoomAt(map.w / 2, map.h / 2, 1 / 1.5); });
    $('zoomFit').addEventListener('click', () => { map.fit(); map.draw(); });
    /* v1.9.x：自定义标记入口「标记」按钮已移除（功能精简）；
       已有 customMarkers 数据仍正常显示，仅不再提供新增入口。 */
    if ($('btnShare')) $('btnShare').addEventListener('click', share);
    wireShare();
    $('cardClose').addEventListener('click', hideInfo);
    // 截图灯箱（v1.1.1）
    $('lbClose').addEventListener('click', closeLightbox);
    $('lbBack').addEventListener('click', closeLightbox);
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && !$('imgLightbox').classList.contains('hidden')) closeLightbox();
    });
    $('searchInput').addEventListener('keydown', e => {
      if (e.key === 'Escape') { hideResults(); $('searchInput').blur(); }
    });
  }

  function onModeChange(mode) {
    /* 标记模式入口已移除；customMarkers 数据层保留供老标记显示 */
    const hint = $('modeHint');
    if (hint) hint.classList.add('hidden');
  }

  /* ---------- 分享 ---------- */
  function share() {
    const layers = [...map.enabled].join(',');
    const v = {
      x: Math.round(map.view.x), y: Math.round(map.view.y),
      s: Math.round(map.view.scale * 100) / 100,
    };
    const hash = 'l=' + layers + '&x=' + v.x + '&y=' + v.y + '&s=' + v.s;
    location.hash = hash;
    const url = location.href.split('#')[0] + '#' + hash;
    $('shareUrl').value = url;
    $('shareBox').classList.remove('hidden');
    $('shareUrl').select();
  }
  function wireShare() {
    $('sbClose').addEventListener('click', () => $('shareBox').classList.add('hidden'));
    $('sbCopy').addEventListener('click', () => {
      const url = $('shareUrl').value;
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(url).then(() => {
          toast('分享链接已复制');
          $('shareBox').classList.add('hidden');
        });
      } else {
        $('shareUrl').select();
        document.execCommand('copy');
        toast('分享链接已复制');
        $('shareBox').classList.add('hidden');
      }
    });
    $('shareUrl').addEventListener('keydown', e => { if (e.key === 'Escape') $('sbClose').click(); });
  }

  /* ---------- 图层组合（v1.1.8 已移除：刷新易丢失、用处不大） ---------- */

  function applyHash() {
    if (!location.hash) return;
    const params = new URLSearchParams(location.hash.slice(1));
    const l = params.get('l');
    if (l) {
      map.enabled.clear();
      l.split(',').forEach(k => { if (ACTIVE_CATS.has(k)) map.enabled.add(k); });
      if (map.enabled.has('seed')) ensureKoroksLoaded();
      document.querySelectorAll('#layerList .lrow[data-cat]').forEach(r => r.classList.toggle('on', map.enabled.has(r.dataset.cat)));
      updateLayerList(); renderStats();
    }
    const x = parseFloat(params.get('x')), y = parseFloat(params.get('y')), s = parseFloat(params.get('s'));
    if (!isNaN(x) && !isNaN(y) && !isNaN(s)) {
      map.view.x = x; map.view.y = y;
      map.view.scale = Math.min(Math.max(s, map.minScale), map.maxScale);
      map._viewApplied = true;
    }
    map.draw();
  }

  /* ---------- 持久化 ---------- */
  const K_DONE = 'botwmap.done.v1', K_MANUAL_DONE = 'botwmap.manualDone.v1', K_CUSTOM = 'botwmap.custom.v1', K_LAYERS = 'botwmap.layers.v2';
  const K_MAT_LAYERS = 'botwmap.matLayers.v1';
  function loadState() {
    try {
      const d = JSON.parse(localStorage.getItem(K_DONE) || '[]');
      d.forEach(id => map.doneSet.add(id));
    } catch (e) {}
    try {
      const md = JSON.parse(localStorage.getItem(K_MANUAL_DONE) || '[]');
      if (Array.isArray(md)) md.forEach(id => map.manualDone.add(id));
    } catch (e) {}
    try {
      map.customMarkers = JSON.parse(localStorage.getItem(K_CUSTOM) || '[]');
    } catch (e) { map.customMarkers = []; }
    const def = ['shrine', 'shrine_dlc', 'tower', 'beast', 'lab'];  // 默认全选「探索」大组（龙轨迹已在设置面板默认开启，不再占图层项）
    try {
      const l = JSON.parse(localStorage.getItem(K_LAYERS) || 'null');
      if (Array.isArray(l) && l.length) {
        let migrated = false;
        l.forEach(k => {
          if (ACTIVE_CATS.has(k)) map.enabled.add(k);
          else migrated = true; // 自动清理 pot / raft / dragon / 旧 treasure 等已下线分类缓存
        });
        // DLC 神庙独立开关一次性迁移：老缓存已开启神庙且未迁移过时自动补启 shrine_dlc
        const K_MIGR_SDLC = 'botwmap.migr.shrineDlc.v1';
        if (CAT_CFG.shrine_dlc && !localStorage.getItem(K_MIGR_SDLC)) {
          if (map.enabled.has('shrine') && !map.enabled.has('shrine_dlc')) {
            map.enabled.add('shrine_dlc');
            migrated = true;
          }
          try { localStorage.setItem(K_MIGR_SDLC, '1'); } catch (e) {}
        }
        if (migrated) saveLayers();
      } else def.forEach(k => map.enabled.add(k));
    } catch (e) { def.forEach(k => map.enabled.add(k)); }
    if (map.enabled.has('seed')) ensureKoroksLoaded();
    // 材料追踪图层恢复（v1.1.0，单材料 id 数组）
    try {
      const ml = JSON.parse(localStorage.getItem(K_MAT_LAYERS) || '[]');
      if (Array.isArray(ml) && ml.length) {
        if (map.MATS) {
          ml.forEach(i => { if (Number.isInteger(i) && map.MATS.materials[i]) map.matIds.add(i); });
        } else {
          ensureMaterialsLoaded();
        }
      }
    } catch (e) {}
    // V1.6.6 / V1.8.0：显示设置统一走 window.BOTW_SETTINGS（旧 key 已在那里迁移过）
    map.showRegions = !!window.BOTW_SETTINGS.s.regionShow;
    map.showIconNames = window.BOTW_SETTINGS.s.iconNames !== false;
    map.showChestEquipNames = window.BOTW_SETTINGS.s.chestEquipNames !== false;
    map.showTaskNames = !!window.BOTW_SETTINGS.s.taskNames;
    map.iconNameMinPct = window.BOTW_SETTINGS.s.iconNameMinPct || 1600;
    map.chestEquipNameMinPct = window.BOTW_SETTINGS.s.chestEquipNameMinPct || 1600;
    map.taskNameMinPct = window.BOTW_SETTINGS.s.taskNameMinPct || 2000;
    // 同步行状态与图层计数
    document.querySelectorAll('#layerList .lrow[data-cat]').forEach(r => r.classList.toggle('on', map.enabled.has(r.dataset.cat)));
    document.querySelectorAll('#layerList .mat-item').forEach(r => r.classList.toggle('on', map.matIds.has(+r.dataset.matid)));
    updateLayerList();
    renderStats();
  }
  function saveDone() {
    try { localStorage.setItem(K_DONE, JSON.stringify([...map.doneSet])); } catch (e) {}
  }
  function saveManualDone(silentRemote) {
    try { localStorage.setItem(K_MANUAL_DONE, JSON.stringify([...(map.manualDone || [])])); } catch (e) {}
    if (!silentRemote && !window._botwApplyingUiPrefs) {
      try { window.dispatchEvent(new CustomEvent('botw-ui-prefs-changed')); } catch (e) {}
    }
  }
  function saveCustom() {
    try { localStorage.setItem(K_CUSTOM, JSON.stringify(map.customMarkers)); } catch (e) {}
    if (!window._botwApplyingUiPrefs) {
      try { window.dispatchEvent(new CustomEvent('botw-ui-prefs-changed')); } catch (e) {}
    }
  }
  function saveLayers() {
    try { localStorage.setItem(K_LAYERS, JSON.stringify([...map.enabled])); } catch (e) {}
    if (!window._botwApplyingUiPrefs) {
      try { window.dispatchEvent(new CustomEvent('botw-ui-prefs-changed')); } catch (e) {}
    }
  }
  function saveMatLayers() {
    try { localStorage.setItem(K_MAT_LAYERS, JSON.stringify([...map.matIds])); } catch (e) {}
    if (!window._botwApplyingUiPrefs) {
      try { window.dispatchEvent(new CustomEvent('botw-ui-prefs-changed')); } catch (e) {}
    }
  }

  /* ---------- 地名样式（顶栏⚙️设置弹层） ---------- */
  const K_STYLE = 'botwmap.style.v3'; // v3：v1.3.1 新默认（无底金褐字深褐描边）；升级 key 强制丢弃老 v2 缓存
  const K_REGION_SHOW = 'botwmap.regionShow.v1'; // 地名显示开关
  const K_KOROK_PATHS = 'botwmap.korokPaths.v1'; // 克洛格轨迹开关（v1.1.4）
  const DEFAULT_STYLE = { bg: [0, 0, 0], bgA: 0, tx: [191, 174, 104], txA: 1, fsz: 1, sc: [63, 48, 16], sw: 3 };
  const FONT_SIZES = { small: 0.85, medium: 1, large: 1.15 };
  function loadStyle() {
    try {
      const s = JSON.parse(localStorage.getItem(K_STYLE) || 'null');
      if (s && Array.isArray(s.bg) && Array.isArray(s.tx)) {
        map.regionStyle = Object.assign({}, DEFAULT_STYLE, s);
      }
    } catch (e) {}
  }
  function saveStyle() {
    try { localStorage.setItem(K_STYLE, JSON.stringify(map.regionStyle)); } catch (e) {}
    if (!window._botwApplyingUiPrefs) {
      try { window.dispatchEvent(new CustomEvent('botw-ui-prefs-changed')); } catch (e) {}
    }
  }
  function applySettingsToMap() {
    if (!map || !window.BOTW_SETTINGS || !window.BOTW_SETTINGS.s) return;
    const s = window.BOTW_SETTINGS.s;
    map.showRegions = !!s.regionShow;
    map.showIconNames = s.iconNames !== false;
    map.showChestEquipNames = s.chestEquipNames !== false;
    map.showTaskNames = !!s.taskNames;
    map.iconNameMinPct = s.iconNameMinPct || 1600;
    map.chestEquipNameMinPct = s.chestEquipNameMinPct || 1600;
    map.taskNameMinPct = s.taskNameMinPct || 2000;
    if (typeof syncSettingsFn === 'function') syncSettingsFn();
  }
  function hexToRgb(hex) {
    const m = /^#?([0-9a-f]{6})$/i.exec((hex || '').trim());
    if (!m) return null;
    const n = parseInt(m[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  function rgbToHex(rgb) {
    return '#' + rgb.map(v => (v & 255).toString(16).padStart(2, '0')).join('');
  }
  /* 通用底部工具栏弹层定位：在对应按钮正上方弹出并做左右视口边界夹取（#settingsBox / #voiceBox 共用） */
  window.positionAboveButton = function (box, btn) {
    if (!box) return;
    const host = box.offsetParent || document.getElementById('mapArea') || document.body;
    const hr = host.getBoundingClientRect();
    const bw = box.offsetWidth || 340;
    let left = Math.round((hr.width - bw) / 2);
    let bottom = 56;
    if (btn) {
      const br = btn.getBoundingClientRect();
      if (br.width > 0 && br.height > 0) {
        const cx = (br.left - hr.left) + br.width / 2;
        left = Math.round(cx - bw / 2);
        bottom = Math.max(52, Math.round(hr.bottom - br.top + 8));
      }
    }
    const pad = 10;
    left = Math.max(pad, Math.min(left, Math.max(pad, Math.round(hr.width - bw - pad))));
    box.style.left = left + 'px';
    box.style.right = 'auto';
    box.style.top = 'auto';
    box.style.bottom = bottom + 'px';
    box.style.transform = 'none';
  };

  /* ---------- 手动标记多方案管理（对齐 TOTKmap，独立于存档层，走 /ui-prefs 全端同步） ---------- */
  const K_MANUAL_PROFILES = 'botwmap.manualProfiles.v1';
  let manualProfilesState = null;

  function defaultManualProfiles() {
    return {
      activeId: 'default',
      profiles: {
        default: {
          name: '默认方案',
          manualDone: [],
          chestManualDone: [],
          questManualDone: [],
          equipManualDone: []
        }
      }
    };
  }
  function snapshotCurrentManualSets() {
    return {
      manualDone: map && map.manualDone ? [...map.manualDone] : [],
      chestManualDone: (window.ChestPanel && window.ChestPanel.getManualDone) ? window.ChestPanel.getManualDone() : [],
      questManualDone: (window.QuestDone && window.QuestDone.getManualDone) ? window.QuestDone.getManualDone() : [],
      equipManualDone: (window.EquipPanel && window.EquipPanel.EquipDone && window.EquipPanel.EquipDone.getManualDone) ? window.EquipPanel.EquipDone.getManualDone() : []
    };
  }
  function ensureManualProfilesLoaded() {
    if (manualProfilesState) return manualProfilesState;
    let mp = null;
    try { mp = JSON.parse(localStorage.getItem(K_MANUAL_PROFILES) || 'null'); } catch (e) {}
    if (!mp || typeof mp !== 'object' || !mp.profiles || !Object.keys(mp.profiles).length) {
      mp = defaultManualProfiles();
      const snap = snapshotCurrentManualSets();
      Object.assign(mp.profiles.default, snap);
      try { localStorage.setItem(K_MANUAL_PROFILES, JSON.stringify(mp)); } catch (e) {}
    }
    if (!mp.activeId || !mp.profiles[mp.activeId]) {
      mp.activeId = Object.keys(mp.profiles)[0];
    }
    manualProfilesState = mp;
    return mp;
  }
  function persistManualProfiles(silentRemote) {
    if (!manualProfilesState) return;
    try { localStorage.setItem(K_MANUAL_PROFILES, JSON.stringify(manualProfilesState)); } catch (e) {}
    if (!silentRemote && !window._botwApplyingUiPrefs) {
      try { window.dispatchEvent(new CustomEvent('botw-ui-prefs-changed')); } catch (e) {}
    }
  }
  function captureActiveManualProfile(silentRemote) {
    const mp = ensureManualProfilesLoaded();
    const cur = mp.profiles[mp.activeId];
    if (cur) Object.assign(cur, snapshotCurrentManualSets());
    persistManualProfiles(silentRemote);
    return mp;
  }
  function applyActiveManualProfile(silentRemote) {
    const mp = ensureManualProfilesLoaded();
    const cur = mp.profiles[mp.activeId];
    if (!cur) return;
    const prevGuard = window._botwApplyingUiPrefs;
    window._botwApplyingUiPrefs = true;
    try {
      if (map) {
        map.manualDone = new Set(Array.isArray(cur.manualDone) ? cur.manualDone : []);
        if (map.dedupeManualDone) map.dedupeManualDone();
        try { localStorage.setItem(K_MANUAL_DONE, JSON.stringify([...map.manualDone])); } catch (e) {}
      }
      if (window.ChestPanel && window.ChestPanel.applyManualDone) {
        window.ChestPanel.applyManualDone(Array.isArray(cur.chestManualDone) ? cur.chestManualDone : []);
      }
      if (window.QuestDone && window.QuestDone.applyManualDone) {
        window.QuestDone.applyManualDone(Array.isArray(cur.questManualDone) ? cur.questManualDone : []);
        if (window._questRefreshRows) window._questRefreshRows();
      }
      if (window.EquipPanel && window.EquipPanel.EquipDone && window.EquipPanel.EquipDone.applyManualDone) {
        window.EquipPanel.EquipDone.applyManualDone(Array.isArray(cur.equipManualDone) ? cur.equipManualDone : []);
      }
      if (map) map.draw();
      updateLayerList();
      renderStats();
    } finally {
      window._botwApplyingUiPrefs = prevGuard;
    }
    persistManualProfiles(silentRemote);
    renderManualProfileUI();
  }
  function countManualMarksIn(p) {
    if (!p) return 0;
    return (p.manualDone ? p.manualDone.length : 0) +
           (p.chestManualDone ? p.chestManualDone.length : 0) +
           (p.questManualDone ? p.questManualDone.length : 0) +
           (p.equipManualDone ? p.equipManualDone.length : 0);
  }
  function renderManualProfileUI() {
    const sel = $('stMpSelect');
    const cnt = $('stMpCount');
    const delBtn = $('stMpDel');
    if (!sel) return;
    const mp = captureActiveManualProfile(true);
    const ids = Object.keys(mp.profiles);
    sel.innerHTML = ids.map(id => {
      const p = mp.profiles[id];
      const n = countManualMarksIn(p);
      return `<option value="${esc(id)}"${id === mp.activeId ? ' selected' : ''}>${esc(p.name || id)} (${n})</option>`;
    }).join('');
    const cur = mp.profiles[mp.activeId];
    if (cnt) cnt.textContent = cur ? `当前 ${countManualMarksIn(cur)} 处` : '';
    if (delBtn) delBtn.disabled = ids.length <= 1;
  }
  window.BOTW_MANUAL_PROFILES = {
    getState: function () {
      const mp = captureActiveManualProfile(true);
      return JSON.parse(JSON.stringify(mp));
    },
    applyRemoteState: function (remoteMp) {
      if (!remoteMp || typeof remoteMp !== 'object' || !remoteMp.profiles) return;
      const ids = Object.keys(remoteMp.profiles);
      if (!ids.length) return;
      manualProfilesState = JSON.parse(JSON.stringify(remoteMp));
      if (!manualProfilesState.activeId || !manualProfilesState.profiles[manualProfilesState.activeId]) {
        manualProfilesState.activeId = ids[0];
      }
      applyActiveManualProfile(true);
    },
    refreshUI: renderManualProfileUI
  };

  let syncSettingsFn = null;
  function initStyle() {
    loadStyle();
    ensureManualProfilesLoaded();
    const box = $('settingsBox');
    if (window.initCardDrag && box) window.initCardDrag(box);
    const openBox = () => {
      const vb = document.getElementById('voiceBox');
      if (vb) vb.classList.add('hidden');
      box.classList.remove('hidden');
      syncStyle();
      syncSettings();
      renderManualProfileUI();
      if (window.positionAboveButton) window.positionAboveButton(box, $('btnSettings'));
    };
    const closeBox = () => box.classList.add('hidden');
    $('btnSettings').addEventListener('click', () => {
      if (!box.classList.contains('hidden')) {
        closeBox();
      } else {
        openBox();
      }
    });
    // 绑定手动标记方案控件
    const mpSel = $('stMpSelect');
    if (mpSel) mpSel.addEventListener('change', () => {
      const mp = captureActiveManualProfile(true);
      if (mp.profiles[mpSel.value]) {
        mp.activeId = mpSel.value;
        applyActiveManualProfile(false);
        toast('已切换方案：' + (mp.profiles[mp.activeId].name || mp.activeId));
      }
    });
    const mpNew = $('stMpNew');
    if (mpNew) mpNew.addEventListener('click', () => {
      const mp = captureActiveManualProfile(true);
      const defName = '方案 ' + (Object.keys(mp.profiles).length + 1);
      const name = prompt('请输入新手动标记方案名称：', defName);
      if (!name || !name.trim()) return;
      const id = 'p_' + Date.now();
      mp.profiles[id] = { name: name.trim(), manualDone: [], chestManualDone: [], questManualDone: [], equipManualDone: [] };
      mp.activeId = id;
      applyActiveManualProfile(false);
      toast('已新建并切换到：' + name.trim());
    });
    const mpRename = $('stMpRename');
    if (mpRename) mpRename.addEventListener('click', () => {
      const mp = captureActiveManualProfile(true);
      const cur = mp.profiles[mp.activeId];
      if (!cur) return;
      const name = prompt('重命名当前方案：', cur.name || '');
      if (!name || !name.trim()) return;
      cur.name = name.trim();
      persistManualProfiles(false);
      renderManualProfileUI();
      toast('方案已改名为：' + cur.name);
    });
    const mpDel = $('stMpDel');
    if (mpDel) mpDel.addEventListener('click', () => {
      const mp = captureActiveManualProfile(true);
      const ids = Object.keys(mp.profiles);
      if (ids.length <= 1) { toast('至少保留 1 个方案'); return; }
      const cur = mp.profiles[mp.activeId];
      if (!confirm('确定删除方案「' + (cur && cur.name ? cur.name : mp.activeId) + '」？\n仅删除该方案内的手动标记，不影响游戏存档。')) return;
      delete mp.profiles[mp.activeId];
      mp.activeId = Object.keys(mp.profiles)[0];
      applyActiveManualProfile(false);
      toast('已删除方案');
    });
    const mpClear = $('stMpClear');
    if (mpClear) mpClear.addEventListener('click', () => {
      const mp = captureActiveManualProfile(true);
      const cur = mp.profiles[mp.activeId];
      if (!cur) return;
      if (!confirm('确定清空当前方案「' + (cur.name || mp.activeId) + '」内的全部手动标记？\n不影响游戏存档同步进度。')) return;
      cur.manualDone = [];
      cur.chestManualDone = [];
      cur.questManualDone = [];
      cur.equipManualDone = [];
      applyActiveManualProfile(false);
      toast('已清空当前方案的手动标记');
    });
    // 本端手动标记/取消标记后实时刷新设置内的方案计数（不仅限于远端同步）
    window.addEventListener('botw-ui-prefs-changed', () => {
      if (window.BOTW_MANUAL_PROFILES) window.BOTW_MANUAL_PROFILES.refreshUI();
    });
    $('stClose').addEventListener('click', closeBox);
    // 点击设置卡片外空白处自动关闭（与 #voiceBox / 声之记忆一致）
    const stBtn = $('btnSettings');
    box.addEventListener('click', e => e.stopPropagation());
    document.addEventListener('click', e => {
      if (box.classList.contains('hidden')) return;
      if (stBtn && stBtn.contains(e.target)) return;
      if (!box.contains(e.target)) closeBox();
    });
    window.addEventListener('keydown', e => {
      if (e.key === 'Escape' && !box.classList.contains('hidden')) closeBox();
    });

    // 供「更多高级设置」弹窗复用（地名文字样式已移入高级设置折叠分组）
    window.__botwRegionStyleApi = {
      DEFAULT_STYLE: DEFAULT_STYLE,
      FONT_SIZES: FONT_SIZES,
      saveStyle: saveStyle,
      hexToRgb: hexToRgb,
      rgbToHex: rgbToHex,
    };

    const syncStyle = () => {
      // 名称显示四项（探索收集 + 下拉 / 宝箱装备 + 下拉 / 任务名称 + 下拉 / 地区名称）
      const pIcon = $('stPillIconNames');
      if (pIcon) pIcon.classList.toggle('sel', !!map.showIconNames);
      const sIcon = $('stIconZoom');
      if (sIcon) {
        sIcon.value = String(map.iconNameMinPct || 1600);
        sIcon.disabled = !map.showIconNames;
      }
      const pCE = $('stPillChestEquipNames');
      if (pCE) pCE.classList.toggle('sel', !!map.showChestEquipNames);
      const sCE = $('stChestEquipZoom');
      if (sCE) {
        sCE.value = String(map.chestEquipNameMinPct || 1600);
        sCE.disabled = !map.showChestEquipNames;
      }
      const pTask = $('stPillTaskNames');
      if (pTask) pTask.classList.toggle('sel', !!map.showTaskNames);
      const sTask = $('stTaskZoom');
      if (sTask) {
        sTask.value = String(map.taskNameMinPct || 2000);
        sTask.disabled = !map.showTaskNames;
      }
      const pReg = $('stPillRegionNames');
      if (pReg) pReg.classList.toggle('sel', !!map.showRegions);
    };

    /* ---------- V1.8.0 行为开关（单行紧凑排版） ---------- */
    const S = window.BOTW_SETTINGS;
    const HIDE_CAT_DEF = [
      ['shrine', '神庙'], ['seed', '克洛格'], ['memory', '回忆'], ['chest', '宝箱'],
      ['tower', '希卡塔'], ['beast', '神兽'], ['equip', '装备'], ['quest', '任务'],
      ['boss', '讨伐BOSS'],
    ];
    const setOptBtn = (sel, v) => {
      document.querySelectorAll('#' + sel + ' .st-opt').forEach(b => b.classList.toggle('sel', b.dataset.v === v));
    };
    function syncSettings() {
      syncSettingsFn = syncSettings;
      setOptBtn('stLang', window.I18N ? window.I18N.getLang() : 'zh');
      setOptBtn('stGameMode', isMasterMode() ? 'master' : 'normal');
      setOptBtn('stDoneMode', S.s.doneMode);
      const exDragon = $('stExDragon');
      if (exDragon) exDragon.classList.toggle('sel', !!S.s.dragonPath);
      const exDragonDrops = $('stExDragonDrops');
      if (exDragonDrops) exDragonDrops.classList.toggle('sel', !!S.s.dragonDrops);
      const exTrail = $('stExTrail');
      if (exTrail) exTrail.classList.toggle('sel', S.s.liveTrail !== false);
      const dlcOn = !!(window.EnemyTiers && window.EnemyTiers.dlcState && (window.EnemyTiers.dlcState().quest || window.EnemyTiers.dlcState().dlc2));
      const exDlc = $('stExDlcQuest');
      if (exDlc) exDlc.classList.toggle('sel', dlcOn);
      $('stHideCats').classList.toggle('hidden', S.s.doneMode !== 'hide');
      if (chipsWrap) {
        chipsWrap.querySelectorAll('.st-chip').forEach(c => {
          const key = c.dataset.cat;
          if (key) {
            c.classList.toggle('on', !!S.s.hideCats[key]);
            if (window.I18N) c.textContent = window.I18N.t('cat.' + key);
          }
        });
      }
      syncStyle();
    }
    // 类目 chips
    const chipsWrap = $('stHideChips');
    HIDE_CAT_DEF.forEach(([key, cn]) => {
      const c = document.createElement('button');
      c.type = 'button';
      c.className = 'st-chip' + (S.s.hideCats[key] ? ' on' : '');
      c.textContent = cn;
      c.dataset.cat = key;
      c.addEventListener('click', () => {
        S.s.hideCats[key] = S.s.hideCats[key] ? 0 : 1;
        c.classList.toggle('on', !!S.s.hideCats[key]);
        S.save(); map.draw();
      });
      chipsWrap.appendChild(c);
    });
    // 界面语言切换
    document.querySelectorAll('#stLang .st-opt').forEach(b => {
      b.addEventListener('click', () => {
        if (window.I18N) window.I18N.setLang(b.dataset.v);
        syncSettings();
      });
    });
    // 游戏模式切换（普通模式 / 大师模式，联动世界等级规则、大师宝箱与天空八爪怪）
    document.querySelectorAll('#stGameMode .st-opt').forEach(b => {
      b.addEventListener('click', () => {
        if (window.EnemyTiers && window.EnemyTiers.setGameMode) {
          window.EnemyTiers.setGameMode(b.dataset.v);
        }
        updateLayerList();
        syncSettings();
        map.draw();
      });
    });
    window.addEventListener('botw-game-mode-changed', () => {
      syncSettings();
      updateLayerList();
    });
    // 已完成标记：灰化 / 隐藏
    document.querySelectorAll('#stDoneMode .st-opt').forEach(b => {
      b.addEventListener('click', () => {
        S.s.doneMode = b.dataset.v;
        S.save(); map.draw(); syncSettings();
      });
    });
    // V1.8.0 附加显示（合并龙轨迹 / 移动轨迹 / 清轨迹 / DLC2怪 / 大师模式怪）
    document.querySelectorAll('#stExtraDisplay .st-opt').forEach(b => {
      b.addEventListener('click', () => {
        const k = b.dataset.k;
        if (k === 'dragonPath') {
          S.s.dragonPath = !S.s.dragonPath;
          S.save(); map.draw(); syncSettings();
        } else if (k === 'dragonDrops') {
          S.s.dragonDrops = !S.s.dragonDrops;
          S.save(); map.draw(); syncSettings();
        } else if (k === 'liveTrail') {
          S.s.liveTrail = (S.s.liveTrail === false);
          S.save(); map.draw(); syncSettings();
        } else if (k === 'clearTrail') {
          let n = 0;
          try { if (typeof LIVE !== 'undefined' && LIVE.clearTrail) n = LIVE.clearTrail(); } catch (e) {}
          if (!n && map && map.live && Array.isArray(map.live.trail)) {
            n = map.live.trail.length;
            map.live.trail.length = 0;
            map.draw();
          }
          S.s.liveTrail = true;
          S.save(); syncSettings();
          UI.toast(window.I18N
            ? window.I18N.t('toast.trailCleared', '轨迹已清除') + (n > 0 ? '（' + n + '）' : '')
            : '轨迹已清除');
        } else if (k === 'dlcQuest') {
          const cur = !!(window.EnemyTiers && window.EnemyTiers.dlcState && (window.EnemyTiers.dlcState().quest || window.EnemyTiers.dlcState().dlc2));
          if (window.EnemyTiers && window.EnemyTiers.setDlc) window.EnemyTiers.setDlc('quest', !cur);
          map.draw(); syncSettings();
        }
      });
    });
    // 图层面板「隐藏标记」按钮 → 直接打开设置面板
    const btnHideMark = $('btnHideMark');
    if (btnHideMark) btnHideMark.addEventListener('click', () => {
      box.classList.remove('hidden'); syncStyle(); syncSettings();
    });
    syncSettings();
    // V1.8.0 名称显示 4 项独立点击开关（探索收集 / 宝箱装备 / 任务名称 / 地区名称）
    document.querySelectorAll('#stMapDisplay .st-opt').forEach(b => {
      b.addEventListener('click', () => {
        const k = b.dataset.k;
        if (k === 'iconNames') {
          map.showIconNames = !map.showIconNames;
          S.s.iconNames = map.showIconNames;
        } else if (k === 'chestEquipNames') {
          map.showChestEquipNames = !map.showChestEquipNames;
          S.s.chestEquipNames = map.showChestEquipNames;
        } else if (k === 'regionShow') {
          map.showRegions = !map.showRegions;
          S.s.regionShow = map.showRegions;
        } else if (k === 'taskNames') {
          map.showTaskNames = !map.showTaskNames;
          S.s.taskNames = map.showTaskNames;
        }
        S.save();
        map.draw();
        syncStyle();
      });
    });
    // V1.8.0 探索收集 / 宝箱装备 / 任务名称各自独立缩放下拉阈值
    const sIconZoom = $('stIconZoom');
    if (sIconZoom) {
      sIconZoom.addEventListener('change', () => {
        const pct = parseInt(sIconZoom.value, 10) || 1600;
        map.iconNameMinPct = pct;
        S.s.iconNameMinPct = pct;
        S.save();
        map.draw();
      });
    }
    const sCEZoom = $('stChestEquipZoom');
    if (sCEZoom) {
      sCEZoom.addEventListener('change', () => {
        const pct = parseInt(sCEZoom.value, 10) || 1600;
        map.chestEquipNameMinPct = pct;
        S.s.chestEquipNameMinPct = pct;
        S.save();
        map.draw();
      });
    }
    const sTaskZoom = $('stTaskZoom');
    if (sTaskZoom) {
      sTaskZoom.addEventListener('change', () => {
        const pct = parseInt(sTaskZoom.value, 10) || 2000;
        map.taskNameMinPct = pct;
        S.s.taskNameMinPct = pct;
        S.save();
        map.draw();
      });
    }
    // 恢复默认
    $('stReset').addEventListener('click', () => {
      map.regionStyle = Object.assign({}, DEFAULT_STYLE);
      S.s.doneMode = S.D.doneMode;
      S.s.hideCats = Object.assign({}, S.D.hideCats);
      S.s.dragonPath = true; S.s.dragonDrops = false; S.s.liveTrail = true; S.s.regionShow = true;
      S.s.iconNames = true; S.s.chestEquipNames = true; S.s.taskNames = false;
      S.s.iconNameMinPct = 1600; S.s.chestEquipNameMinPct = 1600; S.s.taskNameMinPct = 2000;
      if (window.EnemyTiers && window.EnemyTiers.setDlc) {
        window.EnemyTiers.setDlc('quest', false);
      }
      if (window.EnemyTiers && window.EnemyTiers.setGameMode) {
        window.EnemyTiers.setGameMode('normal');
      }
      map.showRegions = true;
      map.showIconNames = true;
      map.showChestEquipNames = true;
      map.showTaskNames = false;
      map.iconNameMinPct = 1600;
      map.chestEquipNameMinPct = 1600;
      map.taskNameMinPct = 2000;
      if (window.I18N) window.I18N.setLang('zh');
      S.save(); saveStyle(); map.draw(); syncStyle(); syncSettings();
      chipsWrap.querySelectorAll('.st-chip').forEach(c => {
        c.classList.toggle('on', !!S.s.hideCats[c.dataset.cat]);
      });
      toast(window.I18N ? window.I18N.t('toast.settingsReset') : '设置已恢复默认');
    });
  }

  /* ---------- 人马档位推导（V1.6.5 Q2）：卡片行 + camp.js 掉落段共用 ---------- */
  /* 阈值锚点：老大存档（2026-10-14）总击杀 26（红6蓝4白6银10）实测白鬃 → 白银阈值 >26 暂定 30，待再校准 */
  window.__lynelTierOf = function (mkName) {
    const lc = (window.__saveCounts && window.__saveCounts.lynelCnt) || null;
    if (!lc) return null;
    const total = (lc.junior || 0) + (lc.middle || 0) + (lc.senior || 0) + (lc.dark || 0) + (lc.gold || 0);
    const name = { 1: '莱尼尔', 2: '蓝鬃莱尼尔', 3: '白鬃莱尼尔', 4: '白银莱尼尔' };
    const BASE = { '莱尼尔': 1, '蓝鬃莱尼尔': 2, '白鬃莱尼尔': 3, '白银莱尼尔': 4 };
    const ladder = total >= 30 ? 4 : total >= 10 ? 3 : total >= 4 ? 2 : 1;
    const base = BASE[mkName] || 1;
    const cur = Math.max(base, ladder);
    return { total: total, base: base, cur: cur, name: name, upgraded: cur > base };
  };

  /* ---------- 神庙卡「挑战」行 → 神庙挑战卡互跳（V1.6.5 Q6：data-q-open 直接放 quest.key） ---------- */
  const infoCardEl = document.getElementById('infoCard');
  if (infoCardEl) infoCardEl.addEventListener('click', function (e) {
    const el = e.target && e.target.closest ? e.target.closest('[data-q-open]') : null;
    if (!el || !el.dataset.qOpen || !window.QuestPanel) return;
    e.stopPropagation();   /* 防冒泡到 document「点空白关卡」：hideInfo 后 target 已不在卡内，会把刚开的任务卡关掉 */
    hideInfo();
    window.QuestPanel.openCard(el.dataset.qOpen);
    /* V1.6.5 Q6：定位到任务点 + 脉冲（与装备卡定位同款特效，老大要求双向都有） */
    let q = null;
    (window.__questSearch || []).forEach(function (t) { if (!q && t.q && t.q.key === el.dataset.qOpen) q = t.q; });
    if (q && q.pts && q.pts.length && window.QuestCanvas) {
      window.QuestCanvas.locate(q);
      const mp = window.__botwMap;
      if (mp && mp.pulseAt) mp.pulseAt(q.pts[0][0], q.pts[0][1]);
      if (window.SpotMark) window.SpotMark.set(q.pts[0]);
    }
  });

  /* ---------- toast ---------- */
  let toastTimer = null;
  function toast(msg, ms) {
    const t = $('toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), ms || 2200);
  }

  /* ---------- 语言切换响应 ---------- */
  function onLangChange(lang) {
    if (window.I18N && typeof window.I18N.updateDOM === 'function') {
      window.I18N.updateDOM();
    }
    if (typeof syncStatsToggle === 'function') syncStatsToggle();
    if (typeof syncSettingsFn === 'function') syncSettingsFn();
    if (typeof syncAnnouncementFn === 'function') syncAnnouncementFn();
    updateLayerList();
    renderStats();
    if (currentMarker) {
      renderCard();
    }
    if (map && typeof map.draw === 'function') {
      map.draw();
    }
  }

  return { init, loadState, applyHash, toast, renderStats, updateLayerList, hideInfo, persistDone: saveDone, syncCollectBtn, refreshNavButton, onLangChange,
           showMarkerCard, hideMarkerCard, isAutoCardShowing, relayoutInfoCard, ensureMaterialsLoaded, ensureKoroksLoaded, applySettingsToMap };
})();

window.UI = UI;

