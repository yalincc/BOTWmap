// useCore.js — 与 xnavi-core 的 HTTP 契约层（新界面唯一的数据来源）。
//
// 契约（定稿 D5）：
//   GET  /control  → {locate:{running,phase,key,family,pid}, save:{running,path}}
//   POST /control  {"target":"locate","action":"start"|"stop","pid":N}
//   GET  /processes→ {items:[{pid,exe,loaded}]}
//   GET  /pos      → 位置 + 进度摘要（沿用老契约，网页端复用）
//   GET  /progress → 探索度
//
// 注意：core 的 HTTP 端口可能是 8766~8770（被占时顺延），启动时探一遍。

import { reactive, ref } from 'vue'

const PORTS = [8766, 8767, 8768, 8769, 8770]

export const api = ref('')          // 已发现的 core 地址，空 = 未连上
export const connected = ref(false)
export const phase = ref('idle')     // idle|hunt|scan|confirm|follow|relock|shrine|lost
export const locateRunning = ref(false)
export const key = ref('')           // cemu|eden|ryujinx|savagewind
export const family = ref('emu')     // emu|pc
export const pid = ref(0)
export const platformName = ref('')
export const forcedKey = ref('auto')   // auto | savagewind | cemu | ryujinx | eden（手动指定）
export const savePath = ref('')

export const pos = reactive({ ok: false, gx: 0, gy: 0, gz: 0 })
export const counts = reactive({ shrine: [0, 0], korok: [0, 0] })
export const saveSource = ref('')

export const logs = ref([])
export const version = ref('')

let versionLocked = false

// lockVersion 由 App 用 Go 侧版本号锁定，避免被 core 的 /pos 覆盖（core 仍报旧的 v3.3.4）
export function lockVersion(v) {
  if (v) { version.value = v; versionLocked = true }
}

// ---- 端口发现：认 app=="xnavi" 指纹，不要求 ok:true（停定位时也要能连上）----
export async function discover() {
  for (const p of PORTS) {
    try {
      const r = await fetch(`http://127.0.0.1:${p}/pos?who=gui&t=${Date.now()}`, {
        cache: 'no-store', signal: AbortSignal.timeout(600)
      })
      if (!r.ok) continue
      const j = await r.json()
      if (j && (j.app === 'xnavi' || 'gx' in j)) {
        api.value = `http://127.0.0.1:${p}`
        connected.value = true
        return true
      }
    } catch (e) { /* 该口没服务，试下一个 */ }
  }
  connected.value = false
  api.value = ''
  return false
}

async function jget(path) {
  const r = await fetch(api.value + path + (path.includes('?') ? '&' : '?') + 't=' + Date.now(), { cache: 'no-store' })
  return await r.json()
}

async function jpost(path, body) {
  const r = await fetch(api.value + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  })
  return await r.json()
}

// ---- 轮询：一次拿齐 control + pos ----
export async function refresh() {  if (!api.value) { await discover(); if (!api.value) return }
  try {
    const [c, p] = await Promise.all([jget('/control'), jget('/pos')])
    if (c && c.locate) {
      phase.value = c.locate.phase || 'idle'
      locateRunning.value = !!c.locate.running
      key.value = c.locate.key || ''
      family.value = c.locate.family || 'emu'
      pid.value = c.locate.pid || 0
      platformName.value = c.locate.name || ''
      forcedKey.value = c.locate.forced || 'auto'
    }
    if (c && c.save) savePath.value = c.save.path || ''
    if (p) {
      pos.ok = !!p.ok
      // /pos 的坐标是平铺字段（gx/gy/gz）；兼容个别版本嵌套在 pos 里的形状
      const src = p.pos || p
      pos.gx = src.gx || 0
      pos.gy = src.gy || 0
      pos.gz = src.gz || 0
      if (p.ver && !versionLocked) version.value = p.ver
      if (p.saveSource) saveSource.value = p.saveSource
    }
    connected.value = true
  } catch (e) {
    connected.value = false
    api.value = ''
  }
}

export async function refreshProgress() {
  if (!api.value) return
  try {
    const j = await jget('/progress')
    if (j && j.counts) {
      if (j.counts.shrine) counts.shrine = j.counts.shrine
      if (j.counts.korok) counts.korok = j.counts.korok
    }
  } catch (e) { /* 忽略：进度不是关键路径 */ }
}

// ---- 动作 ----
// startLocate 开始定位。pid = 指定进程；platform = 指定平台（"auto" 恢复自动）。
export async function startLocate(targetPid, platform) {
  if (!api.value && !(await discover())) return false
  const body = { target: 'locate', action: 'start' }
  if (targetPid) body.pid = targetPid
  if (platform) body.key = platform
  await jpost('/control', body)
  await refresh()
  return true
}

// 导出诊断包：Wails 环境下由 Go 写文件并选中；浏览器调试时退化为复制日志。
export async function exportDiag() {
  const w = window
  if (w.go?.main?.App?.ExportDiagnostics) {
    try { return await w.go.main.App.ExportDiagnostics() } catch (e) { return '导出失败' }
  }
  const txt = logs.value.map(l => l.text).join('\n')
  try { await navigator.clipboard.writeText(txt); return '日志已复制' } catch (e) { return '导出失败' }
}

export async function stopLocate() {
  if (!api.value) return
  await jpost('/control', { target: 'locate', action: 'stop' })
  await refresh()
}

