// locate_loop.go — 定位统一主循环（四个平台共用这一份）。
//
// 设计口径（2026-12-01 老大定）：
//   "核心逻辑只有一套；平台差异靠检测后加载配置。"
// 所以循环里只放"所有平台都一样"的规则：
//
//	探测附加 → 取锁 → 读坐标 → 神庙进出 → 传送判定 → 抖动保持 → 验证 → 发布 → 失锁重扫
//
// 平台只回答四个问题（Plug 接口）：
//
//	Attached   进程还在吗
//	Acquire    怎么取锁（固定偏移 / 动力学扫描 / 静态链——各家不同）
//	Read       怎么读坐标（端序、重试——各家不同）
//	Verify     要不要玩家走两步（Cemu/PC 免，Ryujinx/Eden 要）
//
// 以前这骨架在 watch_cemu/watch_ryujinx/watch_eden/tracker_savagewind 各抄了一遍，
// 同一处判定要改四次；现在只有这一份。

package main

import (
	"context"
	"time"
)

// verifyMode 平台怎么"确认锁的是本人"。
type verifyMode int

const (
	// verifySkip 不需要确认：固定偏移（Cemu）或平台在 Acquire 里已结构自证（PC 静态链）。
	verifySkip verifyMode = iota
	// verifyMotion 需要玩家走动：候选是"猜"出来的（Ryujinx / Eden）。
	verifyMotion
)

// Plug 平台插头。只回答"进程在不在 / 怎么取锁 / 怎么读坐标 / 要不要验证"。
type Plug interface {
	Name() string   // 日志用（Cemu / Ryujinx / Eden / Savage Wind）
	Source() string // 发布给 /pos 的 source 标签（cemu-fixed / player / chain）
	Attached() bool
	// Acquire 取锁成功返回 addr、当前坐标与候选数；失败 ok=false。
	Acquire() (addr uintptr, pos [3]float32, copies int, ok bool)
	// Read 读指定锁地址的坐标；失败时平台内部可自行重试。
	Read(addr uintptr) ([3]float32, bool)
	VerifyMode() verifyMode
	// AcquireInterval 取锁节奏：固定偏移可以每拍试（0），全内存扫描必须限频（1s）。
	AcquireInterval() time.Duration
}

// arbiter 可选：未确认时用"哪个候选在动"完成验证（多候选场景，Ryujinx/Eden 用）。
type arbiter interface {
	Arbitrate() (addr uintptr, pos [3]float32, ok bool)
}

// manualTargetSetter 可选：/rescan 带坐标时把手工锚点交给平台。
type manualTargetSetter interface {
	SetManualTarget(x, z float32)
}

// healthChecker 可选：结构自证（PC 版用）。返回 false 表示"锁已不是玩家"。
// 循环每 2 秒问一次，连续两次失败才丢锁——与"坐标不动"区分开（站着不动是合法的）。
type healthChecker interface {
	Healthy() bool
}

// motionWindow 走动确认（与 tick 频率解耦）。
//
// 病根：旧代码判"每 100ms 位移 >= 0.5m"，等于要求 5m/s——只有冲刺够，走路永远不过。
// 现在看 800ms 窗口内的相对位移，>=1.5m 算在走，累计两个窗口（约 1.6s 散步）即确认。
type motionWindow struct {
	refAt   time.Time
	refPos  [3]float32
	goodWin int
}

func (m *motionWindow) reset() {
	m.refAt = time.Time{}
	m.goodWin = 0
}

// check 由循环每拍调用；返回是否已确认走动。
func (m *motionWindow) check(cur [3]float32) bool {
	now := time.Now()
	if m.refAt.IsZero() {
		m.refAt, m.refPos = now, cur
		return false
	}
	if now.Sub(m.refAt) < 800*time.Millisecond {
		return m.goodWin >= 2
	}
	if dist3(cur, m.refPos) >= 1.5 {
		m.goodWin++
	} else {
		m.goodWin = 0
	}
	m.refAt, m.refPos = now, cur
	return m.goodWin >= 2
}

