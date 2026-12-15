// watch.go — xnavi 统一分发调度器（Dispatcher）。
//
// 架构遵循 PLAN-XNAVI-PIPELINE-REBUILD：
// - 识别运行中的模拟器 (Cemu / Ryujinx / Eden)；
// - 管理专属管道 (CemuTracker / RyujinxTracker / EdenTracker) 生命周期；
// - 统一分发 /rescan 请求与全局状态发布。

package main

import (
	"context"
	"fmt"
	"strings"
	"sync/atomic"
	"time"
)

var (
	procPID            uint32
	currentSessionBase uintptr
	knownBlocks        []uintptr

	// swShellPresent 当前有 savagewind.exe 进程但读不到 guest 内存（空壳/启动中）。
	// swAccessDenied 当前存在 savagewind.exe 进程但 OpenProcess 报 ERROR_ACCESS_DENIED (5)。
	// 只用于把"未检测到模拟器"那句提示改写成 PC 版口径。
	swShellPresent atomic.Bool
	swAccessDenied atomic.Bool
)

func guestRamBase() uintptr {
	if currentSessionBase != 0 {
		return currentSessionBase
	}
	if b := loadKnownBlock(); b != 0 {
		return b
	}
	p := currentPlatform()
	if p == nil || p.Handle() == 0 {
		return 0
	}
	base, _ := p.LargestBlock(1024.0)
	return base
}

func tryOffsets() (uintptr, [3]float32, bool) {
	if !ensureAttach() {
		return 0, [3]float32{}, false
	}
	p := currentPlatform()
	h := p.Handle()
	base := guestRamBase()
	if base == 0 {
		return 0, [3]float32{}, false
	}
	offs := loadOffsets()
	type val struct {
		addr uintptr
		pos  [3]float32
	}
	var vals []val
	for _, o := range offs {
		if d := currentGame.DecodeAt(h, base+o); d != nil {
			vals = append(vals, val{base + o, [3]float32{d[0], d[1], d[2]}})
		}
	}
	if len(vals) == 0 {
		return 0, [3]float32{}, false
	}
	best, bestN := val{}, -1
	for _, a := range vals {
		n := 0
		for _, b := range vals {
			if abs32(a.pos[0]-b.pos[0]) < 2 && abs32(a.pos[1]-b.pos[1]) < 2 && abs32(a.pos[2]-b.pos[2]) < 2 {
				n++
			}
		}
		if n > bestN {
			best, bestN = a, n
		}
	}
	if len(vals) >= 2 && bestN < 2 {
		return 0, [3]float32{}, false
	}
	return best.addr, best.pos, true
}

func verifyLock(a uintptr, why string) {
	lock.mu.Lock()
	changed := !lock.verified
	lock.verified = true
	lock.mu.Unlock()
	if changed {
		logInfo("lock 0x%X verified by %s", a, why)
	}
}

func mountSearchBlocks(p Platform, h uintptr) []MemBlock {
	if ep, ok := p.(*edenPlatform); ok && ep != nil {
		if blks := edenGuestBlocksWithOptions(h, 0.0625, true, ep.pid); len(blks) > 0 {
			return blks
		}
	}
	if p == nil {
		return nil
	}
	blks := p.Blocks(minBlockMB)
	if currentSessionBase == 0 {
		return blks
	}
	var out []MemBlock
	for _, b := range blks {
		if b.Base == currentSessionBase {
			out = append(out, b)
		}
	}
	if len(out) > 0 {
		return out
	}
	return blks
}

func mountFallbackPos(h uintptr, a uintptr, prev [3]float32, hasPrev bool, groups []ShortlistEntry) ([]float32, string) {
	for i := 0; i < 3; i++ {
		if i > 0 {
			time.Sleep(15 * time.Millisecond)
		}
		if d := currentGame.DecodeAt(h, a); d != nil {
			return d, "player slot"
		}
	}
	if !hasPrev {
		return nil, ""
	}
	var best []float32
	bestD := float32(50.0)
	for gi := range groups {
		g := &groups[gi]
		n := len(g.Addrs)
		if n > 8 {
			n = 8
		}
		for i := 0; i < n; i++ {
			d := currentGame.DecodeAt(h, g.Addrs[i])
			if d == nil {
				continue
			}
			if dd := dist3([3]float32{d[0], d[1], d[2]}, prev); dd < bestD {
				bestD, best = dd, d
			}
		}
	}
	if best != nil {
		return best, "mirror copy"
	}
	return nil, ""
}

