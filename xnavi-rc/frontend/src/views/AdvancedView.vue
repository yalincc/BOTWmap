<script setup>
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import * as core from '../composables/useCore'

const TABS = [
  { id: 'logs', label: '运行日志' },
  { id: 'relocate', label: '重新定位' },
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
  conn: [
    '地图打不开？多半是 VPN / 代理拦截',
    '点右侧「网络自检」可以一键排查',
    '改完即时生效，不用重启',
    '手机导航走局域网，更快也更稳'
  ],
  updates: [
    '程序更新失败会自动回滚，不用担心变砖',
    '离线地图下载后可断网使用',
    '手机看地图走局域网，更快也更稳',
    '自动更新失败时可用下方「手动下载」'
  ]
}

// 常用地点：坐标取自参考表（塔位换算成游戏坐标），不是设计稿手填的估值
const PRESETS = [
  { name: '初始台地', x: -560, z: 1695 },
  { name: '平原之塔', x: -788, z: 442 },
  { name: '哈特诺', x: 2736, z: 2134 },
  { name: '格鲁德', x: -3666, z: 1828 }
]

const DIRS = [
  { key: 'cemu', label: 'Cemu 存档' },
  { key: 'ryujinx', label: 'Ryujinx 存档' },
  { key: 'eden', label: 'Eden 存档' }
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
const saveInput = ref('')
const workDir = ref('')
const footIdx = ref(0)
const toast = ref('')
let footTimer = null
let toastTimer = null
let saveInputTouched = false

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
  if (tips.value.length > 1) footTimer = setInterval(() => { footIdx.value = (footIdx.value + 1) % tips.value.length }, 4500)
}

watch(tab, t => {
  restartFoot()
  if (t === 'conn') { core.loadSaveDirs(); loadLocal() }
  if (t === 'updates') core.refreshUpdateState()
})
onMounted(async () => {
  restartFoot()
  await refreshProcs()
  loadLocal()
  await core.refreshUpdateState()
  stopUpdWatch = core.watchUpdate(600)
})
onUnmounted(() => { clearInterval(footTimer); clearTimeout(toastTimer); stopUpdWatch && stopUpdWatch() })

function loadLocal() {
  try { workDir.value = window.go?.main?.App?.WorkDir?.() || '' } catch (e) { workDir.value = '' }
  if (!saveInputTouched) saveInput.value = core.savePath.value || ''
}
// 存档路径由 core 自动解析后回填（用户改过就不覆盖）
watch(() => core.savePath.value, v => { if (!saveInputTouched) saveInput.value = v || '' })

async function refreshProcs() {
  procs.value = await core.listProcesses()
  if (!pcPid.value && procs.value.length) {
    const real = procs.value.find(p => p.loaded) || procs.value[0]
    pcPid.value = String(real.pid)
  }
}

// 手动选进程（PC 版）：只认这一个进程，SWMM+ 双进程排查用
async function applyPc() {
  if (!pcPid.value) { showToast('未检测到 Savage Wind 进程'); return }
  await core.startLocate(Number(pcPid.value), 'savagewind')
  showToast('已指定 Savage Wind #' + pcPid.value)
}

// 手动选进程（模拟器）：把范围固定到选中的平台
async function applyEmu() {
  await core.startLocate(0, emuSel.value)
  showToast(emuSel.value === 'auto' ? '已改为自动识别' : '已指定 ' + (EMU_OPTS.find(o => o.id === emuSel.value)?.label || emuSel.value))
}

async function relock() {
  const x = parseFloat(calX.value), z = parseFloat(calZ.value)
  if (!isNaN(x) && !isNaN(z)) { await core.rescan(x, z); showToast('已按输入坐标重找') }
  else { await core.rescan(); showToast('已发起全图重扫') }
}
function globalRescan() { core.rescan(); showToast('已发起全图重扫') }

function usePreset(p) {
  calX.value = String(p.x)
  calZ.value = String(p.z)
  showToast(`已填入 ${p.name} 坐标`)
}

