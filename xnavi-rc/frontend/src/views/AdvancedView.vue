<script setup>
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import QRCode from 'qrcode'
import bilibiliAvatar from '../assets/bilibili-avatar.png'
import * as core from '../composables/useCore'

const AUTHOR_QQ_URL = 'https://qm.qq.com/q/CInBOJfpew'
const AUTHOR_BILI_URL = 'https://space.bilibili.com/437993101?spm_id_from=333.1007.0.0'

const TABS = [
  { id: 'logs', label: '运行日志' },
  { id: 'relocate', label: '重新定位' },
  { id: 'save', label: '存档' },
  { id: 'progress', label: '进度' },
  { id: 'conn', label: '连接' },
  { id: 'updates', label: '更新' }
]

// 底栏引导（照 v12 原文，单条轮播）
const FOOT = {
  relocate: [
    '红点位置不对时，填大致坐标再重找更快',
    '高度可以不填，系统会自动取当前高度',
    '只读取内存，不会改动你的存档',
    '也可以直接在地图上右键「从这里找」'
  ],
  save: [
    '存档位置留空 = 自动查找，不用手动填',
    '换平台后存档会跟着自动切换',
    '改完点「应用」立刻重读，不用重启',
    '只读取存档内容，不会改动游戏数据'
  ],
  conn: [
    '地图打不开？多半是 VPN / 代理拦截',
    '点右侧「网络自检」可以一键排查',
    '手机导航地址由本机局域网 IP 生成',
    '手机需和电脑在同一个 Wi-Fi 下'
  ],
  updates: [
    '程序更新失败会自动回滚，不用担心变砖',
    '离线地图下载后可断网使用',
    '手机看地图走局域网，更快也更稳',
    '自动更新失败时可用下方「手动下载」'
  ]
}

// 常用传送地点：取自官方 romfs StartPos 精确传送落点（core/warp_points.go）
const PRESETS = [
  { name: '初始之塔', x: -569, y: 246, z: 1697 },
  { name: '平原之塔', x: -798, y: 198, z: 443 },
  { name: '双子山之塔', x: 1017, y: 184, z: 1723 }
]

const DIRS = [
  { key: 'savagewind', label: 'SavageWind' },
  { key: 'cemu', label: 'Cemu' },
  { key: 'ryujinx', label: 'Ryujinx' },
  { key: 'eden', label: 'Eden' }
]

// 18 项探索度（与网页面板同口径）：探索 6 → 任务 4 → 收集 5 → 讨伐 3
const STAT_ITEMS = [
  { k: 'shrine', t: '神庙' }, { k: 'tower', t: '高塔' }, { k: 'beast', t: '神兽' },
  { k: 'korok', t: '呀哈哈' }, { k: 'memory_photo', t: '照片记忆' }, { k: 'memory_final', t: '最终回忆' },
  { k: 'quest_main', t: '主线挑战' }, { k: 'quest_side', t: '支线任务' },
  { k: 'quest_shrine', t: '神庙挑战' }, { k: 'quest_dlc', t: 'DLC 任务' },
  { k: 'chest', t: '宝箱' }, { k: 'weapon', t: '武器获得' }, { k: 'pb_equip', t: '图鉴·装备' },
  { k: 'pb_mat', t: '图鉴·材料' }, { k: 'pb_enemy', t: '图鉴·怪物' },
  { k: 'boss_hinox', t: '西诺克斯' }, { k: 'boss_talus', t: '岩石巨人' }, { k: 'boss_molduga', t: '莫尔德拉吉克' }
]
function statText(k) {
  const c = core.progressAll.stats[k] || core.progressAll.counts[k]
  if (!c) return '—'
  return `${c[0]}/${c[1]}`
}
const STAT_GROUPS = [
  { name: '探索', keys: ['shrine', 'tower', 'beast', 'korok', 'memory_photo', 'memory_final'] },
  { name: '任务', keys: ['quest_main', 'quest_side', 'quest_shrine', 'quest_dlc'] },
  { name: '收集', keys: ['chest', 'weapon', 'pb_equip', 'pb_mat', 'pb_enemy'] },
  { name: '讨伐', keys: ['boss_hinox', 'boss_talus', 'boss_molduga'] }
]

const EMU_OPTS = [
  { id: 'auto', label: '自动识别' },
  { id: 'cemu', label: 'Cemu' },
  { id: 'ryujinx', label: 'Ryujinx' },
  { id: 'eden', label: 'Eden' }
]

const props = defineProps({ modelTab: { type: String, default: 'logs' } })
const tab = ref(props.modelTab)
watch(() => props.modelTab, v => { tab.value = v })

