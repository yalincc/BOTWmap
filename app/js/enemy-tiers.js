/* ============================================================
 * BOTWmap v1.6.6 · 怪物层 tier 混装模块（§12 官方缩放接线）
 * ------------------------------------------------------------
 * 数据：data/enemy-tiers/（source/build_botwmap_tiers.py 生成，勿手改）
 *   BOTW_TIERS[0..3] = {categories, markers, camps:{hot,all}}
 *   BOTW_TIERS.quest / .hardmode = {categories, markers}
 *   BOTW_SCALING = {chains, killScores, tierNames, hardModeGold}
 * 职责：
 *   1. 敌人标记 per-chain 混装（tier 文件 index 对齐，同序同长）
 *   2. 营地层按 worldTier 混装（camp.js 的 CW 消费 window.BOTW_TIER_CAMPS）
 *   3. quest（DLC2 一击剑）/ hardmode（大师模式）开关叠加
 * 选档数据（window.__chainTier / __worldTier）由 save_upload.js 写入；
 * 无存档 = 全链 0 档 = tier-0 布点原貌（新档真实状态）。
 *
 * P2 阶段状态：**引而不接** —— 本模块只被 index.html 加载，apply() 不会被
 *   自动调用（P4 起由 save_upload 在存档就绪后显式调用），页面行为零变化。
 * 原则 D（异常可见）：apply() 失败一律 warn 出来，禁止 try-catch 吞异常。
 * 对外：window.EnemyTiers = { apply, setDlc, dlcState }
 * ============================================================ */