const endpoint = computed(() => core.api.value ? core.api.value.replace('http://127.0.0.1', '') : '未连接')
const lanUrl = computed(() => core.api.value ? core.api.value.replace('127.0.0.1', '本机IP') + '/botw/?follow=1&game=botw' : '—')
const localMap = computed(() => workDir.value ? workDir.value + '\\app' : '.\\app')
// ---- 增量更新（S5）----
const showNotes = ref(false)
const notesKind = ref('nav')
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
  if (u.phase === 'downloading') return `${u.filesDone}/${u.filesTotal} 个文件 · ${fmtMB(u.bytesDone)} / ${fmtMB(u.bytesTotal)}`
  if (u.phase === 'applying') return '正在写入…（已下载完成）'
  if (u.phase === 'done') return u.msg || '更新完成'
  if (u.phase === 'error') return u.error || '更新失败'
  return u.msg || ''
})
const navPill = computed(() => {
  const u = core.upd
  if (u.pendingRestart && u.navVersion) return `${u.navVersion}（重启生效）`
  if (u.navReady && u.navVersion) return `${u.navLocal || core.version.value} → ${u.navVersion}`
  return u.navVersion || u.navLocal || core.version.value
})
const mapPill = computed(() => {
  const u = core.upd
  if (u.mapReady && u.mapVersion) return `${u.mapLocal || '未下载'} → ${u.mapVersion}`
  return u.mapVersion || u.mapLocal || '未下载'
})
// 地图按钮：没检查过给「检查更新」，检查过且已最新才显示「已是最新」
const mapChecked = computed(() => !!core.upd.checkedAt && !!core.upd.mapVersion)
// 瓦片：整包 zip（十多张 webp → 一百多 MB），只有版本变了才提示
const tilesPill = computed(() => {
  const u = core.upd
  if (!u.tilesVersion && !u.tilesLocal) return '未安装'
  if (u.tilesReady) return `${u.tilesLocal || '未安装'} → ${u.tilesVersion}`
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
  else showToast('发现新版本')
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
  try {
    const r = await fetch(core.api.value + '/pos', { cache: 'no-store', signal: AbortSignal.timeout(1500) })
    const j = await r.json()
    netOk.value = !!(j && (j.app === 'xnavi' || 'gx' in j))
    netState.value = netOk.value ? '✓ 一切正常' : '× 无响应'
  } catch (e) {
    netState.value = '× 连接失败'
  }
}

async function browse(d) {
  const dir = await core.pickDir(`选择 ${d.label} 目录`)
  if (dir) { core.saveDirs[d.key] = dir; showToast('已选择，点「应用」生效') }
}
async function applyDirs() {
  const ok = await core.applySaveDirs()
  showToast(ok ? '已生效，存档已重读' : '应用失败')
}

async function browseSave() {
  const dir = await core.pickDir('选择存档目录（game_data.sav 所在目录）')
  if (dir) { saveInput.value = dir; saveInputTouched = true; showToast('已选择，点「应用」生效') }
}
async function applySavePath() {
  const ok = await core.setSaveOverride(saveInput.value.trim())
  showToast(ok ? '存档路径已更新' : '更新失败')
  if (ok) saveInputTouched = false
}
async function resetSavePath() {
  await core.setSaveOverride('')
  saveInputTouched = false
  showToast('已恢复自动查找')
}

async function doExport() {
  const r = await core.exportDiag()
  showToast(r && r.includes('失败') ? r : '诊断已导出')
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
      <button class="endpoint-chip mono" title="本地服务地址，点击复制" @click="copyText(endpoint)">{{ endpoint }}</button>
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
            <button class="sm-btn soft" @click="copyText(core.logs.value.map(l => l.text).join('\n'))">反馈问题</button>
          </div>
        </div>
      </div>

      <!-- 重新定位：PC 编译版 / 模拟器版 两段 -->
      <div v-else-if="tab === 'relocate'" class="adv-pane">
        <div class="adv-scroll">
          <!-- PC 编译版 -->
          <div class="card">
            <div class="row">
              <span class="row-lbl">游戏进程</span>
              <div class="row-ctl">
                <select v-model="pcPid" class="field">
                  <option value="">未检测到 Savage Wind</option>
                  <option v-for="p in procs" :key="p.pid" :value="String(p.pid)">
                    #{{ p.pid }}{{ p.loaded ? ' · 已加载游戏' : ' · 未就绪' }}
                  </option>
                </select>
                <button class="sm-btn" @click="refreshProcs">刷新</button>
                <button class="sm-btn" @click="applyPc">手动选进程</button>
              </div>
            </div>
            <div class="row">
              <span class="row-lbl">mod 适配</span>
              <div class="row-ctl">
                <select class="field" disabled title="存档适配规则还在研究中，本版先置灰">
                  <option>自动识别</option>
                </select>
                <span class="hint" style="margin-left:auto;">待支持</span>
              </div>
            </div>
          </div>

          <!-- 模拟器版 -->
          <div class="card">
            <div class="row">
              <span class="row-lbl">模拟器进程</span>
              <div class="row-ctl">
                <select v-model="emuSel" class="field">
                  <option v-for="o in EMU_OPTS" :key="o.id" :value="o.id">{{ o.label }}</option>
                </select>
                <button class="sm-btn" @click="refreshProcs">刷新</button>
                <button class="sm-btn" @click="applyEmu">手动选进程</button>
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
                <button v-for="p in PRESETS" :key="p.name" class="chip-btn" @click="usePreset(p)">{{ p.name }}</button>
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
              <span class="row-lbl">当前平台</span>
              <div class="row-ctl">
                <input class="field" :value="platformText" readonly />
                <span class="hint" style="margin-left:auto;">{{ core.forcedKey.value === 'auto' ? '自动识别' : '已手动指定' }}</span>
              </div>
            </div>
            <div class="row" v-for="d in DIRS" :key="d.key">
              <span class="row-lbl">{{ d.label }}</span>
              <div class="row-ctl">
                <input v-model="core.saveDirs[d.key]" class="field mono" placeholder="留空 = 自动查找" />
                <button class="sm-btn" @click="browse(d)">浏览</button>
              </div>
            </div>
            <div class="row">
              <span class="row-lbl"></span>
              <div class="row-ctl">
                <span class="hint" style="margin-left:auto;">改完点「应用」立刻重读存档</span>
                <button class="sm-btn primary" @click="applyDirs">应用</button>
              </div>
            </div>
          </div>

          <div class="card">
            <div class="row">
              <span class="row-lbl">本地端口</span>
              <div class="row-ctl">
                <input class="field mono" :value="endpoint.replace(':','')" readonly style="width:72px; text-align:center; flex:0 0 72px;" />
                <span class="hint">被占用时自动顺延到 8770</span>
                <span class="hint" :class="{ ok: netOk }" style="margin-left:auto;">{{ netState }}</span>
                <button class="sm-btn soft" @click="netCheck">网络自检</button>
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
                <input class="field mono" :value="localMap" readonly title="随程序自带，由核心直接服务" />
                <button class="sm-btn" @click="openAppDir">目录</button>
              </div>
            </div>
            <div class="row">
              <span class="row-lbl">存档位置</span>
              <div class="row-ctl">
                <input v-model="saveInput" class="field mono" placeholder="留空 = 自动查找" @input="saveInputTouched = true" />
                <button class="sm-btn" @click="browseSave">浏览</button>
                <button class="sm-btn" @click="applySavePath">应用</button>
                <button class="sm-btn" @click="resetSavePath">重置</button>
              </div>
            </div>
            <div class="row">
              <span class="row-lbl">手机导航</span>
              <div class="row-ctl">
                <input class="field mono" :value="lanUrl" readonly />
                <button class="sm-btn" @click="copyText(lanUrl)">复制</button>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- 更新 -->
      <div v-else class="adv-pane">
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
                <button v-if="core.upd.pendingRestart && !updBusy" class="sm-btn primary act-btn" @click="restartNow">立即重启</button>
                <button v-else-if="core.upd.navReady" class="sm-btn primary act-btn" :disabled="updBusy" @click="doUpdate('nav')">立即更新</button>
                <button v-else class="sm-btn act-btn" :disabled="updBusy" @click="checkUpd">检查更新</button>
              </div>
            </div>
            <div class="pad">
              <div class="prog-track" :class="{ on: updBusy && core.upd.kind === 'nav' }">
                <div class="prog-fill" :style="{ width: (updBusy && core.upd.kind === 'nav' ? updPct : 0) + '%' }"></div>
              </div>
              <div class="hint" style="margin-top:6px;">{{ core.upd.kind === 'nav' ? updText : (core.upd.pendingRestart ? '已更新，重启程序生效' : '只下载有变化的文件，失败自动回滚') }}</div>
            </div>
          </div>

          <div class="card">
            <div class="card-head">
              <span class="card-ico">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 18l-6 3V6l6-3 6 3 6-3v15l-6 3-6-3z" /><path d="M9 3v15M15 6v15" /></svg>
              </span>
              <div class="card-headtext">
                <div class="card-title">离线地图包 <span class="ver-pill mono" :class="{ new: core.upd.mapReady }">{{ mapPill }}</span></div>
              </div>
              <span class="act-leader"></span>
              <div class="card-actions">
                <button v-if="mapNotes.length" class="text-link" @click="openNotes('map')">更新内容</button>
                <button v-if="core.upd.mapReady" class="sm-btn primary act-btn" :disabled="updBusy" @click="doUpdate('map')">下载</button>
                <button v-else-if="mapChecked" class="sm-btn act-btn" disabled>已是最新</button>
                <button v-else class="sm-btn act-btn" :disabled="updBusy" @click="checkUpd">检查更新</button>
              </div>
            </div>
            <div class="pad">
              <div class="prog-track" :class="{ on: updBusy && core.upd.kind === 'map' }">
                <div class="prog-fill" :style="{ width: (updBusy && core.upd.kind === 'map' ? updPct : 0) + '%' }"></div>
              </div>
              <div class="hint" style="margin-top:6px;">{{ core.upd.kind === 'map' ? updText : '地图存在程序目录的 app/ 下，断网也能用' }}</div>
              <div class="row" style="margin-top:4px;">
                <span class="row-lbl">瓦片</span>
                <div class="row-ctl">
                  <span class="hint" :class="{ ok: core.upd.tilesReady }">{{ tilesPill }}</span>
                  <span class="spacer"></span>
                  <button v-if="core.upd.tilesReady" class="sm-btn primary" :disabled="updBusy" @click="doUpdate('tiles')">
                    更新瓦片{{ tilesSize ? '（' + tilesSize + '）' : '' }}
                  </button>
                </div>
              </div>
            </div>
          </div>

          <div class="card">
            <div class="card-head flat">
              <span class="card-ico">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" /><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" /></svg>
              </span>
              <div class="card-headtext"><div class="card-title">作者 GitHub 仓库</div></div>
              <span class="act-leader"></span>
              <div class="card-actions">
                <button class="sm-btn soft act-btn" @click="copyText('https://github.com/yalincc')">反馈问题</button>
              </div>
            </div>
            <div class="btnrow">
              <button class="sm-btn" @click="copyText('https://github.com/yalincc')">GitHub ↗</button>
              <button class="sm-btn" disabled title="网盘地址待补">国内网盘 ↗</button>
              <button class="sm-btn" @click="copyText('https://botw.yalin.site')">官网 ↗</button>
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

    <div class="toast" :class="{ show: !!toast }">{{ toast }}</div>
  </section>
</template>