const lv = ref('all')
const kw = ref('')
const calX = ref('')
const calZ = ref('')
const calY = ref('')
const procs = ref([])
const pcPid = ref('')
const emuSel = ref('auto')
const netState = ref('')
const netOk = ref(false)
const netDiag = ref(null)
const showQr = ref(false)
const qrData = ref('')
async function showLanQr() {
  const url = lanUrl.value
  if (!url || url === '—') { showToast('请先启动程序获取局域网地址'); return }
  try { qrData.value = await QRCode.toDataURL(url, { width: 260, margin: 1 }) } catch (e) { showToast('二维码生成失败'); return }
  showQr.value = true
}
const workDir = ref('')
const customMapDir = ref('')
const footIdx = ref(0)
const toast = ref('')
let footTimer = null
let toastTimer = null

function showToast(msg) {
  toast.value = msg
  if (toastTimer) clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { toast.value = '' }, 1800)
}

const filteredLogs = computed(() => {
  const k = kw.value.trim().toLowerCase()
  return core.logs.value.filter(l => {
    if (lv.value === 'err' && l.level !== 'error') return false
    if (k && !(l.text + ' ' + l.level).toLowerCase().includes(k)) return false
    return true
  }).slice(-600)
})

const tips = computed(() => FOOT[tab.value] || [])
const footTip = computed(() => tips.value[footIdx.value % Math.max(1, tips.value.length)] || '')

function restartFoot() {
  footIdx.value = 0
  if (footTimer) clearInterval(footTimer)
  footTimer = null
  let rotate = true
  try { rotate = JSON.parse(localStorage.getItem('xnavi.opts') || '{}').tipsRotate !== false } catch (e) { /* 忽略 */ }
  if (tips.value.length > 1 && rotate) footTimer = setInterval(() => { footIdx.value = (footIdx.value + 1) % tips.value.length }, 4500)
}
function onOptsChanged() { restartFoot() }

watch(tab, t => {
  restartFoot()
  if (t === 'save' || t === 'conn') { core.loadSaveDirs(); loadLocal() }
  if (t === 'updates') {
    core.refreshUpdateState().then(() => {
      if (!core.upd.checkedAt && !core.upd.busy) core.checkUpdates()
    })
  }
})
onMounted(async () => {
  restartFoot()
  window.addEventListener('xnavi-opts', onOptsChanged)
  await refreshProcs()
  loadLocal()
  await core.refreshUpdateState()
  stopUpdWatch = core.watchUpdate(600)
})
onUnmounted(() => { clearInterval(footTimer); clearTimeout(toastTimer); stopUpdWatch && stopUpdWatch(); window.removeEventListener('xnavi-opts', onOptsChanged) })

async function loadLocal() {
  try { workDir.value = (await window.go?.main?.App?.WorkDir?.()) || '' } catch (e) { workDir.value = '' }
  try { customMapDir.value = (await window.go?.main?.App?.GetMapDir?.()) || '' } catch (e) { customMapDir.value = '' }
}
async function browseMapDir() {
  const dir = await core.pickDir('选择离线地图目录（含 index.html）')
  if (dir) { customMapDir.value = dir; showToast('已选择，点「保存」生效') }
}
async function saveMapDir() {
  try {
    const eff = await window.go?.main?.App?.SetMapDir?.(customMapDir.value)
    showToast(customMapDir.value.trim() ? '离线地图目录已保存' : '已恢复默认目录 .\\app')
    if (eff) await core.checkUpdates()
  } catch (e) { showToast('保存失败') }
}
function openMapDir() {
  try { window.go?.main?.App?.OpenMapDir?.() } catch (e) { openAppDir() }
}
async function setMapSource(src) {
  if (core.overlay.config.source === src) return
  await core.updateOverlayConfig({ source: src })
  showToast(src === 'online' ? '已切换为在线地图' : '已切换为优先本地地图')
}
// 当前存档落在哪个目录（用于高亮"在干活"的那一行）
const activeDirKey = computed(() => {
  // core 直接上报存档所属平台，最可靠
  if (core.saveInfo.key) return core.saveInfo.key
  const p = (core.saveInfo.save || '').toLowerCase().replace(/\\/g, '/')
  if (!p) return ''
  for (const d of DIRS) {
    const dir = (core.saveDirs[d.key] || '').toLowerCase().replace(/\\/g, '/')
    if (dir && p.startsWith(dir)) return d.key
  }
  // 没手动设目录时不硬标——用 saveSource 里带平台名的话认一下，否则不显示"使用中"
  const src = (core.saveInfo.saveSource || '').toLowerCase()
  for (const d of DIRS) {
    if (src.includes(d.key) || src.includes(d.key === 'savagewind' ? 'savage' : d.key)) return d.key
  }
  return ''
})
const saveMtimeText = computed(() => {
  const t = core.saveInfo.saveMtime
  if (!t) return '—'
  const d = new Date(t * 1000)
  return d.toLocaleString('zh-CN', { hour12: false })
})
const saveShortName = computed(() => {
  const p = (core.saveInfo.save || '').replace(/\\/g, '/')
  if (!p) return ''
  const parts = p.split('/').filter(Boolean)
  return parts.length >= 2 ? parts.slice(-2).join('/') : (parts[0] || '')
})
const saveRelTime = computed(() => {
  const t = core.saveInfo.saveMtime
  if (!t) return ''
  const diff = Math.max(0, Math.floor(Date.now() / 1000) - t)
  if (diff < 60) return '刚刚'
  if (diff < 3600) return `${Math.floor(diff / 60)}分钟前`
  if (diff < 86400) return `${Math.floor(diff / 3600)}小时前`
  return `${Math.floor(diff / 86400)}天前`
})
function playtimeText(v) {
  if (!v || v <= 0) return '—'
  const h = Math.floor(v / 3600), m = Math.floor((v % 3600) / 60)
  return h ? `${h} 小时 ${m} 分` : `${m} 分`
}
async function saveOneDir(d) {
  const ok = await core.saveDir(d.key, core.saveDirs[d.key])
  showToast(ok ? `${d.label} 存档目录已保存` : '保存失败')
}
async function changeSaveMode(mode) {
  const ok = await core.setSaveModePref(mode)
  const label = mode === 'master' ? '仅大师模式' : (mode === 'normal' ? '仅普通模式' : '自动识别')
  showToast(ok ? `存档模式已切换为：${label}` : `已记住模式：${label}（启动核心后生效）`)
}

