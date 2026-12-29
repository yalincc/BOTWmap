/* ============================================================
 * 旷野之息互动地图 · 装备板块（V1.6.0 / P4 升级）
 * ------------------------------------------------------------
 * 将「装备」并入探索面板（不加侧栏 Tab）：装备组 3 分类 =
 *   武器（196 件：单手剑/双手剑/长枪/弓/盾，V1.6.4 起含怪物营地掉落来源）
 *   防具（31 件：头/衣/裤）
 * 收录范围（用户拍板）：宝箱 / 任务奖励 / 怪物营地掉落三种来源；
 *   商店购买不收。数据源（V1.6.4）：
 *   - data/weapon_dex.js（WEAPON_DEX，196 条：weapons.js 宝箱来源
 *     ∪ monster-weapons.json 营地来源 ∪ 收集 flag key）
 *   - data/armors.js（BOTW_ARMORS，防具不变）
 *   - data/camp_weapons.js（CAMP_WEAPONS，卡片内"怪物营地"段定位反查；
 *     L3 营地图层绘制属后续 P4c，本版只做卡片内跳转）
 * 地图上画装备获取点（宝箱点位，Canvas 外部图层，经 map.js
 *   _extDraw / extHits 钩子），大师模式点位预留 hardPts 不画。
 * 点击装备点 / 搜索命中 → 装备卡片（类型 / 属性 / 获取宝箱列表 +
 *   怪物营地掉落段 + 定位跳转）。
 * 存档同步（P4b）：save_upload.js 反查 weapon_collect_save.js（IsGet_Weapon
 *   190 条）→ EquipDone.loadSave 注入存档完成集；isDone = 存档 ∪ 手动标记。
 * V1.7.2 点位级联动：isDone = 存档图鉴 ∪ 手动 ∪ 宝箱推导（该装备全部宝箱点已开）；
 *   地图标绘制/命中按「点位级」判完成（该点宝箱开 = 该点装备灭），宝箱完成态为唯一
 *   权威源（存档/手动同源），与宝箱一一对应，不新增存储。
 *
 * ★ 与地图引擎隔离：不侵入 map.js 业务逻辑，只注册绘制/命中回调。
 * ============================================================ */