export async function listProcesses() {
  if (!api.value && !(await discover())) return []
  try { const j = await jget('/processes'); return (j && j.items) || [] } catch (e) { return [] }
}

export async function rescan(x, z) {
  if (!api.value) return
  const q = (x || z) ? `?x=${x}&z=${z}` : ''
  await fetch(api.value + '/rescan' + q, { cache: 'no-store' })
}

export async function openSaveDir() {
  if (api.value) await fetch(api.value + '/open-save', { cache: 'no-store' })
}

// ---- 日志：Wails 环境才有 Go 绑定；浏览器调试时为空 ----
export function pushLogs(lines) {
  if (!lines || !lines.length) return
  const items = lines.map(l => {
    const m = l.match(/^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3}) ?(.*)$/)
    const time = m ? m[1].slice(11) : ''
    const text = m ? m[2] : l
    let level = 'info'
    if (/ERROR|FAILED|panic/i.test(text)) level = 'error'
    else if (/WARN|!!|占用|disconnected/i.test(text)) level = 'warn'
    else if (/confirmed|锁定|connected|命中/i.test(text)) level = 'ok'
    return { time, text, level }
  })
  logs.value = logs.value.concat(items).slice(-1500)
}

export async function initLogs() {
  const w = window
  if (w.go?.main?.App?.PollLogs) {
    try { pushLogs(await w.go.main.App.PollLogs()) } catch (e) { /* 老版本无此绑定 */ }
    setInterval(async () => {
      try { pushLogs(await w.go.main.App.PollLogs()) } catch (e) { /* 忽略 */ }
    }, 800)
  }
}

// ---- 确保 core 在跑：找不到就通过 Wails 绑定拉起，再重试发现 ----
export async function ensureCore() {
  if (await discover()) return true
  const w = window
  if (w.go?.main?.App?.StartCore) {
    try { await w.go.main.App.StartCore() } catch (e) { /* 下面靠重试兜底 */ }
    for (let i = 0; i < 12; i++) {
      await new Promise(r => setTimeout(r, 400))
      if (await discover()) return true
    }
  }
  return false
}

// ---- 模拟器存档目录（连接页用）----
export const saveDirs = reactive({ cemu: '', ryujinx: '', eden: '' })

export async function loadSaveDirs() {
  if (!api.value && !(await discover())) return
  try {
    const j = await jget('/save-dirs')
    if (j && j.ok) {
      saveDirs.cemu = j.cemu || ''
      saveDirs.ryujinx = j.ryujinx || ''
      saveDirs.eden = j.eden || ''
    }
  } catch (e) { /* 老 core 没这个端点，忽略 */ }
}

export async function applySaveDirs() {
  if (!api.value) return false
  try {
    await jpost('/save-dirs', { cemu: saveDirs.cemu, ryujinx: saveDirs.ryujinx, eden: saveDirs.eden })
    await refreshProgress()
    return true
  } catch (e) { return false }
}

// 目录选择：Wails 环境走 Go 的文件夹对话框
export async function pickDir(title) {
  const w = window
  if (w.go?.main?.App?.PickDir) {
    try { return await w.go.main.App.PickDir(title) } catch (e) { return '' }
  }
  return ''
}

// 存档位置：可手动指定路径（走 core 的 /save-override），传空 = 恢复自动查找。
export async function setSaveOverride(path) {
  if (!api.value) return false
  try {
    await jpost('/save-override', path ? { path } : { clear: true })
    await refresh()
    return true
  } catch (e) { return false }
}

// ---- 增量更新（S5）：状态由 GUI 侧轮询，界面只读 ----
export const upd = reactive({
  busy: false, kind: '', phase: 'idle', msg: '', error: '', checkError: '',
  bytesDone: 0, bytesTotal: 0, filesDone: 0, filesTotal: 0,
  navLocal: '', mapLocal: '', navVersion: '', mapVersion: '',
  navReady: false, mapReady: false, pendingRestart: false,
  navNotes: [], mapNotes: [], checkedAt: '', base: ''
})

function hasBindings() { return !!window.go?.main?.App?.UpdateState }

export async function refreshUpdateState() {
  if (!hasBindings()) { upd.checkError = '浏览器调试模式不支持更新'; return upd }
  try {
    const j = await window.go.main.App.UpdateState()
    if (j) Object.assign(upd, j)
  } catch (e) { /* 忽略抖动 */ }
  return upd
}

export async function checkUpdates() {
  if (!hasBindings()) { upd.checkError = '浏览器调试模式不支持更新'; return false }
  await window.go.main.App.UpdateCheck()
  await refreshUpdateState()
  return true
}

export async function startUpdate(kind) {
  if (!hasBindings()) return false
  await window.go.main.App.UpdateStart(kind)
  await refreshUpdateState()
  return true
}

// 更新后重启自己（程序本体被替换，旧进程还在跑旧代码）
export async function restartApp() {
  const w = window
  if (w.go?.main?.App?.RestartApp) {
    try { await w.go.main.App.RestartApp() } catch (e) { /* 进程即将退出，忽略 */ }
  }
}

// 更新中轮询（别的页面不用管，只在这一页轮播）
export function watchUpdate(tick = 600) {
  const t = setInterval(refreshUpdateState, tick)
  return () => clearInterval(t)
}