async function refreshProcs() {
  procs.value = await core.listProcesses()
  if (!pcProcs.value.length) {
    pcPid.value = ''
  } else if (!pcProcs.value.some(p => String(p.pid) === pcPid.value)) {
    const real = pcProcs.value.find(p => p.loaded) || pcProcs.value[0]
    pcPid.value = String(real.pid)
  }
}

function pcExeName(p) {
  const raw = (p && p.exe) ? String(p.exe) : 'savagewind.exe'
  return /\.exe$/i.test(raw) ? raw : raw + '.exe'
}

// 下拉分组：PC 段只列 Savage Wind，模拟器段只列三家模拟器（都在跑的进程）
const pcProcs = computed(() => procs.value.filter(p => p.key === 'savagewind'))
const emuProcs = computed(() => procs.value.filter(p => p.key === 'cemu' || p.key === 'ryujinx' || p.key === 'eden'))

// 手动选进程（PC 版）：只认这一个进程，SWMM+ 双进程排查用
async function applyPc() {
  if (!pcPid.value) { showToast('未检测到 Savage Wind 进程'); return }
  await core.startLocate(Number(pcPid.value), 'savagewind')
  showToast('已指定 Savage Wind #' + pcPid.value)
}

async function doSyncProfiles() {
  showToast('正在同步云端 L1 配置…')
  const msg = await core.syncCloudProfiles()
  showToast(msg || '同步完成')
}

async function doShareProfile() {
  showToast('正在分享本机 L1 配置…')
  const msg = await core.shareLocalProfile()
  showToast(msg || '已处理')
}

async function doDeepScan() {
  const x = Number(calX.value) || 0, y = Number(calY.value) || 0, z = Number(calZ.value) || 0
  const r = await core.deepScan(x, y, z)
  showToast(r && r.ok ? '已启动扩大范围扫描，请在游戏内走动几步' : (r?.error || '触发失败'))
}

// 手动选进程（模拟器）：选中一个真实在跑的模拟器进程，按其平台锁定；
// emuSel 为 auto 时恢复自动识别。
async function applyEmu() {
  if (emuSel.value === 'auto') {
    await core.startLocate(0, 'auto')
    showToast('已改为自动识别')
    return
  }
  const p = emuProcs.value.find(x => String(x.pid) === emuSel.value)
  if (!p) { showToast('该模拟器已不在运行，请刷新'); return }
  await core.startLocate(p.pid, p.key)
  showToast(`已指定 ${KEY_NAMES[p.key] || p.key} #${p.pid}`)
}

async function relock() {
  const x = parseFloat(calX.value), z = parseFloat(calZ.value)
  if (!isNaN(x) && !isNaN(z)) { await core.rescan(x, z); showToast('已按输入坐标重找') }
  else { await core.rescan(); showToast('已发起全图重扫') }
}
function globalRescan() { core.rescan(); showToast('已发起全图重扫') }

function usePreset(p) {
  calX.value = String(p.x)
  calY.value = p.y !== undefined ? String(p.y) : ''
  calZ.value = String(p.z)
  showToast(`已填入 ${p.name} 坐标 (${p.x}, ${p.z})`)
}

const endpoint = computed(() => core.api.value ? core.api.value.replace('http://127.0.0.1', '') : '未连接')
const lanUrl = computed(() => core.lanUrl.value || '—')
const localMap = computed(() => workDir.value ? workDir.value + '\\app' : '.\\app')
// ---- 增量更新（S5）----
const showNotes = ref(false)
const notesKind = ref('nav')
const netDetail = computed(() => {
  const d = netDiag.value
  if (!d) return '尚未检测'
  return `本机服务 ${d.loopbackOk ? '正常' : '无响应'}；系统代理 ${d.proxyEnabled ? (d.proxyBypassLocal ? '已绕过本机' : '未绕过本机') : '未启用'}；局域网 ${d.lanIP || '未获取'}`
})
let stopUpdWatch = null

