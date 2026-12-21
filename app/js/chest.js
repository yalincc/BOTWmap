/* ============================================================
 * 旷野之息互动地图 · 宝箱板块（V1.6.1 调整 i）
 * ------------------------------------------------------------
 * 宝箱为与任务/装备/探索收集平级的顶级大类（lg-group 标准形态，
 * 插在探索收集组之前），三条平级子行：普通宝箱 / DLC 宝箱 / 大师模式宝箱。
 *   - 普通宝箱 = items[].pts 第三元素不以 _Aoc/_Aoc_long/_Collabo 结尾（1167 点）
 *   - DLC 宝箱 = 第三元素以 _Aoc/_Aoc_long/_Collabo 结尾（27 点）
 *   - 大师模式宝箱 = items[].hardPts（118 点）
 * 数据 = data/chests.js（BOTW_CHESTS）；坐标均为像素坐标，直接画
 *   （禁止 px=(x+6000)*2 游戏坐标逆变换——会越界）。
 * 绘制/命中条件 = 三子开关独立（localStorage botwmap.chestLayers.v1={normal,dlc,hard}）。
 * 点击宝箱点 → #chestCard（内容物中文名 / DLC 归属徽章 / 类型 / 坐标 / 数量）。
 *
 * ★ 与地图引擎隔离：map.js 零改动；探索收集组的 treasure 行由本模块 DOM 手术移除。
 * ★ ui.js 的 ext 命中分发只认 quest/equip：本模块包装 map._onSelect 拦截
 *   {type:'chest'}（不能丢）。
 * ★ 存档同步（V1.6.3）：save_upload.js 反查 chest_save.js 命中已开宝箱 →
 *   ChestSync.loadSave 注入存档完成集；isDone = 存档 ∪ 手动标记。
 * ============================================================ */
