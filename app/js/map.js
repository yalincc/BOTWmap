/* ============ 旷野之息互动地图 · 地图引擎（Canvas） ============ */
'use strict';

/* 统一坐标显示格式：X · Z · Y（Y 为海拔高度，无高度时仅 X · Z） */
window.fmtCoord = function (gx, gz, gy) {
  var fmt = function (v) { return (typeof v === 'number' && isFinite(v)) ? Math.round(v) : v; };
  if (gx == null || gz == null) return 'X -- · Z --';
  var s = 'X ' + fmt(gx) + ' · Z ' + fmt(gz);
  if (gy != null && gy !== '' && (typeof gy !== 'number' || isFinite(gy))) {
    s += ' · Y ' + fmt(gy);
  }
  return s;
};

/* 通用按需脚本加载器（幂等缓存 Promise，失败可重试） */
window.loadScriptOnce = window.loadScriptOnce || (function () {
  const _cache = {};
  return function (src) {
    if (_cache[src]) return _cache[src];
    _cache[src] = new Promise(function (resolve, reject) {
      const s = document.createElement('script');
      s.src = src;
      s.async = true;
      s.onload = function () { resolve(true); };
      s.onerror = function (err) { delete _cache[src]; reject(err || new Error('load failed: ' + src)); };
      document.head.appendChild(s);
    });
    return _cache[src];
  };
})();

/* 类别视觉配置：颜色 / 形状 / 绘制优先级 / 标签显示缩放阈值 / 游戏内图标 / 固定屏幕尺寸 */
const CAT_CFG = {
  tower:      { color:'#3d8bff', shape:'tower',     order:3, lz:0.5,  icon:'icons_01.png', isz:[28,39] },
  shrine:     { color:'#2ec4b6', shape:'shrine',    order:3, lz:0.55, icon:'icons_03.png', isz:[26,28] },
  shrine_dlc: { color:'#f97316', shape:'shrine',    order:3, lz:0.55, icon:'shrine_dlc.png', isz:[26,28] },
  beast:      { color:'#b18cff', shape:'beast',     order:3, lz:0.5,  icon:'icons_31.png', isz:[50,30] },
  lab:        { color:'#7fd4ff', shape:'lab',       order:0, lz:0.5,  icon:'icons_05.png', isz:[31,28] },
  seed:       { color:'#9adc5c', shape:'dot',       order:4, lz:0.85, icon:'icons_04.png', isz:[30,28] },
  memory:     { color:'#ffd166', shape:'memory',    order:3, lz:0.6,  icon:'icons_28.png', isz:[30,28] },
  treasure:   { color:'#f4b942', shape:'dot',       order:4, lz:2.2,  icon:'icons_14.png', isz:[29,30] },
  stable:     { color:'#c68b5c', shape:'house',     order:0, lz:0.55, icon:'icons_10.png', isz:[30,30] },
  village:    { color:'#ff8f6b', shape:'house',     order:0, lz:0.55, icon:'icons_08.png', isz:[30,30] },
  inn:        { color:'#9ad1ff', shape:'house',     order:0, lz:0.7,  icon:'icons_07.png', isz:[30,30] },
  store:      { color:'#f7a8c4', shape:'shop',      order:0, lz:0.7,  icon:'icons_06.png', isz:[30,30] },
  armor:      { color:'#8fb8ff', shape:'shield',    order:0, lz:0.8,  icon:'icons_09.png', isz:[30,30] },
  dye:        { color:'#ff8fd0', shape:'dye',       order:0, lz:0.9,  icon:'icons_11.png', isz:[30,30] },
  jewelry:    { color:'#c9a2ff', shape:'gem',       order:0, lz:0.9,  icon:'icons_33.png', isz:[30,30] },
  settlement: { color:'#9aa3ad', shape:'fort',      order:0, lz:0.6,  icon:'icons_34.png', isz:[30,30] },
  fountain:   { color:'#ff9ad5', shape:'fountain',  order:0, lz:0.6,  icon:'fountain.png', isz:[28,28] },
  statue:     { color:'#b8e0ff', shape:'statue',    order:0, lz:0.8,  icon:'statue.png', isz:[28,28] },
  pot:        { color:'#7d6a5a', shape:'dot',       order:0, lz:0.9,  icon:'icons_16.png', isz:[29,30] },
  raft:       { color:'#a98f6e', shape:'raft',      order:0, lz:0.9,  icon:'icons_26.png', isz:[27,30] },
  talus:      { color:'#8d99a6', shape:'talus',     order:2, lz:0.8,  icon:'icons_20.png', isz:[26,30] },
  hinox:      { color:'#7ac97a', shape:'hinox',     order:2, lz:0.8,  icon:'icons_12.png', isz:[29,30] },
  lynel:      { color:'#ff6b5e', shape:'lynel',     order:2, lz:0.7,  icon:'icons_24.png', isz:[26,30] },
  molduga:    { color:'#f2d45c', shape:'molduga',   order:2, lz:0.8,  icon:'molduga.png', isz:[30,30] },
  guardian:   { color:'#e05e5e', shape:'guardian',  order:2, lz:0.8,  icon:'icons_35.png', isz:[32,26] },
  /* V1.4.3 新增敌人（数据源 enemies.js，图标 = romfs 官方图鉴缩略） */
  bokoblin:   { color:'#c98a4a', shape:'dot',       order:2, lz:0.8,  icon:'icons_36.png', isz:[28,28] },
  moblin:     { color:'#a05050', shape:'dot',       order:2, lz:0.8,  icon:'icons_37.png', isz:[28,28] },
  lizalfos:   { color:'#5fa86a', shape:'dot',       order:2, lz:0.8,  icon:'icons_38.png', isz:[28,28] },
  keese:      { color:'#7a6aa8', shape:'dot',       order:2, lz:0.9,  icon:'icons_39.png', isz:[28,28] },
  chuchu:     { color:'#6fc7ff', shape:'dot',       order:2, lz:0.9,  icon:'icons_40.png', isz:[28,28] },
  octorok:    { color:'#8d99a6', shape:'dot',       order:2, lz:0.9,  icon:'icons_41.png', isz:[28,28] },
  airoctarock:{ color:'#6fb1d6', shape:'dot',       order:2, lz:0.9,  icon:'icons_41.png', isz:[28,28] },
  wizzrobe:   { color:'#c9a2ff', shape:'dot',       order:2, lz:0.9,  icon:'icons_42.png', isz:[28,28] },
  yiga:       { color:'#ff6b6b', shape:'dot',       order:2, lz:0.9,  icon:'icons_43.png', isz:[28,28] },
  dragon:     { color:'#f2d45c', shape:'dot',       order:2, lz:0.8,  icon:'icons_46.png' },  // 特殊怪分类：无点位，勾选显示龙飞行轨迹
  pebblit:    { color:'#8d99a6', shape:'dot',       order:2, lz:0.9,  icon:'icons_45.png', isz:[26,28] },
  mainquest:  { color:'#ffd166', shape:'star',      order:1, lz:0.6,  icon:'icons_31.png', isz:[50,30] },
  shrinequest:{ color:'#ffb347', shape:'qmark',     order:1, lz:0.6,  icon:'icons_30.png', isz:[30,30] },
  sidequest:  { color:'#6fc7ff', shape:'star',      order:1, lz:0.7,  icon:'icons_05.png', isz:[28,39] },
  objective:  { color:'#ffe066', shape:'excl',      order:1, lz:0.7,  icon:'icons_32.png', isz:[20,20] },
};
const CAT_GROUP = {
  '探索':     ['shrine','shrine_dlc','tower','beast','lab'],
  '收集':     ['seed','memory'],
  '设施地点': ['stable','village','fountain','statue','store','armor','inn','jewelry','dye','settlement'],
  '强敌·Boss': ['lynel','hinox','talus','molduga'],
  // V1.6.6：dragon 无点位、只画飞行轨迹，改由设置面板「龙飞行轨迹」开关控制
  '普通怪物': ['guardian','bokoblin','lizalfos','chuchu','keese','moblin','pebblit','wizzrobe','yiga','octorok','airoctarock'],
};
// 当前侧栏真实生效的分类白名单（彻底隔离已下线的 pot/raft/treasure/dragon 及旧任务分类，防止旧缓存幽灵复活）
const ACTIVE_CATS = new Set(Object.values(CAT_GROUP).flat());

/* ---------- 全局显示设置（V1.6.6 设置面板重构）----------
 * 统一收进 botwmap.settings.v1，取代原先散落的 regionShow / korokPaths 两个 key。
 * 各绘制层（marker / chest / equip / quest）统一查 hideCat()，保证绘制与命中口径一致。
 * 可隐藏类目：shrine 神庙 / tower 希卡塔 / beast 神兽 / seed 克洛格 / memory 回忆
 *              chest 宝箱 / equip 装备 / quest 任务（后三者走各自绘制层）
 *              boss 讨伐BOSS（= hinox/talus/molduga 三个不重生 Boss 的集合，非真实 cat） */
const K_SETTINGS = 'botwmap.settings.v1';
const DEFAULT_SETTINGS = {
  doneMode: 'dim',   // 'dim' 默认（已完成的点变灰仍显示） | 'hide' 隐藏
  // 2026-10-22（老大定）：各类目默认**全不勾**——切到「隐藏」只隐藏「已完成的点」，
  // 该不该连整类一起隐藏由用户自己勾选。原默认勾了 shrine/seed/memory/chest 四类，
  // 导致用户只想藏已完成的点，却连带把四类点位整体藏掉（违反直觉）。
  // 存量用户不受影响：load() 里已存的 hideCats 覆盖默认值。
  hideCats: { shrine: 0, seed: 0, memory: 0, chest: 0, tower: 0, beast: 0, equip: 0, quest: 0, boss: 0 },
  dragonPath: true,
  dragonDrops: false,
  // 2026-10-22：玩家移动轨迹（定位时记录的虚线淡红线）开关，默认显示 = 保持原行为
  // （老用户 localStorage 里没有这个键，走默认值；设成隐藏会让老用户轨迹突然消失）
  liveTrail: true,
  regionShow: true,
  iconNames: true,
  chestEquipNames: true,
  taskNames: false,
  iconNameMinPct: 1600,
  chestEquipNameMinPct: 1600,
  taskNameMinPct: 2000,
};
window.BOTW_SETTINGS = {
  D: DEFAULT_SETTINGS,   // 「恢复默认」用
  s: Object.assign({}, DEFAULT_SETTINGS, { hideCats: Object.assign({}, DEFAULT_SETTINGS.hideCats) }),
  load() {
    try {
      const raw = JSON.parse(localStorage.getItem(K_SETTINGS) || 'null');
      if (raw) {
        this.s = Object.assign({}, DEFAULT_SETTINGS, raw);
        this.s.hideCats = Object.assign({}, DEFAULT_SETTINGS.hideCats, raw.hideCats || {});
      }
    } catch (e) {}
    // 旧 key 一次性迁移（V1.6.6 之前散落的开关，读过一次后即以新 key 为准）
    try {
      if (localStorage.getItem('botwmap.regionShow.v1') === '0') this.s.regionShow = false;
    } catch (e) {}
    return this.s;
  },
  save() {
    try { localStorage.setItem(K_SETTINGS, JSON.stringify(this.s)); } catch (e) {}
    if (!window._botwApplyingUiPrefs) {
      try { window.dispatchEvent(new CustomEvent('botw-ui-prefs-changed')); } catch (e) {}
    }
  },
  /* 该类目「已完成的点」是否应隐藏 —— 绘制与命中必须同时走这里，否则会出现「看不见但点得到」 */
  hideCat(cat) {
    if (this.s.doneMode !== 'hide') return false;
    // 讨伐BOSS 集合键：独眼巨人/岩石巨人/莫尔德拉吉克三个不重生 Boss 共用一项开关
    if (cat === 'hinox' || cat === 'talus' || cat === 'molduga') return !!this.s.hideCats.boss;
    return !!this.s.hideCats[cat];
  },
};
window.BOTW_SETTINGS.load();

/* 材料追踪层（v1.1.0）：6 类采集材料的类目视觉配置 */
const MAT_CAT_CFG = {
  '植物': { color: '#7fd45f' },
  '蘑菇': { color: '#c98a4a' },
  '水果': { color: '#ff6b6b' },
  '昆虫': { color: '#f2d45c' },
  '鱼':   { color: '#4fc3f7' },
  '矿物': { color: '#b0a8e8' },
};

class BotwMap {
  constructor(canvas, data) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.data = data;
    this.MW = data.meta.mapW;   // 6000
    this.MH = data.meta.mapH;   // 5000

    this.enabled = new Set();   // 启用的类别 key（dragon 特殊怪分类勾选 → 显示龙飞行轨迹）
    this.doneSet = new Set();   // 离线兼容完成集（含历史存档吸收缓存）
    this.manualDone = new Set(); // 纯手动标记完成集（独立于存档同步，跨端双向同步，不被存档覆盖）
    this.customMarkers = [];    // 自定义标记 {id,name,color,px,note}
    this.measurePoints = [];    // 测量点 (map px)
    this.mode = 'browse';       // browse | measure | pin
    this.hover = null;          // hover 标记
    this.hoverMat = null;       // hover 材料点（v1.4.0，悬停名字提示用）
    this.tipEl = null;          // 材料悬停提示浮层 #mapTip
    this.selected = null;       // 选中标记
    // V1.6.0 外部图层钩子：quest.js / equip.js 注册绘制与命中（与地图引擎隔离）
    this._extDraw = [];         // fn(ctx)：在 draw() 末尾调用
    this.extHits = [];          // fn(mx,my) -> {type,...} | null：hitTest 内查询
    // V1.6.1 调整5：ext hover 预览分发（仅 hoverExt 变化时通知；payload 带稳定 _r/_p 引用做对比）
    this.extHoverHooks = [];    // fn(ext|null)：任务/装备/宝箱卡片 hover 预览
    this.hoverExt = null;
    this._hoverSX = 0;          // 鼠标在 canvas 内的屏幕坐标（预览卡片锚点用）
    this._hoverSY = 0;
    // V1.6.1 调整g：定位脉冲光圈（pulseAt 触发，RAF 驱动自停）
    this._pulses = [];
    this._pulseRAF = 0;
    // V1.8.1：静态底图离屏缓存（动静分离：60Hz 导航跟随/拖拽平移复用缓存，单帧仅 1 次 drawImage + 动态层）
    this._staticCache = null;
    this._lastZoomPctScale = null;

    this.view = { x: 0, y: 0, scale: 0.3 };
    this.dpr = (window.BOTW_ADV && window.BOTW_ADV.getEffectiveDpr)
      ? window.BOTW_ADV.getEffectiveDpr()
      : (window.devicePixelRatio || 1);
    this.loaded = false;
    this._viewApplied = false; // 是否已应用外部（分享链接）视图
    this.regions = (typeof BOTW_REGIONS !== 'undefined') ? BOTW_REGIONS : []; // 主要地形/区域名
    this._regionScale = 0.05;  // 全图适配 scale（fit 时更新），用于地名分级切换
    // 地名标签样式（v1.3.1：无底块 + 金褐实色字 #bfae68 + 深褐描边 #3f3010 + 暖褐投影，贴合游戏地图；详见 地名规范.md）
    this.regionStyle = { bg: [0, 0, 0], bgA: 0, tx: [191, 174, 104], txA: 1, fsz: 1, sc: [63, 48, 16], sw: 3 };
    this.showRegions = true;         // 地区名称显示开关
    this.showIconNames = true;       // 探索收集（基础图标）名称显示开关
    this.showChestEquipNames = true; // 宝箱装备名称显示开关
    this.showTaskNames = false;      // 任务名称显示开关
    this.iconNameMinPct = 1600;      // 探索收集名称显示最低缩放（默认 1600%）
    this.chestEquipNameMinPct = 1600;// 宝箱装备名称显示最低缩放（默认 1600%）
    this.taskNameMinPct = 2000;      // 任务名称显示最低缩放（默认 2000%）
    this._placedBoxes = [];    // 帧级碰撞避让盒（图标 → 地名 → 标点/任务文字）
    this._labelQueue = [];     // 帧级待绘标签队列
    // 克洛格轨迹（v1.1.4）：数据源 korok_paths.js（97 条多点轨迹，应用像素坐标）；开关默认开
    this.KOROK_PATHS = (typeof KOROK_PATHS !== 'undefined' && KOROK_PATHS.items) ? KOROK_PATHS.items : [];
    this._pathById = new Map();
    for (const p of this.KOROK_PATHS) this._pathById.set(p.id, p);
    // 龙飞行轨迹（RomFS 官方三次贝塞尔轨道 + 488 个固定掉落落点）
    this.DRAGON_PATHS = (typeof DRAGON_PATHS !== 'undefined' && DRAGON_PATHS.items) ? DRAGON_PATHS.items : [];
    this.DRAGON_DROPS = (typeof DRAGON_PATHS !== 'undefined' && Array.isArray(DRAGON_PATHS.drops)) ? DRAGON_PATHS.drops : [];
    this.tileCache = new Map();   // 瓦片 LRU 缓存：key -> HTMLImageElement
    this.tilePending = new Set(); // 正在加载的瓦片 key
    this._tileDrawPending = false;

