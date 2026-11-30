// control.go — 定位 / 存档两个模块的启停契约（定稿 D1-Q3）。
//
// 背景：老 GUI 的"停止"是杀 core 进程，一停地图离线、存档也不刷新。
// 新契约把"进程"和"模块"分开：进程常驻（HTTP + 存档照跑），只有定位模块可单独开关。
//
//	GET  /control                        → 三层状态
//	POST /control {"target":"locate","action":"start"[,"pid":N]}
//	POST /control {"target":"locate","action":"stop"}
//	POST /control {"target":"save","action":"start|stop"}   （S3 后续接通，当前恒为运行）
//
// 幂等：重复 start / stop 不报错，只回当前状态。

package main

import (
	"encoding/json"
	"net/http"
	"sync/atomic"
	"time"
)

// locateEnabled 定位模块是否开启。默认关闭（Q3）：GUI 点"开始导航"才置 true；
// 命令行调试用 --autostart。
var locateEnabled atomic.Bool

// 状态窗口：用于把"刚丢锁"映射成 relock / lost 两个界面状态。
var (
	lastLockAt time.Time // 最近一次 verified 锁定
	lostUntil  time.Time // 在此之前视为 lost
	relockUntil time.Time // 在此之前视为 relock
)

// noteLocked 由管道在 verified 锁定时调用。
func noteLocked() {
	lastLockAt = time.Now()
}

// noteLost 管道丢失目标：dur 内界面显示 lost。
func noteLost(dur time.Duration) {
	lostUntil = time.Now().Add(dur)
}

// noteRelock 锁定后重新找（传送/重扫）：dur 内界面显示 relock。
func noteRelock(dur time.Duration) {
	if !lastLockAt.IsZero() && time.Since(lastLockAt) < 5*time.Minute {
		relockUntil = time.Now().Add(dur)
	}
}

// currentPhase 给界面用的 8 态（定稿 D5）。缺字段时按最保守的那态给。
func currentPhase() string {
	if !locateEnabled.Load() {
		return "idle"
	}
	state.mu.RLock()
	ok, verified, source := state.ok, state.verified, state.source
	state.mu.RUnlock()

	if ok {
		if source == "shrine" {
			return "shrine"
		}
		if verified {
			noteLocked()
			return "follow"
		}
		return "confirm"
	}
	now := time.Now()
	if now.Before(lostUntil) {
		return "lost"
	}
	if now.Before(relockUntil) {
		return "relock"
	}
	if currentKey() == nil {
		return "hunt"
	}
	if lock.addr != 0 {
		return "confirm"
	}
	return "scan"
}

// controlState 三层状态快照。
func controlState() map[string]any {
	phase := currentPhase()
	return map[string]any{
		"locate": map[string]any{
			"running": locateEnabled.Load(),
			"phase":   phase,
			"key":     selectedKeyID(),
			"family":  selectedFamily(),
			"name":    selectedKeyName(), // 给人看的平台名（Cemu / Ryujinx / Eden / Savage Wind）
			"pid":     procPID,
			"forced":  forcedKeyOrAuto(), // 手动指定（auto = 自动选择）
		},
		"save": map[string]any{
			"running": true, // 存档模块随进程常驻（Q2）；单独开关留到 S3
			"path":    currentSavePath(),
		},
	}
}

func (s *server) handleControl(w http.ResponseWriter, r *http.Request) {
	corsHeaders(w)
	if r.Method == http.MethodGet {
		writeJSON(w, controlState())
		return
	}
	if r.Method != http.MethodPost {
		writeJSON(w, map[string]any{"ok": false, "error": "method not allowed"})
		return
	}
	var req struct {
		Target string `json:"target"`
		Action string `json:"action"`
		PID    uint32 `json:"pid"`
		Key    string `json:"key"` // 手动指定平台：savagewind|cemu|ryujinx|eden|auto
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, map[string]any{"ok": false, "error": "bad json"})
		return
	}
	switch req.Target {
	case "locate":
		switch req.Action {
		case "start":
			if req.PID != 0 {
				swManualPID = req.PID // 手动选进程（Q5）
			}
			if req.Key != "" || req.PID != 0 {
				setForcedKey(req.Key, req.PID) // 手动指定平台（不带 key 时保持上次选择）
			}
			locateEnabled.Store(true)
			logInfo("/control: locate start (pid=%d key=%q)", req.PID, req.Key)
		case "stop":
			locateEnabled.Store(false)
			swManualPID = 0
			lostUntil = time.Time{}
			relockUntil = time.Time{}
			logInfo("/control: locate stop")
		default:
			writeJSON(w, map[string]any{"ok": false, "error": "unknown action"})
			return
		}
	case "save":
		// S3 接通独立开关；当前存档随进程常驻，start/stop 只回报状态，不改变行为。
		logInfo("/control: save %s (常驻，忽略)", req.Action)
	default:
		writeJSON(w, map[string]any{"ok": false, "error": "unknown target"})
		return
	}
	writeJSON(w, controlState())
}

// handleProcesses 列出可定位的游戏进程（Q5 手动选进程）。
// 目前只列 Savage Wind；模拟器三家的候选留给后续"手动指定模拟器实例"。
func (s *server) handleProcesses(w http.ResponseWriter, r *http.Request) {
	corsHeaders(w)
	type item struct {
		PID    uint32 `json:"pid"`
		Exe    string `json:"exe"`
		Loaded bool   `json:"loaded"`
		Key    string `json:"key"`
	}
	items := []item{}
	for _, c := range (&savageWindKey{}).Probe() {
		items = append(items, item{PID: c.PID, Exe: c.Exe, Loaded: c.GameLoaded, Key: "savagewind"})
	}
	writeJSON(w, map[string]any{"ok": true, "items": items})
}

// handleSaveDirs 让界面读/改三个模拟器的存档目录（等价于启动参数 --*-save-dir，
// 但可在运行中生效，改完立刻重读存档）。
func (s *server) handleSaveDirs(w http.ResponseWriter, r *http.Request) {
	corsHeaders(w)
	if r.Method == http.MethodGet {
		writeJSON(w, map[string]any{
			"ok":      true,
			"cemu":    cemuSaveDirOverride,
			"ryujinx": ryujinxSaveDirOverride,
			"eden":    edenSaveDirOverride,
		})
		return
	}
	if r.Method != http.MethodPost {
		writeJSON(w, map[string]any{"ok": false, "error": "method not allowed"})
		return
	}
	var req struct {
		Cemu    string `json:"cemu"`
		Ryujinx string `json:"ryujinx"`
		Eden    string `json:"eden"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, map[string]any{"ok": false, "error": "bad json"})
		return
	}
	setCemuSaveDirOverride(req.Cemu)
	setRyujinxSaveDirOverride(req.Ryujinx)
	setEdenSaveDirOverride(req.Eden)
	if progress != nil {
		progress.refresh()
	}
	logInfo("/save-dirs: cemu=%q ryujinx=%q eden=%q", req.Cemu, req.Ryujinx, req.Eden)
	writeJSON(w, map[string]any{"ok": true})
}
