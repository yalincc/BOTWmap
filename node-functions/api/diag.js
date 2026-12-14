import nodemailer from 'nodemailer'
import { createHash } from 'crypto'

// EdgeOne Pages Node Function: POST /api/diag
// 环境变量（在 EdgeOne Pages 项目控制台 → 设置 → 环境变量填写）：
//   QQ_EMAIL     你的 QQ 邮箱（发件方 & 默认收件方）
//   QQ_AUTH_CODE QQ 邮箱 16 位 SMTP 授权码
//   QQ_TO        可选，指定收件邮箱（不填默认发给 QQ_EMAIL）
//
// 2026-11-24：TOTK L1 配置单分享去重——云端已收录的链不再发邮件，直接回执感谢。
// 只影响 game=totk 且备注含 [分享本机 L1 配置] 的请求，其他诊断行为完全不变。
// 2026-12-03：
//   - 接收并展示 v4 客户端的 tags 字段；
//   - 新旧客户端字段兼容层：从 status.json / info / coreLog 自动补齐 game / edition / emulator；
//   - 轻量防连点与限流：同 IP 3 分钟同内容去重 + 单日 5 封上限 + 全站单日 100 封安全熔断。

const PROFILES_URL = 'https://totk.yalin.site/profiles/index.json'

const DEDUP_WINDOW_MS = 3 * 60 * 1000 // 同 IP 同内容 3 分钟内去重
const IP_DAILY_LIMIT = 5              // 单 IP 每日上限
const GLOBAL_DAILY_LIMIT = 100        // 全站每日安全熔断（保护 QQ SMTP）

// 内存级限流状态（单实例有效，按 UTC+8 日期滚动重置）
let rateDay = ''
let globalDayCount = 0
const ipDayCounts = new Map()      // ipKey -> count
const recentFingerprints = new Map() // fpKey -> timestamp(ms)

function todayCN() {
  return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10)
}

function rotateRateDay() {
  const day = todayCN()
  if (day !== rateDay) {
    rateDay = day
    globalDayCount = 0
    ipDayCounts.clear()
    recentFingerprints.clear()
  }
}

function getClientIp(request, fallbackKey) {
  const h = request.headers
  const raw =
    h.get('eo-connecting-ip') ||
    h.get('cf-connecting-ip') ||
    h.get('x-real-ip') ||
    (h.get('x-forwarded-for') || '').split(',')[0] ||
    ''
  const ip = String(raw).trim()
  return ip || (fallbackKey ? `host:${fallbackKey}` : 'unknown')
}

function extractHostname(infoText) {
  const m = String(infoText || '').match(/^Hostname:\s*(.+)$/im)
  return m ? m[1].trim().slice(0, 64) : ''
}

function safeParseJson(text) {
  if (!text) return null
  try {
    const obj = JSON.parse(text)
    return obj && typeof obj === 'object' ? obj : null
  } catch {
    return null
  }
}

function normalizeTags(raw) {
  if (Array.isArray(raw)) {
    return raw.map(v => String(v || '').trim()).filter(Boolean).join(', ').slice(0, 160)
  }
  return String(raw || '').trim().slice(0, 160)
}

// resolveMeta 新旧客户端兼容层：优先读顶层字段，缺失时从 status.json / info / coreLog 推断。
function resolveMeta(body, statusObj, info, coreLog) {
  const rawGame = String(body.game || '').trim().toLowerCase().slice(0, 16)
  let game = rawGame
  if (!game) {
    const probe = `${info}\n${coreLog.slice(0, 1500)}`.toLowerCase()
    if (probe.includes('totknavi') || probe.includes('totk live') || probe.includes('totkpc')) {
      game = 'totk'
    } else if (probe.includes('xnavi') || probe.includes('botw')) {
      game = 'botw'
    } else {
      game = 'unknown'
    }
  }

  let edition = String(body.edition || '').trim().slice(0, 16)
  if (!edition) {
    const fam = statusObj && statusObj.family ? String(statusObj.family).trim() : ''
    if (fam) {
      edition = fam.slice(0, 16)
    } else if (String(coreLog || '').toLowerCase().includes('totkpc')) {
      edition = 'pc'
    } else {
      edition = 'unknown'
    }
  }

  let emu = String(body.emulator || '').trim().slice(0, 32)
  if (!emu || emu === '-') {
    const fromStatus =
      (statusObj && statusObj.emulator && String(statusObj.emulator).trim()) ||
      (statusObj && statusObj.key && String(statusObj.key).trim()) ||
      ''
    emu = fromStatus ? fromStatus.slice(0, 32) : '-'
  }

  return { game, edition, emu }
}