const hasUpdate = computed(() => !!(core.upd.navReady || core.upd.mapReady))
const updBusy = computed(() => core.upd.busy)
const updPct = computed(() => {
  const t = core.upd.bytesTotal || 0
  if (!t) return core.upd.phase === 'applying' ? 100 : 0
  return Math.min(100, Math.round((core.upd.bytesDone / t) * 100))
})
const updText = computed(() => {
  const u = core.upd
  if (u.phase === 'checking') return '正在检查…'
  if (u.phase === 'downloading') {
    const prefix = u.msg ? `${u.msg} ` : ''
    return `${prefix}${u.filesDone}/${u.filesTotal} 个文件 · ${fmtMB(u.bytesDone)} / ${fmtMB(u.bytesTotal)}`
  }
  if (u.phase === 'applying') return '正在写入…（已下载完成）'
  if (u.phase === 'done') return u.msg || '更新完成'
  if (u.phase === 'error') return u.error || '更新失败'
  return u.msg || ''
})
const navPill = computed(() => {
  const u = core.upd
  if (u.navPendingRestart && u.navVersion) return `${u.navVersion}（重启生效）`
  if (u.navReady && u.navVersion) {
    return `${u.navLocal || core.version.value} → ${u.navVersion}`
  }
  return u.navLocal || core.version.value
})
const mapPill = computed(() => {
  const u = core.upd
  if (u.mapPendingRestart) return `${u.mapVersion || '新版'}（重启生效）`
  if (u.mapReady && u.mapVersion) {
    return `${u.mapLocal || '已安装'} → ${u.mapVersion}`
  }
  if (u.mapInstalled) {
    return u.mapLocal || u.mapVersion || '已安装'
  }
  return '未安装'
})
const mapDesc = computed(() => {
  const u = core.upd
  if (u.kind === 'map' || u.kind === 'tiles') return updText.value
  if (u.mapPendingRestart) return '离线地图已下载完成，重启程序生效'
  if (u.mapInstalled) return '本地地图与底图瓦片齐全，断网与手机镜像均可直接使用'
  if (u.mapCanInstall) {
    const sz = u.mapInstallBytes ? `（约 ${fmtMB(u.mapInstallBytes)}）` : ''
    return `含高清底图瓦片与全部地图数据${sz}，安装后断网与手机镜像均可用`
  }
  return '默认使用在线地图；如需断网或手机镜像使用，可在此一键下载安装'
})
// 地图按钮：没检查过给「检查更新」，检查过且已最新才显示「已是最新」
const mapChecked = computed(() => !!core.upd.checkedAt && !!core.upd.mapVersion)
// 瓦片：整包 zip（十多张 webp → 一百多 MB），只有版本变了才提示
const tilesPill = computed(() => {
  const u = core.upd
  if (!u.tilesVersion && !u.tilesLocal) return '随程序自带'
  if (u.tilesReady) return `${u.tilesLocal || '随程序自带'} → ${u.tilesVersion}`
  return `${u.tilesVersion || u.tilesLocal}（已最新）`
})
const tilesSize = computed(() => core.upd.tilesBytes ? (core.upd.tilesBytes / 1048576).toFixed(0) + ' MB' : '')
const navNotes = computed(() => core.upd.navNotes || [])
const mapNotes = computed(() => core.upd.mapNotes || [])
const modalNotes = computed(() => (notesKind.value === 'map' ? mapNotes.value : navNotes.value))

function fmtMB(n) {
  if (!n) return '0 MB'
  return (n / 1048576).toFixed(1) + ' MB'
}
async function checkUpd() {
  if (updBusy.value) return
  showToast('正在检查更新…')
  await core.checkUpdates()
  const u = core.upd
  if (u.checkError) showToast('检查失败：' + u.checkError)
  else if (!u.navReady && !u.mapReady) showToast('已是最新版本')
  else if (u.navReady && u.mapReady) showToast('导航与离线地图有新版本')
  else if (u.mapReady) showToast('离线地图有新版本')
  else showToast('导航程序有新版本')
}
async function doUpdate(kind) {
  if (updBusy.value) return
  await core.startUpdate(kind)
}
async function restartNow() {
  showToast('正在重启…')
  await core.restartApp()
}
function openNotes(kind) {
  notesKind.value = kind
  showNotes.value = true
}