(function () {
  'use strict';

  /* ---------- 数据 ---------- */
  /* P4a：武器切到 dex 图鉴库（196 条，含 camps 营地来源与 chestPts/hardPts） */
  var WEAPON_ITEMS = (typeof WEAPON_DEX !== 'undefined' && WEAPON_DEX.items) ? WEAPON_DEX.items : {};
  var ARMOR_ITEMS = (typeof BOTW_ARMORS !== 'undefined' && BOTW_ARMORS.items) ? BOTW_ARMORS.items : {};
  /* 装备大分类（用户拍板）：武器 / 盾牌 / 防具（上衣·裤子）。
     dex 里 type='盾' 的 33 件从武器拆出，独立成「盾牌」分类。 */
  var CAT_NAME = { weapon: '武器', shield: '盾牌', armor: '防具' };
  var CAT_COLOR = { weapon: '#d9a066', shield: '#7fb2e0', armor: '#c084d9' };
  var CAT_ORDER = ['weapon', 'shield', 'armor'];

  function getCatName(cat) {
    return (window.I18N && window.I18N.t) ? window.I18N.t('cat.' + cat, CAT_NAME[cat]) : CAT_NAME[cat];
  }
  function getSubName(sub) {
    if (!sub) return '';
    return (window.I18N && window.I18N.t) ? window.I18N.t('equip.sub.' + sub, sub) : sub;
  }

  /* 属性徽章配色（dex element 字段：火/冰/雷） */
  var ELEM_COLOR = { '火': '#e8574a', '冰': '#5fb8e6', '雷': '#b48ce8' };

  /* 分类图标（TOTKmap 资源，已复制到本项目 assets/icons/；96x96 透明底彩色剪影，直接使用无需抠白） */
  var ICON_SRC = {
    weapon: 'assets/icons/eq-weapon.png',
    shield: 'assets/icons/eq-shield.png',
    armor: 'assets/icons/eq-armor.png'
  };
  var iconCache = {};   /* kind -> 已加载的 Image（透明底原图） */
  var iconReady = false;
  function loadIcons() {
    if (iconReady) return;
    iconReady = true;
    Object.keys(ICON_SRC).forEach(function (kind) {
      var img = new Image();
      img.onload = function () {
        iconCache[kind] = img;   /* 透明底原图，地图与分类行统一直接绘制 */
      };
      img.src = ICON_SRC[kind];
    });
    window.__eIconCache = iconCache; /* 调试钩子（验证图标缓存状态） */
  }
  /* 面板分类行图标：透明底 PNG 原图直接显示（无需抠白/dataURL 替换） */

  /* 展平装备列表：每件一个条目；type='盾' 归入盾牌分类。
     P4a：dex 的 chestPts/hardPts 与 weapons.js obtain[].pts 同构（[px,py,type]），
     包一层 obtain 兼容结构，paint/hit/locate 主逻辑零改动。 */
  var ITEMS = [];
  Object.keys(WEAPON_ITEMS).forEach(function (id) {
    var w = WEAPON_ITEMS[id];
    var kind = (w.type === '盾') ? 'shield' : 'weapon';
    var obList = [{ kind: 'chest', pts: w.chestPts || [], hardPts: w.hardPts || [] }];
    if (w.fieldPts && w.fieldPts.length) {
      obList.push({ kind: 'field', pts: w.fieldPts });
    }
    ITEMS.push({
      id: id, kind: kind, name: w.name, en: w.en, type: w.type,
      atk: (w.atk != null ? w.atk : null), guard: (w.guard != null ? w.guard : null),
      durability: (w.dur != null ? w.dur : null),
      element: w.element || null, strong: !!w.strong, stub: !!w.stub,
      hard: !!w.hard,
      camps: w.camps || [],                                   // P4a：怪物营地来源（[{m,f,t,a,n}]）
      obtain: obList
    });
  });
  Object.keys(ARMOR_ITEMS).forEach(function (id) {
    var a = ARMOR_ITEMS[id];
    ITEMS.push({
      id: id, kind: 'armor', name: a.name, en: a.en, part: a.part,
      def: a.def, set: a.set, hard: !!a.hard, obtain: a.obtain || []
    });
  });

  /* id -> ITEMS 条目索引（V1.7.2：整件推导完成 allChestsDone 查表用） */
  var ITEM_BY_ID = {};
  ITEMS.forEach(function (it) { if (it.id) ITEM_BY_ID[it.id] = it; });

  var map = null;
  var ready = false;
  /* 勾选状态：{weapon:false, shield:false, armor:false} 默认全关（localStorage 记忆） */
  var K_LAYERS = 'botwmap.equipLayers.v1';
  var eLayers = { weapon: false, shield: false, armor: false };

  /* ---------- 完成态（V1.6.2 手动 localStorage；P4b 存档注入集） ---------- */
  var K_EQDONE = 'botwmap.equipDone.v1';
  var K_EQSAVE = 'botwmap.equipSaveDone.v1';   /* P4b：存档来源完成集（IsGet_Weapon 反查命中），同 chestSaveDone 模式 */
  var equipDone = new Set();
  try { JSON.parse(localStorage.getItem(K_EQDONE) || '[]').forEach(function (k) { equipDone.add(k); }); } catch (e) {}
  var equipSaveDone = new Set();               /* P4b：存档权威完成集（localStorage 持久化，跨会话保留） */
  try { JSON.parse(localStorage.getItem(K_EQSAVE) || '[]').forEach(function (k) { equipSaveDone.add(k); }); } catch (e) {}
  function persistEqDone(silentRemote) {
    try { localStorage.setItem(K_EQDONE, JSON.stringify(Array.from(equipDone))); } catch (e) {}
    if (!silentRemote && !window._botwApplyingUiPrefs) {
      try { window.dispatchEvent(new CustomEvent('botw-ui-prefs-changed')); } catch (e) {}
    }
  }
  function persistEqSaveDone() {
    try { localStorage.setItem(K_EQSAVE, JSON.stringify(Array.from(equipSaveDone))); } catch (e) {}
  }
  var eqListeners = [];
  var EquipDone = {
    /* 装备自身完成态：手动标记 ∪ 存档图鉴 IsGet_Weapon */
    isDone: function (id) {
      if (!id) return false;
      return equipDone.has(id) || equipSaveDone.has(id);
    },
    /* 点位级完成态（参考 TOTKmap 宝箱↔装备单点联动）：装备自身已完成 OR 该点位宝箱已开 */
    isPointDone: function (it, pt) {
      if (!it) return false;
      if (EquipDone.isDone(it.id)) return true;
      if (pt && window.ChestPanel && window.ChestPanel.isDone && window.ChestPanel.isDone(pt)) return true;
      return false;
    },
    /* 点位级完成来源：存档完成(含同点位存档宝箱)→false，纯手动→true */
    isPointManualOnly: function (it, pt) {
      if (!it) return false;
      if (equipSaveDone.has(it.id)) return false;
      if (pt && window.ChestPanel && window.ChestPanel.isDone && window.ChestPanel.isDone(pt)) {
        return !!(window.ChestPanel.isManualOnly && window.ChestPanel.isManualOnly(pt));
      }
      return equipDone.has(it.id);
    },
    /* P4b：存档注入（save_upload.js 反查 IsGet_Weapon 命中后调用；keys = dex key 数组）。 */
    loadSave: function (keys) {
      equipSaveDone = new Set();
      (keys || []).forEach(function (k) { if (k) equipSaveDone.add(k); });
      var deduped = false;
      equipDone.forEach(function (k) { if (equipSaveDone.has(k)) { equipDone.delete(k); deduped = true; } });
      if (deduped) persistEqDone(true);
      persistEqSaveDone();
      eqListeners.forEach(function (fn) { try { fn(); } catch (e) {} });
      return equipSaveDone.size;
    },
    saveCount: function () { return equipSaveDone.size; },
    /* 标记/取消：仅同步当前选中的 activePt 这 1 个同坐标宝箱，绝不批量污染全图其他宝箱 */
    toggle: function (it, activePt) {
      if (!it || !it.id) return null;
      var had = equipDone.has(it.id);
      var st;
      if (had) { equipDone.delete(it.id); st = { done: false }; }
      else { equipDone.add(it.id); st = { done: true }; }
      persistEqDone();
      if (activePt && window.ChestPanel && window.ChestPanel.markPoints) {
        var isChestPt = (it.obtain || []).some(function (ob) {
          if (!ob || ob.kind !== 'chest') return false;
          var list = (ob.pts || []).concat(ob.hardPts || []);
          return list.some(function (p) { return p === activePt || (p[0] === activePt[0] && p[1] === activePt[1]); });
        });
        if (isChestPt) window.ChestPanel.markPoints([activePt], st.done);
      }
      eqListeners.forEach(function (fn) { try { fn(); } catch (e) {} });
      return st;
    },
    getManualDone: function () { return Array.from(equipDone); },
    applyManualDone: function (arr) {
      equipDone = new Set();
      (arr || []).forEach(function (k) { if (k && !equipSaveDone.has(k)) equipDone.add(k); });
      persistEqDone(true);
      eqListeners.forEach(function (fn) { try { fn(); } catch (e) {} });
    },
    onChange: function (fn) { eqListeners.push(fn); }
  };

  /* ---------- 面板注入 ---------- */
  function injectPanel() {
    var wrap = document.getElementById('layerList');
    if (!wrap) return;

    var grp = document.createElement('div');
    grp.className = 'lg-group';
    grp.dataset.group = '装备';
    var g = document.createElement('div');
    g.className = 'lg';
    var gLabel = document.createElement('span');
    gLabel.textContent = window.I18N ? window.I18N.t('group.装备', '装备') : '装备';
    var gBtn = document.createElement('button');
    gBtn.type = 'button';
    gBtn.className = 'lg-btn';
    gBtn.dataset.group = '装备';
    gBtn.title = '一键勾选 / 取消本组全部装备分类';
    g.appendChild(gLabel); g.appendChild(gBtn);
    grp.appendChild(g);
    var lrows = document.createElement('div');
    lrows.className = 'lrows';
    grp.appendChild(lrows);

    CAT_ORDER.forEach(function (cat) {
      var n = 0;
      ITEMS.forEach(function (it) { if (it.kind === cat) n++; });
      var row = document.createElement('div');
      row.className = 'lrow' + (eLayers[cat] ? ' on' : '');
      row.dataset.ecat = cat;
      var cname = getCatName(cat);
      row.innerHTML =
        '<img class="eq-lrow-ic" data-kind="' + cat + '" src="' + ICON_SRC[cat] + '" alt="">' +
        '<span class="lname">' + cname + '</span>' +
        '<span class="lprog">' + n + '</span>';
      row.title = '点击整行切换显示 / 隐藏（' + cname + '获取点）';
      row.addEventListener('click', function () {
        eLayers[cat] = !eLayers[cat];
        row.classList.toggle('on', eLayers[cat]);
        try { localStorage.setItem(K_LAYERS, JSON.stringify(eLayers)); } catch (e) {}
        drawExt();
        if (!window._botwApplyingUiPrefs) try { window.dispatchEvent(new CustomEvent('botw-ui-prefs-changed')); } catch (e) {}
      });
      lrows.appendChild(row);
    });
    /* 插入到「任务」组之后（顺位：探索 → 收集 → 任务 → 装备） */
    var questGrp = wrap.querySelector('.lg-group[data-group="任务"]');
    if (questGrp) wrap.insertBefore(grp, questGrp.nextSibling);
    else wrap.appendChild(grp);

    gBtn.addEventListener('click', function () {
      var campOn = !!(window.CampPanel && window.CampPanel.isOn && window.CampPanel.isOn('hot'));
      var allOn = CAT_ORDER.every(function (c) { return eLayers[c]; }) && (!window.CampPanel || campOn);
      setAllEquip(!allOn);
      if (window.CampPanel && typeof window.CampPanel.setAll === 'function') window.CampPanel.setAll(!allOn);
      if (window.__syncLayerBtns) window.__syncLayerBtns();
      if (window.UI && typeof window.UI.updateLayerList === 'function') window.UI.updateLayerList();
    });
    /* 组按钮刚建好，主动让 ui.js 补上「全选本组 / 清空本组」文字（否则是个空白扁圆） */
    if (window.__syncLayerBtns) window.__syncLayerBtns();
    if (window.UI && typeof window.UI.updateLayerList === 'function') window.UI.updateLayerList();
  }

  function drawExt() {
    if (!map || !ready) return;
    map.draw();
  }

  /* 装备获取点：武器层画武器宝箱点，防具层画防具宝箱点；完成态降透明 + 右上角绿勾 */
  function paint(ctx) {
    if (!map) return;
    window.__ePaints = (window.__ePaints || 0) + 1; /* 调试计数 */
    var scale = map.view.scale;
    /* V1.6.2：随缩放自适应（装备图标几乎无透明边距，画布取同视觉的 0.8 倍） */
    var size = Math.round(window.CardLayout.markerSize(scale) * 0.8);
    var on = {};
    CAT_ORDER.forEach(function (c) { if (eLayers[c]) on[c] = true; });
    if (!CAT_ORDER.some(function (c) { return on[c]; })) return;

    var pad = 60;
    var x0 = Math.max(0, (-pad - map.view.x) / scale), y0 = Math.max(0, (-pad - map.view.y) / scale);
    var x1 = Math.min(map.MW, (map.w + pad - map.view.x) / scale), y1 = Math.min(map.MH, (map.h + pad - map.view.y) / scale);

    for (var i = 0; i < ITEMS.length; i++) {
      var it = ITEMS[i];
      if (!on[it.kind]) continue;
      var color = CAT_COLOR[it.kind] || '#888';
      for (var k = 0; k < it.obtain.length; k++) {
        var ob = it.obtain[k];
        if (!ob || (ob.kind !== 'chest' && ob.kind !== 'field') || !ob.pts) continue;
        var pts = ob.pts;
        for (var j = 0; j < pts.length; j++) {
          var px = pts[j];
          if (px[0] < x0 || px[0] > x1 || px[1] < y0 || px[1] > y1) continue;
          /* 点位级完成态：装备自身已完成 OR 同坐标宝箱已开 */
          var pDone = (ob.kind === 'chest') ? EquipDone.isPointDone(it, px) : EquipDone.isDone(it.id);
          /* V1.6.6：设置里勾了「隐藏已完成的装备」→ 已完成的点直接跳过（与命中同步，见 hit()） */
          if (pDone && window.BOTW_SETTINGS.hideCat('equip')) continue;
          var sx = map.view.x + px[0] * scale, sy = map.view.y + px[1] * scale;
          ctx.save();
          ctx.globalAlpha = pDone ? 0.65 : 1;   /* V1.6.2：完成态降透明 */
          /* 分类图标（武器=剑 / 盾牌=盾 / 防具=衣）；未就绪回退自绘 */
          var ic = iconCache[it.kind];
          if (ic) {
            try { ctx.drawImage(ic, sx - size / 2, sy - size / 2, size, size); }
            catch (e) { if (it.kind === 'shield') drawShield(ctx, sx, sy, size, color); else drawSword(ctx, sx, sy, size, color); }
          } else if (it.kind === 'shield') drawShield(ctx, sx, sy, size, color);
          else if (it.kind === 'armor') drawTunic(ctx, sx, sy, size, color);
          else drawSword(ctx, sx, sy, size, color);
          if (pDone) window.CardLayout.doneCheck(ctx, sx + size / 2 - 5, sy - size / 2 + 5, 7, EquipDone.isPointManualOnly(it, px));
          ctx.restore();
          if (map.registerIconBox) map.registerIconBox(sx, sy, size / 2, size / 2);
          var eqZoomOk = map.isChestEquipLabelZoomOk ? map.isChestEquipLabelZoomOk() : (scale >= 0.75);
          if (map.showChestEquipNames && eqZoomOk && map.registerLabel) {
            var eqName = window.I18N ? window.I18N.nameOf(it) : (it.name || it.en || '');
            if (eqName) {
              map.registerLabel({
                text: eqName,
                sx: sx, sy: sy,
                halfW: size / 2, halfH: size / 2,
                priority: 6, done: pDone
              });
            }
          }
        }
      }
    }
  }

  /* 命中：装备获取点（屏幕 12px 容差），返回 {type:'equip', equip} */
  function hit(mx, my) {
    if (!map) return null;
    var tol = (window.CardLayout.markerSize(map.view.scale) * 0.8 / 2 + 4) / map.view.scale;
    var best = null, bestPt = null, bd = 1e18;
    for (var i = 0; i < ITEMS.length; i++) {
      var it = ITEMS[i];
      if (!eLayers[it.kind]) continue;
      for (var k = 0; k < it.obtain.length; k++) {
        var ob = it.obtain[k];
        if (!ob || (ob.kind !== 'chest' && ob.kind !== 'field') || !ob.pts) continue;
        for (var j = 0; j < ob.pts.length; j++) {
          var p = ob.pts[j];
          /* V1.7.2：点位级——隐藏的已完成点不参与命中（该点宝箱已开；V1.6.6 口径随点位级细化） */
          if (ob.kind === 'chest' && window.BOTW_SETTINGS.hideCat('equip') && EquipDone.isPointDone(it, p)) continue;
          var dx = p[0] - mx, dy = p[1] - my;
          if (Math.abs(dx) <= tol && Math.abs(dy) <= tol) {
            var d = dx * dx + dy * dy;
            if (d < bd) { bd = d; best = it; bestPt = p; }
          }
        }
      }
    }
    return best ? { type: 'equip', equip: best, _r: best, _p: bestPt } : null;
  }

  /* 定位：飞到装备首个获取点（或指定点）；P4a：无宝箱点的纯营地掉落武器回落营地首个刷点 */
  function locate(it, idx) {
    if (!map || !it) return;
    var p = null;
    for (var k = 0; k < it.obtain.length; k++) {
      if (it.obtain[k] && it.obtain[k].pts && it.obtain[k].pts.length) { p = it.obtain[k].pts[idx || 0]; break; }
    }
    if (!p) { var cp = locateCampPt(it, 0); if (cp) p = cp; }
    if (!p) return;
    locateByPoint(p);
  }

  /* 按像素坐标直接定位（供"获取来源"逐个点位跳转；坐标已是像素坐标无需变换） */
  function locateByPoint(p) {
    if (!map || !p) return;
    map.view.scale = Math.min(Math.max(map.view.scale, 1.2), map.maxScale);
    map.view.x = map.w / 2 - p[0] * map.view.scale;
    var vy = (window.CardLayout && window.CardLayout.focusY) ? window.CardLayout.focusY(map) : (map.h / 2);
    map.view.y = vy - p[1] * map.view.scale;
    map.draw();
    if (window.closeMobileSidebar) window.closeMobileSidebar();
    if (map.pulseAt) map.pulseAt(p[0], p[1]);   /* V1.6.1 调整g：定位脉冲光圈 */
    /* V1.6.1 调整i：跳转后按新目标点重算避让 */
    var card = document.getElementById('equipCard');
    if (card && !card.classList.contains('hidden') && map.m2s) {
      card.dataset.manual = '';
      var sp = map.m2s(p);
      map.layoutCard(card, sp[0], sp[1]);
    }
  }

  /* P4a：装备卡片营地条目 → 优先查 BOTW_TIER_CAMPS（对齐档位体系），回退 CAMP_WEAPONS 反查首个刷点像素坐标。 */
  function locateCampPt(it, idx) {
    var c = it.camps && it.camps[idx];
    if (!c || !c.a) return null;
    var CW = (typeof window !== 'undefined' && window.BOTW_TIER_CAMPS && window.BOTW_TIER_CAMPS.all && window.BOTW_TIER_CAMPS.all.length)
      ? window.BOTW_TIER_CAMPS
      : ((typeof CAMP_WEAPONS !== 'undefined') ? CAMP_WEAPONS : null);
    if (!CW || !CW.all) return null;
    for (var i = 0; i < CW.all.length; i++) {
      var camp = CW.all[i];
      if (camp.a !== c.a) continue;
      if ((camp.w || []).indexOf(it.id) < 0) continue;
      if (camp.loc && camp.loc.length) return camp.loc[0];
    }
    return null;
  }

  /* 剑形标记（武器）：剑尖朝上 + 护手 + 剑柄 */
  function drawSword(ctx, cx, cy, size, color) {
    var h = size / 2;
    ctx.strokeStyle = 'rgba(255,255,255,.9)';
    /* 剑身（尖朝上） */
    ctx.fillStyle = color;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cx - h * 0.30, cy + h * 0.45);
    ctx.lineTo(cx - h * 0.14, cy - h * 0.55);
    ctx.lineTo(cx, cy - h);
    ctx.lineTo(cx + h * 0.14, cy - h * 0.55);
    ctx.lineTo(cx + h * 0.30, cy + h * 0.45);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    /* 护手（横线） */
    ctx.beginPath();
    ctx.moveTo(cx - h * 0.75, cy + h * 0.35);
    ctx.lineTo(cx + h * 0.75, cy + h * 0.35);
    ctx.stroke();
    /* 剑柄 */
    ctx.fillStyle = color;
    ctx.fillRect(cx - h * 0.16, cy + h * 0.38, h * 0.32, h * 0.34);
    ctx.strokeRect(cx - h * 0.16, cy + h * 0.38, h * 0.32, h * 0.34);
    /* 柄尾 */
    ctx.fillRect(cx - h * 0.24, cy + h * 0.72, h * 0.48, h * 0.1);
  }

  /* 盾形标记（防具）：上平 + 下尖盾形 + 中央十字纹章 */
  function drawShield(ctx, cx, cy, size, color) {
    var h = size / 2;
    ctx.fillStyle = color;
    ctx.strokeStyle = 'rgba(255,255,255,.9)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cx - h * 0.55, cy - h * 0.55);
    ctx.lineTo(cx + h * 0.55, cy - h * 0.55);
    ctx.lineTo(cx + h * 0.55, cy + h * 0.12);
    ctx.quadraticCurveTo(cx + h * 0.55, cy + h * 0.62, cx, cy + h);
    ctx.quadraticCurveTo(cx - h * 0.55, cy + h * 0.62, cx - h * 0.55, cy + h * 0.12);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    /* 中央十字纹章（竖十字） */
    ctx.strokeStyle = 'rgba(20,24,28,.85)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(cx, cy - h * 0.35);
    ctx.lineTo(cx, cy + h * 0.5);
    ctx.moveTo(cx - h * 0.32, cy - h * 0.02);
    ctx.lineTo(cx + h * 0.32, cy - h * 0.02);
    ctx.stroke();
  }

  /* 上衣形标记（防具 fallback）：矩形衣身 + V 领 + 下摆 */
  function drawTunic(ctx, cx, cy, size, color) {
    var h = size / 2;
    ctx.fillStyle = color;
    ctx.strokeStyle = 'rgba(255,255,255,.9)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cx - h * 0.55, cy - h * 0.55);
    ctx.lineTo(cx + h * 0.55, cy - h * 0.55);
    ctx.lineTo(cx + h * 0.55, cy + h * 0.2);
    ctx.quadraticCurveTo(cx + h * 0.55, cy + h * 0.7, cx, cy + h);
    ctx.quadraticCurveTo(cx - h * 0.55, cy + h * 0.7, cx - h * 0.55, cy + h * 0.2);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    /* V 领 */
    ctx.strokeStyle = 'rgba(20,24,28,.8)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(cx - h * 0.2, cy - h * 0.4);
    ctx.lineTo(cx, cy);
    ctx.lineTo(cx + h * 0.2, cy - h * 0.4);
    ctx.stroke();
  }

  /* ---------- 装备卡片 ---------- */
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /* 宝箱类型中文/英文名（V1.6.2：坐标数字玩家无感，改用宝箱类型；数据 chests.js chestTypeCn） */
  function chestTypeCn(p) {
    var dict = (typeof BOTW_CHESTS !== 'undefined' && BOTW_CHESTS.chestTypeCn) ? BOTW_CHESTS.chestTypeCn : {};
    var t = p && p[2];
    var cn = (t && dict[t]) ? dict[t] : '宝箱';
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

  /* V1.6.1 调整5：hover 预览态机 hidden | preview | fixed（同 quest.js） */
  var pv = { mode: 'hidden', ref: null, pt: null };
  var previewNow = false;

  /* P4a：openCard 入口归一——外部（搜索/测试/其他模块）可能传 dex 原始条目
     （有 type/camps 无 kind/obtain），就地补全成内部等价条目 */
  function normItem(it) {
    if (!it) return it;
    if (it.kind && it.obtain) return it;              // 已是 ITEMS 条目
    /* 有 id 优先查全量库；裸 dex 条目无 id 时按 name 反查（补回 id，供定位/完成态用） */
    var w = it, id = it.id || null;
    if (typeof WEAPON_DEX !== 'undefined' && WEAPON_DEX.items) {
      if (id && WEAPON_DEX.items[id]) { w = WEAPON_DEX.items[id]; }
      else if (!id && it.name) {
        var ks = Object.keys(WEAPON_DEX.items);
        for (var i = 0; i < ks.length; i++) {
          if (WEAPON_DEX.items[ks[i]].name === it.name) { id = ks[i]; w = WEAPON_DEX.items[ks[i]]; break; }
        }
      }
    }
    return {
      id: id,
      kind: w.part ? 'armor' : (w.type === '盾') ? 'shield' : 'weapon',
      name: w.name, en: w.en, type: w.type, part: w.part, def: w.def, set: w.set,
      atk: (w.atk != null ? w.atk : null), guard: (w.guard != null ? w.guard : null),
      durability: (w.dur != null ? w.dur : null),
      element: w.element || null, strong: !!w.strong, stub: !!w.stub, hard: !!w.hard,
      camps: w.camps || [],
      obtain: w.obtain || [{ kind: 'chest', pts: w.chestPts || [], hardPts: w.hardPts || [] }]
    };
  }

  function openCard(rawIt, initPt) {
    var it = normItem(rawIt);
    var card = document.getElementById('equipCard');
    var body = document.getElementById('equipCardBody');
    if (!card || !body) return;
    card.dataset.manual = '';   /* V1.6.1 调整i：新卡 → 清除手动态，重新避让 */
    pv.mode = 'fixed'; pv.ref = it; pv.pt = null;   /* 点击路径默认固定态（onHoverExt 随后覆盖为 preview） */

    var isEn = (window.I18N && window.I18N.getLang() === 'en');
    var kindCn = getCatName(it.kind);
    var sub = (it.kind === 'weapon' || it.kind === 'shield') ? (it.type || '') : (it.part || '');
    var subDisplay = getSubName(sub);
    var chipCls = 'tk-chip-' + (it.kind === 'weapon' ? 'main' : it.kind === 'shield' ? 'sub' : 'mini');

    var normalPts = [], hardPts = [], fieldPts = [];
    it.obtain.forEach(function (ob) {
      if (!ob) return;
      if (ob.kind === 'chest') {
        (ob.pts || []).forEach(function (p) { normalPts.push(p); });
        (ob.hardPts || []).forEach(function (p) { hardPts.push(p); });
      } else if (ob.kind === 'field') {
        (ob.pts || []).forEach(function (p) { fieldPts.push(p); });
      }
    });
    var allPts = normalPts.concat(hardPts).concat(fieldPts);
    var initIdx = -1;
    if (initPt && allPts.length) {
      for (var pi = 0; pi < allPts.length; pi++) {
        if (allPts[pi] === initPt || (allPts[pi][0] === initPt[0] && allPts[pi][1] === initPt[1])) {
          initIdx = pi;
          break;
        }
      }
    }
    var activePt = (initIdx >= 0) ? allPts[initIdx]
      : (allPts.length ? allPts[0] : (it.camps && it.camps.length ? locateCampPt(it, 0) : null));
    var done = EquipDone.isPointDone(it, activePt);

    var h = '';
    /* 头部：分类徽章 + 大师模式徽章 + 关闭（V1.6.2：大师模式徽章从英文名后移到分类行） */
    h += '<div class="tk-grip">';
    h += '<span class="tk-chip ' + chipCls + '">' + esc(kindCn) + (subDisplay ? ' · ' + esc(subDisplay) : '') + '</span>';
    if (it.hard) h += '<span class="q-badge-hard" style="background:rgba(139,92,246,.16);border-color:#8a5cf6;color:#b18cff">' + (window.I18N ? window.I18N.t('equip.masterMode', '大师模式') : '大师模式') + '</span>';
    /* P4a：属性徽章（火/冰/雷）+ 强装徽章（attack>=50 或盾 guard>=70） */
    if (it.element) {
      var elemName = isEn ? ({ '火': 'Fire', '冰': 'Ice', '雷': 'Shock' }[it.element] || it.element) : (it.element + '属性');
      h += '<span class="q-badge-hard" style="background:' + (ELEM_COLOR[it.element] || '#888') + '22;border-color:' + (ELEM_COLOR[it.element] || '#888') + ';color:' + (ELEM_COLOR[it.element] || '#ccc') + '">' + esc(elemName) + '</span>';
    }
    if (it.strong) h += '<span class="q-badge-hard" style="background:rgba(242,201,76,.14);border-color:#f2c94c;color:#f2c94c">' + (window.I18N ? window.I18N.t('equip.strong', '强装') : '强装') + '</span>';
    if (done) h += '<span class="tk-done-tick" title="' + (window.I18N ? window.I18N.t('card.saveDone', '已完成') : '已完成') + '">✓</span>';
    var eIdx = -1;
    for (var ii = 0; ii < ITEMS.length; ii++) { if (ITEMS[ii].id === it.id) { eIdx = ii; break; } }
    h += '<span class="tk-grip-acts">' +
      (eIdx > 0 ? '<button type="button" class="tk-icon-btn tk-nav" id="eqPrev" title="' + (window.I18N ? window.I18N.t('card.prev', '上一个') : '上一件装备') + '">‹</button>' : '') +
      (eIdx < ITEMS.length - 1 && eIdx >= 0 ? '<button type="button" class="tk-icon-btn tk-nav" id="eqNext" title="' + (window.I18N ? window.I18N.t('card.next', '下一个') : '下一件装备') + '">›</button>' : '') +
      '<button type="button" class="tk-icon-btn mob-only mob-expand-btn" id="eqMobExpand" title="' + (isEn ? 'Expand / Collapse' : '展开 / 收起') + '">⤢</button>' +
      '<button type="button" class="tk-close" id="eqCardClose" title="' + (window.I18N ? window.I18N.t('side.close', '关闭') : '关闭') + '">×</button></span>';
    h += '</div><div class="mob-scroll">';

    var mainTitle = isEn ? (it.en || it.name || 'Unknown') : (it.name || '名称待补充');
    var subTitle = isEn ? (it.en ? it.name : '') : (it.en || '');

    /* 标题行：装备名 + [复制]（V1.6.2：⧉ 图标改文字，紧跟名字） */
    h += '<div class="tk-title-row">' +
      '<h3 class="tk-name">' + (eIdx >= 0 ? '#' + (eIdx + 1) + ' ' : '') + esc(mainTitle) + '</h3>' +
      '<button type="button" class="tk-copy" id="eqCopy" title="' + (window.I18N ? window.I18N.t('card.copy.title', '复制装备名') : '复制装备名') + '">' + (window.I18N ? window.I18N.t('card.copy', '[复制]') : '[复制]') + '</button>' +
      '</div>';
    if (subTitle && subTitle !== mainTitle) h += '<div class="qcard-en">' + esc(subTitle) + '</div>';
    if (it.stub) h += '<div class="tk-none">' + (window.I18N ? window.I18N.t('equip.noStatic', '该武器暂无静态数据（仅有收集标记，图鉴信息待补充）') : '该武器暂无静态数据（仅有收集标记，图鉴信息待补充）') + '</div>';

    var tType = window.I18N ? window.I18N.t('equip.type', '类型') : '类型';
    var tPart = window.I18N ? window.I18N.t('equip.part', '部位') : '部位';
    var tAtk = window.I18N ? window.I18N.t('equip.atk', '攻击') : '攻击';
    var tDef = window.I18N ? window.I18N.t('equip.def', '防御') : '防御';
    var tDur = window.I18N ? window.I18N.t('equip.durability', '耐久') : '耐久';
    var tSet = window.I18N ? window.I18N.t('equip.set', '套装') : '套装';
    var tPending = window.I18N ? window.I18N.t('equip.pending', '待补充') : '待补充';

    /* 属性（V1.6.2：盾显示 防御 + 耐久，不再误显攻击；P4a：盾防御取 dex guard 字段） */
    if (it.kind === 'weapon' || it.kind === 'shield') {
      if (subDisplay) h += '<div class="tk-kv"><span class="tk-k">' + esc(tType) + '</span><span class="tk-v">' + esc(subDisplay) + '</span></div>';
      if (it.kind === 'shield') {
        h += '<div class="tk-kv"><span class="tk-k">' + esc(tDef) + '</span><span class="tk-v">' + (it.guard != null ? it.guard : '<span class="tk-pending">' + esc(tPending) + '</span>') + '</span></div>';
      } else {
        h += '<div class="tk-kv"><span class="tk-k">' + esc(tAtk) + '</span><span class="tk-v">' + (it.atk != null ? it.atk : '<span class="tk-pending">' + esc(tPending) + '</span>') + '</span></div>';
      }
      h += '<div class="tk-kv"><span class="tk-k">' + esc(tDur) + '</span><span class="tk-v">' + (it.durability != null ? it.durability : '<span class="tk-pending">' + esc(tPending) + '</span>') + '</span></div>';
    } else {
      if (subDisplay) h += '<div class="tk-kv"><span class="tk-k">' + esc(tPart) + '</span><span class="tk-v">' + esc(subDisplay) + '</span></div>';
      var setVal = it.set ? (isEn && window.I18N ? window.I18N.armorSetOf(it.set) : it.set) : null;
      h += '<div class="tk-kv"><span class="tk-k">' + esc(tSet) + '</span><span class="tk-v">' + (setVal ? esc(setVal) : '<span class="tk-pending">' + esc(tPending) + '</span>') + '</span></div>';
    }

    /* 当前点位坐标 / 一句话说明动态占位（随点位切换刷新） */
    h += '<div id="eqPointMeta"></div>';

    /* 极简多点位切换条：仅多点位时显示一行紧凑序号胶囊 */
    function compactPtsHtml(list, cls, base) {
      return '<div style="display:flex;flex-wrap:wrap;gap:5px;margin-top:4px">' + list.map(function (p, i) {
        var trg = (window.ChestTrigger && window.ChestTrigger.short) ? window.ChestTrigger.short(p) : null;
        var tLabel = esc(trg || chestTypeCn(p));
        var tip = isEn ? ('Switch to #' + (i + 1) + ' (' + tLabel + ')') : ('切换到 #' + (i + 1) + '（' + tLabel + '）');
        return '<span class="fp ' + cls + '" data-eq-pt="' + (base + i) + '" title="' + tip + '" style="flex:0 0 auto;padding:3px 9px">' +
          '<span class="num">' + (i + 1) + '</span></span>';
      }).join('') + '</div>';
    }
    var obtainHtml = '';
    var spotsUnit = window.I18N ? window.I18N.t('equip.spotsCount', '处') : '处';
    if (allPts.length > 1) {
      if (normalPts.length) {
        obtainHtml += '<div class="eq-obtain-h">' + (isEn ? 'Normal Chests' : '普通点位') + '<span class="tk-src">' + normalPts.length + ' ' + spotsUnit + '</span></div>' + compactPtsHtml(normalPts, 'fp-normal', 0);
      }
      if (hardPts.length) {
        obtainHtml += '<div class="eq-obtain-h fp-hard-h">' + (isEn ? 'Master Mode' : '大师模式') + '<span class="tk-src">' + hardPts.length + ' ' + spotsUnit + '</span></div>' + compactPtsHtml(hardPts, 'fp-hard', normalPts.length);
      }
      if (fieldPts.length) {
        obtainHtml += '<div class="eq-obtain-h fp-field-h">' + (isEn ? 'Wild Spawns' : '野外点位') + '<span class="tk-src">' + fieldPts.length + ' ' + spotsUnit + '</span></div>' + compactPtsHtml(fieldPts, 'fp-field', normalPts.length + hardPts.length);
      }
    }
    var campHtml = '';
    if (it.camps && it.camps.length) {
      var campHeader = window.I18N ? window.I18N.t('equip.campDrops', '怪物营地掉落') : '怪物营地掉落';
      var monsterUnit = window.I18N ? window.I18N.t('equip.monstersCount', '种怪物') : '种怪物';
      campHtml = '<div class="eq-obtain-h eq-camp-h" id="eqCampToggle" style="cursor:pointer" title="' + (isEn ? 'Click to expand / collapse monster list' : '点击展开 / 收起怪物清单') + '">' +
        campHeader + '<span class="tk-src">' + it.camps.length + ' ' + monsterUnit + ' ▸</span></div>' +
        '<div class="flow-pts" id="eqCampList" style="display:none">' + it.camps.map(function (c, i) {
          var mName = isEn ? (window.I18N ? window.I18N.nameOf({ name: c.m || c.t }) : (c.m || c.t)) : (c.m || c.t);
          var cTip = isEn ? ('Click to locate ' + mName + ' spawn (' + c.n + ' spots; tiers upgrade after blood moon)') : ('点击定位到' + esc(c.m || c.t) + '的刷点（' + c.n + ' 处；档位为初始数据，血月后怪物档位会升）');
          return '<span class="fp fp-camp" data-eq-camp="' + i + '" title="' + esc(cTip) + '">' +
            '<span class="num">' + (i + 1) + '</span><span class="txt">' + esc(mName) + ' · ' + c.n + (isEn ? ' spots' : '刷点') + '</span></span>';
        }).join('') + '</div>';
    }
    if (obtainHtml || campHtml) {
      h += '<div class="tk-sec"><div class="tk-sec-b">' + obtainHtml + campHtml + '</div></div>';
    } else if (!allPts.length) {
      var tNoDrop = window.I18N ? window.I18N.t('equip.noDrops', '暂无获取点（商店购买 / 纯野外掉落不收录）') : '暂无获取点（商店购买 / 纯野外掉落不收录）';
      h += '<div class="tk-sec"><div class="tk-none">' + tNoDrop + '</div></div>';
    }

    var tLocate = window.I18N ? window.I18N.t('equip.locate', '定位') : '定位';
    var tLocateSpawn = window.I18N ? window.I18N.t('equip.locateSpawn', '定位到刷点') : '定位到刷点';
    var tNav = window.I18N ? window.I18N.t('card.nav', '导航') : '导航';
    var tNavStop = window.I18N ? window.I18N.t('card.navStop', '停止导航') : '停止导航';
    var tDone = window.I18N ? window.I18N.t('card.done', '标记完成') : '标记完成';
    var tUndone = window.I18N ? window.I18N.t('card.undone', '取消完成') : '取消完成';
    var hasNavTarget = !!(allPts.length || (it.camps && it.camps.length));
    h += '</div><div class="tk-actions">';
    if (allPts.length) h += '<button type="button" class="btn act" id="eqLocateFirst">' + esc(tLocate) + '</button>';
    else if (it.camps && it.camps.length) h += '<button type="button" class="btn act" id="eqLocateFirst" title="' + esc(tLocateSpawn) + '">' + esc(tLocateSpawn) + '</button>';
    if (hasNavTarget) h += '<button type="button" class="btn act" id="eqNav">' + esc(tNav) + '</button>';
    h += '<button type="button" class="btn done' + (done ? ' is-done' : '') + '" id="eqDone">' + (done ? esc(tUndone) : esc(tDone)) + '</button>';
    h += '</div>';

    body.innerHTML = h;
    if (window.CardLayout) {
      window.CardLayout.closeOthersMobile('equipCard');
      window.CardLayout.resetMobileExpand(card);
      window.CardLayout.bindMobileExpand(card, document.getElementById('eqMobExpand'));
    }
    card.classList.remove('hidden');

    var ep = document.getElementById('eqPrev');
    if (ep) ep.addEventListener('click', function (e2) { e2.stopPropagation(); openCard(ITEMS[eIdx - 1]); });
    var en = document.getElementById('eqNext');
    if (en) en.addEventListener('click', function (e2) { e2.stopPropagation(); openCard(ITEMS[eIdx + 1]); });
    var closer = document.getElementById('eqCardClose');
    if (closer) closer.addEventListener('click', function (e) {
      e.stopPropagation();
      card.classList.add('hidden');
      pv.mode = 'hidden'; pv.ref = null; pv.pt = null; previewNow = false;
    });
    var cp = document.getElementById('eqCopy');
    if (cp) cp.addEventListener('click', function (e) {
      e.stopPropagation();
      var cText = isEn ? (it.en || it.name) : it.name;
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(cText).catch(function () {});
        if (typeof UI !== 'undefined' && UI.toast) UI.toast((window.I18N ? window.I18N.t('toast.copied', '已复制：') : '已复制：') + cText);
      }
    });
    pv.pt = activePt;
    if (initIdx >= 0) {
      var curChip = body.querySelector('.fp[data-eq-pt="' + initIdx + '"]');
      if (curChip) curChip.classList.add('is-cur');
    } else if (allPts.length > 1) {
      var firstChip = body.querySelector('.fp[data-eq-pt="0"]');
      if (firstChip) firstChip.classList.add('is-cur');
    }

    function renderActiveMeta(pt, idx) {
      var metaEl = document.getElementById('eqPointMeta');
      if (!metaEl) return;
      if (!pt) { metaEl.innerHTML = ''; return; }
      var gx = Math.round((pt[0] - 12000) / 2), gz = Math.round((pt[1] - 10000) / 2);
      var gyH = (window.BOTW_HEIGHTS && window.BOTW_HEIGHTS.lookup) ? window.BOTW_HEIGHTS.lookup(null, pt) : null;
      var trgObj = (window.ChestTrigger && window.ChestTrigger.get) ? window.ChestTrigger.get(pt) : null;
      if (gyH == null && trgObj && trgObj.y != null) gyH = Math.round(trgObj.y);
      var coordTxt = window.fmtCoord ? window.fmtCoord(gx, gz, gyH) : ('X ' + gx + ' · Z ' + gz + (gyH != null ? ' · Y ' + gyH : ''));
      var tCoord = window.I18N ? window.I18N.t('card.coord', '坐标') : '坐标';
      var tDesc = isEn ? 'Notes' : '说明';
      var isField = (idx >= normalPts.length + hardPts.length) || (!allPts.length);
      var isHardPt = (idx >= normalPts.length && idx < normalPts.length + hardPts.length);
      var baseDesc = '';
      if (isField) {
        baseDesc = allPts.length
          ? (isEn ? ('Wild pickup (' + (pt[2] || 'Blood Moon') + ')') : ('野外直接拾取（' + (pt[2] || '血月刷新') + '）'))
          : (isEn ? 'Monster camp drop' : '怪物营地掉落');
      } else {
        var boxName = chestTypeCn(pt);
        baseDesc = (isHardPt ? (isEn ? 'Master Mode · ' : '大师模式 · ') : '') +
          (isEn ? ('Open ' + boxName) : ('打开' + boxName + '获得'));
      }
      var extras = [];
      var trgShort = (!isField && window.ChestTrigger && window.ChestTrigger.short) ? window.ChestTrigger.short(pt) : null;
      var isBugPt = !!(trgObj && trgObj.kind === 'bug_unreachable');
      if (trgShort) extras.push(trgShort);
      var inG = !isField && window.ChestTrigger && window.ChestTrigger.isInGround && window.ChestTrigger.isInGround(pt);
      if (inG) extras.push(isEn ? '🧲 Buried underground (Magnesis)' : '🧲 埋在土里（需磁力抓取）');
      var descTxt = extras.length ? (baseDesc + ' · ' + extras.join(' · ')) : baseDesc;

      var mHtml = '<div class="tk-kv tk-kv-div"><span class="tk-k">' + esc(tCoord) + '</span>' +
        '<span class="tk-v fd-num"><a href="#" class="co-link" id="eqCoordLocate" title="' + (isEn ? 'Click to locate' : '点击定位') + '">' + coordTxt + '</a></span></div>';
      mHtml += '<div class="tk-kv"><span class="tk-k">' + esc(tDesc) + '</span><span class="tk-v"' +
        (isBugPt ? ' style="color:#fca5a5;font-weight:500"' : (extras.length ? ' style="color:#eac27e"' : '')) + '>' + esc(descTxt) + '</span></div>';
      metaEl.innerHTML = mHtml;
      var cl = document.getElementById('eqCoordLocate');
      if (cl) cl.addEventListener('click', function (ev) {
        ev.preventDefault(); ev.stopPropagation();
        locateByPoint(pt);
        if (window.SpotMark) window.SpotMark.set(pt);
      });
    }
    renderActiveMeta(activePt, initIdx >= 0 ? initIdx : 0);
    var lf = document.getElementById('eqLocateFirst');
    if (lf) lf.addEventListener('click', function (e) {
      e.stopPropagation();
      if (activePt) {
        locateByPoint(activePt);
        if (!allPts.length && window.SpotMark) window.SpotMark.set(activePt);
      } else if (typeof UI !== 'undefined' && UI.toast) {
        UI.toast(allPts.length ? '未找到该装备的坐标点' : '未找到该武器的营地刷点坐标');
      }
      positionCard();
    });
    function syncEqNavBtn() {
      var nv = document.getElementById('eqNav');
      if (!nv || !activePt) return;
      var cur = (typeof LIVE !== 'undefined' && LIVE.currentTarget) ? LIVE.currentTarget() : null;
      nv.textContent = (cur && cur.x === activePt[0] && cur.y === activePt[1]) ? tNavStop : tNav;
    }
    syncEqNavBtn();
    var eqNavBtn = document.getElementById('eqNav');
    if (eqNavBtn) eqNavBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      if (!activePt) {
        if (typeof UI !== 'undefined' && UI.toast) UI.toast('未找到该装备的坐标点');
        return;
      }
      if (typeof LIVE !== 'undefined' && LIVE.toggleNav) {
        var navName = isEn ? (it.en || it.name) : it.name;
        LIVE.toggleNav({ id: 'equip:' + (it.content || it.name), name: navName, px: [activePt[0], activePt[1]], cat: 'equip' });
        syncEqNavBtn();
      }
    });
    /* V1.6.4：营地段展开/收起 */
    var tg = document.getElementById('eqCampToggle');
    if (tg) tg.addEventListener('click', function (e) {
      e.stopPropagation();
      var list = document.getElementById('eqCampList');
      var open = list.style.display !== 'none';
      list.style.display = open ? 'none' : '';
      var monsterUnit = window.I18N ? window.I18N.t('equip.monstersCount', '种怪物') : '种怪物';
      tg.querySelector('.tk-src').textContent = it.camps.length + ' ' + monsterUnit + ' ' + (open ? '▸' : '▾');
    });
    /* P4a：营地条目点击 → 反查 CAMP_WEAPONS 定位 + 红点脉冲 */
    body.querySelectorAll('.fp[data-eq-camp]').forEach(function (btn) {
      btn.addEventListener('click', function (e) {
        e.stopPropagation();
        var cp = locateCampPt(it, +btn.dataset.eqCamp);
        if (!cp) { if (typeof UI !== 'undefined' && UI.toast) UI.toast('未找到该营地刷点坐标'); return; }
        activePt = cp;
        pv.pt = cp;
        renderActiveMeta(cp, -1);
        syncEqNavBtn();
        body.querySelectorAll('.fp.is-cur').forEach(function (x) { x.classList.remove('is-cur'); });
        btn.classList.add('is-cur');
        locateByPoint(cp);
        if (window.SpotMark) window.SpotMark.set(cp);
        positionCard();
      });
    });
    /* 获取点：点击定位 + 高亮当前点（V1.6.2） */
    body.querySelectorAll('.fp[data-eq-pt]').forEach(function (btn) {
      btn.addEventListener('click', function (e) {
        e.stopPropagation();
        var ptIdx = +btn.dataset.eqPt;
        var p = allPts[ptIdx];
        if (!p) { if (typeof UI !== 'undefined' && UI.toast) UI.toast('定位失败：点位数据缺失（请 Ctrl+F5 强刷缓存后重试）'); return; }
        activePt = p;
        pv.pt = p;
        renderActiveMeta(p, ptIdx);
        syncEqNavBtn();
        body.querySelectorAll('.fp.is-cur').forEach(function (x) { x.classList.remove('is-cur'); });
        btn.classList.add('is-cur');
        locateByPoint(p);
        if (window.SpotMark) window.SpotMark.set(p);   /* V1.6.2：红点脉冲 */
        positionCard();
      });
    });
    /* 标记完成（V1.6.2）：同步把该装备所有宝箱点存进「宝箱完成」 */
    var dn = document.getElementById('eqDone');
    if (dn) dn.addEventListener('click', function (e) {
      e.stopPropagation();
      var st = EquipDone.toggle(it, activePt);
      if (st.done && typeof LIVE !== 'undefined' && LIVE.currentTarget && LIVE.clearNav) {
        var cur = LIVE.currentTarget();
        if (cur && ((activePt && cur.x === activePt[0] && cur.y === activePt[1]) ||
            allPts.some(function (q) { return q[0] === cur.x && q[1] === cur.y; }))) {
          LIVE.clearNav();
        }
      }
      openCard(it, activePt);
      if (map) map.draw();
      var dName = isEn ? (it.en || it.name) : it.name;
      if (typeof UI !== 'undefined' && UI.toast) {
        UI.toast(st.done ? ((window.I18N ? window.I18N.t('toast.marked', '已标记完成：') : '已标记完成：') + dName) : ((window.I18N ? window.I18N.t('toast.unmarked', '已取消完成：') : '已取消完成：') + dName));
      }
    });
    positionCard();
  }

  /* 卡片定位：与 quest 一致（点击点附近浮动，手机抽屉交给 CSS） */
  function positionCard() {
    var card = document.getElementById('equipCard');
    if (!card || !map) return;
    if (card.dataset.manual === '1') return;   /* 手动拖过：保持手动态位 */
    /* 卡片此刻还是 hidden = 正要打开新卡 → 清掉上次定位锚点，改用地图点击点 */
    if (card.classList.contains('hidden') && window.CardLayout) window.CardLayout.clearAnchor();
    /* V1.6.1 调整g：统一走 map.layoutCard 避让定位；预览锚点优先 hover 坐标 */
    var sx, sy;
    if (previewNow && typeof map._hoverSX === 'number') { sx = map._hoverSX; sy = map._hoverSY; }
    /* ★ 优先复用最近一次定位的锚点（卡片内点坐标定位后，外层还会再调一次本函数，
       若此时退回 _lastClick 会把正确的避让结果覆盖掉） */
    else if (window.CardLayout && window.CardLayout.getAnchor()) { var a = window.CardLayout.getAnchor(); sx = a.sx; sy = a.sy; }
    else if (map._lastClick) { sx = map._lastClick.sx; sy = map._lastClick.sy; }
    else { sx = map.w / 2; sy = map.h * 0.45; }
    map.layoutCard(card, sx, sy);
  }

  /* V1.6.1 调整5：hover 预览入口（map.js mousemove 仅变化时回调） */
  function onHoverExt(ext) {
    /* V1.6.1：PC 端与浮窗小地图悬停不弹卡预览（仅点击弹卡） */
    if (window.innerWidth > 760 || (document.body && document.body.classList.contains('botw-mini-mode'))) return;
    if (pv.mode === 'fixed') return;
    var mine = ext && ext.type === 'equip' ? ext.equip : null;
    if (mine) {
      if (pv.mode === 'preview' && pv.ref === mine && pv.pt === (ext._p || null)) return;
      previewNow = true;
      openCard(mine, ext._p);
      pv.mode = 'preview'; pv.ref = mine; pv.pt = ext._p || null;
      previewNow = false;
    } else if (pv.mode !== 'hidden') {
      var card = document.getElementById('equipCard');
      if (card) card.classList.add('hidden');
      pv.mode = 'hidden'; pv.ref = null; pv.pt = null;
    }
  }

  /* V1.6.1 调整g：地图空白命中广播 → 关闭装备卡并复位 pv 态机 */
  window.addEventListener('botw:blankclose', function () {
    var card = document.getElementById('equipCard');
    if (card) card.classList.add('hidden');
    pv.mode = 'hidden'; pv.ref = null; pv.pt = null; previewNow = false;
  });

  /* ---------- 搜索（装备并入 ui.js 索引） ---------- */
  var equipSearch = null;
  function buildEquipSearch() {
    equipSearch = ITEMS.filter(function (it) { return !!it.name; }).map(function (it) {
      var first = null;
      for (var k = 0; k < it.obtain.length; k++) {
        if (it.obtain[k] && it.obtain[k].pts && it.obtain[k].pts.length) { first = it.obtain[k].pts[0]; break; }
      }
      /* P4a：纯营地掉落武器无宝箱点 → 回落营地首个刷点，保证搜索命中可定位 */
      if (!first) { var cp = locateCampPt(it, 0); if (cp) first = cp; }
      var eIdx = ITEMS.indexOf(it);
      var seq = eIdx >= 0 ? (eIdx + 1) : '';
      var searchName = (seq ? '#' + seq + ' ' : '') + it.name;
      return {
        e: it, kind: it.kind, name: it.name, seq: seq, searchName: searchName, en: it.en,
        catCn: '装备·' + CAT_NAME[it.kind], pts: first,
        region: ''
      };
    });
    window.__equipSearch = equipSearch;
  }

  /* V1.6.6：全开 / 全关本组（供图层面板「全选 / 清空」联动调用） */
  function setAllEquip(on) {
    CAT_ORDER.forEach(function (c) { eLayers[c] = !!on; });
    try { localStorage.setItem(K_LAYERS, JSON.stringify(eLayers)); } catch (e) {}
    var w = document.getElementById('layerList');
    if (w) w.querySelectorAll('.lrow[data-ecat]').forEach(function (r) { r.classList.toggle('on', !!on); });
    drawExt();
    if (!window._botwApplyingUiPrefs) try { window.dispatchEvent(new CustomEvent('botw-ui-prefs-changed')); } catch (e) {}
  }

  /* ---------- 对外 ---------- */
  window.EquipDone = EquipDone;
  window.EquipPanel = {
    isOn: function (cat) { return !!eLayers[cat]; },
    toggle: function (cat) { eLayers[cat] = !eLayers[cat]; drawExt(); },
    setAll: setAllEquip,
    getLayers: function () { return Object.assign({}, eLayers); },
    applyLayers: function (obj) {
      if (!obj || typeof obj !== 'object') return;
      CAT_ORDER.forEach(function (c) { if (typeof obj[c] === 'boolean') eLayers[c] = obj[c]; });
      try { localStorage.setItem(K_LAYERS, JSON.stringify(eLayers)); } catch (e) {}
      var w = document.getElementById('layerList');
      if (w) CAT_ORDER.forEach(function (c) {
        var r = w.querySelector('.lrow[data-ecat="' + c + '"]');
        if (r) r.classList.toggle('on', !!eLayers[c]);
      });
      if (window.__syncLayerBtns) window.__syncLayerBtns();
      drawExt();
    },
    locate: locate,
    openCard: openCard,
    buildEquipSearch: buildEquipSearch,
    EquipDone: EquipDone,
    /* P4a：按 id 取内部条目（已含 obtain 兼容层与 camps） */
    item: function (id) {
      for (var i = 0; i < ITEMS.length; i++) if (ITEMS[i].id === id) return ITEMS[i];
      return null;
    },
    items: function () { return ITEMS; }
  };

  function init() {
    var boot = function () {
      map = window.__botwMap;
      if (!map) { setTimeout(boot, 60); return; }
      try {
        var d = JSON.parse(localStorage.getItem(K_LAYERS) || 'null');
        if (d) { Object.keys(d).forEach(function (k) { eLayers[k] = !!d[k]; }); }
      } catch (e) {}
      injectPanel();
      buildEquipSearch();
      loadIcons();        /* 预加载分类图标（武器剑/盾牌盾/防具衣，抠白缓存） */
      map._extDraw.push(paint);
      map.extHits.push(hit);
      if (map.extHoverHooks) map.extHoverHooks.push(onHoverExt);  /* V1.6.1 调整5：hover 预览 */
      var ec = document.getElementById('equipCard');
      if (window.initCardDrag && ec) window.initCardDrag(ec);     /* V1.6.1 调整i：卡片拖动 */
      EquipDone.onChange(function () { if (map) map.draw(); });   /* V1.6.2：完成态变化重绘地图 */
      /* V1.7.2：宝箱完成态变化（手动标记 / 存档同步注入）→ 重绘 + 装备卡开着则实时重渲染
         （点位级联动口径：宝箱完成态是装备完成态的推导源） */
      if (window.ChestPanel && window.ChestPanel.onChange) {
        window.ChestPanel.onChange(function () {
          if (map && map.draw) map.draw();
          var card = document.getElementById('equipCard');
          if (card && !card.classList.contains('hidden') && pv.ref) openCard(pv.ref, pv.pt);
        });
      }
      if (window.I18N && window.I18N.onChange) {
        window.I18N.onChange(function () {
          var grp = document.querySelector('.lg-group[data-group="装备"]');
          if (grp) {
            var gl = grp.querySelector('.lg span');
            if (gl) gl.textContent = window.I18N.t('group.装备', '装备');
            grp.querySelectorAll('.lrow[data-ecat]').forEach(function (r) {
              var cat = r.dataset.ecat;
              var ln = r.querySelector('.lname');
              if (ln) ln.textContent = getCatName(cat);
              r.title = (window.I18N.getLang() === 'en' ? 'Click row to toggle (' : '点击整行切换显示 / 隐藏（') + getCatName(cat) + (window.I18N.getLang() === 'en' ? ')' : '获取点）');
            });
          }
          var card = document.getElementById('equipCard');
          if (card && !card.classList.contains('hidden') && pv.ref) {
            openCard(pv.ref, pv.pt);
          }
        });
      }
      /* UI 搜索索引并入装备（buildSearchIndex 读取 __equipSearch 后需重建） */
      if (window._rebuildSearch) window._rebuildSearch();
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