let transporter = null
function getTransporter(user, pass) {
  if (transporter) return transporter
  transporter = nodemailer.createTransport({
    host: 'smtp.qq.com',
    port: 465,
    secure: true,
    auth: { user, pass }
  })
  return transporter
}

function jsonResp(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' }
  })
}

// parseProfiles 解析 GUI 上传的 pcProfile 文本：多份 JSON 以空行 + // 注释分隔。
function parseProfiles(text) {
  const out = []
  for (const part of String(text || '').split(/\n{2,}(?=\/\/)/)) {
    const body = part.replace(/^\s*\/\/[^\n]*\n?/, '').trim()
    if (!body.startsWith('{')) continue
    try {
      const obj = JSON.parse(body)
      if (obj && Array.isArray(obj.staticChains) && obj.staticChains.length) out.push(obj)
    } catch {}
  }
  return out
}

// chainKeys 提取配置单内所有单条 L1 链的规范化键（大写 ptrOffset:structOffset，去重）。
function chainKeys(profile) {
  const seen = new Set()
  for (const c of (profile.staticChains || [])) {
    if (!c || !c.ptrOffset || !c.structOffset) continue
    seen.add(`${String(c.ptrOffset).trim().toUpperCase()}:${String(c.structOffset).trim().toUpperCase()}`)
  }
  return [...seen].sort()
}

// chainFingerprint 按整组链算指纹（用于统计云端已收录组数）。
function chainFingerprint(profile) {
  const keys = chainKeys(profile)
  if (!keys.length) return ''
  return createHash('sha256').update(keys.join(',')).digest('hex')
}