const KEY_NAMES = { savagewind: 'Savage Wind', cemu: 'Cemu', ryujinx: 'Ryujinx', eden: 'Eden' }
// 当前平台：手动指定但还没启动时，要说清楚在等谁（否则会显示上一个平台的旧名字）
const platformText = computed(() => {
  const f = core.forcedKey.value
  if (f && f !== 'auto') {
    const nm = KEY_NAMES[f] || f
    return core.key.value === f ? nm : nm + ' · 未启动'
  }
  return core.platformName.value || '未检测'
})

async function netCheck() {
  netOk.value = false
  netState.value = '检测中…'
  const d = await core.networkCheck()
  if (!d) {
    netState.value = '× 当前环境不支持自检'
    return
  }
  netDiag.value = d
  const bad = []
  if (!d.loopbackOk) bad.push('本机服务无响应')
  if (d.proxyEnabled && !d.proxyBypassLocal) bad.push('系统代理未绕过本机')
  netOk.value = bad.length === 0 && !!d.lanIP
  if (netOk.value) netState.value = `✓ 正常 · 局域网 ${d.lanIP}`
  else netState.value = '× ' + (bad.join('；') || '未取到局域网地址')
}

async function openCurrentSaveDir() {
  const r = await core.openSaveDir()
  if (r && (r.includes('未检测') || r.includes('不存在'))) showToast(r)
}
async function browse(d) {
  const dir = await core.pickDir(`选择 ${d.label} 存档目录`)
  if (dir) { core.saveDirs[d.key] = dir; showToast('已选择，点「保存」生效') }
}

async function doExport() {
  const r = await core.exportDiag()
  if (!r || r === '已取消') return
  showToast(r.includes('失败') ? r : '诊断包已导出')
}

function openFeedback(tag) {
  // 按当前状态预选问题标签（对齐 v12 原型逻辑）
  const k = core.phase.value === 'hunt' || core.phase.value === 'scan' || core.phase.value === 'confirm' || core.phase.value === 'lost'
    ? 'nofind'
    : (core.phase.value === 'relock' ? 'lag' : 'wrong')
  core.openFeedbackGlobal(tag || k)
}

function openAppDir() {
  try { window.go?.main?.App?.OpenLogDir?.() } catch (e) { /* 浏览器调试无绑定 */ }
}

function copyText(t) {
  navigator.clipboard?.writeText(t || '').then(() => showToast('已复制')).catch(() => showToast('复制失败'))
}
</script>