    this._buildIndex();
    this._loadIcons();
    // 材料追踪层（v1.1.0）：数据源 BOTW_MATERIALS（materials.js）
    this.MATS = (typeof BOTW_MATERIALS !== 'undefined') ? BOTW_MATERIALS : null;
    this.matIds = new Set();       // 启用的材料 id（单材料勾选，b 方案）
    this.matSel = null;           // 选中的材料 id（高亮其全部点）
    this.matIcons = {};           // entry -> HTMLImageElement
    this.matByEntry = {};         // entry -> material
    this.matPointsBy = [];        // [id] -> [[px,py],...]
    this.matClusters = {};        // [id] -> Supercluster 实例（懒加载缓存）
    if (this.MATS) { this._buildMatIndex(); }
    this._bindEvents();
    // 等两帧确保 CSS 布局完成；再监听 load 事件兜底（rAF 时 flex 布局可能尚未算高）
    requestAnimationFrame(() => requestAnimationFrame(() => this._resize()));
    window.addEventListener('load', () => this._resize(), { once: true });
  }

  /* 合并重绘调度（避免图标/瓦片批量加载触发数十次同步重绘） */
  _scheduleDraw() {
    if (!this._tileDrawPending) {
      this._tileDrawPending = true;
      requestAnimationFrame(() => { this._tileDrawPending = false; this.draw(); });
    }
  }

  /* 按需初始化克洛格数据（koroks.js + korok_paths.js 动态加载后调用） */
  initKoroks() {
    if (typeof KOROK_PATHS !== 'undefined' && KOROK_PATHS.items && !this.KOROK_PATHS.length) {
      this.KOROK_PATHS = KOROK_PATHS.items;
      this._pathById = new Map();
      for (const p of this.KOROK_PATHS) this._pathById.set(p.id, p);
    }
    this._korokStarts = null;
    this._scheduleDraw();
  }

  /* 按需初始化材料数据（materials.js 动态加载后调用） */
  initMaterials() {
    if (this.MATS || typeof BOTW_MATERIALS === 'undefined') return;
    this.MATS = BOTW_MATERIALS;
    this._buildMatIndex();
    this._scheduleDraw();
  }

  /* ---------- 空间索引：256px 网格 ---------- */
  _buildIndex() {
    const CELL = 256;
    const cols = Math.ceil(this.MW / CELL), rows = Math.ceil(this.MH / CELL);
    this.grid = new Array(cols * rows).fill(null);
    this.byId = new Map();
    this.markers = this.data.markers;
    for (let i = 0; i < this.markers.length; i++) {
      const mk = this.markers[i];
      this.byId.set(mk.id, i);
      const cx = Math.floor(mk.px[0] / CELL), cy = Math.floor(mk.px[1] / CELL);
      const gi = cy * cols + cx;
      if (gi >= 0 && gi < this.grid.length) {
        (this.grid[gi] = this.grid[gi] || []).push(i);
      }
    }
  }

  /* 按需加载游戏内类别图标（仅当对应图层实际绘制时才发起请求） */
  _loadIcons() {
    this.icons = {};
  }

  _getIcon(ic) {
    if (!ic) return null;
    let img = this.icons[ic];
    if (!img) {
      img = new Image();
      img.onload = () => this._scheduleDraw();
      img.src = 'assets/icons/' + ic;
      this.icons[ic] = img;
    }
    return img;
  }

  /* ---------- 瓦片（ali213 同款动态加载） ---------- */
  // 逻辑坐标(24000×20000) ↔ zoom7 瓦片像素偏移：tpx = px + (4384, 6384)
  // zoom z 的分辨率 = zoom7 的 2^(z-7)；scale=1 时为 1:1（对应 zoom7）
  _zoomForScale(scale) {
    const z = Math.round(Math.log2(scale)) + 7;
    return Math.min(7, Math.max(1, z));
  }

  _drawTiles(ctx) {
    const { w, h, view } = this;
    const z = this._zoomForScale(view.scale);
    const k = Math.pow(2, 7 - z);   // zoom7 像素 → 当前 zoom 像素的缩放因子
    const pad = 64;
    const x0 = Math.max(0, (-pad - view.x) / view.scale);
    const y0 = Math.max(0, (-pad - view.y) / view.scale);
    const x1 = Math.min(this.MW, (w + pad - view.x) / view.scale);
    const y1 = Math.min(this.MH, (h + pad - view.y) / view.scale);
    if (x0 >= x1 || y0 >= y1) return;
    const tx0 = Math.floor(((x0 + 4384) / k) / 256);
    const ty0 = Math.floor(((y0 + 6384) / k) / 256);
    const tx1 = Math.floor(((x1 + 4384) / k) / 256);
    const ty1 = Math.floor(((y1 + 6384) / k) / 256);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    let requested = 0;
    const drawnFb = new Set();   // 本帧已绘制的降级瓦片（同一低阶瓦片只画一次，避免 2×2 重复绘制）
    for (let ty = ty0; ty <= ty1; ty++) {
      for (let tx = tx0; tx <= tx1; tx++) {
        const key = z + '_' + tx + '_' + ty;
        const img = this.tileCache.get(key);
        if (img && img.complete && img.naturalWidth > 0) {
          const lx = tx * 256 * k - 4384;              // 瓦片逻辑左上角
          const ly = ty * 256 * k - 6384;
          const sw = 256 * k * view.scale;             // 瓦片屏幕边长
          ctx.drawImage(img, view.x + lx * view.scale, view.y + ly * view.scale, sw + 0.6, sw + 0.6);
        } else {
          // 降级兜底：目标瓦片未就绪 → 用已缓存的低级别瓦片放大铺底，画面不空白
          const fb = this._findCachedFallback(z, tx, ty);
          if (fb) {
            const fk = fb.lz + '_' + fb.a + '_' + fb.b;
            if (!drawnFb.has(fk)) {
              drawnFb.add(fk);
              const tileLog = 256 * k * Math.pow(2, fb.d);   // 低阶瓦片覆盖的逻辑边长
              const lx = fb.a * tileLog - 4384;
              const ly = fb.b * tileLog - 6384;
              const sw = tileLog * view.scale;
              ctx.drawImage(fb.img, view.x + lx * view.scale, view.y + ly * view.scale, sw + 0.6, sw + 0.6);
            }
          }
          // 无论是否兜底，都继续请求目标瓦片（到达后自动替换为清晰图）
          if (requested < 48 && !this.tilePending.has(key)) {
            requested++;
            this._loadTile(z, key);
          }
        }
      }
    }
  }

  /* 查找已缓存的低级别瓦片：zoom z 的 (tx,ty) 缺失时，逐级向上找已缓存的低阶瓦片 */
  _findCachedFallback(z, tx, ty, maxLevels = 4) {
    for (let d = 1; d <= maxLevels; d++) {
      const lz = z - d;
      if (lz < 1) break;
      const c = Math.pow(2, d);
      const a = Math.floor(tx / c), b = Math.floor(ty / c);
      const img = this.tileCache.get(lz + '_' + a + '_' + b);
      if (img && img.complete && img.naturalWidth > 0) return { img, lz, a, b, d };
    }
    return null;
  }

  /* 按需加载高阶瓦片包索引 tiles_idx.js（仅 z>=4 且非 file:// 时触发一次） */
  _ensureTilePackIdx() {
    if (window.BOTW_TILES_PACK) return Promise.resolve(window.BOTW_TILES_PACK);
    if (this._tilePackFailed || location.protocol === 'file:') return Promise.resolve(null);
    if (!this._tilePackPromise) {
      this._tilePackPromise = window.loadScriptOnce('assets/tiles/tiles_idx.js').then(() => {
        return window.BOTW_TILES_PACK || null;
      }).catch(() => {
        this._tilePackFailed = true;
        return null;
      });
    }
    return this._tilePackPromise;
  }

  _loadTile(z, key) {
    if (this.tileCache.has(key) || this.tilePending.has(key)) return;
    this.tilePending.add(key);
    const img = new Image();
    let objUrl = null;
    img.onload = () => {
      if (objUrl) { URL.revokeObjectURL(objUrl); objUrl = null; }
      this.tilePending.delete(key);
      if (this.tileCache.size >= 400) {
        const first = this.tileCache.keys().next().value;
        this.tileCache.delete(first);
      }
      this.tileCache.set(key, img);
      this._scheduleDraw();
    };
    const loadRaw = () => {
      img.onerror = () => this.tilePending.delete(key);
      img.src = 'assets/tiles/' + key + '.webp';
    };
    if (z <= 3 || location.protocol === 'file:' || this._tilePackFailed) {
      loadRaw();
      return;
    }
    this._ensureTilePackIdx().then(pack => {
      const entry = pack && pack.idx && pack.idx[key];
      if (!entry) { loadRaw(); return; }
      const packName = pack.packs[entry[0]];
      const off = entry[1], len = entry[2];
      fetch('assets/tiles/' + packName, {
        headers: { Range: 'bytes=' + off + '-' + (off + len - 1) }
      }).then(res => {
        if (res.status === 206) return res.arrayBuffer();
        if (res.status === 200) return res.arrayBuffer().then(b => b.slice(off, off + len));
        throw new Error('HTTP ' + res.status);
      }).then(buf => {
        objUrl = URL.createObjectURL(new Blob([buf], { type: 'image/webp' }));
        img.onerror = () => {
          if (objUrl) { URL.revokeObjectURL(objUrl); objUrl = null; }
          loadRaw();
        };
        img.src = objUrl;
      }).catch(() => {
        loadRaw();
      });
    });
  }

  /* ---------- 视口 ---------- */
  _resize() {
    this.dpr = (window.BOTW_ADV && window.BOTW_ADV.getEffectiveDpr)
      ? window.BOTW_ADV.getEffectiveDpr()
      : (window.devicePixelRatio || 1);
    const r = this.canvas.getBoundingClientRect();
    this.w = r.width; this.h = r.height;
    this.canvas.width = Math.round(r.width * this.dpr);
    this.canvas.height = Math.round(r.height * this.dpr);
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    /* V1.7.2 小修：首次布局才 fit 全图；之后（load 兜底 / 未来 resize 重排版）
       以当前视图中心为锚重算缩放边界，不重置用户视图——否则页面图片加载完触发
       load → fit() 会把跟随缩放（833%）/手动缩放冲回全图 100% */
    if (this._viewInit) {
      const s0 = this.view.scale;   /* ★ 先存用户缩放：fit() 会覆盖 view.scale，后 clamp 就晚了 */
      const cx = (this.w / 2 - this.view.x) / s0;
      const cy = (this.h / 2 - this.view.y) / s0;
      this.fit();   /* 只为重算 minScale / maxScale / _regionScale（地名分级基准） */
      this.view.scale = Math.min(Math.max(s0, this.minScale), this.maxScale);
      this.view.x = this.w / 2 - cx * this.view.scale;
      this.view.y = this.h / 2 - cy * this.view.scale;
    } else {
      this.fit();
      this._viewInit = true;
    }
    this.draw();
  }

  fit() {
    if (!this.w) return;
    const s = Math.min(this.w / this.MW, this.h / this.MH);
    this.minScale = s * 0.85;
    this.maxScale = 1.5; // V1.8.0：最大缩放放宽至 1.5x（z7 瓦片平滑超分），方便查看密集点位与避让标签
    this._regionScale = s;   // 全图适配 scale（地名分级切换基准）
    this.view.scale = Math.min(Math.max(s, this.minScale), this.maxScale);
    this.view.x = (this.w - this.MW * this.view.scale) / 2;
    this.view.y = (this.h - this.MH * this.view.scale) / 2;
  }

  /* 地图坐标 -> 屏幕坐标 */
  m2s(px) { return [this.view.x + px[0] * this.view.scale, this.view.y + px[1] * this.view.scale]; }
  s2m(sx, sy) { return [(sx - this.view.x) / this.view.scale, (sy - this.view.y) / this.view.scale]; }
  gameCoord(px) {
    // 24000×20000 高清底图：gameX = (pxX - 12000) / 2, gameZ = (pxY - 10000) / 2
    const gx = Math.round((px[0] - 12000) / 2);
    const gz = Math.round((px[1] - 10000) / 2);
    return [gx, gz];
  }

  setView(x, y, scale, animate) {
    scale = Math.min(Math.max(scale, this.minScale), this.maxScale);
    this.view.x = x; this.view.y = y; this.view.scale = scale;
    this.draw();
  }

  zoomAt(sx, sy, factor) {
    const ns = Math.min(Math.max(this.view.scale * factor, this.minScale), this.maxScale);
    const k = ns / this.view.scale;
    this.view.x = sx - (sx - this.view.x) * k;
    this.view.y = sy - (sy - this.view.y) * k;
    this.view.scale = ns;
    this.draw();
  }

  /* ---------- 视口内标记收集 ---------- */
  _visibleMarkers(pad = 40) {
    const CELL = 256, cols = Math.ceil(this.MW / CELL);
    const x0 = Math.max(0, (-pad - this.view.x) / this.view.scale);
    const y0 = Math.max(0, (-pad - this.view.y) / this.view.scale);
    const x1 = Math.min(this.MW, (this.w + pad - this.view.x) / this.view.scale);
    const y1 = Math.min(this.MH, (this.h + pad - this.view.y) / this.view.scale);
    const c0x = Math.floor(x0 / CELL), c0y = Math.floor(y0 / CELL);
    const c1x = Math.min(Math.floor(x1 / CELL), cols - 1), c1y = Math.min(Math.floor(y1 / CELL), Math.ceil(this.MH / CELL) - 1);
    const out = [];
    for (let cy = c0y; cy <= c1y; cy++) {
      for (let cx = c0x; cx <= c1x; cx++) {
        const cell = this.grid[cy * cols + cx];
        if (cell) for (const idx of cell) {
          const mk = this.markers[idx];
        if (!this.enabled.has(this._layerKey(mk))) continue;
        // 仅允许当前侧栏白名单分类渲染与命中（彻底隔离已下线的 treasure / pot / raft / dragon / 旧任务点）
        if (!ACTIVE_CATS.has(this._layerKey(mk))) continue;
        // V1.6.6：已完成标记隐藏（先判廉价的 hideCat，再判完成态）
        if (window.BOTW_SETTINGS.hideCat(mk.cat) && this._mkDone(mk)) continue;
        // V1.4.3：小岩石人默认隐藏（hide 标记，设置里可开启）
        // 回忆：地图上只标注 13 个照片回忆点（照片12 + 最终1）；主线自动 / DLC 回忆随任务触发，不标注
        if (mk.cat === 'memory' && !(mk.extra && (mk.extra.tier === 'photo' || mk.extra.tier === 'final'))) continue;
        out.push(mk);
        }
      }
    }
    return out;
  }

  /* ---------- 绘制 ---------- */
  /* V1.7.2 绘制架构改造：分层管道（layer pipeline）
   * 旧实现是一条无隔离的长链——任何一环抛错，排在后面的图层全部静默消失
   * （导航距离文字少个变量就能让任务/装备/宝箱三个图层一起不见）。
   * 新实现三层保障：
   *   1) 故障隔离：每层独立 try/catch，一层坏只丢自己，其余照常；
   *   2) 状态沙箱：每层前后强制 ctx.save()/restore()，任何一层都无法把线宽/透明度/
   *      虚线样式泄漏给后续图层（"路线与图标打架"的根因就在这）；
   *   3) 层序语义化：线（轨迹/导航引导线）永远在图标之下，玩家永远在所有图标之上。
   * 错误按层名去重记录在 this._layerErr，验收脚本可断言「0 层报错」。 */
  _stage(name, fn) {
    const ctx = this.ctx;
    ctx.save();
    try { fn(ctx); }
    catch (e) {
      const E = this._layerErr || (this._layerErr = {});
      if (!E[name]) {
        E[name] = { n: 0, msg: String((e && e.message) || e) };
        if (window.console && console.warn) console.warn('[draw] 图层「' + name + '」异常（已隔离）:', e);
      }
      E[name].n++;
    } finally {
      try { ctx.restore(); } catch (e2) { /* restore 失败兜底：不让隔离机制自己抛错 */ }
    }
  }

  _invalidateStatic() {
    if (this._staticCache) this._staticCache.dirty = true;
  }

  _drawStaticContent() {
    const ctx = this.ctx;
    const { w, h } = this;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#10150f';
    ctx.fillRect(0, 0, w, h);

    // 视口内标记只算一次，供线层（克洛格轨迹）与图标层共用
    const vis = this._visibleMarkers();
    // V1.8.0 三步同帧避让容器：Step 1 图标占位 → Step 2 地名避让图标 → Step 3 标点/任务文字四方向避让
    this._placedBoxes = [];
    this._labelQueue = [];

    /* —— 底层 —— */
    this._stage('tiles', c => this._drawTiles(c));

    /* —— 线层：静态折线画在图标之下 —— */
    this._stage('korokPaths', c => this._drawKorokPaths(c, vis));
    this._stage('dragonPaths', c => this._drawDragonPaths(c));
    this._stage('dragonDrops', c => this._drawDragonDrops(c));

    this._stage('measure', c => this._drawMeasure(c));
    this._stage('materials', c => this._drawMaterials(c)); // 材料层（下层：不遮挡神庙/塔等主标记）

    /* —— Step 1：全部图标层（绘制图标 + 登记包围盒 + 收集标签） —— */
    this._stage('markers', c => this._drawMarkers(c, vis));
    // v1.4.0：移除材料选中白色描边环（原 _drawMatSel）；选中材料仅图标略微放大作为点击反馈
    this._stage('custom', c => this._drawCustom(c));
    // V1.6.0 外部图层：任务 / 装备 / 宝箱 / 营地（各自注册，独立隔离）
    const exts = this._extDraw;
    for (let i = 0; i < exts.length; i++) this._stage('ext' + i, exts[i]);
    // 龙起点圆点、透明底龙形象与推荐时间角标归入 Step 1 并登记 _placedBoxes，由地名层自动避让
    this._stage('dragonHeads', c => this._drawDragonHeads(c));

    /* —— Step 2：地名避让图标 —— */
    this._stage('regions', c => this._drawRegions(c));

    /* —— Step 3：标点/任务文字四方向避让 —— */
    this._stage('labels', c => this._drawLabels(c));
  }

  /* 帧级避让辅助：登记图标屏幕包围盒（供主图层与外部图层调用） */
  registerIconBox(sx, sy, halfW, halfH) {
    if (!this._placedBoxes) return;
    const hw = (halfW || 12) + 2;
    const hh = (halfH || 12) + 2;
    this._placedBoxes.push([sx - hw, sy - hh, sx + hw, sy + hh]);
  }

  /* 帧级避让辅助：收集待绘制的标点/任务标签 */
  registerLabel(item) {
    if (!this._labelQueue || !item || !item.text) return;
    this._labelQueue.push(item);
  }

  _boxOverlaps(x1, y1, x2, y2) {
    const boxes = this._placedBoxes;
    if (!boxes) return false;
    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i];
      if (x1 < b[2] && x2 > b[0] && y1 < b[3] && y2 > b[1]) return true;
    }
    return false;
  }

  _drawDynamicOverlay() {
    // 线层（玩家轨迹 + 导航引导线）：新版拆出 _drawLiveRoutes
    if (typeof this._drawLiveRoutes === 'function') this._stage('liveRoutes', c => this._drawLiveRoutes(c));
    /* —— 顶层：玩家位置永远压在所有图标之上 —— */
    if (typeof this._drawLivePlayer === 'function') {
      this._stage('livePlayer', c => this._drawLivePlayer(c));
    } else if (typeof this._drawLive === 'function') {
      // 兼容旧 live.js（缓存混合期）：退回单段绘制，至少保证玩家可见
      this._stage('live', c => this._drawLive(c));
    }
    // V1.6.1 调整g：定位脉冲光圈（标记之上、UI 之下）
    this._stage('pulses', c => this._drawPulses(c));
    if (this._lastZoomPctScale !== this.view.scale) {
      this._lastZoomPctScale = this.view.scale;
      this._stage('zoomPct', () => this._updateZoomPct());
    }
  }

  _ensureStaticCache() {
    const pad = (this.w < 700) ? 64 : 128;
    const { w, h, dpr } = this;
    if (!w || !h) return null;
    let sc = this._staticCache;
    if (!sc) {
      const c = document.createElement('canvas');
      sc = { canvas: c, ctx: c.getContext('2d'), w: 0, h: 0, dpr: 0, pad, vx: 0, vy: 0, scale: 0, dirty: true };
      this._staticCache = sc;
    }
    const valid = !sc.dirty &&
      sc.w === w && sc.h === h && sc.dpr === dpr &&
      sc.scale === this.view.scale &&
      Math.abs(this.view.x - sc.vx) <= sc.pad &&
      Math.abs(this.view.y - sc.vy) <= sc.pad;
    if (valid) return sc;

    const cw = Math.round((w + pad * 2) * dpr);
    const ch = Math.round((h + pad * 2) * dpr);
    if (sc.canvas.width !== cw || sc.canvas.height !== ch) {
      sc.canvas.width = cw;
      sc.canvas.height = ch;
    }
    sc.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const prevCtx = this.ctx;
    const prevW = this.w, prevH = this.h;
    const prevVX = this.view.x, prevVY = this.view.y;
    try {
      this.ctx = sc.ctx;
      this.w = w + pad * 2;
      this.h = h + pad * 2;
      this.view.x = prevVX + pad;
      this.view.y = prevVY + pad;
      this._drawStaticContent();
    } finally {
      this.ctx = prevCtx;
      this.w = prevW;
      this.h = prevH;
      this.view.x = prevVX;
      this.view.y = prevVY;
    }
    sc.w = w; sc.h = h; sc.dpr = dpr; sc.pad = pad;
    sc.vx = prevVX; sc.vy = prevVY; sc.scale = this.view.scale;
    sc.dirty = false;
    return sc;
  }

  draw(opts) {
    if (!this.w || !this.h) return;
    if (opts && opts.dynamicOnly) {
      const sc = this._ensureStaticCache();
      if (sc) {
        const ctx = this.ctx;
        ctx.clearRect(0, 0, this.w, this.h);
        ctx.fillStyle = '#10150f';
        ctx.fillRect(0, 0, this.w, this.h);
        const ox = this.view.x - sc.vx - sc.pad;
        const oy = this.view.y - sc.vy - sc.pad;
        ctx.save();
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'low';
        ctx.drawImage(sc.canvas, 0, 0, sc.canvas.width, sc.canvas.height, ox, oy, this.w + sc.pad * 2, this.h + sc.pad * 2);
        ctx.restore();
        this._drawDynamicOverlay();
        return;
      }
    }
    // 全量重绘路径（缩放/开关图层/瓦片加载/完成态变化等）：直绘主画布并置静态缓存失效
    this._invalidateStatic();
    this._drawStaticContent();
    this._drawDynamicOverlay();
  }

  /* V1.6.1 卡片避让统一内核：定位光圈改由 CardLayout 提层到 DOM（z-index 940），
     不再画在 canvas 上被卡片（z-index 20/21）盖死。px,py = 地图像素坐标。 */
  pulseAt(px, py) {
    if (!window.CardLayout || !this.m2s) return;
    var sp = this.m2s([px, py]);
    var r = this.canvas.getBoundingClientRect();
    window.CardLayout.ring(r.left + sp[0], r.top + sp[1]);
  }

  _pulseStep() {
    var self = this;
    this._pulseRAF = requestAnimationFrame(function () {
      var now = performance.now();
      self._pulses = self._pulses.filter(function (pl) { return now - pl.t0 < pl.dur; });
      self.draw({ dynamicOnly: true });
      if (self._pulses.length) self._pulseStep();
      else self._pulseRAF = 0;
    });
  }

  _drawPulses(ctx) {
    if (!this._pulses.length) return;
    var now = performance.now();
    for (var i = 0; i < this._pulses.length; i++) {
      var pl = this._pulses[i];
      var t = (now - pl.t0) / pl.dur;           // 0..1
      var sx = this.view.x + pl.px * this.view.scale;
      var sy = this.view.y + pl.py * this.view.scale;
      ctx.save();
      /* 两圈错峰扩散 */
      for (var k = 0; k < 2; k++) {
        var phase = Math.min(1, Math.max(0, t * 2 - k * 0.4));   // 第二圈晚 0.4
        var r = 6 + phase * 34;
        ctx.globalAlpha = (1 - phase) * 0.85;
        ctx.beginPath();
        ctx.arc(sx, sy, r, 0, Math.PI * 2);
        ctx.strokeStyle = '#ffd166';
        ctx.lineWidth = 2.5;
        ctx.stroke();
      }
      /* 中心亮点 */
      ctx.globalAlpha = 0.9;
      ctx.beginPath();
      ctx.arc(sx, sy, 4, 0, Math.PI * 2);
      ctx.fillStyle = '#ffe9a8';
      ctx.fill();
      ctx.restore();
    }
  }

  /* V1.6.1 卡片避让统一内核：实现已迁至 js/card-layout.js（window.CardLayout），
     此处只做薄转发，保持既有调用点（quest/equip/chest）不变即可自动获得：
     坐标系归一（消除 +56 下移）、夹取后重叠校验、多卡协同避让。
     sx,sy = canvas 内屏幕坐标。 */
  layoutCard(card, sx, sy) {
    if (!card || !window.CardLayout) return;
    /* ★ 记下本次定位锚点：卡片内点坐标的链路里，外层 handler 紧接着还会调一次
       positionCard()，若它拿 map._lastClick 重算就会覆盖这里的正确避让结果 */
    window.CardLayout.setAnchor(sx, sy);
    var r = this.canvas.getBoundingClientRect();
    window.CardLayout.placeAll(r.left + sx, r.top + sy, { primary: card.id });
  }

  /* V1.6.1 调整g：地图空白命中广播（tap 轻点 / 鼠标 click 空白分支调用），
     三模块监听关闭各自卡片并复位 pv 态机。 */
  _fireBlankClose() {
    try { window.dispatchEvent(new CustomEvent('botw:blankclose')); } catch (e) {}
  }

  /* 右下角缩放百分比：全图适配 = 100%，放大 2 倍 = 200% */
  currentZoomPct() {
    return Math.round(this.view.scale / (this._regionScale || 0.05) * 100);
  }
  isIconLabelZoomOk() {
    return this.currentZoomPct() >= (this.iconNameMinPct || 1600);
  }
  isChestEquipLabelZoomOk() {
    return this.currentZoomPct() >= (this.chestEquipNameMinPct || 1600);
  }
  isTaskLabelZoomOk() {
    return this.currentZoomPct() >= (this.taskNameMinPct || 2000);
  }
  isLabelZoomOk() {
    return this.isIconLabelZoomOk();
  }
  _updateZoomPct() {
    const el = document.getElementById('zoomPct');
    if (!el) return;
    el.textContent = this.currentZoomPct() + '%';
  }

  /* ---------- 地形/区域名（模仿游戏内地图：半透明底深字；字号随缩放放大，随缩放分级切换；高层出现后低层弱化保留） ---------- */
  _drawRegions(ctx) {
    if (!this.regions.length || !this.showRegions) return;
    const { w, h, view } = this;
    const f = this._regionScale || 0.02;      // 全图适配 scale
    const z = this._zoomForScale(view.scale); // 瓦片 zoom，用于清晰度兜底
    const g1 = f * 2, g2 = f * 4, g3 = f * 8; // 分级阈值（整数倍）：地形区(2x)→细地名(4x)→更细地名(8x)
    const showR2 = view.scale >= g1;
    const showR3 = view.scale >= g2;                 // r3：4x 起显（弱化保留）
    const showR4 = view.scale >= g3 && z >= 6;       // r4：8x 且瓦片至少 z6（确保最细地名在清晰瓦片上）
    const showR5 = view.scale >= 0.95 && z >= 7; // r5（城堡内部房间）：达到 z7 原倍即显示，不因 maxScale=1.5 抬高门槛
    const st = this.regionStyle || { bg: [0, 0, 0], bgA: 0, tx: [191, 174, 104], txA: 1, fsz: 1, sc: [63, 48, 16], sw: 3 };
    const fsz = st.fsz || 1;
    const kMax = { r1: 1.0, r2: 1.2, r3: 1.3, r4: 1.4, r5: 1.5 }; // Canvas 小字号(<17px)会被 Chrome GDI 替换成宋体，收紧 kMax 让 fs 稳定在 17-20px
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const isEn = window.I18N && window.I18N.getLang() === 'en';
    for (const rg of this.regions) {
      const lv = rg.lv;
      if (lv === 'r1' && showR2) continue;                          // 大区：全图~放大2x
      if (lv === 'r2' && (!showR2 || showR3)) continue;             // 地形区：2x~4x，r3 出现后隐藏
      if (lv === 'r3' && !showR3) continue;                         // 细地名：4x 起显，之后弱化保留
      if (lv === 'r4' && !showR4) continue;                         // 更细地名：8x 之后
      if (lv === 'r5' && !showR5) continue;                         // 城堡内部房间：最大缩放才显示
      let [sx, sy] = this.m2s(rg.px);
      if (sx < -140 || sy < -140 || sx > w + 140 || sy > h + 140) continue;
      const base = lv === 'r1' ? 20 : lv === 'r2' ? 15 : lv === 'r3' ? 14 : lv === 'r4' ? 13 : 12;  // 层级字号：整体上调确保 fs>=17px 避免 Canvas 字体 fallback 到宋体
      const k = Math.min(view.scale / f, kMax[lv] || 2.2);
      const fs = base * k * fsz;
      // 弱化保留：r3 在 r4 出现后、r4 在 r5 出现后透明度降低，聚焦更细层级
      let alpha = 1;
      if (lv === 'r3' && showR4) alpha = 0.8;
      if (lv === 'r4' && showR5) alpha = 0.75;
      const text = isEn ? (rg.en || rg.name_en || rg.n || rg.name || '') : (rg.n || rg.name || rg.en || '');
      if (!text) continue;
      ctx.font = '700 ' + fs + 'px "Microsoft YaHei", sans-serif';
      const tw = ctx.measureText(text).width;
      const bw = tw + 8;
      const bh = fs + 4;
      // Step 2：r3/r4/r5 细地名避让已绘制的图标与其他地名（尝试原位 → 下移 → 上移）；r1/r2 大区名始终保留
      if (lv !== 'r1' && lv !== 'r2' && this._placedBoxes) {
        const offsets = [0, bh * 0.9, -bh * 0.9];
        let placed = false;
        for (let oi = 0; oi < offsets.length; oi++) {
          const cy = sy + offsets[oi];
          const x1 = sx - bw / 2, y1 = cy - bh / 2, x2 = sx + bw / 2, y2 = cy + bh / 2;
          if (!this._boxOverlaps(x1, y1, x2, y2)) {
            sy = cy;
            this._placedBoxes.push([x1, y1, x2, y2]);
            placed = true;
            break;
          }
        }
        if (!placed) continue;
      } else if (this._placedBoxes) {
        this._placedBoxes.push([sx - bw / 2, sy - bh / 2, sx + bw / 2, sy + bh / 2]);
      }
      if (st.bgA > 0) {
        const padX = fs * 0.55, padY = fs * 0.28;
        const rbw = tw + padX * 2, rbh = fs + padY * 2;
        ctx.fillStyle = `rgba(${st.bg[0]},${st.bg[1]},${st.bg[2]},${st.bgA * alpha})`;
        this._roundRect(ctx, sx - rbw / 2, sy - rbh / 2, rbw, rbh, 4);
        ctx.fill();
      }
      const sw = st.sw || 0;
      if (sw > 0 && st.sc) {
        ctx.strokeStyle = `rgba(${st.sc[0]},${st.sc[1]},${st.sc[2]},${st.txA * alpha})`;
        ctx.lineWidth = sw;
        ctx.lineJoin = 'round';
        ctx.strokeText(text, sx, sy + 0.5);
      }
      ctx.fillStyle = `rgba(${st.tx[0]},${st.tx[1]},${st.tx[2]},${st.txA * alpha})`;
      // v1.3.1：金褐字三层 shadow（下方投影 + 近/远暖褐泛光），对齐 TOTKmap 地名规范
      ctx.shadowColor = 'rgba(0,0,0,.5)'; ctx.shadowBlur = 4; ctx.shadowOffsetY = 2;
      ctx.fillText(text, sx, sy + 0.5);
      ctx.shadowColor = 'rgba(30,20,0,.75)'; ctx.shadowBlur = 3; ctx.shadowOffsetY = 0;
      ctx.fillText(text, sx, sy + 0.5);
      ctx.shadowColor = 'rgba(30,20,0,.55)'; ctx.shadowBlur = 6; ctx.shadowOffsetY = 0;
      ctx.fillText(text, sx, sy + 0.5);
      ctx.shadowColor = 'transparent'; ctx.shadowBlur = 0; ctx.shadowOffsetY = 0;
      ctx.fillText(text, sx, sy + 0.5);
    }
  }

  _roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  /* 小怪图标分级（v1.4.3）：仅新增 10 类小怪参与分级；强力怪（人马/独眼/石头/莫尔德/守护）固定原尺寸不走这里
     scale < 0.12  全图~省区级 → 7px 色点
     0.12~0.25     地区级     → 28px 图标
     >= 0.25       详查级     → 36px 图标 */
  _enemyIconScale(cat) {
    if (!this._enemyCats) {
      this._enemyCats = new Set(['bokoblin','moblin','lizalfos','keese','chuchu','octorok','airoctarock','wizzrobe','yiga','dragon','pebblit']);
    }
    if (!this._enemyCats.has(cat)) return null;
    const s = this.view.scale;
    if (s < 0.12) return { dot: 7 };
    if (s < 0.25) return { px: 28 };
    return { px: 36 };
  }

  _markerScreenSize(mk) {
    const cfg = CAT_CFG[mk.cat] || CAT_CFG.sidequest;
    // 游戏内图标：固定屏幕尺寸（不随地图缩放变化）
    if (cfg.isz) return Math.max(cfg.isz[0], cfg.isz[1]);
    // fallback（未配置图标时）：随缩放的矢量尺寸
    const s = cfg.base * this.view.scale;
    const isDot = cfg.shape === 'dot';
    const min = isDot ? 2 : (mk.cat === 'beast' ? 12 : 7);
    const max = mk.cat === 'beast' ? 34 : (isDot ? 9 : 22);
    return Math.min(Math.max(s, min), max);
  }

  /* 是否已载入存档进度（live 服务 /progress 或手动上传存档）
   * V1.4.4：严格以"points 口径"判定——xnavi 在 TOTK 模式 /progress 无 points
   * （counts 也非空），若仅凭 counts 判定，_mkDone 会只看空的 liveDone，
   * 把所有标记误显为未完成（线上 Bug3）。pointsLoaded 由 live.js 在成功应用后置位。 */
  saveLoaded() {
    if (window.__saveUploaded) return true;
    return !!(this.live && this.live.counts && this.live.pointsLoaded);
  }

  /* 存档层与手动层自动去重（对齐 TOTKmap dedupeManualAgainstSave）：存档已完成的点从手动层移出 */
  dedupeManualDone() {
    if (!this.manualDone || !this.liveDone || !this.manualDone.size) return false;
    let changed = false;
    for (const id of [...this.manualDone]) {
      if (this.liveDone.has(id)) {
        this.manualDone.delete(id);
        changed = true;
      }
    }
    return changed;
  }

  /* 完成来源：'save'（存档完成，绿勾） | 'manual'（手动标记，蓝勾） | '' */
  _mkDoneSrc(mk) {
    if (this.liveDone && this.liveDone.has(mk.id)) return 'save';
    if (this.manualDone && this.manualDone.has(mk.id)) return 'manual';
    if (!this.saveLoaded() && this.doneSet.has(mk.id)) return 'manual';
    return '';
  }

  /* 是否已完成：纯手动标记 ∪ 存档进度（liveDone）；未载入存档时兼容旧 doneSet */
  _mkDone(mk) {
    if (this.manualDone && this.manualDone.has(mk.id)) return true;
    if (this.liveDone && this.liveDone.has(mk.id)) return true;
    if (this.saveLoaded()) return false;
    return this.doneSet.has(mk.id);
  }

  _drawMarkers(ctx, visIn) {
    // V1.7.2：视口标记由 draw() 统一算一次传入（线层也要用）；单独调用时自行兜底
    const vis = visIn || this._visibleMarkers();
    // 按绘制优先级排序，保证重要标记画在最上层
    vis.sort((a, b) => (CAT_CFG[a.cat]?.order || 0) - (CAT_CFG[b.cat]?.order || 0));

    /* V1.7.2 架构改造：克洛格轨迹 / 龙飞行轨迹已上移到 draw() 的「线层」，
       先于所有图标绘制 —— 线不再压在图标上，也不受本层异常影响 */

    const scale = this.view.scale;
    const LABEL_PRI = {
      tower: 1, beast: 1,
      shrine: 2, lab: 2, village: 2, stable: 2,
      memory: 3, fountain: 3, settlement: 3, inn: 3, store: 3, armor: 3, dye: 3, jewelry: 3, statue: 3,
      lynel: 4, hinox: 4, talus: 4, molduga: 4, guardian: 4,
      seed: 6
    };
    let drawn = 0;
    let labels = 0;
    for (const mk of vis) {
      const cfg = CAT_CFG[mk.cat] || CAT_CFG.sidequest;
      const [sx, sy] = this.m2s(mk.px);
      if (sx < -60 || sy < -60 || sx > this.w + 60 || sy > this.h + 60) continue;
      const size = this._markerScreenSize(mk);
      const done = this._mkDone(mk);
      this._glyph(ctx, mk, sx, sy, size, done);
      this.registerIconBox(sx, sy, size / 2, size / 2);
      drawn++;
      // 收集标点文字（交由 Step 3 统一做四方向避让，遵循图标名字独立缩放阈值）
      if (this.showIconNames && this.isIconLabelZoomOk() && mk.cat !== 'treasure') {
        const label = mk.cat === 'seed'
          ? ('No.' + (mk.extra?.korok_no || mk.id.replace(/\D/g, '')))
          : (window.I18N ? window.I18N.nameOf(mk) : mk.name);
        if (label) {
          this.registerLabel({
            text: label,
            sx, sy,
            halfW: size / 2,
            halfH: size / 2,
            priority: LABEL_PRI[mk.cat] || 5,
            done,
            color: done ? 'rgba(180,195,180,.82)' : (mk.cat === 'shrine' ? '#eafffb' : '#ffffff')
          });
          labels++;
        }
      }
    }
    this.lastStats = { drawn, labels, visible: vis.length };
    /* V1.7.2 小修2：移除悬停高亮圈（V1.0 时代装饰，白圈紧贴图标视觉似黄圈，与现 UI 不协调；
       悬停反馈保留：顶部名称条 + 点击卡片，功能不受影响） */
  }

  /* ---------- Step 3：标点/任务文字四方向避让（下 → 上 → 右 → 左） ---------- */
  _drawLabels(ctx) {
    const queue = this._labelQueue;
    if (!queue || !queue.length) return;
    queue.sort((a, b) => {
      if (a.priority !== b.priority) return a.priority - b.priority;
      if (!!a.done !== !!b.done) return a.done ? 1 : -1;
      return (a.sy - b.sy) || (a.sx - b.sx);
    });
    const scale = this.view.scale;
    const fs = Math.min(Math.max(10, Math.round(11 * Math.min(scale, 1.25))), 13);
    const fs2 = Math.max(9, fs - 1);
    const font1 = `600 ${fs}px "PingFang SC","Microsoft YaHei",sans-serif`;
    const font2 = `600 ${fs2}px "PingFang SC","Microsoft YaHei",sans-serif`;
    ctx.textBaseline = 'top';
    ctx.lineWidth = 3;
    ctx.lineJoin = 'round';
    ctx.strokeStyle = 'rgba(8,12,10,.86)';

    for (let i = 0; i < queue.length; i++) {
      const it = queue[i];
      const line1 = String(it.text || '');
      const line2 = it.text2 ? String(it.text2) : '';
      if (!line1) continue;
      ctx.font = font1;
      const w1 = ctx.measureText(line1).width;
      let w2 = 0;
      if (line2) {
        ctx.font = font2;
        w2 = ctx.measureText(line2).width;
      }
      const bw = Math.max(w1, w2) + 8;
      const bh = line2 ? (fs + fs2 + 5) : (fs + 3);
      const hw = it.halfW || 14;
      const hh = it.halfH || 14;
      // 四方向尝试：下 → 上 → 右 → 左
      const cands = [
        { tx: it.sx,          ty: it.sy + hh + 3,      align: 'center', bx1: it.sx - bw / 2,      by1: it.sy + hh + 2 },
        { tx: it.sx,          ty: it.sy - hh - 3 - bh, align: 'center', bx1: it.sx - bw / 2,      by1: it.sy - hh - 4 - bh },
        { tx: it.sx + hw + 5, ty: it.sy - bh / 2,      align: 'left',   bx1: it.sx + hw + 2,      by1: it.sy - bh / 2 - 1 },
        { tx: it.sx - hw - 5, ty: it.sy - bh / 2,      align: 'right',  bx1: it.sx - hw - 2 - bw, by1: it.sy - bh / 2 - 1 }
      ];
      let chosen = null;
      for (let ci = 0; ci < cands.length; ci++) {
        const cd = cands[ci];
        const x1 = cd.bx1, y1 = cd.by1, x2 = x1 + bw, y2 = y1 + bh;
        if (!this._boxOverlaps(x1, y1, x2, y2)) {
          chosen = cd;
          this._placedBoxes.push([x1, y1, x2, y2]);
          break;
        }
      }
      if (!chosen) continue;
      ctx.textAlign = chosen.align;
      ctx.font = font1;
      ctx.strokeText(line1, chosen.tx, chosen.ty);
      ctx.fillStyle = it.color || (it.isTask ? '#ffe59e' : (it.done ? 'rgba(180,205,185,.85)' : '#ffffff'));
      ctx.fillText(line1, chosen.tx, chosen.ty);
      if (line2) {
        const ly2 = chosen.ty + fs + 2;
        ctx.font = font2;
        ctx.strokeText(line2, chosen.tx, ly2);
        ctx.fillStyle = it.done ? 'rgba(160,195,170,.75)' : 'rgba(215,238,222,.92)';
        ctx.fillText(line2, chosen.tx, ly2);
      }
    }
  }

  /* ---------- 克洛格轨迹（v1.1.4）：黄色折线 + 起点小圆环 ---------- */
  /* 轨迹显示最低缩放：全图适配的 2 倍（区域级别，与地名 r1→r2 切换点一致），绝对下限 0.04 */
  _korokPathMinScale() {
    return Math.max(0.04, (this._regionScale || 0.05) * 2);
  }

  _drawKorokPaths(ctx, vis) {
    const scale = this.view.scale;
    // V1.6.6 第二轮：克洛格轨迹跟随「克洛格(seed)」图层勾选，不再单独设开关
    if (scale < this._korokPathMinScale() || !this.enabled.has('seed') || !this.KOROK_PATHS.length) return;
    const { w, h } = this;
    ctx.save();
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    // 线宽随缩放 2.5~6px；缩放越大越细（放大后不再加粗）
    const lw = Math.max(2.5, Math.min(6, 2.5 * Math.pow(scale, 0.5)));
    for (const mk of vis) {
      if (mk.cat !== 'seed') continue;
      const p = this._pathById.get(mk.id);
      if (!p || p.path.length < 2) continue;
      // 任一轨迹点进入视口（含边距）才画
      let inView = false;
      for (const [x, y] of p.path) {
        const sx = this.view.x + x * scale, sy = this.view.y + y * scale;
        if (sx >= -80 && sy >= -80 && sx <= w + 80 && sy <= h + 80) { inView = true; break; }
      }
      if (!inView) continue;
      // 折线：深色描边 + 黄色主体
      ctx.beginPath();
      for (let i = 0; i < p.path.length; i++) {
        const [x, y] = p.path[i];
        const sx = this.view.x + x * scale, sy = this.view.y + y * scale;
        if (i === 0) ctx.moveTo(sx, sy); else ctx.lineTo(sx, sy);
      }
      ctx.strokeStyle = 'rgba(8,12,8,.8)';
      ctx.lineWidth = lw + 2.6;
      ctx.stroke();
      ctx.strokeStyle = '#E8C547';
      ctx.lineWidth = lw;
      ctx.stroke();
      // 起点小圆环（轨迹末点 = 挑战起点；路径短时仅起点标记即可）
      const [ex, ey] = p.path[p.path.length - 1];
      const esx = this.view.x + ex * scale, esy = this.view.y + ey * scale;
      const r = Math.max(4, Math.min(8, 5 * scale * 4));
      ctx.beginPath();
      ctx.arc(esx, esy, r, 0, Math.PI * 2);
      ctx.fillStyle = '#E8C547';
      ctx.fill();
      ctx.strokeStyle = 'rgba(8,12,8,.9)';
      ctx.lineWidth = 2;
      ctx.stroke();
    }
    ctx.restore();
  }

  /* 点击轨迹折线 → 选中对应克洛格（点到线段距离，容差 12px） */
  /* 龙飞行轨迹（RomFS 官方三次贝塞尔轨道）：支持多路线、leadIn 入水/升空段、方向箭头与选中高亮 */
  _drawDragonPaths(ctx) {
    const scale = this.view.scale;
    // V1.6.6：改由设置面板「龙飞行轨迹」开关控制
    if (!window.BOTW_SETTINGS.s.dragonPath || !this.DRAGON_PATHS.length) {
      if (this._dragonCardEl) this._closeDragonCard();
      return;
    }
    const { w, h } = this;
    const COLORS = { farosh: 'rgba(232,190,64,.95)', dinraal: 'rgba(238,96,64,.95)', naydra: 'rgba(88,168,240,.95)' };
    const RET_COLORS = { farosh: 'rgba(181,122,28,.92)', dinraal: 'rgba(168,54,32,.92)', naydra: 'rgba(42,102,172,.92)' };
    const ARROW_FILL = { farosh: '#f5d259', dinraal: '#ff7854', naydra: '#78c2ff' };
    const RET_ARROW_FILL = { farosh: '#c98922', dinraal: '#c4462a', naydra: '#3e84c9' };
    const EDGE = { farosh: 'rgba(80,60,12,.78)', dinraal: 'rgba(92,28,16,.78)', naydra: 'rgba(20,56,105,.78)' };
    const lw = Math.max(2.6, Math.min(6, 2.5 * Math.pow(scale, 0.5)));
    const selId = this._selectedDragonRouteId || null;
    const arrowGap = Math.max(480, Math.min(1650, 105 / Math.max(scale, 0.04)));
    const arrowSize = Math.max(6.8, Math.min(10.5, 6.2 + scale * 12));

    // 语言切换后若卡片正在打开，自动同步文案
    if (this._dragonCardEl) {
      const curLang = (window.I18N && window.I18N.getLang()) || 'zh';
      if (this._dragonCardLang !== curLang) this._renderDragonCard();
    }

    const toS = (q) => [this.view.x + q[0] * scale, this.view.y + q[1] * scale];
    const inViewPts = (pts) => {
      for (let i = 0; i < pts.length; i++) {
        const sx = this.view.x + pts[i][0] * scale, sy = this.view.y + pts[i][1] * scale;
        if (sx >= -80 && sy >= -80 && sx <= w + 80 && sy <= h + 80) return true;
      }
      return false;
    };
    const strokePoly = (pts, color, width, dash) => {
      ctx.beginPath();
      const [s0x, s0y] = toS(pts[0]);
      ctx.moveTo(s0x, s0y);
      for (let i = 1; i < pts.length; i++) {
        const [sx, sy] = toS(pts[i]);
        ctx.lineTo(sx, sy);
      }
      ctx.setLineDash(dash || []);
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.stroke();
      ctx.setLineDash([]);
    };
    const drawArrows = (pts, fill, edge) => {
      if (pts.length < 2) return;
      let acc = arrowGap * 0.45;
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1], b = pts[i];
        const dx = b[0] - a[0], dy = b[1] - a[1];
        const dist = Math.hypot(dx, dy);
        if (dist < 1e-3) continue;
        acc += dist;
        if (acc < arrowGap) continue;
        acc = 0;
        const [sx, sy] = toS(b);
        if (sx < -24 || sy < -24 || sx > w + 24 || sy > h + 24) continue;
        const ang = Math.atan2(dy, dx);
        ctx.save();
        ctx.translate(sx, sy);
        ctx.rotate(ang);
        ctx.beginPath();
        ctx.moveTo(arrowSize * 1.15, 0);
        ctx.lineTo(-arrowSize * 0.85, arrowSize * 0.68);
        ctx.lineTo(-arrowSize * 0.42, 0);
        ctx.lineTo(-arrowSize * 0.85, -arrowSize * 0.68);
        ctx.closePath();
        ctx.fillStyle = fill;
        ctx.fill();
        ctx.strokeStyle = edge;
        ctx.lineWidth = 1.4;
        ctx.stroke();
        ctx.restore();
      }
    };

    ctx.save();
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    for (const p of this.DRAGON_PATHS) {
      const col = COLORS[p.color] || COLORS.farosh;
      const edge = EDGE[p.color] || EDGE.farosh;
      const afill = ARROW_FILL[p.color] || ARROW_FILL.farosh;
      const routes = (Array.isArray(p.routes) && p.routes.length)
        ? p.routes
        : (p.segments || (p.points ? [p.points] : [])).map((pts, i) => ({
            id: (p.id || p.color) + '_' + i, points: pts, closed: false, start: i === 0 ? p.start : null, end: pts[pts.length - 1]
          }));

      for (const rt of routes) {
        const isSel = selId && selId === rt.id;
        const wMain = isSel ? lw + 1.8 : lw;
        // 1) 入场引导段（如费罗龙破水而出 Start → PreMainRoute），以淡虚线接进主环
        if (Array.isArray(rt.leadIn) && rt.leadIn.length >= 2 && inViewPts(rt.leadIn)) {
          strokePoly(rt.leadIn, edge, wMain + 1.6, [6, 5]);
          strokePoly(rt.leadIn, col, Math.max(2, wMain - 0.5), [6, 5]);
        }
        // 2) 官方贝塞尔主航线（含往返折返点时：返程加深颜色画在下层，去程亮色画在上层）
        const pts = rt.points;
        if (Array.isArray(pts) && pts.length >= 2 && inViewPts(pts)) {
          const ti = (typeof rt.turnIndex === 'number' && rt.turnIndex > 0 && rt.turnIndex < pts.length - 1) ? rt.turnIndex : -1;
          if (ti > 0) {
            const outSeg = pts.slice(0, ti + 1);
            const retSeg = pts.slice(ti);
            const retCol = RET_COLORS[p.color] || 'rgba(181,122,28,.92)';
            const retArrow = RET_ARROW_FILL[p.color] || '#c98922';
            const wRet = Math.max(2.1, wMain - 0.5);
            if (isSel) {
              strokePoly(retSeg, 'rgba(255,255,255,.42)', wRet + 5.2);
              strokePoly(outSeg, 'rgba(255,255,255,.55)', wMain + 5.8);
            }
            strokePoly(retSeg, 'rgba(30,22,8,.82)', wRet + 2.4);
            strokePoly(retSeg, retCol, wRet);
            drawArrows(retSeg, retArrow, 'rgba(10,12,14,.85)');
            strokePoly(outSeg, edge, wMain + 2.6);
            strokePoly(outSeg, col, wMain);
            drawArrows(outSeg, afill, 'rgba(10,12,14,.85)');
          } else {
            if (isSel) strokePoly(pts, 'rgba(255,255,255,.55)', wMain + 5.8);
            strokePoly(pts, edge, wMain + 2.6);
            strokePoly(pts, col, wMain);
            drawArrows(pts, afill, 'rgba(10,12,14,.85)');
          }
          // 仅开放航线（如奥尔龙 A-4 升空离场）画终点圆点；闭合环线不画假端点
          if (!rt.closed && rt.end) {
            const [esx, esy] = toS(rt.end);
            const r = Math.max(4, Math.min(7.5, 4.2 + scale * 5));
            ctx.beginPath();
            ctx.arc(esx, esy, r, 0, Math.PI * 2);
            ctx.fillStyle = col;
            ctx.fill();
            ctx.strokeStyle = 'rgba(8,12,8,.9)';
            ctx.lineWidth = 1.8;
            ctx.stroke();
          }
        }
      }
    }
    ctx.restore();
  }

  /* 龙固定掉落落点层（488 个 RomFS DragonDropItemTarget）：浅色小圆点 + 细虚线微环 */
  _drawDragonDrops(ctx) {
    if (!window.BOTW_SETTINGS.s.dragonDrops || !this.DRAGON_DROPS || !this.DRAGON_DROPS.length) return;
    const scale = this.view.scale;
    const { w, h } = this;
    const FILL = { farosh: 'rgba(255,232,143,.78)', dinraal: 'rgba(255,178,153,.78)', naydra: 'rgba(166,216,255,.78)' };
    const RING = { farosh: 'rgba(255,236,158,.85)', dinraal: 'rgba(255,188,164,.85)', naydra: 'rgba(176,222,255,.85)' };
    const r = Math.max(2.6, Math.min(4.8, 2.4 + scale * 6.5));
    const showRing = scale >= 0.09;
    ctx.save();
    for (let i = 0; i < this.DRAGON_DROPS.length; i++) {
      const d = this.DRAGON_DROPS[i];
      const sx = this.view.x + d[0] * scale;
      const sy = this.view.y + d[1] * scale;
      if (sx < -12 || sy < -12 || sx > w + 12 || sy > h + 12) continue;
      const did = d[3];
      if (showRing) {
        ctx.beginPath();
        ctx.arc(sx, sy, r + 2.4, 0, Math.PI * 2);
        ctx.setLineDash([2.2, 2.2]);
        ctx.strokeStyle = RING[did] || RING.farosh;
        ctx.lineWidth = 1.05;
        ctx.stroke();
        ctx.setLineDash([]);
      }
      ctx.beginPath();
      ctx.arc(sx, sy, r, 0, Math.PI * 2);
      ctx.fillStyle = FILL[did] || FILL.farosh;
      ctx.fill();
      ctx.strokeStyle = 'rgba(16,20,16,.72)';
      ctx.lineWidth = 0.9;
      ctx.stroke();
    }
    ctx.restore();
  }

  _hitDragonDrop(mx, my) {
    if (!window.BOTW_SETTINGS.s.dragonDrops || !this.DRAGON_DROPS || !this.DRAGON_DROPS.length) return null;
    const tol = 9 / this.view.scale;
    let best = null, bd = 1e18;
    for (let i = 0; i < this.DRAGON_DROPS.length; i++) {
      const d = this.DRAGON_DROPS[i];
      const dist = Math.hypot(mx - d[0], my - d[1]);
      if (dist <= tol && dist < bd) { bd = dist; best = d; }
    }
    return best;
  }

  /* 龙起点圆点 + 透明底龙形象（按非透明 bbox 统一尺寸）+ 推荐火堆时间角标；
     均归入 Step 1 并登记 registerIconBox，遵循 BOTWmap 三步避让规范让地名自动避让。 */
  _dragonBodyPoints(rt) {
    const pts = rt && Array.isArray(rt.points) ? rt.points : [];
    if (pts.length < 4) return [];
    const ratios = rt.id === 'dinraal_main' ? [0.28, 0.66]
      : rt.id === 'farosh_floria' ? [0.28]
      : rt.id === 'farosh_hylia' ? [0.42]
      : rt.id === 'farosh_gerudo' ? [0.45]
      : [0.55];
    return ratios.map(f => ({
      rt,
      pos: pts[Math.min(pts.length - 1, Math.max(0, Math.floor(pts.length * f)))]
    }));
  }

  _dragonIconSpec(color) {
    // 全部为 RomFS 图鉴完整透明底龙头，bbox 统一满格（?v=3 防旧缓存）
    const SPECS = {
      dinraal: { file: 'icons_46.png?v=3', sx: 5, sy: 2, sw: 87, sh: 92, maxDim: 38 },
      naydra:  { file: 'icons_47.png?v=3', sx: 1, sy: 2, sw: 95, sh: 90, maxDim: 38 },
      farosh:  { file: 'icons_48.png?v=3', sx: 2, sy: 4, sw: 92, sh: 88, maxDim: 38 },
    };
    return SPECS[color] || SPECS.farosh;
  }

  _dragonTimeSpots() {
    const isEn = !!(window.I18N && window.I18N.getLang() === 'en');
    return [
      { routeId: 'dinraal_main', px: [15148.2, 2555.8],  col: '#ee6040', zh: '奥尔汀大化石 · 早/晚', en: 'Eldin Skeleton · AM/PM' },
      { routeId: 'dinraal_main', px: [5702.8, 8765.5],   col: '#ee6040', zh: '塔邦挞大桥 · 早 6:00~7:00', en: 'Tabantha Bridge · 6–7 AM' },
      { routeId: 'farosh_floria', px: [15588.2, 15872.1], col: '#e8be40', zh: '乌拉伊特湖 · 早 5:00', en: 'Riola Spring · 5 AM' },
      { routeId: 'farosh_hylia', px: [11866.3, 14815.7], col: '#e8be40', zh: '海利亚湖 · 早 6:00~7:00', en: 'Lake Hylia · 6–7 AM' },
      { routeId: 'farosh_gerudo', px: [3839.2, 11606.3], col: '#e8be40', zh: '格鲁德高地 · 晚', en: 'Gerudo Highlands · Night' },
      { routeId: 'naydra_main', px: [18357.6, 12336.5],  col: '#58a8f0', zh: '拉聂尔神道东口 · 早 6:00~7:00', en: 'Lanayru E. Gate · 6–7 AM' },
    ].map(s => Object.assign({}, s, { label: isEn ? s.en : s.zh }));
  }

  _drawDragonHeads(ctx) {
    if (!window.BOTW_SETTINGS.s.dragonPath || !this.DRAGON_PATHS.length) return;
    const scale = this.view.scale;
    const { w, h } = this;
    const COLORS = { farosh: '#e8be40', dinraal: '#ee6040', naydra: '#58a8f0' };
    const selId = this._selectedDragonRouteId || null;
    ctx.save();
    for (const p of this.DRAGON_PATHS) {
      const col = COLORS[p.color] || COLORS.farosh;
      const spec = this._dragonIconSpec(p.color);
      const img = this._getIcon(spec.file);
      const routes = (Array.isArray(p.routes) && p.routes.length) ? p.routes : [];
      for (const rt of routes) {
        const isSel = selId && selId === rt.id;
        // 1) 起点：干净利落的属性色小圆点
        if (rt.start) {
          const sx = this.view.x + rt.start[0] * scale;
          const sy = this.view.y + rt.start[1] * scale;
          if (sx >= -16 && sy >= -16 && sx <= w + 16 && sy <= h + 16) {
            const rad = isSel ? 7 : 5.5;
            ctx.beginPath();
            ctx.arc(sx, sy, rad, 0, Math.PI * 2);
            ctx.fillStyle = col;
            ctx.fill();
            ctx.strokeStyle = isSel ? '#fff6d1' : 'rgba(10,14,10,.92)';
            ctx.lineWidth = isSel ? 2.4 : 1.8;
            ctx.stroke();
            this.registerIconBox(sx, sy, rad + 2, rad + 2);
          }
        }
        // 2) 透明底龙形象放在轨迹开阔段
        const bodies = this._dragonBodyPoints(rt);
        for (const b of bodies) {
          const sx = this.view.x + b.pos[0] * scale;
          const sy = this.view.y + b.pos[1] * scale;
          if (sx < -40 || sy < -40 || sx > w + 40 || sy > h + 40) continue;
          const ratio = Math.min(spec.maxDim / spec.sw, spec.maxDim / spec.sh);
          const mult = isSel ? 1.15 : 1.0;
          const dw = spec.sw * ratio * mult;
          const dh = spec.sh * ratio * mult;
          ctx.save();
          ctx.shadowColor = isSel ? 'rgba(255,248,210,.75)' : 'rgba(0,0,0,.85)';
          ctx.shadowBlur = isSel ? 10 : 6;
          if (img && img.complete && img.naturalWidth > 0) {
            ctx.drawImage(img, spec.sx, spec.sy, spec.sw, spec.sh, sx - dw / 2, sy - dh / 2, dw, dh);
          } else {
            ctx.beginPath();
            ctx.arc(sx, sy, 6, 0, Math.PI * 2);
            ctx.fillStyle = col;
            ctx.fill();
          }
          ctx.restore();
          this.registerIconBox(sx, sy, dw / 2 + 2, dh / 2 + 2);
        }
      }
    }
    // 3) 黄金火堆推荐刷新时间角标（放大至一定比例后显示，避免全图拥挤）
    if (scale >= 0.085) {
      const spots = this._dragonTimeSpots();
      ctx.font = '600 10.5px "PingFang SC","Microsoft YaHei",sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (const sp of spots) {
        const sx = this.view.x + sp.px[0] * scale;
        const sy = this.view.y + sp.px[1] * scale;
        if (sx < -50 || sy < -20 || sx > w + 50 || sy > h + 20) continue;
        const tw = ctx.measureText(sp.label).width;
        const bw = tw + 10, bh = 16;
        const ox = sx, oy = sy - 16;
        // 精确位置锚点圆点
        ctx.beginPath();
        ctx.arc(sx, sy, 3.8, 0, Math.PI * 2);
        ctx.fillStyle = sp.col || '#f3d87c';
        ctx.fill();
        ctx.strokeStyle = 'rgba(10,14,10,.9)';
        ctx.lineWidth = 1.4;
        ctx.stroke();
        ctx.fillStyle = 'rgba(18,24,18,.84)';
        ctx.strokeStyle = (sp.col || '#e8be40') + '99';
        ctx.lineWidth = 1;
        ctx.beginPath();
        const rx = ox - bw / 2, ry = oy - bh / 2, rr = 4;
        ctx.moveTo(rx + rr, ry);
        ctx.lineTo(rx + bw - rr, ry);
        ctx.quadraticCurveTo(rx + bw, ry, rx + bw, ry + rr);
        ctx.lineTo(rx + bw, ry + bh - rr);
        ctx.quadraticCurveTo(rx + bw, ry + bh, rx + bw - rr, ry + bh);
        ctx.lineTo(rx + rr, ry + bh);
        ctx.quadraticCurveTo(rx, ry + bh, rx, ry + bh - rr);
        ctx.lineTo(rx, ry + rr);
        ctx.quadraticCurveTo(rx, ry, rx + rr, ry);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#f3d87c';
        ctx.fillText(sp.label, ox, oy + 0.5);
        this.registerIconBox(ox, oy, bw / 2 + 2, bh / 2 + 2);
      }
    }
    ctx.restore();
  }

  _hitDragonHead(mx, my) {
    if (!window.BOTW_SETTINGS.s.dragonPath || !this.DRAGON_PATHS.length) return null;
    const tol = 18 / this.view.scale;
    let best = null, bd = 1e18;
    for (const p of this.DRAGON_PATHS) {
      const routes = (Array.isArray(p.routes) && p.routes.length) ? p.routes : [];
      for (const rt of routes) {
        if (rt.start) {
          const d = Math.hypot(mx - rt.start[0], my - rt.start[1]);
          if (d <= tol * 0.7 && d < bd) { bd = d; best = Object.assign({}, p, { _route: rt }); }
        }
        for (const b of this._dragonBodyPoints(rt)) {
          const d = Math.hypot(mx - b.pos[0], my - b.pos[1]);
          if (d <= tol && d < bd) { bd = d; best = Object.assign({}, p, { _route: rt }); }
        }
      }
    }
    return best;
  }

  _hitKorokPath(mx, my) {
    if (this.view.scale < this._korokPathMinScale() || !this.enabled.has('seed')) return null;
    const tol = 12 / this.view.scale;
    let best = null, bd = 1e18;
    for (const p of this.KOROK_PATHS) {
      const pts = p.path;
      for (let i = 1; i < pts.length; i++) {
        const d = this._segDist(mx, my, pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]);
        if (d <= tol && d < bd) { bd = d; best = p; }
      }
    }
    if (!best) return null;
    const idx = this.byId.get(best.id);
    return idx == null ? null : this.markers[idx];
  }

  /* 龙轨迹命中：支持命中起点龙头像（优先）以及主线/leadIn 折线，返回 { dragon, route } 增强对象 */
  _hitDragonPath(mx, my) {
    if (!window.BOTW_SETTINGS.s.dragonPath || !this.DRAGON_PATHS.length) return null;
    const tol = 10 / this.view.scale;
    const iconTol = 18 / this.view.scale;
    let best = null, bd = 1e18;
    for (const p of this.DRAGON_PATHS) {
      const routes = (Array.isArray(p.routes) && p.routes.length)
        ? p.routes
        : (p.segments || (p.points ? [p.points] : [])).map((pts, i) => ({
            id: (p.id || p.color) + '_' + i, points: pts, closed: false, start: i === 0 ? p.start : null
          }));
      for (const rt of routes) {
        if (rt.start) {
          const di = Math.hypot(mx - rt.start[0], my - rt.start[1]);
          if (di <= iconTol && di * 0.5 < bd) {
            bd = di * 0.5;
            best = { dragon: p, route: rt };
          }
        }
        const testLine = (pts) => {
          if (!Array.isArray(pts) || pts.length < 2) return;
          for (let i = 1; i < pts.length; i++) {
            const d = this._segDist(mx, my, pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]);
            if (d <= tol && d < bd) {
              bd = d;
              best = { dragon: p, route: rt };
            }
          }
        };
        testLine(rt.points);
        testLine(rt.leadIn);
      }
    }
    return best ? Object.assign({}, best.dragon, { _route: best.route }) : null;
  }

  /* ---------- 龙详情卡片（中英双语 · 可拖拽 · PC/手机双端适配） ---------- */
  _dragonMeta(dragonId) {
    const MAP = {
      dinraal: {
        icon: 'assets/icons/icons_46.png?v=3',
        accent: '#ee6040',
        elem: { zh: '火', en: 'Fire' },
        prereq: {
          zh: '完成「访问英帕」',
          en: 'Complete "Seek Out Impa"',
          questKey: 'main_04',
          questZh: '访问英帕',
          questEn: 'Seek Out Impa',
          beforeZh: '完成「', afterZh: '」',
          beforeEn: 'Complete "', afterEn: '"'
        },
        line1: { zh: '塔邦挞大桥，早上 6:00-7:00', en: 'Tabantha Bridge, 6:00–7:00 AM' },
        line2: { zh: '奥尔汀大化石，早 / 晚', en: 'Eldin Great Skeleton, AM / PM' },
        tip: {
          zh: '建议穿耐火套装或喝耐火药（耐火 LV2）',
          en: 'Equip Flamebreaker armor or Fireproof Elixir (Flame Guard Lv2).'
        },
        drops: [
          { zh: '犄角碎片', en: 'Shard of Dinraal\'s Horn', partZh: '头部龙角', partEn: 'Horn' },
          { zh: '牙齿碎片', en: 'Shard of Dinraal\'s Fang', partZh: '嘴部 / 獠牙', partEn: 'Mouth / Fang' },
          { zh: '爪子', en: 'Dinraal\'s Claw', partZh: '四肢龙爪', partEn: 'Claw' },
          { zh: '鳞片', en: 'Dinraal\'s Scale', partZh: '身体任意部位', partEn: 'Body' }
        ]
      },
      farosh: {
        icon: 'assets/icons/icons_48.png?v=3',
        accent: '#e8be40',
        elem: { zh: '雷', en: 'Electric' },
        prereq: {
          zh: '完成「访问英帕」',
          en: 'Complete "Seek Out Impa"',
          questKey: 'main_04',
          questZh: '访问英帕',
          questEn: 'Seek Out Impa',
          beforeZh: '完成「', afterZh: '」',
          beforeEn: 'Complete "', afterEn: '"'
        },
        line1: { zh: '乌拉伊特湖，早上 5:00', en: 'Riola Spring, 5:00 AM' },
        line2: { zh: '海利亚湖，早上 6:00-7:00', en: 'Lake Hylia, 6:00–7:00 AM' },
        tip: {
          zh: '建议穿橡胶套装、雷鸣头盔或喝麻痹防护药',
          en: 'Equip Rubber armor, Thunder Helm, or Electro Elixir.'
        },
        drops: [
          { zh: '犄角碎片', en: 'Shard of Farosh\'s Horn', partZh: '头部龙角', partEn: 'Horn' },
          { zh: '牙齿碎片', en: 'Shard of Farosh\'s Fang', partZh: '嘴部 / 獠牙', partEn: 'Mouth / Fang' },
          { zh: '爪子', en: 'Farosh\'s Claw', partZh: '四肢龙爪', partEn: 'Claw' },
          { zh: '鳞片', en: 'Farosh\'s Scale', partZh: '身体任意部位', partEn: 'Body' }
        ]
      },
      naydra: {
        icon: 'assets/icons/icons_47.png?v=3',
        accent: '#58a8f0',
        elem: { zh: '冰', en: 'Ice' },
        prereq: {
          zh: '净化智慧之泉怨念（吉塔·萨米神庙）',
          en: 'Free Naydra at Spring of Wisdom (The Spring of Wisdom)',
          questKey: 'shrine_24',
          questZh: '吉塔·萨米神庙',
          questEn: 'The Spring of Wisdom',
          beforeZh: '净化智慧之泉怨念（', afterZh: '）',
          beforeEn: 'Free Naydra at Spring of Wisdom (', afterEn: ')'
        },
        line1: { zh: '拉聂尔神道东口，早上 6:00-7:00', en: 'Lanayru East Gate, 6:00–7:00 AM' },
        line2: { zh: '每日跨 0:00 重置', en: 'Daily spawn resets at midnight' },
        tip: {
          zh: '建议穿防寒套装或喝暖暖药（耐寒 LV2）',
          en: 'Equip cold-resistant armor or Spicy Elixir (Cold Resistance Lv2).'
        },
        drops: [
          { zh: '犄角碎片', en: 'Shard of Naydra\'s Horn', partZh: '头部龙角', partEn: 'Horn' },
          { zh: '牙齿碎片', en: 'Shard of Naydra\'s Fang', partZh: '嘴部 / 獠牙', partEn: 'Mouth / Fang' },
          { zh: '爪子', en: 'Naydra\'s Claw', partZh: '四肢龙爪', partEn: 'Claw' },
          { zh: '鳞片', en: 'Naydra\'s Scale', partZh: '身体任意部位', partEn: 'Body' }
        ]
      }
    };
    return MAP[dragonId] || MAP.farosh;
  }

  _closeDragonCard() {
    if (this._dragonCardEl && this._dragonCardEl.parentNode) {
      this._dragonCardEl.parentNode.removeChild(this._dragonCardEl);
    }
    this._dragonCardEl = null;
    this._dragonCardState = null;
    this._dragonCardDragged = false;
    if (this._selectedDragonRouteId) {
      this._selectedDragonRouteId = null;
      this.draw();
    }
  }

  _showDragonCard(drHit, sx, sy) {
    if (!drHit) return;
    const routes = Array.isArray(drHit.routes) && drHit.routes.length ? drHit.routes : [];
    const route = drHit._route || routes[0];
    if (!route) return;
    // 清理普通选中状态，避免两张卡片叠在一起
    this._selectMarker(null);
    if (this.matSel != null) this._selectMaterial(null);
    this._fireBlankClose();

    this._selectedDragonRouteId = route.id;
    this._dragonCardState = { dragon: drHit, route, sx, sy };
    if (!this._dragonCardEl) {
      const el = document.createElement('div');
      el.className = 'dlg-popup';
      el.id = 'dragonCard';
      el.addEventListener('click', ev => ev.stopPropagation());
      el.addEventListener('mousedown', ev => ev.stopPropagation());
      el.addEventListener('touchstart', ev => ev.stopPropagation(), { passive: true });
      document.body.appendChild(el);
      this._dragonCardEl = el;
      this._dragonCardDragged = false;
    }
    this._renderDragonCard();
    this._positionDragonCard(sx, sy);
    this.draw();
  }

  _renderDragonCard() {
    const el = this._dragonCardEl;
    const st = this._dragonCardState;
    if (!el || !st) return;
    const { dragon, route } = st;
    const isEn = !!(window.I18N && window.I18N.getLang() === 'en');
    this._dragonCardLang = isEn ? 'en' : 'zh';
    const meta = this._dragonMeta(dragon.id || dragon.color);
    const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const dName = isEn ? (dragon.en || dragon.name) : dragon.name;
    const elemLabel = isEn ? meta.elem.en : meta.elem.zh;
    const routes = Array.isArray(dragon.routes) ? dragon.routes : [route];
    const lenKm = (route.lengthM / 1000).toFixed(1) + ' km';
    const altTxt = route.altRange ? (route.altRange[0] + ' ~ ' + route.altRange[1] + ' m') : '-';
    const typeTxt = route.closed ? (isEn ? 'Closed loop' : '闭合环线') : (isEn ? 'Open path' : '开放航线');
    const sg = route.startGame ? ('X ' + Math.round(route.startGame[0]) + ' · Z ' + Math.round(route.startGame[2]) + ' · Y ' + Math.round(route.startGame[1])) : '';

    const tabsHtml = routes.length > 1
      ? '<div class="dlg-tabs">' + routes.map(rt =>
          '<button type="button" class="dlg-tab' + (rt.id === route.id ? ' active' : '') + '" data-rt="' + esc(rt.id) + '">' +
          esc(isEn ? (rt.en || rt.name) : rt.name) + '</button>'
        ).join('') + '</div>'
      : '<div class="dlg-subroute">' + esc(isEn ? (route.en || route.name) : route.name) + '</div>';

    const dropsHtml = meta.drops.map(d =>
      '<div class="dlg-drop-row"><span class="dlg-drop-k">' + esc(isEn ? d.en : d.zh) + '</span>' +
      '<span class="dlg-drop-v">' + esc(isEn ? d.partEn : d.partZh) + '</span></div>'
    ).join('');

    const prereqHtml = (meta.prereq && meta.prereq.questKey)
      ? esc(isEn ? meta.prereq.beforeEn : meta.prereq.beforeZh) +
        '<a href="#" class="co-link dlg-prereq-link" data-qk="' + esc(meta.prereq.questKey) +
        '" title="' + (isEn ? 'Click to view quest' : '点击查看任务详情') + '">' +
        esc(isEn ? meta.prereq.questEn : meta.prereq.questZh) + '</a>' +
        esc(isEn ? meta.prereq.afterEn : meta.prereq.afterZh)
      : esc(isEn ? meta.prereq.en : meta.prereq.zh);

    el.innerHTML =
      '<div class="dlg-card-head">' +
        '<span class="dlg-chip" style="border-color:' + meta.accent + '66;color:' + meta.accent + ';">' +
          '<span class="dlg-chip-dot" style="background:' + meta.accent + ';"></span>' +
          esc(isEn ? 'Dragon Path · Official Rail' : '龙飞行轨迹 · 官方轨道') +
        '</span>' +
        '<button type="button" class="dlg-card-close" aria-label="' + (isEn ? 'Close' : '关闭') + '">&times;</button>' +
      '</div>' +
      '<div class="dlg-name-row">' +
        '<img src="' + esc(meta.icon) + '" alt="' + esc(dName) + '">' +
        '<span class="dlg-card-name">' + esc(dName) + '</span>' +
        '<button type="button" class="dlg-next-btn" title="' + (isEn ? 'Next dragon' : '切换下一条龙') + '">' + (isEn ? 'Next ›' : '下一条 ›') + '</button>' +
        '<span class="dlg-elem" style="border-color:' + meta.accent + '66;color:' + meta.accent + ';">' + esc(elemLabel) + '</span>' +
      '</div>' +
      tabsHtml +
      '<div class="dlg-stats">' +
        '<div class="dlg-stat"><span class="dlg-stat-k">' + (isEn ? 'Length' : '总长') + '</span><span class="dlg-stat-v">' + esc(lenKm) + '</span></div>' +
        '<div class="dlg-stat"><span class="dlg-stat-k">' + (isEn ? 'Altitude' : '高度') + '</span><span class="dlg-stat-v">' + esc(altTxt) + '</span></div>' +
        '<div class="dlg-stat"><span class="dlg-stat-k">' + (isEn ? 'Type' : '形态') + '</span><span class="dlg-stat-v">' + esc(typeTxt) + '</span></div>' +
      '</div>' +
      ((typeof route.turnIndex === 'number' && route.turnIndex > 0)
        ? '<div class="dlg-leg">' +
            '<span><i style="background:#f5d259"></i>' + (isEn ? 'Outbound (South)' : '去程（南下）') + '</span>' +
            '<span><i style="background:#b57a1c"></i>' + (isEn ? 'Return (North)' : '返程（北上）') + '</span>' +
          '</div>'
        : '') +
      (sg ? '<div class="dlg-row dlg-start-row">' +
        '<span class="dlg-row-label">' + (isEn ? 'Start' : '起点') + '</span>' +
        '<div class="dlg-row-body fd-num">' +
          '<a href="#" class="co-link dlg-coord-link" title="' + (isEn ? 'Click to locate' : '点击定位到起点') + '">' + esc(sg) + '</a>' +
        '</div></div>' : '') +
      '<div class="dlg-row">' +
        '<span class="dlg-row-label">' + (isEn ? 'Drops' : '掉落') + '</span>' +
        '<div class="dlg-row-body">' + dropsHtml + '</div>' +
      '</div>' +
      '<div class="dlg-row">' +
        '<span class="dlg-row-label">' + (isEn ? 'Prereq' : '前置') + '</span>' +
        '<div class="dlg-row-body">' + prereqHtml + '</div>' +
      '</div>' +
      '<div class="dlg-row">' +
        '<span class="dlg-row-label dlg-row-label-2l">' + (isEn ? 'Best<br>Spots' : '推荐<br>刷点') + '</span>' +
        '<div class="dlg-row-body dlg-mech">' +
          '<div class="dlg-mech-line">' + esc(isEn ? meta.line1.en : meta.line1.zh) + '</div>' +
          '<div class="dlg-mech-line">' + esc(isEn ? meta.line2.en : meta.line2.zh) + '</div>' +
        '</div>' +
      '</div>' +
      '<div class="dlg-row">' +
        '<span class="dlg-row-label">' + (isEn ? 'Tip' : '提示') + '</span>' +
        '<div class="dlg-row-body dlg-tip-val">' + esc(isEn ? meta.tip.en : meta.tip.zh) + '</div>' +
      '</div>' +
      '<div class="dlg-row">' +
        '<span class="dlg-row-label">' + (isEn ? 'Note' : '注意') + '</span>' +
        '<div class="dlg-row-body dlg-note-val">' + esc(isEn
          ? 'If not spawning after resting, look away for a few seconds; if stuck, reload or warp far away to reset.'
          : '若火堆后未刷，不看刷点转开视角等数秒；龙卡住不刷时，可读档或传送远点重置。') + '</div>' +
      '</div>';

    const closeBtn = el.querySelector('.dlg-card-close');
    if (closeBtn) closeBtn.addEventListener('click', ev => { ev.stopPropagation(); this._closeDragonCard(); });
    const nextBtn = el.querySelector('.dlg-next-btn');
    if (nextBtn) nextBtn.addEventListener('click', ev => {
      ev.stopPropagation();
      if (!this.DRAGON_PATHS.length) return;
      const curId = dragon.id || dragon.color;
      const idx = this.DRAGON_PATHS.findIndex(x => (x.id || x.color) === curId);
      const nextDr = this.DRAGON_PATHS[(idx + 1) % this.DRAGON_PATHS.length];
      const nextRt = (Array.isArray(nextDr.routes) && nextDr.routes[0]) || null;
      if (!nextRt) return;
      this._selectedDragonRouteId = nextRt.id;
      this._dragonCardState.dragon = nextDr;
      this._dragonCardState.route = nextRt;
      this._renderDragonCard();
      if (nextRt.start) {
        const sc = Math.min(Math.max(this.view.scale, 0.14), this.maxScale || 1.5);
        this.setView(this.w / 2 - nextRt.start[0] * sc, this.h / 2 - nextRt.start[1] * sc, sc);
        this._onViewChange && this._onViewChange();
      } else {
        this.draw();
      }
    });
    const locLink = el.querySelector('.dlg-coord-link');
    if (locLink) locLink.addEventListener('click', ev => {
      ev.preventDefault();
      ev.stopPropagation();
      if (route.start) {
        const sc = Math.min(Math.max(this.view.scale, 0.25), this.maxScale || 1.5);
        this.setView(this.w / 2 - route.start[0] * sc, this.h / 2 - route.start[1] * sc, sc);
        this._onViewChange && this._onViewChange();
      }
    });
    el.querySelectorAll('.dlg-prereq-link').forEach(link => {
      link.addEventListener('click', ev => {
        ev.preventDefault();
        ev.stopPropagation();
        const qk = link.getAttribute('data-qk');
        if (!qk || !window.QuestPanel || typeof window.QuestPanel.openCard !== 'function') return;
        this._closeDragonCard();
        window.QuestPanel.openCard(qk);
      });
    });
    el.querySelectorAll('.dlg-tab').forEach(btn => {
      btn.addEventListener('click', ev => {
        ev.stopPropagation();
        const tid = btn.getAttribute('data-rt');
        const nextRt = routes.find(r => r.id === tid);
        if (!nextRt) return;
        this._selectedDragonRouteId = nextRt.id;
        this._dragonCardState.route = nextRt;
        this._renderDragonCard();
        if (nextRt.start) {
          const sc = Math.min(Math.max(this.view.scale, 0.14), this.maxScale || 1.5);
          this.setView(this.w / 2 - nextRt.start[0] * sc, this.h / 2 - nextRt.start[1] * sc, sc);
          this._onViewChange && this._onViewChange();
        } else {
          this.draw();
        }
      });
    });

    // 整卡任意非交互区域可拖拽（对齐全站卡片交互约定），补 setPointerCapture 防丢焦
    this._bindWholeCardDrag(el, () => { this._dragonCardDragged = true; });
  }

  _bindWholeCardDrag(el, onStart) {
    if (!el || el._dragBound) return;
    el._dragBound = true;
    el.addEventListener('pointerdown', ev => {
      if (window.innerWidth <= 640) return;
      if (ev.button != null && ev.button !== 0) return;
      if (ev.target && ev.target.closest && ev.target.closest('button, a, input, select, textarea')) return;
      ev.stopPropagation();
      const r = el.getBoundingClientRect();
      if (onStart) onStart();
      el.classList.add('dragged');
      el.style.left = Math.round(r.left) + 'px';
      el.style.top = Math.round(r.top) + 'px';
      const sx0 = ev.clientX, sy0 = ev.clientY, ol = r.left, ot = r.top;
      try { if (el.setPointerCapture) el.setPointerCapture(ev.pointerId); } catch (err) {}
      const onMove = (me) => {
        const nx = Math.max(8, Math.min(ol + me.clientX - sx0, window.innerWidth - r.width - 8));
        const ny = Math.max(8, Math.min(ot + me.clientY - sy0, window.innerHeight - r.height - 8));
        el.style.left = Math.round(nx) + 'px';
        el.style.top = Math.round(ny) + 'px';
      };
      const onUp = (ue) => {
        try { if (el.releasePointerCapture) el.releasePointerCapture(ue.pointerId); } catch (err) {}
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    });
  }

  _closeDragonDropCard() {
    if (this._dragonDropCardEl && this._dragonDropCardEl.parentNode) {
      this._dragonDropCardEl.parentNode.removeChild(this._dragonDropCardEl);
    }
    this._dragonDropCardEl = null;
  }

  _showDragonDropCard(dd, sx, sy) {
    if (!dd) return;
    if (this._dragonCardEl) this._closeDragonCard();
    this._selectMarker(null);
    if (this.matSel != null) this._selectMaterial(null);
    this._fireBlankClose();
    const isEn = !!(window.I18N && window.I18N.getLang() === 'en');
    const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const gx = Math.round((dd[0] - 12000) / 2), gz = Math.round((dd[1] - 10000) / 2), gy = dd[2];
    const dnMap = isEn
      ? { farosh: 'Farosh', dinraal: 'Dinraal', naydra: 'Naydra' }
      : { farosh: '费罗龙', dinraal: '奥尔龙', naydra: '聂尔龙' };
    const colMap = { farosh: '#e8be40', dinraal: '#ee6040', naydra: '#58a8f0' };
    const coordTxt = window.fmtCoord ? window.fmtCoord(gx, gz, gy) : ('X ' + gx + ' · Z ' + gz + ' · Y ' + gy);
    const copyVal = gx + ', ' + gz + ', ' + gy;
    const accent = colMap[dd[3]] || '#e8be40';

    let el = this._dragonDropCardEl;
    if (!el) {
      el = document.createElement('div');
      el.className = 'dlg-popup dlg-drop-card';
      el.id = 'dragonDropCard';
      el.addEventListener('click', ev => ev.stopPropagation());
      el.addEventListener('mousedown', ev => ev.stopPropagation());
      el.addEventListener('touchstart', ev => ev.stopPropagation(), { passive: true });
      document.body.appendChild(el);
      this._dragonDropCardEl = el;
      this._bindWholeCardDrag(el, () => { el._dragged = true; });
    }
    el._dragged = false;
    el.innerHTML =
      '<div class="dlg-card-head">' +
        '<span class="dlg-chip" style="border-color:' + accent + '66;color:' + accent + ';">' +
          '<span class="dlg-chip-dot" style="background:' + accent + ';"></span>' +
          esc((isEn ? 'Dragon Drop · ' : '龙掉落点 · ') + (dnMap[dd[3]] || dd[3])) +
        '</span>' +
        '<button type="button" class="dlg-card-close" aria-label="' + (isEn ? 'Close' : '关闭') + '">&times;</button>' +
      '</div>' +
      '<div class="dlg-row" style="border-top:none;padding-top:2px;">' +
        '<span class="dlg-row-label">' + (isEn ? 'Coord' : '坐标') + '</span>' +
        '<div class="dlg-row-body fd-num dlg-coord-inline">' +
          '<a href="#" class="co-link dd-loc" title="' + (isEn ? 'Click to locate' : '点击定位') + '">' + esc(coordTxt) + '</a>' +
          '<button type="button" class="dlg-copy-btn">' + (isEn ? 'Copy' : '复制') + '</button>' +
        '</div>' +
      '</div>';

    el.querySelector('.dlg-card-close').addEventListener('click', ev => { ev.stopPropagation(); this._closeDragonDropCard(); });
    el.querySelector('.dd-loc').addEventListener('click', ev => {
      ev.preventDefault(); ev.stopPropagation();
      const sc = Math.min(Math.max(this.view.scale, 0.35), this.maxScale || 1.5);
      this.setView(this.w / 2 - dd[0] * sc, this.h / 2 - dd[1] * sc, sc);
      this._onViewChange && this._onViewChange();
    });
    const cpBtn = el.querySelector('.dlg-copy-btn');
    cpBtn.addEventListener('click', ev => {
      ev.stopPropagation();
      const done = () => { cpBtn.textContent = isEn ? 'Copied' : '已复制'; setTimeout(() => { cpBtn.textContent = isEn ? 'Copy' : '复制'; }, 1200); };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(copyVal).then(done).catch(done);
      else done();
    });

    if (window.innerWidth <= 640) {
      el.classList.add('mobile-sheet'); el.style.left = ''; el.style.top = '';
    } else {
      el.classList.remove('mobile-sheet');
      const cr = this.canvas.getBoundingClientRect();
      const w = el.offsetWidth || 276, h = el.offsetHeight || 96;
      let x = cr.left + sx + 16, y = cr.top + sy - h * 0.5;
      if (x + w + 12 > window.innerWidth) x = cr.left + sx - w - 16;
      el.style.left = Math.round(Math.max(12, Math.min(x, window.innerWidth - w - 12))) + 'px';
      el.style.top = Math.round(Math.max(12, Math.min(y, window.innerHeight - h - 12))) + 'px';
    }
  }

  _positionDragonCard(sx, sy) {
    const el = this._dragonCardEl;
    if (!el || this._dragonCardDragged) return;
    if (window.innerWidth <= 640) {
      el.classList.add('mobile-sheet');
      el.style.left = '';
      el.style.top = '';
      return;
    }
    el.classList.remove('mobile-sheet');
    const cr = this.canvas.getBoundingClientRect();
    const w = el.offsetWidth || 336;
    const h = el.offsetHeight || 380;
    let x = cr.left + sx + 18;
    let y = cr.top + sy - h * 0.45;
    if (x + w + 12 > window.innerWidth) x = cr.left + sx - w - 18;
    x = Math.max(12, Math.min(x, window.innerWidth - w - 12));
    y = Math.max(12, Math.min(y, window.innerHeight - h - 12));
    el.style.left = Math.round(x) + 'px';
    el.style.top = Math.round(y) + 'px';
  }

  /* 点到线段距离（地图坐标） */
  _segDist(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1, dy = y2 - y1;
    const len2 = dx * dx + dy * dy;
    let t = len2 ? ((px - x1) * dx + (py - y1) * dy) / len2 : 0;
    t = Math.max(0, Math.min(1, t));
    const qx = x1 + t * dx, qy = y1 + t * dy;
    return Math.hypot(px - qx, py - qy);
  }

  /* ---------- 克洛格挑战起点第二标记（v1.1.1） ---------- */
  // 懒建索引：BOTW_KOROKS 里有 has_start_diff 的条目 -> {start, mk, color, no}
  _buildKorokStarts() {
    if (this._korokStarts) return;
    this._korokStarts = new Map();
    if (typeof BOTW_KOROKS === 'undefined' || !BOTW_KOROKS.items) return;
    const colors = window.KOROK_TYPE_COLORS || {};
    const byId = new Map();
    for (const mk of this.markers) if (mk.cat === 'seed') byId.set(mk.id, mk);
    for (const k of BOTW_KOROKS.items) {
      if (!k.has_start_diff || !k.start) continue;
      const mk = byId.get(k.id);
      if (!mk) continue;
      this._korokStarts.set(k.id, {
        start: k.start, mk, no: k.no, type_cn: k.type_cn,
        color: colors[k.type] || '#9aa5a0',
      });
    }
  }

  _drawKorokStarts(ctx, vis) {
    const scale = this.view.scale;
    if (scale < 0.2) return;              // 全局小视图不画，避免 168 条连线盖住地图；放大到找克洛格的尺度才显示
    this._buildKorokStarts();
    if (!this._korokStarts || !this._korokStarts.size) return;
    const { w, h } = this;
    ctx.save();
    for (const mk of vis) {
      if (mk.cat !== 'seed') continue;
      const ks = this._korokStarts.get(mk.id);
      if (!ks) continue;
      const [kx, ky] = this.m2s(ks.start);
      if (kx < -40 || ky < -40 || kx > w + 40 || ky > h + 40) continue;
      const [sx, sy] = this.m2s(mk.px);
      // 收获点 → 起点 虚线连线（类型色，低透明）
      ctx.globalAlpha = 0.4;
      ctx.strokeStyle = ks.color;
      ctx.lineWidth = 1.3;
      ctx.setLineDash([4, 4]);
      ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(kx, ky); ctx.stroke();
      ctx.setLineDash([]);
      // 起点：类型色菱形 + 深色描边（随缩放 3~8px）
      const r = Math.min(Math.max(3 * scale * 20, 2.6), 8);
      ctx.globalAlpha = 0.95;
      ctx.beginPath();
      ctx.moveTo(kx, ky - r); ctx.lineTo(kx + r * 0.75, ky); ctx.lineTo(kx, ky + r); ctx.lineTo(kx - r * 0.75, ky);
      ctx.closePath();
      ctx.fillStyle = ks.color;
      ctx.fill();
      ctx.strokeStyle = 'rgba(8,12,8,.92)';
      ctx.lineWidth = 1.2;
      ctx.stroke();
      // 深缩放时标注"起点"
      if (scale >= 0.8) {
        ctx.globalAlpha = 1;
        ctx.font = '600 10px "PingFang SC","Microsoft YaHei",sans-serif';
        ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
        ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(8,12,8,.85)';
        ctx.strokeText('起点', kx, ky - r - 2);
        ctx.fillStyle = ks.color;
        ctx.fillText('起点', kx, ky - r - 2);
      }
    }
    ctx.restore();
  }

  /* 点击起点第二标记 → 选中对应克洛格（同 hitTest 容差） */
  _hitKorokStart(mx, my) {
    if (this.view.scale < 0.2) return null;   // 与绘制阈值同步：小视图不画也不响应
    if (!this.enabled.has('seed')) return null;
    this._buildKorokStarts();
    if (!this._korokStarts || !this._korokStarts.size) return null;
    const tol = 12 / this.view.scale;
    let best = null, bd = 1e18;
    for (const ks of this._korokStarts.values()) {
      const dx = ks.start[0] - mx, dy = ks.start[1] - my;
      if (Math.abs(dx) <= tol && Math.abs(dy) <= tol) {
        const d = dx * dx + dy * dy;
        if (d < bd) { bd = d; best = ks.mk; }
      }
    }
    return best;
  }

  /* 逻辑图层键：16 个 DLC 神庙拆到独立开关 shrine_dlc（数据仍保持 mk.cat='shrine'，零破坏存档/搜索/统计） */
  _layerKey(mk) {
    return (mk.cat === 'shrine' && mk.extra && mk.extra.is_dlc) ? 'shrine_dlc' : mk.cat;
  }

  /* 标记图形：优先绘制游戏内图标，缺失时回退矢量 */
  _glyph(ctx, mk, x, y, size, done) {
    const cfg = CAT_CFG[this._layerKey(mk)] || CAT_CFG[mk.cat] || CAT_CFG.sidequest;
    const isFinalMem = mk.cat === 'memory' && mk.extra && mk.extra.tier === 'final';
    const img = (cfg.icon && !isFinalMem) ? this._getIcon(cfg.icon) : null;
    // 敌人图标分级（v1.4.3）：全图/省区用色点，放大后逐步显示全尺寸图标，避免密集重叠
    const _e = this._enemyIconScale(mk.cat);
    ctx.save();
    if (_e && _e.dot) {
      ctx.globalAlpha = done ? .45 : .92;
      ctx.fillStyle = cfg.color;
      ctx.beginPath();
      ctx.arc(x, y, _e.dot / 2, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      return;
    }
    if (done) ctx.globalAlpha = .65;
    if (img && img.complete && img.naturalWidth > 0) {
      let iw = cfg.isz ? cfg.isz[0] : size;
      let ih = cfg.isz ? cfg.isz[1] : size;
      if (_e) { iw = ih = _e.px; }   // 敌人分级尺寸
      ctx.drawImage(img, x - iw / 2, y - ih / 2, iw, ih);
      ctx.restore();
      if (done && window.CardLayout && window.CardLayout.doneCheck) {
        // V1.8.0 全站统一完成标记：0.65 透明 + 右上角圆底白勾（存档=绿 / 手动=蓝）
        window.CardLayout.doneCheck(ctx, x + iw / 2 - 5, y - ih / 2 + 5, 7, this._mkDoneSrc(mk) === 'manual');
      }
      return;
    }
    const color = cfg.color, shape = cfg.shape;
    const r = size / 2;
    if (done) {
      ctx.fillStyle = '#7a8a7a';
      ctx.strokeStyle = '#9fb09f';
    } else {
      ctx.fillStyle = color;
      ctx.strokeStyle = '#fff';
    }
    ctx.lineWidth = Math.max(1, size * .12);
    ctx.beginPath();
    switch (shape) {
      case 'shrine': { // 菱形
        ctx.moveTo(x, y - r); ctx.lineTo(x + r * .85, y); ctx.lineTo(x, y + r); ctx.lineTo(x - r * .85, y);
        ctx.closePath(); ctx.fill(); ctx.stroke();
        if (!done) { // 内部小菱形
          ctx.fillStyle = '#ffffff';
          ctx.beginPath(); ctx.moveTo(x, y - r * .42); ctx.lineTo(x + r * .36, y); ctx.lineTo(x, y + r * .42); ctx.lineTo(x - r * .36, y);
          ctx.closePath(); ctx.fill();
        }
        break;
      }
      case 'tower': { // 塔：三角顶 + 方身
        ctx.moveTo(x, y - r); ctx.lineTo(x + r * .62, y - r * .15); ctx.lineTo(x + r * .38, y + r); ctx.lineTo(x - r * .38, y + r); ctx.lineTo(x - r * .62, y - r * .15);
        ctx.closePath(); ctx.fill(); ctx.stroke();
        break;
      }
      case 'beast': { // 神兽：圆 + 外环
        ctx.arc(x, y, r * .72, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        ctx.beginPath(); ctx.arc(x, y, r * .34, 0, Math.PI * 2);
        ctx.fillStyle = done ? '#7a8a7a' : '#ffffff'; ctx.fill();
        break;
      }
      case 'lab': { // 研究所：烧瓶
        ctx.moveTo(x - r * .45, y - r); ctx.lineTo(x + r * .45, y - r); ctx.lineTo(x + r * .15, y - r * .1);
        ctx.lineTo(x + r * .15, y + r * .55); ctx.lineTo(x + r * .55, y + r * .95); ctx.lineTo(x - r * .55, y + r * .95); ctx.lineTo(x - r * .15, y + r * .55); ctx.lineTo(x - r * .15, y - r * .1);
        ctx.closePath(); ctx.fill(); ctx.stroke();
        break;
      }
      case 'memory': { // 回忆：圆内小方（照片）；最终回忆 #17：金色五角星
        if (isFinalMem) { // 金色五角星（外 r，内 r*.42）
          ctx.beginPath();
          for (let k = 0; k < 10; k++) {
            const ang = -Math.PI / 2 + k * Math.PI / 5;
            const rad = k % 2 === 0 ? r : r * .42;
            const px2 = x + Math.cos(ang) * rad, py2 = y + Math.sin(ang) * rad;
            if (k === 0) ctx.moveTo(px2, py2); else ctx.lineTo(px2, py2);
          }
          ctx.closePath(); ctx.fill(); ctx.stroke();
          break;
        }
        ctx.arc(x, y, r * .8, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        ctx.fillStyle = done ? '#7a8a7a' : '#26302a';
        ctx.fillRect(x - r * .3, y - r * .3, r * .6, r * .6);
        ctx.strokeRect(x - r * .3, y - r * .3, r * .6, r * .6);
        break;
      }
      case 'house': {
        ctx.moveTo(x, y - r); ctx.lineTo(x + r, y - r * .1); ctx.lineTo(x + r, y + r); ctx.lineTo(x - r, y + r); ctx.lineTo(x - r, y - r * .1);
        ctx.closePath(); ctx.fill(); ctx.stroke();
        ctx.fillStyle = done ? '#7a8a7a' : '#fff';
        ctx.fillRect(x - r * .3, y - r * .2, r * .6, r * .55);
        break;
      }
      case 'shop': {
        ctx.rect(x - r * .85, y - r * .6, r * 1.7, r * 1.6); ctx.fill(); ctx.stroke();
        ctx.fillStyle = done ? '#7a8a7a' : '#fff';
        ctx.fillRect(x - r * .35, y - r * .45, r * .7, r * 1.3);
        break;
      }
      case 'shield': {
        ctx.moveTo(x - r * .8, y - r); ctx.lineTo(x + r * .8, y - r); ctx.lineTo(x + r * .55, y + r * .5); ctx.lineTo(x, y + r); ctx.lineTo(x - r * .55, y + r * .5);
        ctx.closePath(); ctx.fill(); ctx.stroke();
        break;
      }
      case 'dye': {
        ctx.arc(x, y, r * .72, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        ctx.beginPath(); ctx.arc(x, y, r * .3, 0, Math.PI * 2); ctx.fillStyle = done ? '#7a8a7a' : '#fff'; ctx.fill();
        break;
      }
      case 'gem': {
        ctx.moveTo(x, y - r); ctx.lineTo(x + r * .9, y - r * .25); ctx.lineTo(x + r * .5, y + r); ctx.lineTo(x - r * .5, y + r); ctx.lineTo(x - r * .9, y - r * .25);
        ctx.closePath(); ctx.fill(); ctx.stroke();
        break;
      }
      case 'fort': {
        ctx.rect(x - r * .85, y - r * .55, r * 1.7, r * 1.55); ctx.fill(); ctx.stroke();
        ctx.fillStyle = done ? '#7a8a7a' : '#fff';
        ctx.fillRect(x - r * .5, y - r * .35, r * .3, r * .5);
        ctx.fillRect(x + r * .2, y - r * .35, r * .3, r * .5);
        break;
      }
      case 'fountain': {
        ctx.arc(x, y - r * .3, r * .55, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        ctx.beginPath(); ctx.arc(x, y - r * .3, r * .22, 0, Math.PI * 2); ctx.fillStyle = done ? '#7a8a7a' : '#fff'; ctx.fill();
        ctx.strokeRect(x - r * .3, y + r * .25, r * .6, r * .45);
        break;
      }
      case 'statue': {
        ctx.arc(x, y - r * .35, r * .35, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        ctx.fillRect(x - r * .3, y - r * .05, r * .6, r * .75);
        ctx.strokeRect(x - r * .3, y - r * .05, r * .6, r * .75);
        break;
      }
      case 'raft': {
        ctx.fillRect(x - r, y - r * .35, r * 2, r * .5);
        ctx.strokeRect(x - r, y - r * .35, r * 2, r * .5);
        ctx.fillRect(x - r * .1, y - r, r * .2, r * .8);
        break;
      }
      case 'talus': {
        ctx.arc(x, y, r * .8, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        ctx.beginPath(); ctx.arc(x, y, r * .3, 0, Math.PI * 2); ctx.fillStyle = done ? '#7a8a7a' : '#fff'; ctx.fill();
        break;
      }
      case 'hinox': {
        ctx.beginPath(); ctx.arc(x, y, r * .75, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        ctx.beginPath(); ctx.arc(x, y, r * .28, 0, Math.PI * 2); ctx.fillStyle = done ? '#7a8a7a' : '#fff'; ctx.fill();
        break;
      }
      case 'lynel': {
        ctx.moveTo(x, y - r); ctx.lineTo(x + r, y - r * .4); ctx.lineTo(x + r * .6, y + r); ctx.lineTo(x - r * .6, y + r); ctx.lineTo(x - r, y - r * .4);
        ctx.closePath(); ctx.fill(); ctx.stroke();
        ctx.fillStyle = done ? '#7a8a7a' : '#fff';
        ctx.fillRect(x - r * .25, y - r * .5, r * .5, r * .4);
        break;
      }
      case 'molduga': {
        ctx.moveTo(x - r, y); ctx.quadraticCurveTo(x - r * .3, y - r, x, y); ctx.quadraticCurveTo(x + r * .3, y + r, x + r, y);
        ctx.closePath(); ctx.fill(); ctx.stroke();
        break;
      }
      case 'guardian': {
        ctx.arc(x, y, r * .62, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        ctx.strokeStyle = done ? '#9fb09f' : '#fff';
        ctx.lineWidth = Math.max(1, size * .09);
        for (let i = 0; i < 4; i++) {
          const a = i * Math.PI / 2;
          ctx.beginPath(); ctx.moveTo(x + Math.cos(a) * r * .62, y + Math.sin(a) * r * .62);
          ctx.lineTo(x + Math.cos(a) * r * .95, y + Math.sin(a) * r * .95); ctx.stroke();
        }
        ctx.beginPath(); ctx.arc(x, y, r * .22, 0, Math.PI * 2); ctx.fillStyle = done ? '#7a8a7a' : '#fff'; ctx.fill();
        break;
      }
      case 'star': {
        ctx.moveTo(x, y - r);
        for (let i = 0; i < 10; i++) {
          const ang = -Math.PI / 2 + i * Math.PI / 5;
          const rr = i % 2 === 0 ? r : r * .45;
          ctx.lineTo(x + Math.cos(ang) * rr, y + Math.sin(ang) * rr);
        }
        ctx.closePath(); ctx.fill(); ctx.stroke();
        break;
      }
      case 'qmark': {
        ctx.arc(x, y - r * .2, r * .72, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        ctx.fillStyle = done ? '#7a8a7a' : '#26302a';
        ctx.font = `800 ${size * .9}px sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText('?', x, y - r * .15);
        break;
      }
      case 'excl': {
        ctx.arc(x, y, r * .8, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        ctx.strokeStyle = done ? '#9fb09f' : '#fff';
        ctx.lineWidth = Math.max(1, size * .14);
        ctx.beginPath(); ctx.moveTo(x, y - r * .4); ctx.lineTo(x, y + r * .15); ctx.stroke();
        ctx.beginPath(); ctx.arc(x, y + r * .45, Math.max(1.2, size * .1), 0, Math.PI * 2); ctx.stroke();
        break;
      }
      default: { // dot
        ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      }
    }
    ctx.restore();
    if (done && window.CardLayout && window.CardLayout.doneCheck) {
      window.CardLayout.doneCheck(ctx, x + size / 2 - 5, y - size / 2 + 5, 7, this._mkDoneSrc(mk) === 'manual');
    }
  }

  /* ---------- 测量 ---------- */
  _drawMeasure(ctx) {
    if (!this.measurePoints.length) return;
    const pts = this.measurePoints;
    ctx.save();
    ctx.strokeStyle = '#ffd166';
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 5]);
    ctx.beginPath();
    for (let i = 0; i < pts.length; i++) {
      const [sx, sy] = this.m2s(pts[i]);
      if (i === 0) ctx.moveTo(sx, sy); else ctx.lineTo(sx, sy);
    }
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = '#ffd166';
    for (const p of pts) {
      const [sx, sy] = this.m2s(p);
      ctx.beginPath(); ctx.arc(sx, sy, 4, 0, Math.PI * 2); ctx.fill();
    }
    // 分段距离标注
    ctx.font = '11px sans-serif';
    ctx.textAlign = 'center';
    let total = 0;
    for (let i = 1; i < pts.length; i++) {
      const dx = (pts[i][0] - pts[i-1][0]) * 0.5, dy = (pts[i][1] - pts[i-1][1]) * 0.5;
      const seg = Math.sqrt(dx * dx + dy * dy);
      total += seg;
      const mx = (pts[i-1][0] + pts[i][0]) / 2, my = (pts[i-1][1] + pts[i][1]) / 2;
      const [sx, sy] = this.m2s([mx, my]);
      ctx.fillStyle = 'rgba(8,12,8,.8)';
      ctx.strokeStyle = 'rgba(8,12,8,.8)';
      ctx.lineWidth = 3;
      const txt = (seg >= 1000 ? (seg / 1000).toFixed(1) + ' km' : Math.round(seg) + ' m');
      ctx.strokeText(txt, sx, sy - 6);
      ctx.fillStyle = '#ffd166';
      ctx.fillText(txt, sx, sy - 6);
    }
    const [lsx, lsy] = this.m2s(pts[pts.length - 1]);
    const totTxt = '合计 ' + (total >= 1000 ? (total / 1000).toFixed(2) + ' km' : Math.round(total) + ' m');
    ctx.strokeText(totTxt, lsx + 10, lsy - 14);
    ctx.fillStyle = '#fff';
    ctx.fillText(totTxt, lsx + 10, lsy - 14);
    ctx.restore();
  }

  _drawCustom(ctx) {
    for (const mk of this.customMarkers) {
      const [sx, sy] = this.m2s(mk.px);
      ctx.save();
      ctx.fillStyle = mk.color;
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 2;
      const r = 9;
      ctx.beginPath();
      ctx.moveTo(sx, sy + r + 4);
      ctx.arc(sx, sy - r * .2, r, 0, Math.PI * 2);
      ctx.closePath();
      ctx.fill(); ctx.stroke();
      ctx.fillStyle = '#fff';
      ctx.font = '11px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      ctx.strokeStyle = 'rgba(8,12,8,.85)';
      ctx.lineWidth = 3;
      ctx.strokeText(mk.name, sx, sy - r - 4);
      ctx.fillText(mk.name, sx, sy - r - 4);
      ctx.restore();
    }
  }

  /* ---------- 命中测试 ---------- */
  hitTest(sx, sy) {
    const mx = (sx - this.view.x) / this.view.scale, my = (sy - this.view.y) / this.view.scale;
    // 自定义标记优先
    for (let i = this.customMarkers.length - 1; i >= 0; i--) {
      const c = this.customMarkers[i];
      if (Math.abs(c.px[0] - mx) < 12 / this.view.scale && Math.abs(c.px[1] - my) < 12 / this.view.scale) {
        return { custom: c };
      }
    }
    const vis = this._visibleMarkers(50);
    // 屏幕距离优先，同屏距离内选优先级最高的类别
    let best = null, bestOrder = -1, bestDist = 1e18;
    for (const mk of vis) {
      if (!this.enabled.has(this._layerKey(mk))) continue;
      const dx = mk.px[0] - mx, dy = mk.px[1] - my;
      const scrD = Math.hypot(dx, dy) * this.view.scale;
      const size = this._markerScreenSize(mk);
      if (scrD <= 15 + size / 2) {
        const order = CAT_CFG[mk.cat]?.order || 0;
        if (order > bestOrder || (order === bestOrder && scrD < bestDist)) {
          bestOrder = order; bestDist = scrD; best = mk;
        }
      }
    }
    const mhit = this._matHitTest(mx, my);
    if (mhit) return mhit;
    // V1.6.0 外部图层命中：任务 / 装备点（优先于克洛格轨迹与返回 null）
    for (const fn of this.extHits) {
      const h = fn(mx, my);
      if (h) return { ext: h };
    }
    // 克洛格轨迹（v1.1.4）：点在折线上 → 选中对应克洛格
    if (!best) {
      const pathMk = this._hitKorokPath(mx, my);
      if (pathMk) return { marker: pathMk };
    }
    return best ? { marker: best } : null;
  }

  /* 收集同一点击位置命中的所有标点（用于重叠标点选择列表，各图层互不隐藏） */
  hitTestAll(sx, sy) {
    const mx = (sx - this.view.x) / this.view.scale, my = (sy - this.view.y) / this.view.scale;
    const out = [];
    for (let i = this.customMarkers.length - 1; i >= 0; i--) {
      const c = this.customMarkers[i];
      if (Math.abs(c.px[0] - mx) < 12 / this.view.scale && Math.abs(c.px[1] - my) < 12 / this.view.scale) {
        out.push({ custom: c });
      }
    }
    const vis = this._visibleMarkers(50);
    for (const mk of vis) {
      if (!this.enabled.has(this._layerKey(mk))) continue;
      const dx = mk.px[0] - mx, dy = mk.px[1] - my;
      const scrD = Math.hypot(dx, dy) * this.view.scale;
      const size = this._markerScreenSize(mk);
      if (scrD <= 15 + size / 2) out.push({ marker: mk });
    }
    const mhit = this._matHitTest(mx, my);
    if (mhit) out.push(mhit);
    for (const fn of this.extHits) {
      const h = fn(mx, my);
      if (h) out.push({ ext: h });
    }
    if (!out.length) {
      const pathMk = this._hitKorokPath(mx, my);
      if (pathMk) out.push({ marker: pathMk });
    }
    return out;
  }

  _describeHit(hit) {
    const isEn = (window.I18N && window.I18N.getLang() === 'en');
    if (hit.dragon) {
      const rtName = hit.dragon._route ? (isEn ? (hit.dragon._route.en || hit.dragon._route.name || '') : (hit.dragon._route.name || '')) : '';
      const dName = isEn ? (hit.dragon.en || hit.dragon.name) : hit.dragon.name;
      return { tag: isEn ? 'Dragon' : '龙', name: rtName ? (dName + ' · ' + rtName) : dName, done: false };
    }
    if (hit.custom) {
      return { tag: isEn ? 'Pin' : '标记', name: hit.custom.name || (isEn ? 'Custom Pin' : '自定义标记'), done: false };
    }
    if (hit.marker) {
      const mk = hit.marker;
      const cat = (this.data.categories || []).find(c => c.key === mk.cat);
      const tag = cat ? (isEn ? (cat.en || cat.cn || mk.cat) : (cat.cn || mk.cat)) : mk.cat;
      const name = (window.I18N ? window.I18N.nameOf(mk) : mk.name) || mk.id;
      return { tag, name, done: !!(this._mkDone && this._mkDone(mk)) };
    }
    if (hit.material != null) {
      const mat = this.matById && this.matById.get(hit.material);
      const name = mat ? (isEn ? (mat.en || mat.name) : mat.name) : String(hit.material);
      return { tag: isEn ? 'Mat' : '材料', name, done: false };
    }
    if (hit.ext) {
      const ex = hit.ext;
      if (ex.type === 'quest' && ex.quest) {
        const q = ex.quest;
        const name = isEn ? (q.en || q.name) : q.name;
        const done = !!(window.QuestDone && window.QuestDone.isDone && window.QuestDone.isDone(q.key));
        return { tag: isEn ? 'Quest' : '任务', name, done };
      }
      if (ex.type === 'equip' && ex.equip) {
        const it = ex.equip;
        const name = (window.I18N ? window.I18N.nameOf(it) : it.name) || it.en || it.id;
        const eqD = window.EquipDone || (window.EquipPanel && window.EquipPanel.EquipDone);
        const done = !!(eqD && (eqD.isPointDone ? eqD.isPointDone(it, ex._p) : eqD.isDone(it.id)));
        const tag = it.kind === 'shield' ? (isEn ? 'Shield' : '盾牌') : (it.kind === 'armor' ? (isEn ? 'Armor' : '防具') : (isEn ? 'Weapon' : '武器'));
        return { tag, name, done };
      }
      if (ex.type === 'chest' && (ex.entry || ex.item)) {
        const e = ex.entry || ex;
        const it = e.item || {};
        const rawName = isEn ? (it.en || it.contentCn || it.content) : (it.contentCn || it.en || it.content);
        const name = (e.code ? '#' + e.code + ' ' : '') + (rawName || '');
        const done = !!(window.ChestPanel && window.ChestPanel.isDone && window.ChestPanel.isDone(e.pt));
        return { tag: isEn ? 'Chest' : '宝箱', name, done };
      }
      if (ex.type === 'camp') {
        const name = isEn ? (ex._name_en || (ex.camp && ex.camp.name_en) || ex._name) : (ex._name || '怪物营地');
        return { tag: isEn ? 'Camp' : '营地', name, done: false };
      }
      if (ex.type === 'vm' && ex.item) {
        const name = (isEn ? ex.item.title_en : (ex.item.title_zh || ex.item.title_en)) + ' (' + ex.item.no + ')';
        const done = !!(window.BOTW_VM && typeof window.BOTW_VM.isDone === 'function' && window.BOTW_VM.isDone(ex.item.id));
        return { tag: isEn ? 'Voice Memory' : '声之记忆', name, done };
      }
    }
    return { tag: '•', name: '未知项', done: false };
  }

  _activateHit(hit, sx, sy) {
    if (this._dragonCardEl) this._closeDragonCard();
    if (this._dragonDropCardEl) this._closeDragonDropCard();
    if (hit.dragon) {
      if (this._dragonDropCardEl) this._closeDragonDropCard();
      this._showDragonCard(hit.dragon, sx, sy);
      return;
    }
    if (hit.custom) this._selectCustom(hit.custom);
    else if (hit.material != null) {
      if (hit.cluster != null) this._expandCluster(hit.material, hit.cluster, hit.matPx[0], hit.matPx[1], sx, sy);
      else this._selectMaterial(hit.material, hit.matPx);
    }
    else if (hit.ext && this._onSelect) this._onSelect({ ext: hit.ext });
    else if (hit.marker) this._selectMarker(hit.marker);
  }

  _hideOverlapPicker() {
    const el = document.getElementById('overlapPicker');
    if (el) el.classList.add('hidden');
  }

  _showOverlapPicker(hits, sx, sy) {
    const host = this.canvas && this.canvas.parentElement;
    if (!host) return;
    let el = document.getElementById('overlapPicker');
    if (!el) {
      el = document.createElement('div');
      el.id = 'overlapPicker';
      el.className = 'hidden';
      host.appendChild(el);
    }
    const isEn = (window.I18N && window.I18N.getLang() === 'en');
    const escH = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    let html = '<div class="op-head"><span>' + (isEn ? 'Overlapping items (' + hits.length + ')' : '此处有 ' + hits.length + ' 个重叠标点') + '</span></div>';
    hits.forEach((h, i) => {
      const d = this._describeHit(h);
      html += '<button type="button" class="op-item" data-op-idx="' + i + '">' +
        '<span class="op-tag">' + escH(d.tag) + '</span>' +
        '<span class="op-name">' + escH(d.name) + '</span>' +
        (d.done ? '<span class="op-done">✓</span>' : '') +
        '</button>';
    });
    el.innerHTML = html;
    el.classList.remove('hidden');
    const pw = el.offsetWidth || 220, ph = el.offsetHeight || 120;
    const x = Math.max(10, Math.min(sx + 12, this.w - pw - 10));
    const y = Math.max(10, Math.min(sy - 12, this.h - ph - 10));
    el.style.left = x + 'px';
    el.style.top = y + 'px';
    el.querySelectorAll('.op-item').forEach(btn => {
      btn.addEventListener('click', ev => {
        ev.stopPropagation();
        const idx = +btn.dataset.opIdx;
        this._hideOverlapPicker();
        if (hits[idx]) this._activateHit(hits[idx], sx, sy);
      });
    });
  }

  _handleSelectClick(sx, sy) {
    const hits = this.hitTestAll(sx, sy).slice();
    const m = this.s2m(sx, sy);
    const drHead = this._hitDragonHead(m[0], m[1]);
    if (drHead) {
      // 龙头像绘在普通图标层之上：重叠时放在首位进重叠选择器，绝不吞掉相邻神庙
      hits.unshift({ dragon: drHead });
    }
    if (!hits.length) {
      const dd = this._hitDragonDrop(m[0], m[1]);
      if (dd) {
        this._hideOverlapPicker();
        this._showDragonDropCard(dd, sx, sy);
        return;
      }
      const dr = this._hitDragonPath(m[0], m[1]);
      if (dr) {
        this._hideOverlapPicker();
        if (this._dragonDropCardEl) this._closeDragonDropCard();
        this._showDragonCard(dr, sx, sy);
        return;
      }
      this._hideOverlapPicker();
      if (this._dragonCardEl) this._closeDragonCard();
      if (this._dragonDropCardEl) this._closeDragonDropCard();
      this._selectMarker(null);
      if (this.matSel != null) this._selectMaterial(null);
      this._fireBlankClose();
      return;
    }
    if (hits.length === 1) {
      this._hideOverlapPicker();
      this._activateHit(hits[0], sx, sy);
      return;
    }
    this._showOverlapPicker(hits, sx, sy);
  }

  /* ---------- 事件 ---------- */
  _bindEvents() {
    const cv = this.canvas;
    const self = this;
    let dragging = false, lastX = 0, lastY = 0, downX = 0, downY = 0, moved = 0;

    /* ---------- 触摸：单指拖拽 / 双指捏合缩放 / 双击放大 ---------- */
    const touches = new Map();        // identifier -> {x, y}
    let pinchDist = 0, pinchMid = [0, 0], tDragging = false;
    let tLast = [0, 0], tMoved = 0, tTapAt = 0, tTapX = 0, tTapY = 0;

    function tapSelect(sx, sy) {
      // 轻点 = 与 click 相同的选中逻辑（pin/measure 模式另行处理）
      if (self.mode === 'pin' || self.mode === 'measure') return;
      self._handleSelectClick(sx, sy);
    }

    cv.addEventListener('touchstart', e => {
      e.preventDefault();
      const r = cv.getBoundingClientRect();
      for (const t of e.changedTouches) {
        touches.set(t.identifier, { x: t.clientX - r.left, y: t.clientY - r.top });
      }
      if (touches.size === 1) {
        const pt = [...touches.values()][0];
        tLast = [pt.x, pt.y]; tMoved = 0;
        if (this.mode === 'pin') {
          // 手指落点即放置标记
          const m = this.s2m(pt.x, pt.y);
          if (m[0] >= 0 && m[1] >= 0 && m[0] <= this.MW && m[1] <= this.MH) {
            if (this._onPinClick) this._onPinClick(pt.x, pt.y, [Math.round(m[0]), Math.round(m[1])]);
          }
        } else if (this.mode === 'measure') {
          const m = this.s2m(pt.x, pt.y);
          this.measurePoints.push([Math.max(0, Math.min(this.MW, m[0])), Math.max(0, Math.min(this.MH, m[1]))]);
          this.draw();
        } else {
          tDragging = true;
        }
      } else if (touches.size === 2) {
        tDragging = false;
        const [a, b] = [...touches.values()];
        pinchDist = Math.hypot(a.x - b.x, a.y - b.y);
        pinchMid = [(a.x + b.x) / 2, (a.y + b.y) / 2];
      }
    }, { passive: false });

    cv.addEventListener('touchmove', e => {
      e.preventDefault();
      const r = cv.getBoundingClientRect();
      for (const t of e.changedTouches) {
        if (touches.has(t.identifier)) {
          touches.set(t.identifier, { x: t.clientX - r.left, y: t.clientY - r.top });
        }
      }
      if (touches.size >= 2) {
        const [a, b] = [...touches.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        const mid = [(a.x + b.x) / 2, (a.y + b.y) / 2];
        if (pinchDist > 0 && d > 0) this.zoomAt(mid[0], mid[1], d / pinchDist);
        this.view.x += (mid[0] - pinchMid[0]);
        this.view.y += (mid[1] - pinchMid[1]);
        pinchDist = d; pinchMid = mid;
        this._onViewChange && this._onViewChange();
        this.draw();
      } else if (touches.size === 1 && tDragging) {
        const pt = [...touches.values()][0];
        const dx = pt.x - tLast[0], dy = pt.y - tLast[1];
        tMoved += Math.abs(dx) + Math.abs(dy);
        this.view.x += dx; this.view.y += dy;
        tLast = [pt.x, pt.y];
        this._onViewChange && this._onViewChange();
        this.draw({ dynamicOnly: true });
      }
    }, { passive: false });

    cv.addEventListener('touchend', e => {
      e.preventDefault();
      const now = Date.now();
      const r = cv.getBoundingClientRect();
      let tapPt = null;
      for (const t of e.changedTouches) {
        if (touches.has(t.identifier)) tapPt = touches.get(t.identifier);
        touches.delete(t.identifier);
      }
      if (touches.size === 0) {
        if (tDragging && tMoved < 8 && tapPt) {
          // 未拖动 = 轻点：双击放大 or 单击选中
          if (now - tTapAt < 320 && Math.hypot(tapPt.x - tTapX, tapPt.y - tTapY) < 24) {
            this.zoomAt(tapPt.x, tapPt.y, 1.8);
            this._onViewChange && this._onViewChange();
            tTapAt = 0;
          } else {
            tTapAt = now; tTapX = tapPt.x; tTapY = tapPt.y;
            setTimeout(() => { tTapAt = 0; }, 340);
            tapSelect(tapPt.x, tapPt.y);
          }
        }
        if (tDragging) {
          tDragging = false;
          if (tMoved > 8) this._onViewChange && this._onViewChange();
        }
        pinchDist = 0;
      }
    }, { passive: false });

    cv.addEventListener('touchcancel', () => {
      touches.clear(); tDragging = false; pinchDist = 0;
    }, { passive: true });

    cv.addEventListener('mousedown', e => {
      if (e.button !== 0) return;
      const r = cv.getBoundingClientRect();
      const sx = e.clientX - r.left, sy = e.clientY - r.top;
      if (this.mode === 'measure') {
        const m = this.s2m(sx, sy);
        this.measurePoints.push([Math.max(0, Math.min(this.MW, m[0])), Math.max(0, Math.min(this.MH, m[1]))]);
        this.draw();
        return;
      }
      if (this.mode === 'pin') {
        const m = this.s2m(sx, sy);
        if (m[0] >= 0 && m[1] >= 0 && m[0] <= this.MW && m[1] <= this.MH) {
          if (this._onPinClick) this._onPinClick(sx, sy, [Math.round(m[0]), Math.round(m[1])]);
        }
        return;
      }
      dragging = true; moved = 0;
      downX = e.clientX; downY = e.clientY;
      lastX = e.clientX; lastY = e.clientY;
      cv.classList.add('dragging');
    });

    window.addEventListener('mousemove', e => {
      const r = cv.getBoundingClientRect();
      const sx = e.clientX - r.left, sy = e.clientY - r.top;
      if (dragging) {
        moved += Math.abs(e.clientX - lastX) + Math.abs(e.clientY - lastY);
        this.view.x += (e.clientX - lastX);
        this.view.y += (e.clientY - lastY);
        lastX = e.clientX; lastY = e.clientY;
        this._updateHoverName(sx, sy, true);
        this._fireHoverExt(null);
        this.draw({ dynamicOnly: true });
      } else {
        // 如果鼠标在侧栏、卡片、弹窗等 UI 层上方，不触发地图点位悬停，防止遮挡阅读
        if (e.target !== cv) {
          const hadHover = !!(this.hover || this.hoverMat || this.hoverDragon || this.hoverDragonDrop || this.hoverExt);
          this.hover = null;
          this.hoverMat = null;
          this.hoverDragon = null;
          this.hoverDragonDrop = null;
          if (this.hoverExt) {
            this.hoverExt = null;
            for (const fn of this.extHoverHooks) { try { fn(null); } catch (err) {} }
          }
          if (this._onHover) this._onHover(null);
          this._updateHoverName(sx, sy, true);
          if (hadHover && this.mode === 'browse') this.draw();
          return;
        }
        // 悬停 + 坐标读数
        const m = this.s2m(sx, sy);
        if (this._onCoord) this._onCoord(this.gameCoord(m), m);
        const hit = this.mode === 'browse' ? this.hitTest(sx, sy) : null;
        this.hover = hit && hit.marker ? hit.marker : null;
        // v1.4.0：材料悬停名字提示（聚合簇不提示；hit.material 是材料 id，需解析成材料对象）
        this.hoverMat = (hit && hit.material != null && hit.cluster == null && this.MATS)
          ? (this.MATS.materials[hit.material] || null) : null;
        // 龙掉落点 / 龙轨迹悬停名字提示（标记/材料命中时不干扰）
        this.hoverDragonDrop = (!this.hover && !this.hoverMat) ? this._hitDragonDrop(m[0], m[1]) : null;
        this.hoverDragon = (!this.hover && !this.hoverMat && !this.hoverDragonDrop)
          ? (this._hitDragonHead(m[0], m[1]) || this._hitDragonPath(m[0], m[1])) : null;
        if (this._onHover) this._onHover(this.hover);
        // V1.6.1 调整5：ext hover 预览——复用已有 hit（零额外遍历），仅变化时通知
        this._hoverSX = sx; this._hoverSY = sy;
        const ext = (hit && hit.ext) || null;
        const prev = this.hoverExt;
        const same = prev && ext && prev._r === ext._r && prev._p === ext._p;
        if ((!!prev) !== (!!ext) || !same) {
          this.hoverExt = ext;
          for (const fn of this.extHoverHooks) { try { fn(ext); } catch (err) {} }
        }
        this._updateHoverName(sx, sy);
        if (this.mode === 'browse') this.draw();
      }
    });

    window.addEventListener('mouseup', () => {
      if (!dragging) return;
      dragging = false;
      cv.classList.remove('dragging');
      this._onViewChange && this._onViewChange();
    });

    cv.addEventListener('click', e => {
      if (this.mode !== 'browse') return;
      if (moved > 6) return; // 拖拽后不触发点击
      const r = cv.getBoundingClientRect();
      this._handleSelectClick(e.clientX - r.left, e.clientY - r.top);
    });

    cv.addEventListener('wheel', e => {
      e.preventDefault();
      const r = cv.getBoundingClientRect();
      const sx = e.clientX - r.left, sy = e.clientY - r.top;
      const factor = e.deltaY < 0 ? 1.22 : 1 / 1.22;
      this.zoomAt(sx, sy, factor);
      this._onViewChange && this._onViewChange();
    }, { passive: false });

    cv.addEventListener('dblclick', e => {
      if (this.mode === 'measure') {
        if (this.measurePoints.length >= 2) {
          // 结束测量：保留折线展示，切回浏览模式
          this.mode = 'browse';
          this.canvas.classList.remove('measuring');
          this._onModeChange && this._onModeChange('browse');
          this.draw();
        }
        return;
      }
      const r = cv.getBoundingClientRect();
      this.zoomAt(e.clientX - r.left, e.clientY - r.top, 1.8);
      this._onViewChange && this._onViewChange();
    });

    window.addEventListener('keydown', e => {
      if (e.key === 'Escape') {
        if (this._dragonDropCardEl) { this._closeDragonDropCard(); }
        else if (this._dragonCardEl) { this._closeDragonCard(); }
        else if (this.mode === 'measure' && this.measurePoints.length) { this.measurePoints = []; this.draw(); }
        else if (this.mode !== 'browse') { this.setMode('browse'); }
        else if (this.measurePoints.length) { this.measurePoints = []; this.draw(); }
      }
    });
  }

  setMode(mode) {
    this.mode = mode;
    this.canvas.classList.toggle('measuring', mode === 'measure');
    this.canvas.classList.toggle('pinning', mode === 'pin');
    if (mode === 'measure') this.measurePoints = []; // 进入测量时清空旧折线
    this.draw();
    this._onModeChange && this._onModeChange(mode);
  }

  addCustomMarker(name, color, px) {
    const mk = { id: 'custom_' + Date.now(), name: name || '标记', color: color || '#ff5252', px: [Math.round(px[0]), Math.round(px[1])] };
    this.customMarkers.push(mk);
    this._onCustomChange();
    this.draw();
    return mk;
  }

  _selectMarker(mk) {
    this.selected = mk || null;
    this._onSelect && this._onSelect(mk ? { marker: mk } : null);
    if (mk) this.draw();
  }
  _selectCustom(mk) {
    this._onSelect && this._onSelect({ custom: mk });
  }

  _onCustomChange() { /* ui 覆盖 */ }

  /* ================= 材料追踪层（v1.1.0） ================= */

  /* 材料索引：entry 查找 + 每材料点列表（用于高亮/搜索/详情） */
  _buildMatIndex() {
    const ms = this.MATS.materials;
    for (const m of ms) this.matByEntry[m.entry] = m;
    const pts = this.MATS.points;
    this.matPointsBy = new Array(ms.length);
    for (let i = 0; i < pts.length; i += 3) {
      const id = pts[i], px = pts[i + 1], py = pts[i + 2];
      (this.matPointsBy[id] = this.matPointsBy[id] || []).push([px, py]);
    }
  }

  /* 预加载 74 个材料图标（app/assets/materials/<entry>.webp） */
  _loadMatIcons() {
    if (!this.MATS) return;
    const seen = new Set();
    for (const m of this.MATS.materials) {
      if (seen.has(m.entry)) continue;
      seen.add(m.entry);
      const img = new Image();
      img.onload = () => this.draw();
      img.src = 'assets/materials/' + m.entry + '.webp';
      this.matIcons[m.entry] = img;
    }
  }

  /* Supercluster 坐标归一化：地图像素 → [lng,lat]（lat 压到 ±85 防 mercator 爆） */
  _pxLng(px) { return (px / this.MW) * 360 - 180; }
  _pyLat(py) { return (py / this.MH) * 170 - 85; }
  _lngPx(lng) { return (lng + 180) / 360 * this.MW; }
  _latPy(lat) { return (lat + 85) / 170 * this.MH; }

  /* 屏幕 scale → supercluster zoom（0=最聚合 … 16=全单点） */
  _mapZoom() {
    const s = Math.max(0.03, this.view.scale);
    return Math.max(0, Math.min(16, Math.log2(s / 0.03) * 2.84));
  }
  _unmapZoom(ez) { return 0.03 * Math.pow(2, ez / 2.84); }

  /* 点击聚合点：以点击点为中心放大到 supercluster 建议 zoom，自动散开 */
  _expandCluster(materialId, clusterId, mx, my, sx, sy) {
    const ez = this._getClusterer(materialId).getClusterExpansionZoom(clusterId);
    const newScale = Math.min(this.maxScale, this._unmapZoom(ez) * 1.1);
    this.view.x = sx - mx * newScale;
    this.view.y = sy - my * newScale;
    this.view.scale = newScale;
    this.draw();
  }

  /* 懒加载：每种材料一个 Supercluster 实例，首次勾选时建立并缓存 */
  _getClusterer(id) {
    if (this.matClusters[id]) return this.matClusters[id];
    const pts = this.matPointsBy[id] || [];
    const feats = pts.map((pt) => ({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [this._pxLng(pt[0]), this._pyLat(pt[1])] },
      properties: { id: id }
    }));
    const c = new Supercluster({ radius: 52, maxZoom: 16, minZoom: 0, nodeSize: 64 });
    c.load(feats);  // 此版 load 直接接受 features 数组
    this.matClusters[id] = c;
    return c;
  }

  /* 材料图标：官方 StockItem 缩略图（按需加载），缺失时回退类目色圆点 */
  _matIcon(ctx, id, sx, sy, size) {
    const m = this.MATS.materials[id];
    let img = this.matIcons[m.entry];
    if (!img) {
      img = new Image();
      img.onload = () => this._scheduleDraw();
      img.src = 'assets/materials/' + m.entry + '.webp';
      this.matIcons[m.entry] = img;
    }
    if (img && img.complete && img.naturalWidth > 0) {
      ctx.drawImage(img, sx - size / 2, sy - size / 2, size, size);
    } else {
      const cfg = MAT_CAT_CFG[m.cat] || {};
      ctx.beginPath();
      ctx.arc(sx, sy, size / 2, 0, Math.PI * 2);
      ctx.fillStyle = cfg.color || '#888';
      ctx.fill();
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
  }

  /* 数量徽标：小圆角底 + 数字 */
  _matBadge(ctx, sx, sy, n) {
    const t = String(n);
    ctx.font = '700 10px sans-serif';
    const tw = ctx.measureText(t).width;
    const bw = Math.max(16, tw + 8), bh = 13;
    const x = sx - bw / 2, y = sy - bh / 2;
    ctx.fillStyle = 'rgba(10,14,10,.88)';
    this._roundRect(ctx, x, y, bw, bh, 6);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,.55)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = '#fff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(t, sx, y + bh / 2 + 0.5);
  }

  /* 材料层主绘制（Supercluster）：每种启用材料各自聚合，互不混合 */
  _drawMaterials(ctx) {
    if (!this.MATS || this.matIds.size === 0) return;
    const z = this._mapZoom();
    const pad = 60;
    const x0 = Math.max(0, (-pad - this.view.x) / this.view.scale);
    const y0 = Math.max(0, (-pad - this.view.y) / this.view.scale);
    const x1 = Math.min(this.MW, (this.w + pad - this.view.x) / this.view.scale);
    const y1 = Math.min(this.MH, (this.h + pad - this.view.y) / this.view.scale);
    const bbox = [this._pxLng(x0), this._pyLat(y0), this._pxLng(x1), this._pyLat(y1)];
    for (const id of this.matIds) {
      const feats = this._getClusterer(id).getClusters(bbox, z);
      for (const f of feats) {
        const [lng, lat] = f.geometry.coordinates;
        const px = this._lngPx(lng), py = this._latPy(lat);
        const [sx, sy] = this.m2s([px, py]);
        if (sx < -60 || sy < -60 || sx > this.w + 60 || sy > this.h + 60) continue;
        const isCl = !!f.properties.cluster;
        const size = (id === this.matSel) ? 36 : (isCl ? 30 : 26);
        this._matIcon(ctx, id, sx, sy, size);
        if (isCl) this._matBadge(ctx, sx, sy - size / 2 - 9, f.properties.point_count);
      }
    }
  }

  /* 选中材料高亮（v1.4.0 移除）：不再绘制白色描边环，仅图标放大（见 _drawMaterials size 36） */

  /* 材料层命中测试（Supercluster）：查各启用材料当前 zoom 的簇/点，屏幕距离最近者 */
  _matHitTest(mx, my) {
    if (!this.MATS || this.matIds.size === 0) return null;
    const z = this._mapZoom();
    const R = 44 / this.view.scale;  // 屏幕命中半径 44px → 世界
    const bbox = [this._pxLng(mx - R), this._pyLat(my - R), this._pxLng(mx + R), this._pyLat(my + R)];
    let best = null, bestD = 26;
    for (const id of this.matIds) {
      const feats = this._getClusterer(id).getClusters(bbox, z);
      for (const f of feats) {
        const [lng, lat] = f.geometry.coordinates;
        const px = this._lngPx(lng), py = this._latPy(lat);
        const d = Math.hypot(px - mx, py - my) * this.view.scale;
        if (d <= bestD) {
          bestD = d;
          best = { material: id, matPx: [px, py], cluster: f.properties.cluster ? f.properties.cluster_id : null };
        }
      }
    }
    return best;
  }

  /* 选中材料（id=null 取消）：通知 UI 显示材料详情卡 */
  _selectMaterial(id, matPx) {
    this.matSel = (id != null) ? id : null;
    if (this._onSelect) {
      this._onSelect(id != null ? { material: this.MATS.materials[id], matPx: matPx || null } : null);
    }
    this.draw();
  }

  /* V1.6.1 调整5：强制通知 ext hover 变化（拖拽开始 / 移出地图时调用） */
  _fireHoverExt(ext) {
    if (!this.hoverExt && !ext) return;
    this.hoverExt = ext;
    for (const fn of this.extHoverHooks) { try { fn(ext); } catch (err) {} }
  }

  /* ---------- 悬停名称条（V1.6.1）：地图左上角统一显示当前悬停目标名称 ----------
     取代原先「材料/龙跟随光标浮层」+「任务/装备/宝箱悬停弹卡」两套机制：
     悬停只报名字，详情走点击。 */
  _catCn(cat) {
    if (!this._catCnMap) {
      this._catCnMap = {};
      const cats = (this.data && this.data.categories) || [];
      for (const c of cats) this._catCnMap[c.key] = c;
    }
    const c = this._catCnMap[cat];
    if (!c) return '';
    if (window.I18N && window.I18N.getLang() === 'en') {
      return c.en || c.cn || '';
    }
    return c.cn || c.en || '';
  }

  /* 当前悬停对象的「类别 + 名称」；无悬停返回 null */
  _hoverLabel() {
    const isEn = window.I18N && window.I18N.getLang() === 'en';
    const mk = this.hover, mat = this.hoverMat, dr = this.hoverDragon, ex = this.hoverExt;
    if (mk) {
      const mkKind = (isEn && mk.cat === 'seed') ? 'Korok' : this._catCn(mk.cat);
      const mkName = window.I18N ? window.I18N.nameOf(mk) : (mk.en || mk.cn || mk.name || '');
      return {
        kind: mkKind,
        name: mkName
      };
    }
    if (mat) return {
      kind: isEn ? 'Material' : '材料',
      name: (window.I18N ? window.I18N.nameOf(mat) : (isEn ? (mat.en || mat.cn || mat.name || '') : (mat.cn || mat.name || mat.en || '')))
    };
    if (this.hoverDragonDrop) {
      const dd = this.hoverDragonDrop;
      const gx = Math.round((dd[0] - 12000) / 2), gz = Math.round((dd[1] - 10000) / 2), gy = dd[2];
      const coordTxt = window.fmtCoord ? window.fmtCoord(gx, gz, gy) : ('X ' + gx + ' · Z ' + gz + ' · Y ' + gy);
      return {
        kind: isEn ? 'Drop' : '掉落点',
        name: coordTxt
      };
    }
    if (dr) {
      const baseName = window.I18N ? window.I18N.nameOf(dr) : (isEn ? (dr.en || dr.name || dr.cn || '') : (dr.name || dr.cn || dr.en || ''));
      const rtName = dr._route ? (isEn ? (dr._route.en || dr._route.name || '') : (dr._route.name || '')) : '';
      return {
        kind: isEn ? 'Dragon' : '龙',
        name: rtName ? (baseName + ' · ' + rtName) : baseName
      };
    }
    if (ex) {
      if (ex.type === 'quest' && ex.quest) return {
        kind: isEn ? 'Quest' : '任务',
        name: (window.I18N ? window.I18N.nameOf(ex.quest) : (isEn ? (ex.quest.en || ex.quest.name || '') : (ex.quest.name || ex.quest.en || '')))
      };
      if (ex.type === 'equip' && ex.equip) return {
        kind: isEn ? 'Equipment' : '装备',
        name: (window.I18N ? window.I18N.nameOf(ex.equip) : (isEn ? (ex.equip.en || ex.equip.name || '') : (ex.equip.name || ex.equip.en || '')))
      };
      if (ex.type === 'chest' && ex.item) {
        const chName = isEn ? (ex.item.en || ex.item.contentCn || ex.item.content || '') : (ex.item.contentCn || ex.item.en || ex.item.content || '');
        return {
          kind: isEn ? 'Chest' : '宝箱',
          name: chName
        };
      }
      if (ex.type === 'camp' && (ex.camp || ex._name)) return {
        kind: isEn ? 'Camp' : '营地',
        name: isEn ? (ex._name_en || (ex.camp && ex.camp.name_en) || ex._name) : ex._name
      };
      if (ex.type === 'vm' && ex.item) return {
        kind: isEn ? 'Voice Memory' : '声之记忆',
        name: (isEn ? ex.item.title_en : (ex.item.title_zh || ex.item.title_en)) + ' (' + ex.item.no + ')'
      };
    }
    return null;
  }

  /* sx,sy = 命中点（canvas 内坐标，与 #mapArea 同坐标系）。
     名称条浮在图标正上方：水平居中于图标，底边离图标 16px；顶部放不下翻到下方；
     左右夹取在地图区内，绝不越界。 */
  _updateHoverName(sx, sy, forceHide) {
    if (!this.hnEl) this.hnEl = document.getElementById('hoverName');
    if (!this.hnEl) return;
    const lab = forceHide ? null : this._hoverLabel();
    if (!lab || !lab.name || this.mode !== 'browse') { this.hnEl.classList.add('hidden'); return; }
    const k = this.hnEl.querySelector('.hn-kind');
    const n = this.hnEl.querySelector('.hn-name');
    if (k) k.textContent = lab.kind || '';
    if (n) n.textContent = lab.name;
    this.hnEl.classList.remove('hidden');
    const w = this.hnEl.offsetWidth || 120, h = this.hnEl.offsetHeight || 26;
    const ax = (sx == null) ? this.w / 2 : sx, ay = (sy == null) ? this.h / 2 : sy;
    let left = ax - w / 2;
    let top = ay - h - 16;
    if (top < 6) top = ay + 20;                                     // 上方放不下 → 翻到下方
    left = Math.max(6, Math.min(left, Math.max(6, this.w - w - 6)));
    top = Math.max(6, Math.min(top, Math.max(6, this.h - h - 6)));
    this.hnEl.style.left = Math.round(left) + 'px';
    this.hnEl.style.top = Math.round(top) + 'px';
  }
}