// fetchCloudProfiles 拉取云端已验证配置索引；失败返回 null（调用方降级发邮件兜底）。
async function fetchCloudProfiles() {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 4000)
  try {
    const res = await fetch(PROFILES_URL, { signal: ctrl.signal })
    if (!res.ok) return null
    const idx = await res.json()
    return Array.isArray(idx.profiles) ? idx.profiles : null
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

export async function onRequestPost(context) {
  try {
    const env = context.env || process.env || {}
    const user = env.QQ_EMAIL
    const pass = env.QQ_AUTH_CODE
    if (!user || !pass) {
      return jsonResp({ ok: false, error: 'Missing QQ_EMAIL or QQ_AUTH_CODE' }, 500)
    }

    const body = await context.request.json()
    const version = String(body.version || 'unknown').trim().slice(0, 32)
    const tags = normalizeTags(body.tags)
    const note = String(body.note || '').trim().slice(0, 300)
    const contact = String(body.contact || '').trim().slice(0, 120)
    const info = String(body.info || '').slice(0, 8000)
    const diag = String(body.diag || '').slice(0, 4000)
    const statusJson = String(body.status || '').slice(0, 16000)
    const pcProfile = String(body.pcProfile || '').slice(0, 32000)
    const coreLog = String(body.coreLog || '').slice(0, 64000)
    const eventsLog = String(body.eventsLog || '').slice(0, 32000)

    if (!coreLog && !info && !statusJson && !pcProfile) {
      return jsonResp({ ok: false, error: 'Empty payload' }, 400)
    }

    const statusObj = safeParseJson(statusJson)
    const { game, edition, emu } = resolveMeta(body, statusObj, info, coreLog)
    const host = extractHostname(info)
    const ipKey = getClientIp(context.request, host)

    const isShareProfile = game === 'totk' && note.includes('[分享本机 L1 配置]')
    let dedupInfo = ''
    if (isShareProfile) {
      const submitted = parseProfiles(pcProfile)
      const cloud = await fetchCloudProfiles()
      if (cloud) {
        const knownGroups = new Set()
        const knownLinks = new Set()
        for (const p of cloud) {
          const fp = chainFingerprint(p)
          if (fp) knownGroups.add(fp)
          for (const k of chainKeys(p)) knownLinks.add(k)
        }
        // 单条链重合判定：同一游戏版本手动走动校准可能在前 12 条里有 1~2 条候选差异，
        // 只要命中 >=3 条已收录单链（短链则需全命中），即判定为同版本已收录，不再发重复邮件。
        const newOnes = submitted.filter(p => {
          const keys = chainKeys(p)
          if (!keys.length) return false
          const hits = keys.filter(k => knownLinks.has(k)).length
          return hits < Math.min(3, keys.length)
        })
        if (submitted.length > 0 && newOnes.length === 0) {
          return jsonResp({ ok: true, duplicate: true, msg: '该版本配置云端已收录，感谢支持' }, 200)
        }
        dedupInfo = [
          '=== L1 配置去重检查 ===',
          `云端配置：${cloud.length} 份 · 已收录链：${knownGroups.size} 组（${knownLinks.size} 条单链）`,
          `本次提交：${submitted.length} 份（新链 ${newOnes.length} 份）`,
          newOnes.length ? '提示：新链建议等 ≥2 份不同构建提交一致后再上线。' : '提示：未解析到有效链，请核对日志。',
          ''
        ].join('\n')
      } else {
        dedupInfo = '=== L1 配置去重检查 ===\n云端索引拉取失败，本次按新配置处理。\n\n'
      }
    }

    // 限流与防连点检查（L1 已去重的不消耗额度）
    rotateRateDay()
    const now = Date.now()
    for (const [k, ts] of recentFingerprints) {
      if (now - ts >= DEDUP_WINDOW_MS) recentFingerprints.delete(k)
    }
    const contentFp = createHash('sha256')
      .update(`${ipKey}|${game}|${version}|${tags}|${note}|${contact}`)
      .digest('hex')
    const lastSentAt = recentFingerprints.get(contentFp)
    if (lastSentAt && now - lastSentAt < DEDUP_WINDOW_MS) {
      return jsonResp({ ok: true, duplicate: true, throttled: true, msg: '刚刚已收到您的反馈，无需重复提交，感谢支持' }, 200)
    }
    if (globalDayCount >= GLOBAL_DAILY_LIMIT) {
      return jsonResp({ ok: false, error: '今日反馈服务繁忙，请使用「导出诊断包」发给作者' }, 429)
    }
    const ipUsed = ipDayCounts.get(ipKey) || 0
    if (ipUsed >= IP_DAILY_LIMIT) {
      return jsonResp({ ok: false, error: `今日反馈次数已达上限（${IP_DAILY_LIMIT} 次/天），如需补充请使用「导出诊断包」发给作者` }, 429)
    }

    // 主题保持 [xnavi <ver>][<edition>/<emu>] 前缀，确保兼容既有 fetch.py 正则
    const sharePrefix = isShareProfile && !dedupInfo.includes('拉取失败') ? '[新 L1 配置]' : ''
    const tailParts = []
    if (game && game !== 'unknown') tailParts.push(`[${game}]`)
    if (tags) tailParts.push(`[${tags.slice(0, 32)}]`)
    if (note) tailParts.push(note.slice(0, 40))
    const subjectTail = tailParts.length ? tailParts.join(' ') : '诊断日志'
    const subject = `${sharePrefix}[xnavi ${version}][${edition}/${emu}] ${subjectTail}`

    const metaBlock = [
      '=== 摘要元数据 ===',
      `game=${game}`,
      `version=${version}`,
      `edition=${edition}`,
      `emulator=${emu}`,
      `hostname=${host || '-'}`,
      `tags=${tags || '-'}`,
      `contact=${contact || '-'}`,
      ''
    ].join('\n')

    const text = [
      dedupInfo,
      metaBlock,
      tags ? `问题标签：${tags}\n` : '',
      contact ? `联系邮箱：${contact}\n` : '',
      note ? `用户描述：\n${note}\n` : '',
      pcProfile ? `=== pcProfile (L1 配置单) ===\n${pcProfile}\n` : '',
      `=== 环境自检 ===\n${diag || '(无)'}\n`,
      `=== 系统信息 ===\n${info || '(无)'}\n`,
      `=== status.json ===\n${statusJson || '(无)'}\n`,
      `=== run-events.log (tail) ===\n${eventsLog || '(无)'}\n`,
      `=== xnavi-gui-core.log (tail) ===\n${coreLog || '(无)'}\n`
    ].filter(Boolean).join('\n')

    const to = env.QQ_TO || user
    const mailOpts = {
      from: `"Xnavi Diag" <${user}>`,
      to,
      subject,
      text
    }
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact)) {
      mailOpts.replyTo = contact
    }
    await getTransporter(user, pass).sendMail(mailOpts)
    globalDayCount += 1
    ipDayCounts.set(ipKey, ipUsed + 1)
    recentFingerprints.set(contentFp, now)
    return jsonResp({ ok: true, duplicate: false }, 200)
  } catch (err) {
    return jsonResp({ ok: false, error: err && err.message ? err.message : 'send failed' }, 500)
  }
}