(function () {
  'use strict';

  /* ---------- 数据 ---------- */
  var CHESTS = (typeof BOTW_CHESTS !== 'undefined' && BOTW_CHESTS.items) ? BOTW_CHESTS.items : [];
  var CHEST_TYPE_CN = (typeof BOTW_CHESTS !== 'undefined' && BOTW_CHESTS.chestTypeCn) ? BOTW_CHESTS.chestTypeCn : {};

  /* ---------- 触发型宝箱（非常驻：需 NPC / 任务 / 动物触发才在游戏里生成） ----------
   * 数据 = data/chest_trigger.js（BOTW_CHEST_TRIGGER），键 = "px,py" 一位小数，与 chests.js 点位同格式。
   * 生成器 source/build_chest_trigger.js 断言：45 条全部命中 chests.js 点位 + 全部有存档 flag。
   * 为什么要标注：这类宝箱游戏不预生成，玩家走到点位上什么都没有（磁力/静止均无反应），
   *   不说明就等于「地图骗人」。典型：湿地驿站蛋白石（x927,z278）需喂狗才刨出来。 */
  var TRIGGER = (typeof BOTW_CHEST_TRIGGER !== 'undefined' && BOTW_CHEST_TRIGGER.points) ? BOTW_CHEST_TRIGGER.points : {};

  /* 文案口径（老大 2026-10-29 实机：喂苹果）。改措辞只动这张表，勿散落到渲染处。
     未实机核实的机制不编造细节，统一「触发后才出现」+ 待核实标注。 */
  var TRIGGER_HOW = {
    dog: {
      zh: function (t) { return '跟随「' + t.place + '」的狗：喂它苹果，它会跑去刨出这个宝箱（埋在地里）'; },
      en: function (t) { return 'Follow the dog at ' + (t.placeEn || t.place) + ' — feed it an apple and it digs this chest up (buried)'; }
    },
    dlc: {
      zh: function () { return 'DLC 埋藏：读「传闻杂志 EX」/ 米斯科的 EX 日志后才出现'; },
      en: function () { return 'Appears after reading the EX journal rumours (DLC buried treasure)'; }
    },
    dlc_pad: {
      zh: function () { return '英杰诗篇（DLC）推进后才出现（机制待实机核实）'; },
      en: function () { return 'Appears during The Champions\' Ballad (DLC) — exact trigger unverified'; }
    },
    collabo: {
      zh: function () { return '异度神剑2 联动内容激活后才出现（流星坠落点）'; },
      en: function () { return 'Appears via the Xenoblade 2 collab (shooting-star fall)'; }
    },
    tree: {
      zh: function (t) { return '「' + t.place + '」大树触发后才出现（机制待实机核实）'; },
      en: function (t) { return 'Appears at the great tree in ' + (t.placeEn || t.place) + ' — exact trigger unverified'; }
    },
    ichigeki: {
      zh: function () { return 'DLC2「英杰们的诗篇」一击之剑试炼期间在营地出现'; },
      en: function () { return 'Appears at the monster camp during DLC2 The Champions\' Ballad (One-Hit Obliterator trial)'; }
    },
    story_fallback: {
      zh: function () { return '【保底宝箱】初期在木屋给老人做料理或登上海利亚山顶对话直接赠送；若未取得，完成初始台地四神庙获得滑翔伞、老人消失后，此宝箱才会在木屋内生成'; },
      en: function () { return '[Fallback Chest] Initially gifted by the Old Man via spicy meat & seafood fry cooking or speaking to him atop Mount Hylia; if missed, this chest spawns inside the cabin only after obtaining the Paraglider (Old Man departs)'; }
    },
    wild_set: {
      zh: function () { return '【全神庙终极奖励】通关全部 120 座神庙后，前往遗忘神殿女神像前才会生成（旷野之勇者套装）'; },
      en: function () { return '[120 Shrines Ultimate Reward] Only spawns before the Goddess Statue in the Forgotten Temple after completing all 120 shrines (Cap/Tunic/Trousers of the Wild)'; }
    },
    bug_unreachable: {
      zh: function () { return '⚠️ 不可到达 Bug 宝箱（任天堂官方穿模掉入地底，常规流程无法获取）'; },
      en: function () { return '⚠️ Unreachable Bug Chest (clipped deep underground in vanilla game)'; }
    }
  };

  function triggerKey(p) {
    if (!p) return null;
    /* 与生成器同口径：一位小数直拼（整数不带 .0，如 "8916,6477.4"） */
    return (Math.round(p[0] * 10) / 10) + ',' + (Math.round(p[1] * 10) / 10);
  }
  function triggerOf(p) { return TRIGGER[triggerKey(p)] || null; }
  function isEnLang() { return !!(window.I18N && window.I18N.getLang && window.I18N.getLang() === 'en'); }
  /* 卡片正文一行；无触发信息返回 null */
  function triggerHow(p) {
    var t = triggerOf(p);
    if (!t) return null;
    var f = TRIGGER_HOW[t.kind];
    if (!f) return null;
    return isEnLang() ? f.en(t) : f.zh(t);
  }
  /* 列表 / chip 用的短标签（equip.js 复用） */
  function triggerShort(p) {
    var t = triggerOf(p);
    if (!t) return null;
    if (t.kind === 'dog') return isEnLang() ? ('Dug up by the ' + (t.placeEn || 'stable') + ' dog') : ('狗狗宝箱（' + t.place + '）');
    var m = {
      dlc: ['DLC 埋藏（触发才出现）', 'DLC buried (triggered)'],
      dlc_pad: ['英杰诗篇（触发才出现）', "Champions' Ballad (triggered)"],
      collabo: ['联动流星（触发才出现）', 'Collab meteor (triggered)'],
      tree: ['大树宝箱（触发才出现）', 'Tree chest (triggered)'],
      ichigeki: ['一击之剑（触发才出现）', 'One-Hit Obliterator (triggered)'],
      story_fallback: ['保底生成（老人离开后）', 'Fallback (after Old Man departs)'],
      wild_set: ['全神庙通关奖励', '120 Shrines Reward'],
      bug_unreachable: ['⚠️ 不可到达 Bug 宝箱', '⚠️ Unreachable Bug']
    }[t.kind];
    return m ? (isEnLang() ? m[1] : m[0]) : null;
  }

  /* 判断宝箱是否埋在地下（需磁力抓取拉出） */
  function isChestInGround(entry) {
    if (!entry) return false;
    if (entry.inGround || entry.IsInGround) return true;
    var p = entry.pt || entry;
    if (p) {
      if (p.inGround || p.IsInGround || p[3] === 1 || p[3] === true) return true;
      var k = triggerKey(p);
      if (k) {
        var tr = triggerOf(p);
        if (tr && (tr.inGround || tr.IsInGround)) return true;
        if (typeof BOTW_CHESTS !== 'undefined' && BOTW_CHESTS.inGround && BOTW_CHESTS.inGround[k]) return true;
      }
    }
    return false;
  }

  window.ChestTrigger = { get: triggerOf, how: triggerHow, short: triggerShort, isInGround: isChestInGround };

  /* contentCn 为 null 的中文名兜底（chests.js 数据缺口） */
  var CN_FALLBACK = {
    GameRomHorseReins_10: '古代缰绳',
    GameRomHorseSaddle_10: '古代马鞍',
    IceArrow: '冰箭',
    PutRupee_Gold: '金卢比 (300)',
    PutRupee_Silver: '银卢比 (100)',
    PutRupee_Purple: '紫卢比 (50)',
    PutRupee_Red: '红卢比 (20)'
  };

  /* 三子分组：过滤天然互斥（自检断言两两零重叠）+ V1.8.0 稳定编号体系（N-0001 / D-001 / M-001） */
  var normalList = [], dlcList = [], hardList = [];
  CHESTS.forEach(function (it) {
    (it.pts || []).forEach(function (p) {
      var t = p[2] || '';
      if (t.indexOf('_Aoc') >= 0 || t.indexOf('_Collabo') >= 0) dlcList.push({ item: it, pt: p, hard: false, sub: 'dlc' });
      else normalList.push({ item: it, pt: p, hard: false, sub: 'normal' });
    });
    (it.hardPts || []).forEach(function (p) {
      hardList.push({ item: it, pt: p, hard: true, sub: 'hard' });
    });
  });
  var SUB = { normal: normalList, dlc: dlcList, hard: hardList };
  var SUB_ORDER = ['normal', 'dlc', 'hard'];
  var SUB_NAME = { normal: '普通宝箱', dlc: 'DLC 宝箱', hard: '大师模式宝箱' };
  var SUB_COLOR = { normal: '#f4b942', dlc: '#f97316', hard: '#ef4444' };
  var CHEST_BY_CODE = {};
  var CHEST_BY_PT = {};
  var CHEST_SEARCH = [];
  var globalSeq = 0;
  SUB_ORDER.forEach(function (sub) {
    var list = SUB[sub];
    for (var i = 0; i < list.length; i++) {
      var e = list[i];
      globalSeq++;
      var numStr = String(globalSeq);
      while (numStr.length < 4) numStr = '0' + numStr;
      e.seqIdx = i;
      e.code = numStr;
      CHEST_BY_CODE[numStr] = e;
      var pk = Math.round(e.pt[0]) + ',' + Math.round(e.pt[1]) + (e.hard ? ':h' : '');
      CHEST_BY_PT[pk] = e;
      var cname = e.item.contentCn || CN_FALLBACK[e.item.content] || e.item.en || e.item.content || '';
      CHEST_SEARCH.push({
        code: e.code,
        sub: sub,
        entry: e,
        name: cname,
        en: e.item.en || '',
        searchName: e.code + ' ' + cname,
        catCn: SUB_NAME[sub],
        catEn: sub === 'hard' ? 'Master Mode Chest' : (sub === 'dlc' ? 'DLC Chest' : 'Normal Chest'),
        px: e.pt
      });
    }
  });
  window.__chestSearch = CHEST_SEARCH;
  function findEntry(entry) {
    if (!entry) return null;
    if (entry.code) {
      var c = String(entry.code).replace(/\D/g, '');
      while (c.length > 0 && c.length < 4) c = '0' + c;
      if (CHEST_BY_CODE[c]) return CHEST_BY_CODE[c];
    }
    if (entry.pt) {
      var pk = Math.round(entry.pt[0]) + ',' + Math.round(entry.pt[1]) + (entry.hard ? ':h' : '');
      if (CHEST_BY_PT[pk]) return CHEST_BY_PT[pk];
    }
    return entry;
  }

  /* 内容物 → DLC 归属（徽章依据）：
     DLC1 = 幻影171 / 魔吉拉172头 / 米多娜173头 / 汀空174 / 克洛格面具176头 / 传送标记器；
     DLC2 = 蓝色大虾175上 / 罗维奥177头 / 藏特178头 / 近卫兵179 / 幻影盖侬180 / 古代缰绳马鞍；
     联动 = 打捞员185；特典 = 它的衬衫170；红宝石/炸弹箭 → ''（通用 DLC，归属待确认） */
  function attrOf(content) {
    if (!content) return '';
    if (/^Armor_17[1234]/.test(content)) return 'DLC1';
    if (content === 'Armor_176_Head') return 'DLC1';
    if (content === 'Obj_WarpDLC') return 'DLC1';
    if (content === 'Armor_175_Upper') return 'DLC2';
    if (/^Armor_17[789]|^Armor_180|GameRomHorse(Reins|Saddle)_10/.test(content)) return 'DLC2';
    if (/^Armor_185_/.test(content)) return '联动';
    if (content === 'Armor_170_Upper') return '特典';
    return '';
  }

  function cnName(it) {
    return it.contentCn || CN_FALLBACK[it.content] || it.en || it.content;
  }

  function getSubName(sub) {
    if (window.I18N && window.I18N.t) {
      return window.I18N.t('chest.sub.' + sub, SUB_NAME[sub] || sub);
    }
    return SUB_NAME[sub] || sub;
  }

  function chestTypeName(code) {
    var cn = CHEST_TYPE_CN[code] || code || '—';
    if (window.I18N && window.I18N.getLang() === 'en') {
      var enDict = {
        '木宝箱': 'Wooden Chest',
        '铁宝箱': 'Iron Chest',
        '铁宝箱（固定）': 'Iron Chest (Fixed)',
        '铁宝箱（触发才出现）': 'Iron Chest (triggered)',
        '石宝箱': 'Stone Chest',
        '石宝箱（固定）': 'Stone Chest (Fixed)',
        '英杰诗篇宝箱': "Champions' Ballad Chest",
        '英杰诗篇宝箱（触发才出现）': "Champions' Ballad Chest (triggered)",
        'DLC 埋藏宝箱（触发才出现）': 'DLC Buried Chest (triggered)',
        '联动宝箱': 'Collab Chest',
        '联动宝箱（触发才出现）': 'Collab Chest (triggered)',
        '大树宝箱': 'Tree Chest',
        '大树宝箱（触发才出现）': 'Tree Chest (triggered)',
        '希卡宝箱': 'Sheikah Chest',
        '赌博宝箱': 'Gambling Chest',
        '敌人宝箱': 'Enemy Chest',
        '宝箱': 'Chest'
      };
      return enDict[cn] || cn;
    }
    return cn;
  }

  var map = null;
  var ready = false;
  /* 子开关状态：{normal, dlc, hard} 默认全关（localStorage 记忆） */
  var K_LAYERS = 'botwmap.chestLayers.v1';
  var cLayers = { normal: false, dlc: false, hard: false };
  /* V1.6.2：三个子类图标（用户自制卡通图标，地图 + 侧栏统一） */
  var CHEST_ICON = {
    normal: 'assets/icons/chest_normal.png',
    dlc: 'assets/icons/chest_dlc.png?v=2',
    hard: 'assets/icons/chest_hard.png?v=2'
  };
  var chestImgs = {};
  SUB_ORDER.forEach(function (s) { var im = new Image(); im.src = CHEST_ICON[s]; chestImgs[s] = im; });

  /* ---------- 完成态（V1.6.2 手动，localStorage；以坐标为键，与装备完成态联动） ---------- */
  var K_CHDONE = 'botwmap.chestDone.v1';
  var chestDone = new Set();
  try { JSON.parse(localStorage.getItem(K_CHDONE) || '[]').forEach(function (k) { chestDone.add(k); }); } catch (e) {}
  function ptKey(p) { return Math.round(p[0]) + ',' + Math.round(p[1]); }
  function persistChDone(silentRemote) {
    try { localStorage.setItem(K_CHDONE, JSON.stringify(Array.from(chestDone))); } catch (e) {}
    if (!silentRemote && !window._botwApplyingUiPrefs) {
      try { window.dispatchEvent(new CustomEvent('botw-ui-prefs-changed')); } catch (e) {}
    }
  }
  var chListeners = [];
  function notifyCh() { chListeners.forEach(function (fn) { try { fn(); } catch (e) {} }); }

  /* ---------- V1.6.3 存档同步完成集（save_upload.js 注入；与手动标记并存） ----------
   * 数据 = data/chest_save.js（1312 条 crc32(flagName)->像素点，romfs 权威派生），
   * loadSave 收到存档已开宝箱的像素点数组（存档权威，整集替换）；
   * isDone = 存档 ∪ 手动。localStorage 仅作刷新后展示缓存，权威每次随存档重注入。 */
  var K_SAVE_DONE = 'botwmap.chestSaveDone.v1';
  var saveDone = new Set();
  try { JSON.parse(localStorage.getItem(K_SAVE_DONE) || '[]').forEach(function (k) { saveDone.add(k); }); } catch (e) {}
  function persistSaveDone() { try { localStorage.setItem(K_SAVE_DONE, JSON.stringify(Array.from(saveDone))); } catch (e) {} }
  window.ChestSync = {
    loadSave: function (pts) {
      saveDone = new Set();
      (pts || []).forEach(function (p) { if (p) saveDone.add(ptKey(p)); });
      var deduped = false;
      chestDone.forEach(function (k) { if (saveDone.has(k)) { chestDone.delete(k); deduped = true; } });
      if (deduped) persistChDone(true);
      persistSaveDone(); notifyCh();
      var card = document.getElementById('chestCard');
      if (card && !card.classList.contains('hidden') && pv.ref) {
        openCard(pv.ref, { keepPos: true });
      }
    }
  };

  /* 对外：装备完成态标记时会调 markPoints 同步宝箱完成 */
  function isMasterMode() {
    return !!(window.EnemyTiers && window.EnemyTiers.isMasterMode && window.EnemyTiers.isMasterMode());
  }

  function syncMode(master) {
    var on = (typeof master === 'boolean') ? master : isMasterMode();
    var r = document.querySelector('#layerList .lrow[data-cat="chest_hard"]');
    if (r) r.style.display = on ? '' : 'none';
    if (window.__syncLayerBtns) window.__syncLayerBtns();
    if (window.UI && typeof window.UI.updateLayerList === 'function') window.UI.updateLayerList();
    drawExt();
  }

  /* V1.6.6：全开 / 全关宝箱子类（供图层面板「全选 / 清空」联动调用；普通模式跳过大师宝箱） */
  function setAllChest(on) {
    var master = isMasterMode();
    SUB_ORDER.forEach(function (s) {
      if (s === 'hard' && !master && on) return;
      cLayers[s] = !!on;
    });
    try { localStorage.setItem(K_LAYERS, JSON.stringify(cLayers)); } catch (e) {}
    var w = document.getElementById('layerList');
    if (w) w.querySelectorAll('.lrow[data-cat^="chest_"]').forEach(function (r) {
      if (r.dataset.cat === 'chest_hard' && !master && on) return;
      r.classList.toggle('on', !!on);
    });
    drawExt();
    if (!window._botwApplyingUiPrefs) try { window.dispatchEvent(new CustomEvent('botw-ui-prefs-changed')); } catch (e) {}
  }

  function ensureSubOn(sub) {
    if (!sub || cLayers[sub]) return;
    cLayers[sub] = true;
    try { localStorage.setItem(K_LAYERS, JSON.stringify(cLayers)); } catch (e) {}
    var r = document.querySelector('#layerList .lrow[data-cat="chest_' + sub + '"]');
    if (r) r.classList.add('on');
    if (window.__syncLayerBtns) window.__syncLayerBtns();
    drawExt();
    if (!window._botwApplyingUiPrefs) try { window.dispatchEvent(new CustomEvent('botw-ui-prefs-changed')); } catch (e) {}
  }

  window.ChestPanel = {
    setAll: setAllChest,
    ensureSubOn: ensureSubOn,
    syncMode: syncMode,
    getLayers: function () { return Object.assign({}, cLayers); },
    applyLayers: function (obj) {
      if (!obj || typeof obj !== 'object') return;
      SUB_ORDER.forEach(function (s) { if (typeof obj[s] === 'boolean') cLayers[s] = obj[s]; });
      try { localStorage.setItem(K_LAYERS, JSON.stringify(cLayers)); } catch (e) {}
      var w = document.getElementById('layerList');
      if (w) SUB_ORDER.forEach(function (s) {
        var r = w.querySelector('.lrow[data-cat="chest_' + s + '"]');
        if (r) r.classList.toggle('on', !!cLayers[s]);
      });
      if (window.__syncLayerBtns) window.__syncLayerBtns();
      drawExt();
    },
    isInGround: isChestInGround,
    isOn: function (sub) { return !!cLayers[sub]; },
    codeOf: function (p, hard) {
      if (!p) return '';
      var pk = Math.round(p[0]) + ',' + Math.round(p[1]) + (hard ? ':h' : '');
      var e = CHEST_BY_PT[pk] || CHEST_BY_PT[Math.round(p[0]) + ',' + Math.round(p[1])];
      return e ? e.code : '';
    },
    findByCode: function (code) {
      if (!code) return null;
      var c = String(code).replace(/\D/g, '');
      while (c.length > 0 && c.length < 4) c = '0' + c;
      return CHEST_BY_CODE[c] || null;
    },
    collectItems: function () {
      var out = [];
      SUB_ORDER.forEach(function (sub) {
        if (!cLayers[sub]) return;
        var list = SUB[sub];
        for (var i = 0; i < list.length; i++) {
          var e = list[i];
          out.push({
            id: 'chest:' + e.code,
            code: e.code,
            name: cnName(e.item),
            en: e.item.en || '',
            px: [e.pt[0], e.pt[1]],
            cat: 'chest',
            entry: e
          });
        }
      });
      return out;
    },
    syncCollectBtn: function () {
      var cb = document.getElementById('chCollect');
      if (!cb) return;
      var active = !!(typeof LIVE !== 'undefined' && LIVE.isModeActive && LIVE.isModeActive('chest'));
      var tCol = window.I18N ? window.I18N.t('card.collect', '收集') : '收集';
      var tStop = window.I18N ? window.I18N.t('card.collectStop', '停止收集') : '停止收集';
      cb.textContent = active ? tStop : tCol;
      cb.classList.toggle('on', active);
    },
    locate: locate,
    getManualDone: function () { return Array.from(chestDone); },
    applyManualDone: function (arr) {
      chestDone = new Set();
      (arr || []).forEach(function (k) { if (k && !saveDone.has(k)) chestDone.add(k); });
      persistChDone(true); notifyCh();
    },
    isDone: function (p) { if (!p) return false; var kk = ptKey(p); return chestDone.has(kk) || saveDone.has(kk); },
    isManualOnly: function (p) { if (!p) return false; var kk = ptKey(p); return chestDone.has(kk) && !saveDone.has(kk); },
    toggleDone: function (p) {
      if (!p) return null;
      var kk = ptKey(p), st;
      if (chestDone.has(kk)) { chestDone.delete(kk); st = { done: false }; }
      else { chestDone.add(kk); st = { done: true }; }
      persistChDone(); notifyCh();
      return st;
    },
    markPoints: function (list, on) {
      (list || []).forEach(function (p) {
        if (!p) return;
        var kk = ptKey(p);
        if (on) chestDone.add(kk); else chestDone.delete(kk);
      });
      persistChDone(); notifyCh();
    },
    onChange: function (fn) { chListeners.push(fn); },
    openCard: openCard
  };

  /* ---------- 宝箱子行注入「收集」组（DOM 手术：克洛格果实 + 照片记忆 + 三类宝箱合一） ---------- */
  function injectChestGroup() {
    var wrap = document.getElementById('layerList');
    if (!wrap) { setTimeout(injectChestGroup, 120); return; }
    var collectGrp = wrap.querySelector('.lg-group[data-group="收集"]');
    if (!collectGrp) { setTimeout(injectChestGroup, 120); return; }
    var lrows = collectGrp.querySelector('.lrows');
    if (!lrows || collectGrp.querySelector('.lrow[data-cat="chest_normal"]')) return;

    var oldRow = wrap.querySelector('.lrow[data-cat="treasure"]');
    if (oldRow && oldRow.parentElement) oldRow.parentElement.removeChild(oldRow);
    var oldSubs = wrap.querySelector('.chest-subs');
    if (oldSubs && oldSubs.parentElement) oldSubs.parentElement.removeChild(oldSubs);

    SUB_ORDER.forEach(function (sub) {
      var n = SUB[sub].length;
      var r = document.createElement('div');
      r.className = 'lrow' + (cLayers[sub] ? ' on' : '');
      r.dataset.cat = 'chest_' + sub;
      if (sub === 'hard' && !isMasterMode()) r.style.display = 'none';
      var iconHtml = '<img class="lg-ic" src="' + CHEST_ICON[sub] + '" alt="" loading="lazy">';
      var sname = getSubName(sub);
      r.innerHTML =
        iconHtml +
        '<span class="lname">' + sname + '</span>' +
        '<span class="lprog">' + n + '</span>';
      r.title = (window.I18N && window.I18N.getLang() === 'en') ? ('Click to toggle ' + sname + ' (' + n + ' spots)') : ('点击切换显示 / 隐藏 ' + SUB_NAME[sub] + '（' + n + ' 点）');
      r.addEventListener('click', function () {
        cLayers[sub] = !cLayers[sub];
        r.classList.toggle('on', cLayers[sub]);
        try { localStorage.setItem(K_LAYERS, JSON.stringify(cLayers)); } catch (err) {}
        drawExt();
        if (window.__syncLayerBtns) window.__syncLayerBtns();
        if (window.UI && typeof window.UI.updateLayerList === 'function') window.UI.updateLayerList();
        if (!window._botwApplyingUiPrefs) try { window.dispatchEvent(new CustomEvent('botw-ui-prefs-changed')); } catch (err) {}
      });
      lrows.appendChild(r);
    });
    if (window.__syncLayerBtns) window.__syncLayerBtns();
    if (window.UI && typeof window.UI.updateLayerList === 'function') window.UI.updateLayerList();
  }

  function drawExt() {
    if (!map || !ready) return;
    map.draw();
  }

  /* ---------- Canvas 绘制（V1.6.2：三子类图标，屏幕 22px，所有缩放统一） ---------- */
  function paint(ctx) {
    if (!map) return;
    var scale = map.view.scale;
    var size = window.CardLayout.markerSize(scale);   /* V1.6.2：随缩放自适应，最大 36px */
    var any = false;
    var master = isMasterMode();
    SUB_ORDER.forEach(function (sub) {
      if (sub === 'hard' && !master) return;
      if (cLayers[sub]) any = true;
    });
    if (!any) return;

    var pad = 60;
    var x0 = Math.max(0, (-pad - map.view.x) / scale), y0 = Math.max(0, (-pad - map.view.y) / scale);
    var x1 = Math.min(map.MW, (map.w + pad - map.view.x) / scale), y1 = Math.min(map.MH, (map.h + pad - map.view.y) / scale);

    SUB_ORDER.forEach(function (sub) {
      if (sub === 'hard' && !master) return;
      if (!cLayers[sub]) return;
      var list = SUB[sub], color = SUB_COLOR[sub];
      var img = chestImgs[sub];
      var hasImg = img && img.complete && img.naturalWidth;
      for (var i = 0; i < list.length; i++) {
        var entry = list[i];
        var px = entry.pt;
        if (px[0] < x0 || px[0] > x1 || px[1] < y0 || px[1] > y1) continue;
        var sx = map.view.x + px[0] * scale, sy = map.view.y + px[1] * scale;
        var isDone = window.ChestPanel.isDone(px);
        /* V1.6.6：设置里勾了「隐藏已完成的宝箱」→ 直接跳过（与命中同步，见 hit()） */
        if (isDone && window.BOTW_SETTINGS.hideCat('chest')) continue;
        ctx.save();
        ctx.globalAlpha = isDone ? 0.65 : 1;   /* V1.6.2：完成态降透明 */
        if (hasImg) {
          ctx.drawImage(img, sx - size / 2, sy - size / 2, size, size);
        } else {
          /* 图标未加载兜底：子类色圆点 */
          ctx.beginPath();
          ctx.arc(sx, sy, size / 2 - 3, 0, Math.PI * 2);
          ctx.fillStyle = color;
          ctx.fill();
        }
        if (isDone) window.CardLayout.doneCheck(ctx, sx + size / 2 - 5, sy - size / 2 + 5, 7, window.ChestPanel.isManualOnly(px));
        ctx.restore();
        if (map.registerIconBox) map.registerIconBox(sx, sy, size / 2, size / 2);
        var zoomOk = map.isChestEquipLabelZoomOk ? map.isChestEquipLabelZoomOk() : (scale >= 0.75);
        if (map.showChestEquipNames && zoomOk && map.registerLabel) {
          var lblName = isEnLang() ? (entry.item.en || entry.item.contentCn || entry.item.content || '') : cnName(entry.item);
          if (lblName) {
            map.registerLabel({
              text: lblName,
              sx: sx, sy: sy,
              halfW: size / 2, halfH: size / 2,
              priority: 6, done: isDone
            });
          }
        }
      }
    });
  }

  /* 命中：宝箱点（屏幕 12px 容差），返回 {type:'chest', item, pt, hard} */
  function hit(mx, my) {
    if (!map) return null;
    var tol = (window.CardLayout.markerSize(map.view.scale) / 2 + 4) / map.view.scale;
    var best = null, bd = 1e18;
    var master = isMasterMode();
    SUB_ORDER.forEach(function (sub) {
      if (sub === 'hard' && !master) return;
      if (!cLayers[sub]) return;
      var list = SUB[sub];
      for (var i = 0; i < list.length; i++) {
        var entry = list[i];
        var p = entry.pt;
        /* V1.6.6：隐藏的已完成宝箱不参与命中（否则会点到看不见的幽灵点） */
        if (window.BOTW_SETTINGS.hideCat('chest') && window.ChestPanel.isDone(p)) continue;
        var dx = p[0] - mx, dy = p[1] - my;
        if (Math.abs(dx) <= tol && Math.abs(dy) <= tol) {
          var d = dx * dx + dy * dy;
          if (d < bd) { bd = d; best = entry; }
        }
      }
    });
    return best ? { type: 'chest', item: best.item, pt: best.pt, hard: best.hard, sub: best.sub, code: best.code, seqIdx: best.seqIdx, _r: best.item, _p: best.pt } : null;
  }

  /* 定位：飞到该宝箱点 */
  function locate(p) {
    if (!map || !p) return;
    map.view.scale = Math.min(Math.max(map.view.scale, 1.2), map.maxScale);
    map.view.x = map.w / 2 - p[0] * map.view.scale;
    var vy = (window.CardLayout && window.CardLayout.focusY) ? window.CardLayout.focusY(map) : (map.h / 2);
    map.view.y = vy - p[1] * map.view.scale;
    map.draw();
    if (window.closeMobileSidebar) window.closeMobileSidebar();
    if (map.pulseAt) map.pulseAt(p[0], p[1]);   /* V1.6.1 调整g：定位脉冲光圈 */
    /* V1.6.1 调整i：跳转后按新目标点重算避让 */
    var card = document.getElementById('chestCard');
    if (card && !card.classList.contains('hidden') && map.m2s) {
      card.dataset.manual = '';
      var sp = map.m2s(p);
      map.layoutCard(card, sp[0], sp[1]);
    }
  }

  /* ---------- 宝箱卡片 ---------- */
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /* V1.6.1 调整5：hover 预览态机 hidden | preview | fixed（同 quest/equip） */
  var pv = { mode: 'hidden', ref: null };
  var previewNow = false;

  function openCard(entry, opts) {
    var card = document.getElementById('chestCard');
    var body = document.getElementById('chestCardBody');
    entry = findEntry(entry);
    if (!card || !body || !entry) return;
    var keepPos = !!(opts && opts.keepPos);
    if (!keepPos) card.dataset.manual = '';   /* V1.6.1 调整i：新卡 → 清除手动态，重新避让 */
    pv.mode = 'fixed'; pv.ref = entry;   /* 点击路径默认固定态（onHoverExt 随后覆盖为 preview） */
    var it = entry.item, p = entry.pt;
    lastOpen = Date.now();

    /* 互斥：开宝箱卡时关任务卡 / 装备卡 / 信息卡 */
    var qc = document.getElementById('questCard');
    if (qc) qc.classList.add('hidden');
    var ec = document.getElementById('equipCard');
    if (ec) ec.classList.add('hidden');
    var ic = document.getElementById('infoCard');
    if (ic) ic.classList.add('hidden');

    var isEn = (window.I18N && window.I18N.getLang() === 'en');
    var attr = attrOf(it.content);
    var badgeHtml = '';
    if (entry.hard) {
      badgeHtml = '<span class="q-badge-hard" style="background:rgba(239,68,68,.16);border-color:#ef4444;color:#f87171">' + (isEn ? 'Master Mode · Sky Island' : '大师模式·浮岛平台') + '</span>';
    } else if (attr === 'DLC1' || attr === 'DLC2') {
      badgeHtml = '<span class="q-badge-hard" style="background:rgba(249,115,22,.16);border-color:#f97316;color:#fb923c">' + attr + '</span>';
    } else if (attr === '联动') {
      badgeHtml = '<span class="q-badge-hard" style="background:rgba(126,200,169,.16);border-color:#4e9c7c;color:#7ec8a9">' + (isEn ? 'Collab' : '联动') + '</span>';
    } else if (attr === '特典') {
      badgeHtml = '<span class="q-badge-hard" style="background:rgba(255,209,102,.16);border-color:#b8902e;color:#ffd166">' + (isEn ? 'Bonus' : '特典') + '</span>';
    } else if (/_Aoc|_Collabo/.test(p[2] || '')) {
      /* V1.6.2 修复：只有 DLC 宝箱点才可能显示「归属待确认」；普通宝箱一律不显示 */
      badgeHtml = '<span class="q-badge-hard" style="background:rgba(255,255,255,.1);border-color:#666;color:#aaa">' + (isEn ? 'DLC (Pending)' : 'DLC（归属待确认）') + '</span>';
    }
    var trgInfo = triggerOf(p);
    var isBug = !!(trgInfo && trgInfo.kind === 'bug_unreachable');
    if (isBug) {
      badgeHtml += '<span class="q-badge-hard" style="background:rgba(239,68,68,.18);border-color:#ef4444;color:#fca5a5">' + (isEn ? '⚠️ Bug Chest' : '⚠️ 不可达Bug') + '</span>';
    }
    var inGround = isChestInGround(entry);
    if (inGround) {
      var inGroundTag = (window.I18N && window.I18N.t) ? window.I18N.t('chest.inGroundTag', '🧲 埋地') : (isEn ? '🧲 Buried' : '🧲 埋地');
      badgeHtml += '<span class="q-badge-hard" style="background:rgba(234,179,8,.16);border-color:#ca8a04;color:#facc15">' + esc(inGroundTag) + '</span>';
    }
    var scaleList = (window.BOTW_CHEST_SCALING && window.BOTW_CHEST_SCALING[it.content]) || null;
    if (scaleList && scaleList.length > 1) {
      badgeHtml += '<span class="q-badge-hard" style="background:rgba(56,189,248,.14);border-color:rgba(56,189,248,.45);color:#7dd3fc">' + (isEn ? 'Scalable' : '可升级') + '</span>';
    }

    var done = window.ChestPanel.isDone(p);
    var chipName = entry.hard
      ? (isEn ? 'Master Mode Chest' : '大师模式宝箱')
      : (isEn ? 'Chest' : '宝箱');
    var codeHtml = entry.code
      ? '<span class="q-badge-hard" style="background:rgba(242,201,76,.14);border-color:rgba(242,201,76,.45);color:#f2c94c;font-family:monospace">' + esc(entry.code) + '</span>'
      : '';
    var subList = (entry.sub && SUB[entry.sub]) ? SUB[entry.sub] : null;
    var hasSeq = !!(subList && subList.length > 1 && typeof entry.seqIdx === 'number');
    var tPrev = window.I18N ? window.I18N.t('card.prev', '上一个') : '上一个';
    var tNext = window.I18N ? window.I18N.t('card.next', '下一个') : '下一个';
    var tCopy = window.I18N ? window.I18N.t('card.copy', '[复制]') : '[复制]';
    var tCopyTitle = window.I18N ? window.I18N.t('card.copy.title', '复制名称') : '复制名称';
    var h = '';
    h += '<div class="tk-grip">';
    h += '<span class="tk-chip ' + (entry.hard ? 'tk-chip-mini' : 'tk-chip-main') + '">' + chipName + '</span>';
    if (codeHtml) h += codeHtml;
    if (badgeHtml) h += badgeHtml;
    h += '<span class="tk-grip-acts">' +
      (hasSeq ? '<button type="button" class="card-nav tk-icon-btn tk-nav" id="chPrev" title="' + esc(tPrev) + '"' + (entry.seqIdx <= 0 ? ' disabled' : '') + '>‹</button>' +
                '<button type="button" class="card-nav tk-icon-btn tk-nav" id="chNext" title="' + esc(tNext) + '"' + (entry.seqIdx >= subList.length - 1 ? ' disabled' : '') + '>›</button>' : '') +
      '<button type="button" class="tk-icon-btn mob-only mob-expand-btn" id="chMobExpand" title="' + (isEn ? 'Expand / Collapse' : '展开 / 收起') + '">⤢</button>' +
      '<button type="button" class="tk-close" id="chCardClose" title="' + (window.I18N ? window.I18N.t('side.close', '关闭') : '关闭') + '">×</button></span>';
    h += '</div><div class="mob-scroll">';

    var mainTitle = isEn ? (it.en || it.contentCn || it.content) : cnName(it);
    var subTitle = isEn ? (it.contentCn || CN_FALLBACK[it.content] || '') : (it.en || '');

    h += '<div class="tk-title-row"><h3 class="tk-name">' + esc(mainTitle) + '</h3>' +
      '<button type="button" class="tk-copy" id="chCopyBtn" title="' + esc(tCopyTitle) + '">' + esc(tCopy) + '</button>' +
      (done ? '<span class="tk-done-tick" title="' + (window.I18N ? window.I18N.t('card.saveDone', '已完成') : '已完成') + '">✓</span>' : '') + '</div>';
    if (subTitle && subTitle !== mainTitle) h += '<div class="qcard-en">' + esc(subTitle) + '</div>';

    var tType = window.I18N ? window.I18N.t('chest.type', '宝箱类型') : '宝箱类型';
    var tCount = isEn ? 'Same item' : '全图同类';
    h += '<div class="tk-kv"><span class="tk-k">' + tType + '</span><span class="tk-v">' +
      esc(chestTypeName(p[2])) + '</span></div>';

    /* 可升级武器宝箱：按面板隐藏分逐行展示，无箭头；已同步存档时高亮当前档位实际掉落 */
    if (scaleList && scaleList.length > 1) {
      var hasScore = (window.__killPoints != null);
      var curHid = hasScore ? (Math.round((window.__killPoints / 5) * 10) / 10) : null;
      var activeIdx = -1;
      if (hasScore) {
        for (var si = 0; si < scaleList.length; si++) {
          if (curHid >= scaleList[si].s) activeIdx = si;
        }
      }
      var scaleRows = scaleList.map(function (st, idx) {
        var nm = isEn ? (st.en || st.cn) : (st.cn || st.en);
        var lbl = (idx === 0)
          ? (isEn ? (nm + ' (Base)') : (nm + '（初始）'))
          : (isEn ? (nm + ' (' + st.s + ' pts)') : (nm + '（' + st.s + ' 分）'));
        var isCur = (idx === activeIdx);
        var style = isCur
          ? 'color:#facc15;font-weight:600'
          : (hasScore ? 'color:#9aa3ad' : 'color:#e2e8f0');
        return '<div style="line-height:1.5;' + style + '">' + esc(lbl) + (isCur ? (isEn ? ' · Current' : ' · 当前') : '') + '</div>';
      }).join('');
      h += '<div class="tk-kv" style="align-items:flex-start"><span class="tk-k">' + (isEn ? 'Weapon Tier' : '升级档位') + '</span><span class="tk-v" style="display:flex;flex-direction:column;gap:1px">' + scaleRows + '</span></div>';
    }

    /* 坐标（X · Z · Y） */
    var gx = Math.round((p[0] - 12000) / 2), gz = Math.round((p[1] - 10000) / 2);
    var gyH = (window.BOTW_HEIGHTS && window.BOTW_HEIGHTS.lookup) ? window.BOTW_HEIGHTS.lookup(null, p) : null;
    if (gyH == null && trgInfo && trgInfo.y != null) gyH = Math.round(trgInfo.y);
    var tCoord = window.I18N ? window.I18N.t('card.coord', '坐标') : '坐标';
    var coordTxt = window.fmtCoord ? window.fmtCoord(gx, gz, gyH) : ('X ' + gx + ' · Z ' + gz + (gyH != null ? ' · Y ' + gyH : ''));
    h += '<div class="tk-kv tk-kv-coord"><span class="tk-k">' + esc(tCoord) + '</span><span class="tk-v fd-num"><a href="#" class="co-link" id="chCoordLocate" title="' + (isEn ? 'Click to locate' : '点击定位') + '">' + coordTxt + '</a></span></div>';

    /* 触发型宝箱 / 不可达 Bug 宝箱：获取方式说明 */
    var how = triggerHow(p);
    if (how) {
      var tHow = window.I18N ? window.I18N.t('chest.how', '获取方式') : '获取方式';
      if (isBug) {
        h += '<div class="tk-kv" style="margin:4px 0 6px 0;padding:6px 8px;background:rgba(239,68,68,0.14);border:1px solid rgba(239,68,68,0.45);border-radius:4px;color:#fca5a5;font-size:12px;font-weight:500;line-height:1.4">' + esc(how) + '</div>';
      } else {
        h += '<div class="tk-kv"><span class="tk-k">' + tHow + '</span><span class="tk-v" style="color:#eac27e">' + esc(how) + '</span></div>';
      }
    }

    /* 埋地属性：醒目提示（需使用磁力抓取拉出） */
    if (inGround) {
      var groundTip = (window.I18N && window.I18N.t)
        ? window.I18N.t('chest.inGroundTip', '🧲 埋在地下（需使用磁力抓取拉出）')
        : (isEn ? '🧲 Buried underground (pull out with Magnesis)' : '🧲 埋在地下（需使用磁力抓取拉出）');
      h += '<div class="tk-kv tk-kv-ground" style="margin:4px 0 6px 0;padding:5px 8px;background:rgba(234,179,8,0.12);border:1px solid rgba(202,138,4,0.35);border-radius:4px;color:#facc15;font-size:12px;font-weight:500;line-height:1.4">' +
        esc(groundTip) + '</div>';
    }

    /* V1.6.2：去掉「坐标 X/Z 数字」行——游戏内并无此坐标，对玩家无意义（保留底部「定位」按钮） */
    var totalN = entry.hard ? (it.hardChestCount || 0) : (it.chestCount || 0);
    var countVal = entry.hard
      ? (isEn ? totalN + ' Master Mode spots' : '大师模式共 ' + totalN + ' 处')
      : (isEn ? totalN + ' normal spots' : '普通共 ' + totalN + ' 处');
    h += '<div class="tk-kv"><span class="tk-k">' + tCount + '</span><span class="tk-v">' +
      countVal + '</span></div>';

    var tNav = window.I18N ? window.I18N.t('card.nav', '导航') : '导航';
    var tNavStop = window.I18N ? window.I18N.t('card.navStop', '停止导航') : '停止导航';
    var tCol = window.I18N ? window.I18N.t('card.collect', '收集') : '收集';
    var tColStop = window.I18N ? window.I18N.t('card.collectStop', '停止收集') : '停止收集';
    var isNav = !!(typeof LIVE !== 'undefined' && LIVE.isSameTarget && LIVE.isSameTarget(p));
    var isColOn = !!(typeof LIVE !== 'undefined' && LIVE.isModeActive && LIVE.isModeActive('chest'));
    var doneBtnText = done
      ? (window.I18N ? window.I18N.t('card.undone', '取消完成') : '取消完成')
      : (window.I18N ? window.I18N.t('card.done', '标记完成') : '标记完成');
    h += '</div><div class="tk-actions">' +
      '<button type="button" class="btn act" id="chNav">' + (isNav ? tNavStop : tNav) + '</button>' +
      '<button type="button" class="btn act' + (isColOn ? ' on' : '') + '" id="chCollect">' + (isColOn ? tColStop : tCol) + '</button>' +
      '<button type="button" class="btn done' + (done ? ' is-done' : '') + '" id="chDone">' + doneBtnText + '</button></div>';

    body.innerHTML = h;
    if (window.CardLayout) {
      window.CardLayout.closeOthersMobile('chestCard');
      window.CardLayout.resetMobileExpand(card);
      window.CardLayout.bindMobileExpand(card, document.getElementById('chMobExpand'));
    }
    card.classList.remove('hidden');

    var chCoordBtn = document.getElementById('chCoordLocate');
    if (chCoordBtn) chCoordBtn.addEventListener('click', function (e) {
      e.preventDefault(); e.stopPropagation();
      locate(p);
      if (window.SpotMark) window.SpotMark.set(p);
    });

    var closer = document.getElementById('chCardClose');
    if (closer) closer.addEventListener('click', function (e) {
      e.stopPropagation();
      card.classList.add('hidden');
      pv.mode = 'hidden'; pv.ref = null; previewNow = false;
    });
    var cpBtn = document.getElementById('chCopyBtn');
    if (cpBtn) cpBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      var prefix = isEn ? 'Chest' : '宝箱';
      var txt = entry.code ? (prefix + ' ' + entry.code) : (prefix + ' ' + mainTitle);
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(txt);
        if (typeof UI !== 'undefined' && UI.toast) {
          UI.toast((window.I18N ? window.I18N.t('toast.copied', '已复制：') : '已复制：') + txt);
        }
      }
    });
    function stepChest(delta) {
      if (!hasSeq) return;
      var ni = entry.seqIdx + delta;
      if (ni < 0 || ni >= subList.length) return;
      var target = subList[ni];
      ensureSubOn(target.sub);
      locate(target.pt);
      if (window.SpotMark) window.SpotMark.set(target.pt);
      openCard(target, { keepPos: true });
    }
    var prevBtn = document.getElementById('chPrev');
    if (prevBtn) prevBtn.addEventListener('click', function (e) { e.stopPropagation(); stepChest(-1); });
    var nextBtn = document.getElementById('chNext');
    if (nextBtn) nextBtn.addEventListener('click', function (e) { e.stopPropagation(); stepChest(1); });
    /* 标记完成（V1.6.2）：宝箱级完成态，与装备完成态共享同一存储 */
    var dn = document.getElementById('chDone');
    if (dn) dn.addEventListener('click', function (e) {
      e.stopPropagation();
      var st = window.ChestPanel.toggleDone(p);
      if (st.done && typeof LIVE !== 'undefined' && LIVE.isSameTarget && LIVE.clearNav && LIVE.isSameTarget(p)) {
        LIVE.clearNav();
      }
      openCard(entry, { keepPos: true });
      if (map) map.draw();
      if (typeof UI !== 'undefined' && UI.toast) {
        var toastName = isEn ? (it.en || it.contentCn || it.content) : cnName(it);
        UI.toast(st.done ? (isEn ? 'Marked complete: ' + toastName : '已标记完成：' + toastName) : (isEn ? 'Marked incomplete: ' + toastName : '已取消完成：' + toastName));
      }
    });
    var nv = document.getElementById('chNav');
    if (nv) nv.addEventListener('click', function (e) {
      e.stopPropagation();
      if (typeof LIVE !== 'undefined' && LIVE.toggleNav) {
        var navName = isEn ? (it.en || it.contentCn || it.content || 'Chest') : cnName(it);
        LIVE.toggleNav({ id: 'chest:' + (entry.code || (Math.round(p[0]) + ',' + Math.round(p[1]))), name: navName, px: [p[0], p[1]], cat: 'chest' });
        nv.textContent = (LIVE.isSameTarget && LIVE.isSameTarget(p)) ? tNavStop : tNav;
      }
    });
    var cb = document.getElementById('chCollect');
    if (cb) cb.addEventListener('click', function (e) {
      e.stopPropagation();
      if (typeof LIVE === 'undefined') return;
      if (LIVE.isModeActive && LIVE.isModeActive('chest')) {
        LIVE.stopCollectMode();
      } else if (LIVE.startCollectMode) {
        var navName = isEn ? (it.en || it.contentCn || it.content || 'Chest') : cnName(it);
        LIVE.startCollectMode('chest', {
          id: 'chest:' + (entry.code || (Math.round(p[0]) + ',' + Math.round(p[1]))),
          code: entry.code || '',
          name: navName,
          en: it.en || '',
          px: [p[0], p[1]],
          cat: 'chest',
          entry: entry
        });
      }
      if (window.ChestPanel && window.ChestPanel.syncCollectBtn) window.ChestPanel.syncCollectBtn();
    });
    positionCard();
  }

  /* 卡片定位：统一走 map.layoutCard（避让 + 手机抽屉交给 CSS） */
  function positionCard() {
    var card = document.getElementById('chestCard');
    if (!card || !map) return;
    if (card.dataset.manual === '1') return;   /* 手动拖过：保持手动态位 */
    /* 卡片此刻还是 hidden = 正要打开新卡 → 清掉上次定位锚点，改用地图点击点 */
    if (card.classList.contains('hidden') && window.CardLayout) window.CardLayout.clearAnchor();
    var sx, sy;
    if (previewNow && typeof map._hoverSX === 'number') { sx = map._hoverSX; sy = map._hoverSY; }
    /* ★ 优先复用最近一次定位的锚点（卡片内点坐标定位后，外层还会再调一次本函数，
       若此时退回 _lastClick 会把正确的避让结果覆盖掉） */
    else if (window.CardLayout && window.CardLayout.getAnchor()) { var a = window.CardLayout.getAnchor(); sx = a.sx; sy = a.sy; }
    else if (map._lastClick) { sx = map._lastClick.sx; sy = map._lastClick.sy; }
    else { sx = map.w / 2; sy = map.h * 0.45; }
    map.layoutCard(card, sx, sy);
  }

  function closeCard() {
    var card = document.getElementById('chestCard');
    if (card) card.classList.add('hidden');
    pv.mode = 'hidden'; pv.ref = null; previewNow = false;
  }

  /* V1.6.1 调整g：地图空白命中广播 → 关闭宝箱卡并复位 pv 态机 */
  window.addEventListener('botw:blankclose', closeCard);

  /* V1.6.1 调整5：hover 预览入口（map.js mousemove 仅变化时回调） */
  function onHoverExt(ext) {
    /* V1.6.1：PC 端与浮窗小地图悬停不弹卡预览（仅点击弹卡） */
    if (window.innerWidth > 760 || (document.body && document.body.classList.contains('botw-mini-mode'))) return;
    if (pv.mode === 'fixed') return;
    var mine = ext && ext.type === 'chest' ? { item: ext.item, pt: ext.pt, hard: ext.hard } : null;
    if (mine) {
      if (pv.mode === 'preview' && pv.ref && pv.ref.item === mine.item && pv.ref.pt === mine.pt) return;
      previewNow = true;
      openCard(mine);
      pv.mode = 'preview'; pv.ref = mine;
      previewNow = false;
    } else if (pv.mode !== 'hidden') {
      var card = document.getElementById('chestCard');
      if (card) card.classList.add('hidden');
      pv.mode = 'hidden'; pv.ref = null;
    }
  }

  var lastOpen = 0;
  document.addEventListener('click', function (e) {
    var card = document.getElementById('chestCard');
    if (!card || card.classList.contains('hidden')) return;
    var el = e.target;
    if (card.contains(el)) return;
    /* ★ V1.6.3：刚拖完卡片，这一次 click 不关卡（同 quest-card.js） */
    if (card._dragged) return;
    if (el && el.closest && el.closest('#chestCard')) return;
    if (map && map.canvas && map.canvas.contains(el) && Date.now() - lastOpen < 400) return;
    closeCard();
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') closeCard();
  });

  /* ui.js 的 ext 命中分发只认 quest/equip：包装 map._onSelect 拦截 {type:'chest'} */
  function hookSelect() {
    if (!map || typeof map._onSelect !== 'function') { setTimeout(hookSelect, 120); return; }
    if (map._onSelect.__chestWrapped) return;
    var orig = map._onSelect;
    var wrapped = function (sel) {
      if (sel && sel.ext && sel.ext.type === 'chest') {
        openCard(sel.ext);
        return;
      }
      orig.call(map, sel);
    };
    wrapped.__chestWrapped = true;
    map._onSelect = wrapped;
  }

  function init() {
    var boot = function () {
      map = window.__botwMap;
      if (!map) { setTimeout(boot, 60); return; }
      /* 恢复子开关：逐键合并补默认；旧格式 {dlc,hard} 缺 normal → 默认 true */
      try {
        var d = JSON.parse(localStorage.getItem(K_LAYERS) || 'null');
        if (d && typeof d === 'object') {
          Object.keys(cLayers).forEach(function (k) {
            cLayers[k] = (typeof d[k] === 'boolean') ? d[k] : cLayers[k];
          });
        }
      } catch (e) {}
      injectChestGroup();
      if (window._rebuildSearch) window._rebuildSearch();
      map._extDraw.push(paint);
      map.extHits.push(hit);
      if (map.extHoverHooks) map.extHoverHooks.push(onHoverExt);  /* V1.6.1 调整5：hover 预览 */
      var cc = document.getElementById('chestCard');
      if (window.initCardDrag && cc) window.initCardDrag(cc);     /* V1.6.1 调整i：卡片拖动 */
      window.ChestPanel.onChange(function () { if (map) map.draw(); });  /* V1.6.2：完成态变化重绘 */
      if (window.I18N && window.I18N.onChange) {
        window.I18N.onChange(function () {
          var grp = document.querySelector('.lg-group[data-group="宝箱"]');
          if (grp) {
            var gl = grp.querySelector('.lg span');
            if (gl) gl.textContent = window.I18N.t('group.宝箱', '宝箱');
            var gb = grp.querySelector('.lg-btn');
            if (gb) gb.title = (window.I18N.getLang() === 'en') ? 'Toggle all chests' : '一键勾选 / 清空全部宝箱';
            grp.querySelectorAll('.lrow[data-cat^="chest_"]').forEach(function (r) {
              var sub = r.dataset.cat.replace('chest_', '');
              var ln = r.querySelector('.lname');
              if (ln) ln.textContent = getSubName(sub);
              var n = SUB[sub] ? SUB[sub].length : 0;
              r.title = (window.I18N.getLang() === 'en') ? ('Click to toggle ' + getSubName(sub) + ' (' + n + ' spots)') : ('点击切换显示 / 隐藏 ' + SUB_NAME[sub] + '（' + n + ' 点）');
            });
          }
          var card = document.getElementById('chestCard');
          if (card && !card.classList.contains('hidden') && pv.ref) {
            openCard(pv.ref);
          }
        });
      }
      hookSelect();
      ready = true;
      map.draw();
    };
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', boot, { once: true });
    } else {
      boot();
    }
  }
  init();
})();