<template>
  <section class="mode-view">
    <div class="adv-subnav">
      <div class="adv-tabs">
        <button v-for="t in TABS" :key="t.id" class="adv-tab" :class="{ active: tab === t.id }" @click="tab = t.id">
          {{ t.label }}<span v-if="t.id === 'updates' && hasUpdate" class="tab-dot"></span>
        </button>
      </div>
    </div>

    <div class="adv-body">
      <!-- 运行日志 -->
      <div v-if="tab === 'logs'" class="adv-pane">
        <div class="log-box mono">
          <div v-for="(l, i) in filteredLogs" :key="i" class="log-line" :class="l.level">
            <span class="log-t">{{ l.time }}</span><span>{{ l.text }}</span>
          </div>
          <div v-if="!filteredLogs.length" class="log-empty">暂无日志（Wails 环境下会显示核心输出）</div>
        </div>
        <div class="log-bar">
          <div style="display:flex; align-items:center; gap:6px; min-width:0;">
            <div class="lv-filter">
              <button :class="{ active: lv === 'all' }" @click="lv = 'all'">全部</button>
              <button :class="{ active: lv === 'err' }" @click="lv = 'err'">异常</button>
            </div>
            <input v-model="kw" class="field" placeholder="筛选…" style="width:120px; flex:0 0 120px;" />
          </div>
          <div style="display:flex; align-items:center; gap:5px;">
            <button class="sm-btn" @click="core.logs.value = []">清空</button>
            <button class="sm-btn" @click="doExport">导出</button>
            <button class="sm-btn" @click="openAppDir">目录</button>
            <button class="sm-btn soft" @click="openFeedback()">反馈问题</button>
          </div>
        </div>
      </div>

      <!-- 重新定位：PC 编译版 / 模拟器版 两段 -->
      <div v-else-if="tab === 'relocate'" class="adv-pane">
        <div class="adv-scroll">
          <!-- PC 编译版 -->
          <div class="card">
            <div class="row">
              <span class="row-lbl">PC版进程</span>
              <div class="row-ctl">
                <select v-model="pcPid" class="field" @change="applyPc">
                  <option v-if="!pcProcs.length" value="">未检测到 Savage Wind</option>
                  <option v-for="p in pcProcs" :key="p.pid" :value="String(p.pid)" :disabled="p.denied">
                    {{ pcExeName(p) }} #{{ p.pid }}{{ p.denied ? ' · 无权限(请管理员运行xnavi)' : (p.loaded ? ' · 已加载游戏' : ' · 未就绪') }}
                  </option>
                </select>
                <button class="sm-btn" @click="refreshProcs">刷新</button>
              </div>
            </div>
            <div class="row">
              <span class="row-lbl">L1 配置单</span>
              <div class="row-ctl" style="flex-wrap:wrap; gap:6px;">
                <button class="sm-btn soft" @click="doSyncProfiles">同步配置</button>
                <button class="sm-btn soft" @click="doShareProfile">分享 L1 配置</button>
                <button class="sm-btn" @click="doDeepScan">扩大扫描</button>
                <button class="sm-btn" @click="core.openProfilesDir()">目录</button>
              </div>
            </div>
          </div>

          <!-- 模拟器版 -->
          <div class="card">
            <div class="row">
              <span class="row-lbl">模拟器进程</span>
              <div class="row-ctl">
                <select v-model="emuSel" class="field" @change="applyEmu">
                  <option value="auto">自动识别</option>
                  <option v-for="p in emuProcs" :key="p.key + p.pid" :value="String(p.pid)" :disabled="p.denied">
                    {{ KEY_NAMES[p.key] || p.key }} #{{ p.pid }}{{ p.denied ? ' · 无权限(请管理员运行xnavi)' : (p.loaded ? ' · 已加载' : ' · 未就绪') }}
                  </option>
                </select>
                <button class="sm-btn" @click="refreshProcs">刷新</button>
              </div>
            </div>
            <div class="card-head" title="红点位置不对时用：以这个坐标为中心重新扫描">
              <div class="card-headtext"><span class="card-title">手动校对坐标</span></div>
              <div class="card-actions">
                <button class="sm-btn" @click="globalRescan">全图重扫</button>
                <button class="sm-btn primary" @click="relock">开始重找</button>
              </div>
            </div>
            <div class="row">
              <span class="row-lbl">输入坐标</span>
              <div class="row-ctl-3">
                <label class="coord-cell"><span>X</span><input v-model="calX" class="mono" type="number" placeholder="东西" /></label>
                <label class="coord-cell"><span>Z</span><input v-model="calZ" class="mono" type="number" placeholder="南北" /></label>
                <label class="coord-cell" title="高度可不填"><span>高</span><input v-model="calY" class="mono" type="number" placeholder="可不填" /></label>
              </div>
            </div>
            <div class="row">
              <span class="row-lbl">常用地点</span>
              <div class="row-ctl" style="flex-wrap:wrap;">
                <button v-for="p in PRESETS" :key="p.name" class="chip-btn" :title="`${p.name} (${p.x}, ${p.y}, ${p.z})`" @click="usePreset(p)">{{ p.name }}</button>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- 存档 -->
      <div v-else-if="tab === 'save'" class="adv-pane">
        <div class="adv-scroll">
          <div class="card">
            <div class="row">
              <span class="row-lbl">存档信息</span>
              <div class="row-ctl" style="gap:6px;">
                <span class="hint" v-if="core.saveInfo.save" style="flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;" :title="`${core.saveInfo.emuVer || core.emuVer.value || platformText} · ${saveMtimeText} · 游玩 ${playtimeText(core.saveInfo.playtime)}`">
                  <b :style="{ color: core.saveInfo.hardMode ? '#f87171' : '#34d399' }">{{ core.saveInfo.hardMode ? '大师模式' : '普通模式' }}</b>
                  · {{ saveShortName }} · {{ saveRelTime }}
                </span>
                <span class="hint" v-else style="flex:1; min-width:0;">未检测到存档</span>
                <select class="field" :value="core.saveMode.value" @change="changeSaveMode($event.target.value)" style="flex:0 0 auto; width:auto; height:24px; padding:0 6px; font-size:12px;" title="切换存档读取模式：默认自动识别普通/大师模式">
                  <option value="auto">自动识别</option>
                  <option value="normal">仅普通</option>
                  <option value="master">仅大师</option>
                </select>
              </div>
            </div>
            <div class="row">
              <span class="row-lbl">当前存档</span>
              <div class="row-ctl">
                <input class="field mono" :value="core.saveInfo.save || ''" readonly placeholder="未检测到存档（点开始定位后读取）" />
                <button class="sm-btn" @click="openCurrentSaveDir">打开目录</button>
              </div>
            </div>
          </div>

          <div class="card save-dirs">
            <div class="row" v-for="d in DIRS" :key="d.key" :class="{ 'row-active': activeDirKey === d.key }">
              <span class="row-lbl">{{ d.label }}</span>
              <div class="row-ctl">
                <input v-model="core.saveDirs[d.key]" class="field mono" placeholder="留空 = 自动查找" />
                <button class="sm-btn" @click="browse(d)">浏览</button>
                <button class="sm-btn primary" @click="saveOneDir(d)">保存</button>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- 进度：旧 xnavi 的同步存档 18 项 -->
      <div v-else-if="tab === 'progress'" class="adv-pane">
        <div class="adv-scroll">
          <div class="card">
            <div v-if="!core.progressAll.ok" class="pad"><span class="hint">等待读取存档…（先开始定位）</span></div>
            <div v-else class="pad stat-wrap">
              <div v-for="g in STAT_GROUPS" :key="g.name" class="stat-group">
                <div class="stat-group-name">{{ g.name }}</div>
                <div class="stat-grid">
                  <div v-for="k in g.keys" :key="k" class="stat-cell">
                    <span class="stat-name">{{ STAT_ITEMS.find(i => i.k === k)?.t }}</span>
                    <span class="stat-num mono">{{ statText(k) }}</span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- 连接 -->
      <div v-else-if="tab === 'conn'" class="adv-pane">
        <div class="adv-scroll">
          <div class="card">
            <div class="row">
              <span class="row-lbl">地图来源</span>
              <div class="row-ctl">
                <span class="zoom-pills">
                  <button class="zoom-pill" :class="{ active: core.overlay.config.source !== 'online' }" @click="setMapSource('local')">优先本地</button>
                  <button class="zoom-pill" :class="{ active: core.overlay.config.source === 'online' }" @click="setMapSource('online')">在线</button>
                </span>
                <span class="hint">打开地图与浮窗共用，无离线包自动用在线</span>
              </div>
            </div>
            <div class="row">
              <span class="row-lbl">本地端口</span>
              <div class="row-ctl">
                <input class="field mono" :value="endpoint.replace(':','')" readonly style="width:72px; text-align:center; flex:0 0 72px;" />
                <span class="hint">被占用时自动顺延到 8770</span>
              </div>
            </div>
            <div class="row">
              <span class="row-lbl">在线地图</span>
              <div class="row-ctl">
                <input class="field mono" value="https://botw.yalin.site" readonly />
                <button class="sm-btn" @click="copyText('https://botw.yalin.site')">复制</button>
              </div>
            </div>
            <div class="row">
              <span class="row-lbl">离线地图</span>
              <div class="row-ctl">
                <input v-model="customMapDir" class="field mono" :placeholder="'留空 = 默认 ' + localMap" title="留空使用程序目录 app/；可指定已有离线地图目录，更新器与局域网镜像共用" />
                <button class="sm-btn" @click="browseMapDir">浏览</button>
                <button class="sm-btn primary" @click="saveMapDir">保存</button>
                <button class="sm-btn" @click="openMapDir">打开</button>
              </div>
            </div>
            <div class="row">
              <span class="row-lbl">手机导航</span>
              <div class="row-ctl">
                <input class="field mono" :value="lanUrl" readonly />
                <button class="sm-btn" @click="showLanQr">二维码</button>
                <button class="sm-btn" @click="copyText(lanUrl)">复制</button>
              </div>
            </div>
            <div class="row">
              <span class="row-lbl">网络自检</span>
              <div class="row-ctl">
                <button class="sm-btn soft" @click="netCheck">开始检测</button>
                <span class="hint" :class="{ ok: netOk }" :title="netDetail" style="margin-left:auto;">{{ netState || '点「开始检测」排查地图打不开的原因' }}</span>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- 更新 -->
      <div v-else class="adv-pane upd-pane">
        <div class="adv-scroll">
          <div class="card">
            <div class="card-head">
              <span class="card-ico">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 3v12" /><path d="M7 10l5 5 5-5" /><path d="M5 20h14" /></svg>
              </span>
              <div class="card-headtext">
                <div class="card-title">定位导航程序 <span class="ver-pill mono" :class="{ new: core.upd.navReady }">{{ navPill }}</span></div>
              </div>
              <span class="act-leader"></span>
              <div class="card-actions">
                <button v-if="navNotes.length" class="text-link" @click="openNotes('nav')">更新内容</button>
                <button v-if="core.upd.navPendingRestart && !updBusy" class="sm-btn primary act-btn" @click="restartNow">立即重启</button>
                <button v-else-if="core.upd.navReady" class="sm-btn primary act-btn" :disabled="updBusy" @click="doUpdate('nav')">立即更新</button>
                <button v-else class="sm-btn act-btn" :disabled="updBusy" @click="checkUpd">检查更新</button>
              </div>
            </div>
            <div class="upd-desc">{{ core.upd.kind === 'nav' ? updText : (core.upd.navPendingRestart ? '已更新，重启程序生效' : '只下载有变化的文件，失败自动回滚') }}</div>
            <div class="pad">
              <div class="prog-track" :class="{ on: updBusy && core.upd.kind === 'nav' }">
                <div class="prog-fill" :style="{ width: (updBusy && core.upd.kind === 'nav' ? updPct : 0) + '%' }"></div>
              </div>
            </div>
          </div>

          <div class="card">
            <div class="card-head">
              <span class="card-ico">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 18l-6 3V6l6-3 6 3 6-3v15l-6 3-6-3z" /><path d="M9 3v15M15 6v15" /></svg>
              </span>
              <div class="card-headtext">
                <div class="card-title">
                  离线地图包
                  <span class="ver-pill mono" :class="{ new: core.upd.mapReady || core.upd.mapPendingRestart }">{{ mapPill }}</span>
                  <button
                    v-if="!core.upd.mapInstalled && !core.upd.mapPendingRestart && core.upd.mapCanInstall"
                    class="ver-pill new pill-act"
                    :disabled="updBusy"
                    title="一键下载高清底图瓦片与完整离线地图"
                    @click="doUpdate('map')"
                  >下载安装</button>
                </div>
              </div>
              <span class="act-leader"></span>
              <div class="card-actions">
                <button v-if="mapNotes.length" class="text-link" @click="openNotes('map')">更新内容</button>
                <button v-if="core.upd.mapPendingRestart && !updBusy" class="sm-btn primary act-btn" @click="restartNow">立即重启</button>
                <button v-else-if="core.upd.mapReady" class="sm-btn primary act-btn" :disabled="updBusy" @click="doUpdate('map')">立即更新</button>
                <button v-else-if="core.upd.mapInstalled && mapChecked" class="sm-btn act-btn" disabled>已是最新</button>
                <button v-else class="sm-btn act-btn" :disabled="updBusy" @click="checkUpd">检查更新</button>
              </div>
            </div>
            <div class="upd-desc">{{ mapDesc }}</div>
            <div class="pad">
              <div class="prog-track" :class="{ on: updBusy && (core.upd.kind === 'map' || core.upd.kind === 'tiles') }">
                <div class="prog-fill" :style="{ width: (updBusy && (core.upd.kind === 'map' || core.upd.kind === 'tiles') ? updPct : 0) + '%' }"></div>
              </div>
            </div>
          </div>

          <div class="card">
            <div class="card-head flat">
              <span class="card-ico">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" /><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" /></svg>
              </span>
              <div class="card-headtext">
                <div class="card-title">
                  作者 GitHub 仓库
                  <span class="author-sign clickable" title="打开 B站主页" @click="core.openUrl(AUTHOR_BILI_URL)"><img :src="bilibiliAvatar" alt="疋林" class="author-avatar" />疋林@Bilibili</span>
                </div>
              </div>
              <span class="act-leader"></span>
              <div class="card-actions">
                <button class="sm-btn soft act-btn" @click="openFeedback()">反馈问题</button>
              </div>
            </div>
            <div class="btnrow">
              <button class="sm-btn" @click="core.openUrl('https://github.com/yalincc')">GitHub ↗</button>
              <button class="sm-btn" @click="core.openUrl('https://pan.baidu.com/s/1KMQ2Bmebb_Q_Kybodb7Zcg?pwd=7pzi')">百度网盘 ↗</button>
              <button class="sm-btn" @click="core.openUrl('https://pan.quark.cn/s/acc2ad02a43e')">夸克网盘 ↗</button>
              <button class="sm-btn" @click="core.openUrl('https://botw.yalin.site')">在线地图 ↗</button>
            </div>
            <div class="btnrow second-row">
              <button class="sm-btn" @click="core.openUrl(AUTHOR_QQ_URL)">反馈和交流群 ↗</button>
            </div>
          </div>
        </div>
      </div>
    </div>

    <footer v-if="tab !== 'logs'" class="footer">
      <span class="pf-tip">{{ footTip }}</span>
    </footer>

    <div v-if="showNotes" class="modal-overlay open" @click.self="showNotes = false">
      <div class="modal-card">
        <button class="modal-close" @click="showNotes = false">✕</button>
        <div class="modal-title">更新内容</div>
        <div class="ver-head">
          <span class="mono" style="color: var(--accent);">{{ notesKind === 'map' ? core.upd.mapVersion : core.upd.navVersion }}</span>
          <span class="ver-date">{{ core.upd.checkedAt }}</span>
        </div>
        <ul class="ver-ul">
          <li v-for="(n, i) in modalNotes" :key="i">{{ n }}</li>
          <li v-if="!modalNotes.length">本次更新没有附带说明</li>
        </ul>
        <div style="display:flex; justify-content:flex-end; gap:6px; padding-top:8px;">
          <button class="sm-btn" @click="showNotes = false">关闭</button>
        </div>
      </div>
    </div>

    <div v-if="showQr" class="modal-overlay open" @click.self="showQr = false">
      <div class="modal-card qr-card">
        <button class="modal-close" @click="showQr = false">✕</button>
        <div class="modal-title">手机扫码打开地图</div>
        <div class="modal-sub">手机需与电脑在同一个 Wi-Fi 下</div>
        <img v-if="qrData" :src="qrData" alt="局域网地址二维码" class="qr-img" />
        <div class="qr-url mono">{{ lanUrl }}</div>
      </div>
    </div>

    <div class="toast" :class="{ show: !!toast }">{{ toast }}</div>
  </section>
</template>