// createTrackerForPlatform 为给定平台创建专属管道。
func createTrackerForPlatform(p Platform) Tracker {
	if p == nil {
		return nil
	}
	switch p.Name() {
	case "Cemu":
		if cp, ok := p.(*cemuPlatform); ok {
			noticeModInjectUnsupported("Cemu")
			return NewCemuTracker(cp)
		}
	case "Ryujinx":
		if rp, ok := p.(*ryujinxPlatform); ok {
			noticeModInjectUnsupported("Ryujinx")
			return NewRyujinxTracker(rp)
		}
	case "Eden":
		if ep, ok := p.(*edenPlatform); ok {
			return NewEdenTracker(ep)
		}
	}
	return nil
}

// noticeModInjectUnsupported 提示模组注入只支持 Eden，其他平台自动用内存探测。
var modInjectNoticeShown bool

func noticeModInjectUnsupported(platform string) {
	if locateMode != "mod-inject" || modInjectNoticeShown {
		return
	}
	modInjectNoticeShown = true
	logInfo("模组注入仅支持 Eden，当前平台 " + platform + " 使用内存探测")
}

// stateMachine 统一调度分发器。
func stateMachine() {
	logInfo("dispatcher started, keys: %s", keyIDsJoined())
	// 启动自检（一次）：把进程枚举的真实情况摊开，用于排查"看不到游戏"。
	// 可见进程数 ≈0 或远小于任务管理器 → 枚举被环境/权限挡住；
	// 命中名字里没有 savagewind.exe → 名字与预期不符。
	if n, hits := scanProcesses("savage"); true {
		logInfo("[probe] 自检：可见进程 %d 个 · 名字含 savage: %v · 精确匹配 %d 个",
			n, hits, len(findProcessPIDs("savagewind.exe")))
	}

	var activeTracker Tracker
	var activeCancel context.CancelFunc
	var currentPlatName string

	stopActive := func() {
		if activeCancel != nil {
			activeCancel()
			activeCancel = nil
		}
		if activeTracker != nil {
			activeTracker.Stop()
			activeTracker = nil
		}
	}

	// ★ S2b: Savage Wind 是独立的一把钥匙 —— 命中就用它建管道，模拟器那条路一行不碰。
	// 纪律来源：TOTK 并进来把 BOTW 定位搞坏过，多套策略必须按平台隔离。
	swKey := &savageWindKey{}
	lastSWProbeSummary := ""
	swActive := func(pid uint32) bool {
		cands := swKey.Probe()
		var pick *Candidate
		if pid != 0 {
			// 手动指定进程：只认这一个（SWMM+ 空壳/真身同名时排查用）
			for i := range cands {
				if cands[i].PID == pid && cands[i].GameLoaded {
					pick = &cands[i]
					break
				}
			}
		}
		for i := range cands {
			if pick != nil {
				break
			}
			if cands[i].GameLoaded {
				pick = &cands[i]
				break
			}
		}
		if pick == nil {
			// 有同名进程但读不到 guest 内存 = 权限不足 / SWMM+ 空壳 / 正在启动，
			// 记下来供"未检测到模拟器"那句话改写，并把各 PID 失败码落一行日志便于排障。
			swShellPresent.Store(len(cands) > 0)
			denied := false
			if len(cands) > 0 {
				parts := make([]string, 0, len(cands))
				for _, c := range cands {
					if c.ProbeStep == "open" && c.ProbeErr == 5 {
						denied = true
					}
					parts = append(parts, fmt.Sprintf("pid=%d(%s err=%d)", c.PID, c.ProbeStep, c.ProbeErr))
				}
				summary := strings.Join(parts, ", ")
				if summary != lastSWProbeSummary {
					lastSWProbeSummary = summary
					logInfo("[probe] savagewind 候选未就绪: %s", summary)
				}
			} else {
				lastSWProbeSummary = ""
			}
			swAccessDenied.Store(denied)
			if activeTracker != nil && currentPlatName == swKey.ID() {
				stopActive()
				currentPlatName = ""
				setKey(nil)
				procPID = 0
				goUnlocked("savage wind lost")
			}
			return false
		}
		swShellPresent.Store(false)
		swAccessDenied.Store(false)
		lastSWProbeSummary = ""
		if activeTracker == nil || currentPlatName != swKey.ID() {
			stopActive()
			currentPlatName = swKey.ID()
			setKey(swKey)
			procPID = pick.PID
			tr := swKey.NewTracker(*pick)
			activeTracker = tr
			var ctx context.Context
			ctx, activeCancel = context.WithCancel(context.Background())
			logInfo("launching tracker pipeline: %s (pid %d)", tr.Name(), pick.PID)
			go tr.Start(ctx)
		}
		return true
	}

	tick := time.NewTicker(300 * time.Millisecond)
	defer tick.Stop()

	tickN := 0
	zeroBlockN := 0
	lastZeroProbe := time.Now()
	lastWaitLog := time.Time{}

	for {
		select {
		case req := <-rescanReqCh:
			if activeTracker != nil {
				activeTracker.Rescan(req)
			}
		case <-tick.C:
			tickN++

			// 0. 定位模块未开启（Q3：core 默认不定位）：停管道、保持待命。
			//    HTTP 服务与存档照跑，所以"只看进度不定位"成立。
			if !locateEnabled.Load() {
				if activeTracker != nil {
					stopActive()
					currentPlatName = ""
					procPID = 0
					goUnlocked("locate stopped")
				}
				continue
			}

			// 0.5 手动指定（重新定位页）：把范围收窄到用户选的那把钥匙。
			//     判据仍是"真的在跑游戏"——指定的没在跑就什么都不锁，不猜。
			fid, fpid := forcedKeySel()

			// 1. Savage Wind 优先探测：命中则整轮只跑它，下面模拟器逻辑完全不执行
			if (fid == "" || fid == swKey.ID()) && swActive(fpid) {
				continue
			}

			// 1.5 手动指定了模拟器：只认它。
			//     它没在跑就保持待命，绝不顺手改用别的平台（否则存档也会跟着串到别的模拟器）。
			if fid != "" && fid != swKey.ID() {
				if k := keyByID(fid); k != nil {
					if ep := platformOfKey(k); ep != nil && currentPlatform() != ep {
						if ep.Attach() {
							setPlatform(ep)
							currentSessionBase = 0
							knownBlocks = nil
							EdenClearRefCenter()
							goUnlocked("manual platform switch")
						} else {
							if activeTracker != nil {
								stopActive()
								currentPlatName = ""
							}
							setKey(nil)
							procPID = 0
							state.mu.Lock()
							state.ok = false
							state.source = "waiting for emulator"
							state.mu.Unlock()
							if time.Since(lastWaitLog) >= 10*time.Second {
								lastWaitLog = time.Now()
								if name, denied := emuAccessDenied(fid); denied {
									logWarn("检测到 %s 进程，但无权读取内存（权限不足，错误 5）—— 请右键以管理员身份运行 xnavi，或以普通权限启动模拟器", name)
								} else {
									logWarn("已指定 %s，但没有检测到它 —— 请启动 %s 并进入游戏（10 秒后重试）", keyDisplayName(fid), keyDisplayName(fid))
								}
							}
							continue
						}
					}
				}
			}

			// 2. 检查当前平台附加
			if !ensureAttach() {
				if activeTracker != nil {
					stopActive()
					currentPlatName = ""
					goUnlocked("emulator lost")
				}
				setKey(nil) // 没连上就不该继续报"上一条管道"的平台与进程
				procPID = 0
				state.mu.Lock()
				state.ok = false
				state.source = "waiting for emulator"
				state.mu.Unlock()
				// v3.2.2 诊断：模拟器未启动时用户在日志里看不到任何提示 → 10s 一次指路
				if time.Since(lastWaitLog) >= 10*time.Second {
					lastWaitLog = time.Now()
					if name, denied := emuAccessDenied(fid); denied {
						logWarn("检测到 %s 进程，但无权读取内存（权限不足，错误 5）—— 请右键以管理员身份运行 xnavi，或以普通权限启动模拟器", name)
					} else if fid != "" && fid != swKey.ID() {
						logWarn("已指定 %s，但没检测到它的进程 —— 请启动 %s 并进入游戏（10 秒后重试）", keyDisplayName(fid), keyDisplayName(fid))
					} else if swAccessDenied.Load() {
						logWarn("检测到 Savage Wind 进程，但无权读取内存（权限不足，错误 5）—— 请右键以管理员身份运行 xnavi，或以普通权限启动游戏")
					} else if swShellPresent.Load() {
						logWarn("检测到 Savage Wind 进程，尚未就绪（启动中或已退出）—— 等它加载完游戏即可")
					} else {
						logWarn("未检测到模拟器 —— 请先启动 Cemu/Ryujinx/Eden 并进入游戏（10 秒后重试）/ No emulator detected — start Cemu/Ryujinx/Eden and enter the game")
					}
				}
				continue
			}

			p := currentPlatform()
			setKey(keyForPlatform(p)) // 钥匙跟随当前平台（S2a：只同步，不改原有分支行为）
			procPID = p.PID()

			// 2. 自动平台切换逻辑（--emu=auto）
			if autoPlatformOn() && tickN%5 == 0 {
				if len(p.Blocks(256.0)) == 0 {
					if zeroBlockN < 5 {
						zeroBlockN++
					}
					if zeroBlockN >= 5 && time.Since(lastZeroProbe) >= 15*time.Second {
						lastZeroProbe = time.Now()
						if alt := platformWithGame(p); alt != nil {
							logInfo("%s 0 blocks for ~%ds, auto-switching to %s",
								p.Name(), zeroBlockN, alt.Name())
							setPlatform(alt)
							p = alt
							currentSessionBase = 0
							knownBlocks = nil
							zeroBlockN = 0
							EdenClearRefCenter()
							stopActive()
							currentPlatName = ""
							goUnlocked("platform auto-switched")
						}
					}
				} else {
					zeroBlockN = 0
				}
			}

			// 3. 管道实例化与生命周期管理
			platName := p.Name()
			if platName != currentPlatName || activeTracker == nil {
				stopActive()
				currentPlatName = platName
				tracker := createTrackerForPlatform(p)
				if tracker != nil {
					activeTracker = tracker
					var ctx context.Context
					ctx, activeCancel = context.WithCancel(context.Background())
					logInfo("launching tracker pipeline: %s", tracker.Name())
					go tracker.Start(ctx)
				} else {
					logInfo("no tracker found for platform: %s", platName)
				}
			}
		}
	}
}

// emuAccessDenied 检查指定（或任意）模拟器是否存在进程但全部因权限不足（错误 5）无法打开。
func emuAccessDenied(fid string) (string, bool) {
	ids := []string{"cemu", "ryujinx", "eden"}
	if fid != "" && fid != "savagewind" {
		ids = []string{fid}
	}
	for _, id := range ids {
		pids := findPidsLoose(id)
		if len(pids) == 0 {
			continue
		}
		anyOK, anyDenied := false, false
		for _, pid := range pids {
			h, openErr := openProcessROErr(pid)
			if h != 0 {
				closeHandle(uintptr(h))
				anyOK = true
				break
			}
			if openErr == 5 {
				anyDenied = true
			}
		}
		if !anyOK && anyDenied {
			return keyDisplayName(id), true
		}
	}
	return "", false
}