(function (global) {
  'use strict';

  var K_DLC = 'botwmap.dlc.v1';
  var chainArr = null;    // chainArr[tier][species] = [marker...]（同序子序列）
  var campArr = null;     // campArr[tier][species] = [camp...]（camps.all 同序子序列）

  function dlcState() {
    try { return JSON.parse(global.localStorage.getItem(K_DLC) || '{}'); } catch (e) { return {}; }
  }
  function isMasterMode(stArg) {
    var st = (stArg !== undefined && stArg !== null) ? stArg : dlcState();
    return !!(st && (st.hardmode || st.master));
  }
  function getGameMode(stArg) {
    return isMasterMode(stArg) ? 'master' : 'normal';
  }

  /* 换源范围：小怪 10 类 + dragon（幽灵怪所在层，enemies.js 退役）；
     boss 5 类（lynel/hinox/talus/molduga/guardian）保留 data.js 旧标记——
     讨伐绿勾 liveIds / #N 编号 / enemy_save 92 条匹配全部依赖旧 id 稳定，不动 */
  var SMALL_CATS = {
    bokoblin: 1,
    moblin: 1,
    moriblin: 1,
    lizalfos: 1,
    keese: 1,
    chuchu: 1,
    octorok: 1,
    airoctarock: 1,
    wizzrobe: 1,
    yiga: 1,
    assassin: 1,
    dragon: 1
  };

  /* 预建索引：各 tier 的每条链实例子序列（index 对齐的关键） */
  function buildIndex() {
    chainArr = {}; campArr = {};
    for (var n = 0; n < 4; n++) {
      chainArr[n] = {}; campArr[n] = {};
      var T = global.BOTW_TIERS && global.BOTW_TIERS[n];
      if (!T) continue;
      T.markers.forEach(function (m) {
        if (!m.chain) return;
        (chainArr[n][m.chain] = chainArr[n][m.chain] || []).push(m);
      });
      (T.camps && T.camps.all || []).forEach(function (c) {
        if (!c.species) return;
        (campArr[n][c.species] = campArr[n][c.species] || []).push(c);
      });
    }
  }

  function getCampChain(c) {
    if (!c) return null;
    if (c.species) return c.species;
    var a = c.a || '';
    if (/^Enemy_Bokoblin/.test(a)) return 'BokoblinSeries';
    if (/^Enemy_Moriblin/.test(a)) return 'MoriblinSeries';
    if (/^Enemy_Lynel/.test(a)) return 'LynelSeries';
    if (/^Enemy_Lizalfos/.test(a)) return 'LizalfosSeries';
    if (/^Enemy_Assassin/.test(a)) return 'AssassinSeries';
    return null;
  }

  function getChainLevel(chainTier, sp) {
    if (!chainTier || !sp) return 0;
    if (chainTier[sp] != null) return chainTier[sp];
    var shortName = sp.replace(/Series$/, '');
    if (chainTier[shortName] != null) return chainTier[shortName];
    if (chainTier[shortName.toLowerCase()] != null) return chainTier[shortName.toLowerCase()];
    var longName = shortName + 'Series';
    if (chainTier[longName] != null) return chainTier[longName];
    return 0;
  }

  var GOLD_EN = {
    Enemy_Bokoblin_Gold: 'Golden Bokoblin',
    Enemy_Moriblin_Gold: 'Golden Moblin',
    Enemy_Lizalfos_Gold: 'Golden Lizalfos',
    Enemy_Lynel_Gold: 'Golden Lynel'
  };

  function promoteGoldIfEligible(m, sp, chainTier, isHardmode) {
    if (!m || !isHardmode || !sp) return m;
    if (getChainLevel(chainTier, sp) < 4) return m;
    var scaling = global.BOTW_SCALING || {};
    var goldMap = scaling.hardModeGold || {};
    var goldActor = goldMap[m.actor];
    if (!goldActor) return m;
    var goldName = (scaling.tierNames && scaling.tierNames[goldActor]) || m.name;
    var goldEn = GOLD_EN[goldActor] || m.en;
    return Object.assign({}, m, {
      actor: goldActor,
      name: goldName,
      link: goldName,
      en: goldEn
    });
  }

  /* 同步 data.js 保留的莱尼尔标点名称（不换 id/#N/掉落绑定，仅更新展示名与英文名） */
  function syncLynelNames(markers, chainTier, isHardmode) {
    if (!Array.isArray(markers)) return;
    var tIdx = Math.min(3, Math.max(0, getChainLevel(chainTier, 'LynelSeries')));
    var tierData = global.BOTW_TIERS && global.BOTW_TIERS[tIdx];
    var tierLynels = (tierData && tierData.markers || []).filter(function (x) { return x.cat === 'lynel' && x.px; });
    if (!tierLynels.length) return;
    var scaling = global.BOTW_SCALING || {};
    var goldMap = scaling.hardModeGold || {};
    var tierNames = scaling.tierNames || {};
    var isGold = isHardmode && getChainLevel(chainTier, 'LynelSeries') >= 4;
    var LYNEL_EN = {
      Enemy_Lynel_Junior: 'Lynel',
      Enemy_Lynel_Middle: 'Blue-Maned Lynel',
      Enemy_Lynel_Senior: 'White-Maned Lynel',
      Enemy_Lynel_Dark: 'Silver Lynel',
      Enemy_Lynel_Gold: 'Golden Lynel'
    };
    markers.forEach(function (dm) {
      if (!dm || dm.cat !== 'lynel' || !dm.px) return;
      if (dm._baseName === undefined) {
        dm._baseName = dm.name;
        dm._baseEn = dm.en;
      }
      var best = null, bd = 200 * 200;
      for (var i = 0; i < tierLynels.length; i++) {
        var tm = tierLynels[i];
        var dx = dm.px[0] - tm.px[0], dy = dm.px[1] - tm.px[1];
        var d2 = dx * dx + dy * dy;
        if (d2 < bd) { bd = d2; best = tm; }
      }
      if (!best) {
        dm.name = dm._baseName;
        dm.en = dm._baseEn;
        return;
      }
      var actor = best.actor;
      if (isGold && goldMap[actor]) actor = goldMap[actor];
      dm.name = tierNames[actor] || best.name || dm._baseName;
      dm.en = LYNEL_EN[actor] || dm._baseEn;
      dm.actor = actor;
    });
  }

  /* 合成敌人标记：小怪层 per-chain 混装（tier 文件 index 对齐）；boss 类不在此层 */
  function composeMarkers(chainTierArg, dlcStateArg) {
    if (!chainArr) buildIndex();
    var chainTier = chainTierArg || global.__chainTier || {};
    var st = dlcStateArg || dlcState();
    var isHardmode = !!(st && (st.hardmode || st.master));
    var out = [];
    var cursor = {};
    if (!global.BOTW_TIERS || !global.BOTW_TIERS[0] || !global.BOTW_TIERS[0].markers) {
      return out;
    }
    global.BOTW_TIERS[0].markers.forEach(function (m) {
      if (!SMALL_CATS[m.cat]) return;   /* boss 类实例跳过（保留旧标记） */
      if (m.chain) {
        var sp = m.chain;
        var t = getChainLevel(chainTier, sp);
        if (t > 3) t = 3;
        if (t < 0) t = 0;
        var arr = (chainArr[t] && chainArr[t][sp]) || [];
        var k = cursor[sp] || 0;
        cursor[sp] = k + 1;
        var picked = arr[k] || m;
        out.push(promoteGoldIfEligible(picked, sp, chainTier, isHardmode));
      } else {
        out.push(m);
      }
    });
    var isQuest = !!(st && (st.quest || st.dlc2));
    var questData = global.BOTW_TIERS && (global.BOTW_TIERS.quest || global.BOTW_TIER_QUEST);
    if (isQuest && questData && questData.markers) {
      out = out.concat(questData.markers);
    }
    var hardmodeData = global.BOTW_TIERS && (global.BOTW_TIERS.hardmode || global.BOTW_TIER_HARDMODE);
    if (isHardmode && hardmodeData && hardmodeData.markers) {
      var hmMarkers = [];
      hardmodeData.markers.forEach(function (m) {
        if (!SMALL_CATS[m.cat]) return;
        /* 天空八爪怪从普通八爪怪拆出独立分类，便于大师/普通模式分别展示 */
        if (m.actor === 'Enemy_AirOctarock' && m.cat !== 'airoctarock') {
          hmMarkers.push(Object.assign({}, m, { cat: 'airoctarock' }));
        } else {
          hmMarkers.push(m);
        }
      });
      out = out.concat(hmMarkers);
    }
    return out;
  }

  /* 合成营地层（P5）：按营地主链档位取对应 tier 同序条目 */
  function composeCamps(chainTierArg) {
    var chainTier = chainTierArg || global.__chainTier || {};
    var defTier = (typeof chainTier === 'number') ? chainTier : (chainTier.worldTier != null ? chainTier.worldTier : (global.__worldTier != null ? global.__worldTier : 0));
    var hot = [], all = [];
    if (!global.BOTW_TIERS || !global.BOTW_TIERS[0] || !global.BOTW_TIERS[0].camps) return { hot: hot, all: all };
    var t0All = global.BOTW_TIERS[0].camps.all || [];
    for (var i = 0; i < t0All.length; i++) {
      var c0 = t0All[i];
      var sp = getCampChain(c0);
      var t = sp ? getChainLevel(chainTier, sp) : defTier;
      if (t > 3) t = 3;
      if (t < 0) t = 0;
      var pick = (t > 0 && global.BOTW_TIERS[t] && global.BOTW_TIERS[t].camps && global.BOTW_TIERS[t].camps.all && global.BOTW_TIERS[t].camps.all[i]) ? global.BOTW_TIERS[t].camps.all[i] : c0;
      all.push(pick);
      if (pick.hot) hot.push(pick);
    }
    return { hot: hot, all: all };
  }

  /* 大师限定基础标记（data.js hard:1）：首次 apply 时收集，之后随大师开关摘放。
     V1.7.1 背景：Lynel23 是大师模式限定生成的人马（camp.js LYNEL_OVERRIDES 有实测掉落），
     普通模式无此布点，却常显在基础层 → 用户报「大师档才有的马出现在普通地图」。
     刻意不做成大师层小怪注入：会丢图标 / #N 编号 / Boss 卡片掉落信息，且 SMALL_CATS 本就不收 boss 类。 */
  var hardMarkers = null;
  function gateHardMarkers(arr, hardOn) {
    if (!hardMarkers) hardMarkers = arr.filter(function (m) { return m.hard; });
    hardMarkers.forEach(function (m) {
      var i = arr.indexOf(m);
      if (hardOn && i < 0) arr.push(m);
      else if (!hardOn && i >= 0) arr.splice(i, 1);
    });
  }

  /* 应用：swap BOTW_DATA.markers 的小怪层条目 + 重建营地层视图 + 重绘 */
  var _applying = false;
  function apply(chainTierArg, dlcStateArg) {
    if (_applying) return false;
    _applying = true;
    if (chainTierArg !== undefined && chainTierArg !== null) {
      global.__chainTier = chainTierArg;
    }
    if (!global.BOTW_TIERS || !global.BOTW_TIERS[0]) {
      console.warn('[BOTWmap] EnemyTiers.apply 跳过：tier 数据件未就绪');
      _applying = false;
      return false;
    }
    if (!chainArr) buildIndex();
    var map = global.__botwMap;
    if (!map || !global.BOTW_DATA) {
      console.warn('[BOTWmap] EnemyTiers.apply 跳过：地图或数据未就绪');
      _applying = false;
      return false;
    }

    /* 确保「天空八爪怪」分类已登记到 categories（供重叠列表/卡片/悬停/搜索统一读中文名） */
    if (Array.isArray(global.BOTW_DATA.categories) && !global.BOTW_DATA.categories.some(function (c) { return c.key === 'airoctarock'; })) {
      global.BOTW_DATA.categories.push({ key: 'airoctarock', en: 'Sky Octorok', cn: '天空八爪怪' });
      map._catCnMap = null;
    }

    var st = (dlcStateArg !== undefined && dlcStateArg !== null) ? dlcStateArg : dlcState();

    // 过滤旧小怪标记（先前注入的 _tm 标记与旧 enemies.js 的小怪标记），保留 Boss 5 类及所有其它非怪标记
    global.BOTW_DATA.markers = global.BOTW_DATA.markers.filter(function (mk) {
      return !mk._tm && !SMALL_CATS[mk.cat];
    });

    var markers = composeMarkers(global.__chainTier, st);
    global.BOTW_DATA.markers.push.apply(global.BOTW_DATA.markers, markers);

    // V1.7.1：大师限定标记摘放——开关关着从基础标记摘掉（普通地图不显示），开着放回。
    // 摘放与大师层注入同在 apply 单点，绘制/命中/计数/搜索随全链路重算自动一致。
    var masterOn = !!(st && (st.hardmode || st.master));
    gateHardMarkers(global.BOTW_DATA.markers, masterOn);
    // 同步 22 个普通莱尼尔标点显示名（含大师模式黄金莱尼尔）
    syncLynelNames(global.BOTW_DATA.markers, global.__chainTier, masterOn);

    // P5：营地层换源与武器联动
    var camps = composeCamps(global.__chainTier);
    global.BOTW_TIER_CAMPS = camps;
    if (global.CampLayer && global.CampLayer.reload) {
      global.CampLayer.reload(camps);
    }

    if (map._buildIndex) map._buildIndex();
    if (global.UI && global.UI.updateLayerList) global.UI.updateLayerList();
    map.draw();
    _applying = false;
    return true;
  }

  function saveDlc(st) {
    try { global.localStorage.setItem(K_DLC, JSON.stringify(st)); } catch (e) {}
  }

  function setDlc(key, on) {
    var st = dlcState();
    st[key] = on ? 1 : 0;
    if (key === 'quest') st.dlc2 = on ? 1 : 0;
    if (key === 'dlc2') st.quest = on ? 1 : 0;
    if (key === 'hardmode') st.master = on ? 1 : 0;
    if (key === 'master') st.hardmode = on ? 1 : 0;
    saveDlc(st);
    apply(global.__chainTier, st);
    return st;
  }

  function setGameMode(mode, opts) {
    var master = (mode === 'master' || mode === true);
    var st = dlcState();
    st.hardmode = master ? 1 : 0;
    st.master = master ? 1 : 0;
    saveDlc(st);

    /* 重新按新模式计算世界档位（仅在已有存档积分/击杀字典时重算） */
    var tierInput = lastDefeatInput;
    if (tierInput === null && global.__killPoints != null) tierInput = global.__killPoints;
    if (tierInput !== null) {
      var nextInfo = calcTier(tierInput, master);
      global.__chainTier = nextInfo.chainTier;
      global.__worldTier = nextInfo.worldTier;
      global.__killPoints = nextInfo.points;
      updateBadge(nextInfo);
    }

    if (global.ChestPanel && typeof global.ChestPanel.syncMode === 'function') {
      global.ChestPanel.syncMode(master);
    }
    if (!(opts && opts.skipApply)) {
      apply(global.__chainTier, st);
    }
    if (typeof window !== 'undefined' && window.dispatchEvent) {
      try {
        window.dispatchEvent(new CustomEvent('botw-game-mode-changed', { detail: { mode: master ? 'master' : 'normal', isMaster: master } }));
      } catch (e) {}
    }
    return st;
  }

  /* ============================================================
   * P3：世界档位推算算法与侧栏徽标（官方 LevelSensor + 社区隐藏分 ÷5 口径）
   *   - 每种普通怪只计前 10 次击杀，剧情 Boss 仅计 1 次
   *   - 玩家通用隐藏分 = 官方原始积分 ÷ 5
   *   - 怪物强度 = 原始积分 × 0.014（即 隐藏分 × 0.07）
   *   - 主力升级链（波克布林）门槛：16 (≈229分=Lv2) / 32 (≈457分=Lv3) / 48 (≈686分=Lv4)
   * ============================================================ */
  var BOSS_ONCE_FLAGS = {
    Defeated_Enemy_SiteBoss_Lsword_Num: 1,
    Defeated_Enemy_SiteBoss_Spear_Num: 1,
    Defeated_Enemy_SiteBoss_Sword_Num: 1,
    Defeated_Enemy_SiteBoss_Bow_Num: 1,
    Defeated_Enemy_Assassin_Senior_Num: 1,
    Defeated_Priest_Boss_Normal_Num: 1,
    Defeated_Enemy_GanonBeast_Num: 1
  };

  var lastDefeatInput = null;

  function calcBaseRawPoints(defeatDict) {
    var rawPoints = 0;
    if (typeof defeatDict === 'number') {
      rawPoints = defeatDict;
    } else if (defeatDict && typeof defeatDict.points === 'number') {
      rawPoints = defeatDict.points;
    } else if (defeatDict && typeof defeatDict === 'object') {
      var KS = (global.BOTW_SCALING && global.BOTW_SCALING.killScores) || [];
      KS.forEach(function (k) {
        var cnt = defeatDict[k.flag] || defeatDict[k.flag.replace(/^Defeated_/, '').replace(/_Num$/, '')] || 0;
        var cap = BOSS_ONCE_FLAGS[k.flag] ? 1 : 10;
        if (cnt > cap) cnt = cap;
        if (cnt > 0) rawPoints += (k.point || 0) * cnt;
      });
    }
    return rawPoints;
  }

  function calcBaseTier(enemyPower) {
    if (enemyPower >= 48) return { tier: 3, level: 4 };
    if (enemyPower >= 32) return { tier: 2, level: 3 };
    if (enemyPower >= 16) return { tier: 1, level: 2 };
    return { tier: 0, level: 1 };
  }

  function calcBaseChainTier(enemyPower) {
    var chainTier = {};
    var chains = (global.BOTW_SCALING && global.BOTW_SCALING.chains) || [];
    chains.forEach(function (c) {
      var t = 0;
      (c.actors || []).forEach(function (a, i) {
        if (enemyPower >= (a.threshold || 0)) t = i;
      });
      /* 先归一化到普通模式 0..3（避免 MoriblinSeries 的 5 个 actor 让 Dark=4 重复计一次） */
      if (t > 3) t = 3;
      chainTier[c.species] = t;
    });
    return chainTier;
  }

  function calcTierNormal(rawPoints, hiddenScore, enemyPower) {
    var base = calcBaseTier(enemyPower);
    return {
      points: rawPoints,
      hiddenScore: hiddenScore,
      enemyPower: enemyPower,
      tier: base.tier,         // 0..3
      worldTier: base.tier,    // 0..3
      level: base.level,       // 1..4
      label: 'Lv' + base.level,
      isMaster: false,
      chainTier: calcBaseChainTier(enemyPower),
      valueOf: function () { return base.level; },
      toString: function () { return 'Lv' + base.level; }
    };
  }

  function calcTierMaster(rawPoints, hiddenScore, enemyPower) {
    var base = calcBaseTier(enemyPower);
    var tier = Math.min(3, base.tier + 1);    // 地图数据件仅 0..3，最高映射到 tier-3
    var level = Math.min(4, base.level + 1);  // 大师模式整体 +1 档，Lv2..Lv4
    var baseChain = calcBaseChainTier(enemyPower);
    var chainTier = {};
    Object.keys(baseChain).forEach(function (sp) {
      if (sp === 'AssassinSeries') {
        chainTier[sp] = Math.min(1, baseChain[sp] + 1); // 依盖队无黄金，封顶干部
      } else {
        chainTier[sp] = Math.min(4, baseChain[sp] + 1); // 4 = 黄金（波克/莫力/蜥蜴/莱尼尔）
      }
    });
    return {
      points: rawPoints,
      hiddenScore: hiddenScore,
      enemyPower: enemyPower,
      tier: tier,
      worldTier: tier,
      level: level,
      label: 'Lv' + level,
      isMaster: true,
      chainTier: chainTier,
      valueOf: function () { return level; },
      toString: function () { return 'Lv' + level; }
    };
  }

  function calcTier(defeatDict, isMaster) {
    var master = (typeof isMaster === 'boolean') ? isMaster : isMasterMode();
    if (defeatDict !== undefined && defeatDict !== null) {
      lastDefeatInput = defeatDict;
    }
    var rawPoints = calcBaseRawPoints(defeatDict);
    var hiddenScore = Math.round((rawPoints / 5) * 10) / 10;
    var enemyPower = rawPoints * 0.014;
    return master
      ? calcTierMaster(rawPoints, hiddenScore, enemyPower)
      : calcTierNormal(rawPoints, hiddenScore, enemyPower);
  }

  function getBadgeEl() {
    var el = (typeof document !== 'undefined') && document.getElementById('worldTierBadge');
    if (!el && typeof document !== 'undefined') {
      /* V1.7.1：徽标挂在「探索度」折叠行右端（index.html 静态节点）。
         兜底创建也落在那里；极端时序下才退回报存档区。 */
      var wrap = document.querySelector('.stats-head-wrap');
      var parent = wrap || document.querySelector('.save-upload');
      if (parent) {
        el = document.createElement('span');
        el.id = 'worldTierBadge';
        el.className = 'tier-badge hidden';
        parent.appendChild(el);
      }
    }
    return el;
  }

  var lastTierInfo = null;

  var CHAIN_META = [
    { key: 'BokoblinSeries', zh: '波克布林', en: 'Bokoblin', zhT: ['红', '蓝', '黑', '白银', '黄金'], enT: ['Red', 'Blue', 'Black', 'Silver', 'Gold'] },
    { key: 'MoriblinSeries', zh: '莫力布林', en: 'Moblin', zhT: ['红', '蓝', '黑', '白银', '黄金'], enT: ['Red', 'Blue', 'Black', 'Silver', 'Gold'] },
    { key: 'LizalfosSeries', zh: '蜥蜴战士', en: 'Lizalfos', zhT: ['绿', '蓝', '黑', '白银', '黄金'], enT: ['Green', 'Blue', 'Black', 'Silver', 'Gold'] },
    { key: 'LynelSeries', zh: '莱尼尔', en: 'Lynel', zhT: ['红鬃', '蓝鬃', '白鬃', '白银', '黄金'], enT: ['Red', 'Blue', 'White', 'Silver', 'Gold'] },
    { key: 'AssassinSeries', zh: '依盖队', en: 'Yiga', zhT: ['成员', '干部', '干部', '干部', '干部'], enT: ['Footsoldier', 'Blademaster', 'Blademaster', 'Blademaster', 'Blademaster'] }
  ];

  var MILESTONES = [
    { zh: '鬼神大剑金词条', en: 'Fierce Deity Sword', score: 766.8 },
    { zh: '兽神剑金词条', en: 'Savage Lynel Sword', score: 1233.4 },
    { zh: '白银莱尼尔', en: 'Silver Lynel', score: 1257 },
    { zh: '近卫之枪金词条', en: 'Royal Guard\'s Spear', score: 1400.2 },
    { zh: '海利亚盾金词条', en: 'Hylian Shield', score: 1883.4 }
  ];

  function closeTierModal() {
    var modal = document.getElementById('worldTierModal');
    if (modal) modal.classList.add('hidden');
  }

  function openTierModal() {
    if (typeof document === 'undefined' || !lastTierInfo) return;
    var modal = document.getElementById('worldTierModal');
    if (!modal) {
      modal = document.createElement('div');
      modal.id = 'worldTierModal';
      modal.className = 'cl-modal wt-modal hidden';
      modal.setAttribute('role', 'dialog');
      modal.setAttribute('aria-modal', 'true');
      modal.innerHTML =
        '<div class="cl-card">' +
          '<div class="cl-head">' +
            '<h3 id="wtTitle"></h3>' +
            '<button type="button" id="wtClose" class="cl-close" aria-label="Close">×</button>' +
          '</div>' +
          '<div id="wtBody" class="cl-body wt-body"></div>' +
          '<div class="cl-foot">' +
            '<button type="button" id="wtAck" class="cl-ack"></button>' +
          '</div>' +
        '</div>';
      document.body.appendChild(modal);
      modal.addEventListener('click', function (e) {
        if (e.target === modal) closeTierModal();
      });
      var btnClose = document.getElementById('wtClose');
      var btnAck = document.getElementById('wtAck');
      if (btnClose) btnClose.addEventListener('click', closeTierModal);
      if (btnAck) btnAck.addEventListener('click', closeTierModal);
      window.addEventListener('keydown', function (e) {
        if (e.key === 'Escape' && !modal.classList.contains('hidden')) closeTierModal();
      });
    }

    var cur = lastTierInfo;
    var lvl = (cur.level != null) ? cur.level : ((cur.tier != null) ? (cur.tier + 1) : 1);
    var rawPts = (cur.points != null) ? cur.points : 0;
    var hidPts = (cur.hiddenScore != null) ? cur.hiddenScore : Math.round((rawPts / 5) * 10) / 10;
    var isEn = global.I18N && global.I18N.getLang() === 'en';
    var isMaster = !!cur.isMaster;

    var titleEl = document.getElementById('wtTitle');
    var ackEl = document.getElementById('wtAck');
    var bodyEl = document.getElementById('wtBody');
    if (titleEl) titleEl.textContent = isEn
      ? (isMaster ? 'World Level Guide · Master' : 'World Level Guide')
      : (isMaster ? '世界等级说明 · 大师模式' : '世界等级说明');
    if (ackEl) ackEl.textContent = isEn ? 'Got it' : '我知道了';

    var chainHtml = CHAIN_META.map(function (c) {
      var tIdx = (cur.chainTier && typeof cur.chainTier[c.key] === 'number') ? cur.chainTier[c.key] : 0;
      var tName = isEn ? (c.enT[tIdx] || c.enT[c.enT.length - 1]) : (c.zhT[tIdx] || c.zhT[c.zhT.length - 1]);
      return '<span class="wt-chain">' + (isEn ? c.en : c.zh) + '<b>' + tName + '</b></span>';
    }).join('');

    var mileHtml = MILESTONES.map(function (m) {
      var ok = hidPts >= m.score;
      var diff = Math.round((m.score - hidPts) * 10) / 10;
      var valText = ok
        ? (isEn ? '✓ ' + m.score : '✓ ' + m.score + '分')
        : (isEn ? '-' + diff : '差 ' + diff + '分');
      return '<div class="wt-mile' + (ok ? ' ok' : '') + '">' +
        '<span class="m-name">' + (isEn ? m.en : m.zh) + '</span>' +
        '<span class="m-val">' + valText + '</span>' +
      '</div>';
    }).join('');

    if (bodyEl) {
      bodyEl.innerHTML =
          '<div class="wt-hero">' +
          '<span class="wt-hero-lvl">' + (isEn ? ('World Lv' + lvl + (isMaster ? ' · Master' : '')) : ('世界等级 Lv' + lvl + (isMaster ? ' · 大师模式' : ''))) + '</span>' +
          '<span class="wt-hero-pts">' + (isEn ? 'Hidden Score ' + hidPts : '隐藏分 ' + hidPts + ' 分') +
            '<span class="wt-hero-sub">' + (isEn ? '(= raw / 5)' : '(= 官方积分 ÷ 5)') + '</span>' +
          '</span>' +
        '</div>' +
        '<div>' +
          '<div class="wt-sec-title">' + (isEn ? 'Core Rules' : '核心规则') + '</div>' +
          '<ul class="wt-rules">' +
            (isEn
              ? '<li>50 scored enemies: first <b>10</b> kills per normal enemy, <b>1</b> per story Boss.</li>' +
                '<li>Level tiers: <b>Lv2 ≥ 229</b> · <b>Lv3 ≥ 457</b> · <b>Lv4 ≥ 686</b> (Power = Score × 0.07).</li>' +
                (isMaster ? '<li>Master Mode: enemy tiers shift <b>+1 rank</b> (up to <b>Gold</b> for Bokoblin / Moblin / Lizalfos / Lynel; Yiga caps at Blademaster).</li>' : '')
              : '<li>50 种计分怪，普通怪每种仅计<b>前 10 次</b>，剧情 Boss 仅计 <b>1 次</b>。</li>' +
                '<li>升阶参考：<b>Lv2 ≥ 229</b> · <b>Lv3 ≥ 457</b> · <b>Lv4 ≥ 686</b>（强度 = 隐藏分 × 0.07）。</li>' +
                (isMaster ? '<li>大师模式：怪物位阶整体 <b>+1 档</b>（波克布林/莫力布林/蜥蜴战士/莱尼尔最高<b>黄金</b>，依盖队封顶干部）。</li>' : '')) +
          '</ul>' +
        '</div>' +
        '<div>' +
          '<div class="wt-sec-title">' + (isEn ? 'Current Enemy Tiers' : '当前怪物阶位') + '</div>' +
          '<div class="wt-chains">' + chainHtml + '</div>' +
        '</div>' +
        '<div>' +
          '<div class="wt-sec-title">' + (isEn ? 'Key Milestones (Gold Modifiers)' : '关键里程碑（金词条 / 满阶）') + '</div>' +
          '<div class="wt-miles">' + mileHtml + '</div>' +
        '</div>';
    }
    modal.classList.remove('hidden');
  }

  function updateBadge(info) {
    if (info !== undefined) lastTierInfo = info;
    var badge = getBadgeEl();
    if (!badge) return;
    if (!badge.dataset.wtBound) {
      badge.dataset.wtBound = '1';
      badge.addEventListener('click', function (e) {
        e.stopPropagation();
        openTierModal();
      });
    }
    if (!lastTierInfo) {
      badge.classList.add('hidden');
      badge.textContent = '';
      closeTierModal();
      return;
    }
    var cur = lastTierInfo;
    var lvl = (cur.level != null) ? cur.level : ((cur.tier != null) ? (cur.tier + 1) : 1);
    var rawPts = (cur.points != null) ? cur.points : 0;
    var hidPts = (cur.hiddenScore != null) ? cur.hiddenScore : Math.round((rawPts / 5) * 10) / 10;
    var hidStr = String(hidPts);
    var isEn = global.I18N && global.I18N.getLang() === 'en';
    var isMaster = !!cur.isMaster;
    if (isEn) {
      badge.textContent = 'World Lv' + lvl + (isMaster ? ' · Master' : '') + ' (' + hidStr + ' pts)';
      badge.title = 'Hidden Score (official LevelSensor points / 5)\n' +
        'Cap: first 10 kills per normal enemy, 1 per story Boss\n' +
        'Enemy Power = Hidden Score x 0.07 (Lv2 >=229 / Lv3 >=457 / Lv4 >=686)\n' +
        (isMaster ? 'Master Mode: enemy tiers shift +1 rank (Gold tier unlocked)\n' : '') +
        'Key milestones: Silver Lynel ~1257 | Savage Lynel Sword 1233.4 | Hylian Shield 1883.4';
    } else {
      badge.textContent = '世界等级' + lvl + (isMaster ? '·大师' : '') + '（' + hidStr + '分）';
      badge.title = '玩家通用隐藏分（= 官方 LevelSensor 原始积分 ÷ 5）\n' +
        '计分封顶：50 种计分怪，普通怪每种计前 10 只，剧情 Boss 仅计 1 次\n' +
        '强度换算：怪物强度 = 隐藏分 × 0.07（Lv2 ≥229分 / Lv3 ≥457分 / Lv4 ≥686分）\n' +
        (isMaster ? '大师模式：怪物位阶整体 +1 档（解锁黄金档）\n' : '') +
        '常见参考：白银莱尼尔 ≈1257分 · 兽神剑金词条 1233.4分 · 海利亚盾金词条 1883.4分';
    }
    badge.classList.remove('hidden');
  }

  function resetBadge() {
    lastTierInfo = null;
    updateBadge(null);
  }

  if (typeof document !== 'undefined') {
    if (global.I18N && global.I18N.onChange) {
      global.I18N.onChange(function () {
        if (lastTierInfo) updateBadge(lastTierInfo);
      });
    }
    var initBadgeOnReady = function () {
      if (global.__killPoints != null || (global.__saveCounts && global.__saveCounts.points != null)) {
        var pts = (global.__killPoints != null) ? global.__killPoints : global.__saveCounts.points;
        updateBadge(calcTier(pts));
      }
    };
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', initBadgeOnReady);
    } else {
      initBadgeOnReady();
    }
  }

  var EnemyTiers = {
    apply: apply,
    composeMarkers: composeMarkers,
    composeCamps: composeCamps,
    setDlc: setDlc,
    dlcState: dlcState,
    isMasterMode: isMasterMode,
    getGameMode: getGameMode,
    setGameMode: setGameMode,
    calcTier: calcTier,
    updateBadge: updateBadge,
    resetBadge: resetBadge
  };
  global.EnemyTiers = EnemyTiers;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = EnemyTiers;
  }
})(typeof window !== 'undefined' ? window : global);