// runLocateLoop 统一主循环。
func runLocateLoop(ctx context.Context, stop <-chan struct{}, rescan <-chan *RescanRequest, p Plug) {
	name := p.Name()

	tick := time.NewTicker(100 * time.Millisecond) // 10Hz
	defer tick.Stop()

	var (
		lockedAddr uintptr
		prev       [3]float32
		prevPrev   [3]float32
		hasPrev    bool
		hasPrev2   bool
		pingPong   int
		lastHealth time.Time
		healthFail int
		verified     = p.VerifyMode() == verifySkip
		shrineMode   bool
		shrineEntr   [3]float32
		hasShrineEntr bool
		holdLogged   bool
		readFail   int
		midJumpPos [3]float32
		midJumpN   int
		lastScanAt time.Time
		lastAcqAt  time.Time
		motion     motionWindow
	)

	reset := func(reason string) {
		lockedAddr = 0
		hasPrev = false
		shrineMode = false
		hasShrineEntr = false
		holdLogged = false
		readFail = 0
		midJumpN = 0
		motion.reset()
		verified = p.VerifyMode() == verifySkip
		pingPong, hasPrev2 = 0, false
		healthFail = 0
		if ld, ok := p.(interface{ OnLockDropped() }); ok {
			ld.OnLockDropped()
		}
		goUnlocked(reason)
	}

	for {
		select {
		case <-ctx.Done():
			logInfo("%s 追踪管道已停止 (上下文取消) / pipeline stopped (context cancelled)", name)
			return
		case <-stop:
			logInfo("%s 追踪管道已停止 (请求停止) / pipeline stopped (stop requested)", name)
			return
		case req := <-rescan:
			reset(name + " /rescan requested")
			if req != nil && req.HasTarget {
				if mt, ok := p.(manualTargetSetter); ok {
					mt.SetManualTarget(req.TargetX, req.TargetZ)
				}
			}
		case <-tick.C:
			// 1. 进程还在吗
			if !p.Attached() {
				if lockedAddr != 0 {
					logWarn("%s 进程断开或退出 / process exited or detached", name)
					reset(name + " lost")
				} else {
					state.mu.Lock()
					state.ok = false
					state.source = "waiting for " + name
					state.mu.Unlock()
				}
				continue
			}

			// 2. 未锁定：交给平台取锁（节奏由平台自述）
			if lockedAddr == 0 {
				if iv := p.AcquireInterval(); iv > 0 && time.Since(lastAcqAt) < iv {
					continue
				}
				lastAcqAt = time.Now()
				if time.Since(lastScanAt) > 5*time.Second {
					lastScanAt = time.Now()
					logInfo("%s 尝试取锁（等待 3D 场景加载）/ acquiring lock (waiting for 3D world)…", name)
				}
				if addr, pos, copies, ok := p.Acquire(); ok {
					lockedAddr = addr
					motion.reset()
					verified = p.VerifyMode() == verifySkip
					setLock(addr, verified, copies, p.Source())
					if isShrineScale(pos) {
						hasPrev = false
						shrineMode = true
						hasShrineEntr = false
						holdLogged = false
						logOK("%s 已锁定 Addr: 0x%X，当前位于试炼场内（离开后自动恢复大世界追踪）/ locked inside shrine",
							name, addr)
					} else {
						prev, hasPrev = pos, true
						shrineMode, hasShrineEntr, holdLogged = false, false, false
						if verified {
							logOK("%s 锁定成功 Addr: 0x%X (%.1f, %.1f, %.1f) [已完全锁定] / locked!",
								name, addr, pos[0], pos[1], pos[2])
						} else {
							logOK("%s 捕获候选 Addr: 0x%X (%.1f, %.1f, %.1f) -> 【请在游戏内移动角色以完成验证】",
								name, addr, pos[0], pos[1], pos[2])
						}
						publishState(true, pos[0], pos[1], pos[2], verified, copies, p.Source())
					}
				}
				continue
			}

			// 3. 已锁定：读坐标
			d, ok := p.Read(lockedAddr)
			if !ok {
				// 神庙内黑屏 / 过图过渡：有入口坐标时钉在入口；否则保持上一位置（连续失败 10s 自动失锁重扫）
				if shrineMode {
					readFail = 0
					if hasShrineEntr {
						publishState(true, shrineEntr[0], shrineEntr[1], shrineEntr[2], true, 0, "shrine")
					}
					continue
				}
				readFail++
				if readFail >= 100 {
					// 仅对支持结构自证的平台（PC 版）在持续读空且结构失效时自动重锁；
					// 模拟器端遵守「死守不超时丢锁」纪律，15s 时仅打引导日志交由用户存档或手工校准。
					if hc, okHC := p.(healthChecker); okHC {
						if !hc.Healthy() {
							logWarn("%s 坐标连续读取失败且结构失效，释放旧锁重新扫描 / read failed & unhealthy, rescanning", name)
							reset(name + " read failed & unhealthy")
							continue
						}
					} else if readFail == 150 {
						logWarn("%s 坐标已持续读取为空 15s（过图/黑屏请耐心等待；若已正常游玩，请在游戏内按【+】存档或点击「重新定位 / 手工校准」） / read empty 15s (save in-game or use Relocate if not loading)", name)
					}
				}
				if !holdLogged {
					logInfo("%s 场景加载或瞬态过渡 -> 保持上一位置 / loading or transient -> holding", name)
					holdLogged = true
				}
				if hasPrev {
					publishState(true, prev[0], prev[1], prev[2], verified, 1, "hold")
				}
				continue
			}

			readFail = 0
			holdLogged = false
			cur := d
			isShrineLocal := isShrineScale(cur)

			// 4. 神庙进出（所有平台一致）
			if shrineMode {
				if !isShrineLocal || (hasShrineEntr && dist3(cur, shrineEntr) < 35.0) {
					shrineMode = false
					hasShrineEntr = false
					logInfo("%s 角色离开试炼场 -> 恢复大世界追踪 (%.1f, %.1f, %.1f) / left shrine",
						name, cur[0], cur[1], cur[2])
					publishState(true, cur[0], cur[1], cur[2], verified, 1, p.Source())
					prev, hasPrev = cur, true
					motion.reset()
					continue
				}
				if hasShrineEntr {
					publishState(true, shrineEntr[0], shrineEntr[1], shrineEntr[2], true, 0, "shrine")
				}
				continue
			}
			if isShrineLocal && hasPrev && !isShrineScale(prev) && dist3(cur, prev) > 100.0 {
				shrineMode = true
				shrineEntr = prev
				hasShrineEntr = true
				logInfo("%s 角色进入试炼场 -> 锚定神庙入口 (%.1f, %.1f, %.1f) / entered shrine",
					name, shrineEntr[0], shrineEntr[1], shrineEntr[2])
				publishState(true, shrineEntr[0], shrineEntr[1], shrineEntr[2], true, 0, "shrine")
				continue
			}

			// 5. 传送与异常跳变（所有平台一致）
			delta := dist3(cur, prev)
			if hasPrev && delta > 300.0 {
				shrineMode = false
				midJumpN = 0
				logInfo("%s 角色大传送 (距离=%.1fm) -> %s (%.1f, %.1f, %.1f) [零重扫接管] / fast travel",
					name, delta, formatDestName(cur), cur[0], cur[1], cur[2])
				publishState(true, cur[0], cur[1], cur[2], verified, 1, p.Source())
				prev = cur
				motion.reset()
				continue
			}
			if hasPrev && delta > 150.0 {
				// 150~300m 可能是单帧噪声，也可能是短距传送（如邻近神庙）：
				// 连续 4 帧（400ms）彼此稳定在 5m 内 → 确认为真实短距传送并接管，避免永久卡 hold。
				if midJumpN == 0 || dist3(cur, midJumpPos) > 5.0 {
					midJumpPos = cur
					midJumpN = 1
				} else {
					midJumpN++
				}
				if midJumpN >= 4 {
					midJumpN = 0
					logInfo("%s 角色短距传送 (距离=%.1fm) -> %s (%.1f, %.1f, %.1f) [零重扫接管] / short travel",
						name, delta, formatDestName(cur), cur[0], cur[1], cur[2])
					publishState(true, cur[0], cur[1], cur[2], verified, 1, p.Source())
					prev = cur
					motion.reset()
					continue
				}
				publishState(true, prev[0], prev[1], prev[2], verified, 1, "hold")
				continue
			}
			midJumpN = 0

			// 5.5 结构自证（可选）：锁还是不是玩家
			if hc, ok := p.(healthChecker); ok && time.Since(lastHealth) >= 2*time.Second {
				lastHealth = time.Now()
				if hc.Healthy() {
					healthFail = 0
				} else if healthFail++; healthFail >= 2 {
					reset(name + " 结构校验连续失败")
					continue
				}
			}

			// 5.6 乒乓检测：在两个相距 >50m 的点之间反复横跳 = 坏锁
			// （单次大位移是传送，合法；只有"来回交替"才算坏）
			if hasPrev && dist3(cur, prev) > 50 && hasPrev2 && dist3(cur, prevPrev) < 10 {
				pingPong++
				if pingPong >= 3 {
					reset(name + " 位置在两处之间反复跳变")
					continue
				}
			} else {
				pingPong = 0
			}

			// 6. 验证：需要走动的平台在这里确认
			//    先让多候选平台仲裁"哪个在动"，再用窗口判定兜底（与 tick 频率无关）
			if !verified && p.VerifyMode() == verifyMotion {
				if a, ok := p.(arbiter); ok {
					if addr, pos, ok2 := a.Arbitrate(); ok2 {
						lockedAddr, cur = addr, pos
						verified = true
						setLock(addr, true, 1, p.Source())
						logOK("%s 走动仲裁成功！真身锁定 Addr: 0x%X (%.1f, %.1f, %.1f) -> 【已完全锁定】",
							name, addr, pos[0], pos[1], pos[2])
					}
				}
				if !verified && motion.check(cur) {
					verified = true
					setLock(lockedAddr, true, 1, p.Source())
					logOK("%s 走动确认成功！真身锁定 Addr: 0x%X -> 【已完全锁定】 / movement confirmed!", name, lockedAddr)
				}
			}

			publishState(true, cur[0], cur[1], cur[2], verified, 1, p.Source())
			prevPrev, hasPrev2 = prev, hasPrev
			prev, hasPrev = cur, true
		}
	}
}
