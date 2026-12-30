// 运行监督：事件日志（run-events.log）+ 计数器 + 状态文件（status.json）。
// 目的：BotwNavi 偶发定位卡顿/漂移时，不用复制 cmd 窗口日志，
// 直接看 run-events.log（带时间戳的事件流）和 status.json（会话健康快照）。
//
// 用法：
//   eLog("...")            —— 事件行：原样打印到控制台（保持 cmd 外观），
//                             同时带时间戳 append 到 run-events.log（>2MB 自动轮转 .1）
//   incCounter("locks")    —— 会话计数器（locks/relocates/jumps/scans）
//   statusLoop()           —— 每 2s 写一次 status.json（exe 同目录，原子替换）

package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"time"
)

var (
	cntLocks     atomic.Int64 // watch 锁定/换锁次数
	cntRelocates atomic.Int64 // relocalize 触发次数
	cntJumps     atomic.Int64 // poll 接受大跳变次数
	cntScans     atomic.Int64 // locate 全量扫描次数
)

// ---- 事件日志 ----

var (
	evMu   sync.Mutex
	evFile *os.File
)

const evLogMax = 5 << 20 // 5MB 轮转 ×3 份（.1/.2/.3，最旧丢弃）

func evLogPath() string {
	exe, _ := os.Executable()
	return filepath.Join(filepath.Dir(exe), "run-events.log")
}

// rotateEvLog 滚动轮转：run-events.log → .1 → .2 → .3（丢弃最旧）。
func rotateEvLog() {
	os.Rename(evLogPath()+".2", evLogPath()+".3")
	os.Rename(evLogPath()+".1", evLogPath()+".2")
	os.Rename(evLogPath(), evLogPath()+".1")
}

func openEvLog() {
	if evFile != nil {
		return
	}
	if fi, err := os.Stat(evLogPath()); err == nil && fi.Size() > evLogMax {
		rotateEvLog()
	}
	f, err := os.OpenFile(evLogPath(), os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0644)
	if err != nil {
		return
	}
	evFile = f
}

// eLog 事件行：控制台原样输出（不带时间戳，保持现有外观），文件带时间戳。
func eLog(format string, args ...any) {
	msg := fmt.Sprintf(format, args...)
	fmt.Print(msg)
	evMu.Lock()
	defer evMu.Unlock()
	openEvLog()
	if evFile != nil {
		evFile.WriteString(time.Now().Format("2006-01-02 15:04:05.000") + " " + msg)
	}
}

// ---- 计数器 ----

func incCounter(name string) {
	switch name {
	case "locks":
		cntLocks.Add(1)
	case "relocates":
		cntRelocates.Add(1)
	case "jumps":
		cntJumps.Add(1)
	case "scans":
		cntScans.Add(1)
	}
}

// ---- status.json ----

func statusPath() string {
	exe, _ := os.Executable()
	return filepath.Join(filepath.Dir(exe), "status.json")
}

// statusLoop 每 2s 检查一次会话健康快照，仅在业务字段变化时原子写盘（空闲 0 写盘）。
func statusLoop() {
	var lastSig string
	for {
		time.Sleep(2 * time.Second)
		lock.mu.RLock()
		addr := lock.addr
		src := lock.source
		verified := lock.verified
		copies := lock.copies
		lock.mu.RUnlock()

		state.mu.RLock()
		ok := state.ok
		gx, gy, gz := state.gx, state.gy, state.gz
		mx, my := state.mx, state.my
		age := state.age
		state.mu.RUnlock()

		// 真实连接断流检测：仅在游戏运行时监测 15s 心跳；游戏关闭后静默复位，不刷屏断开提示
		if !ok {
			webConnState.Store(0)
		} else if ts := lastWebHitUnix.Load(); ts > 0 && time.Now().Unix()-ts > 15 {
			if webConnState.CompareAndSwap(2, 0) {
				logInfo("disconnected (timeout 15s)")
			}
		}
		webConnected, webOrigin := webConnectionInfo()

		ageSec := 0.0
		if age > 0 {
			ageSec = float64(time.Now().UnixNano())/1e9 - age
		}
		platName := selectedKeyName() // 当前真正在用的钥匙（SW 运行时不再误报成上一个模拟器）
		obj := map[string]any{
			"pid":          procPID,
			"corePid":      os.Getpid(), // v3.2.1 会话签名：GUI 只认自己拉起的这个进程写的快照
			"port":         primaryPort, // v3.2.2 端口自愈：GUI 按此端口调核心 HTTP（save-override/rescan）
			"game":         currentGame.Name(),
			"map_url":      currentGame.MapURL(), // V2.2.0 Q1：GUI 按识别游戏打开对应地图
			"emulator":     platName,
			"key":          selectedKeyID(), // S2a：当前钥匙 ID（savagewind/cemu/eden/ryujinx）
			"family":       selectedFamily(), // emu | pc —— 界面圆环 3/4 段与文案切换依据
			"emuVer":       emulatorExeVersion(),
			"ok":           ok,
			"pos":          map[string]any{"gx": gx, "gy": gy, "gz": gz, "mx": mx, "my": my},
			"source":       src,
			"verified":     verified,
			"copies":       copies,
			"lockAddr":     fmt.Sprintf("0x%X", addr),
			"webConnected": webConnected,
			"webOrigin":    webOrigin,
			"mode":         src, // 原为 locModeString()（随 calibrate/chain 一并移除）；
			//           source 已含 fixed-offset / probe / scan 等定位模式信息
			"counters": map[string]any{
				"locks":     cntLocks.Load(),
				"relocates": cntRelocates.Load(),
				"jumps":     cntJumps.Load(),
				"scans":     cntScans.Load(),
			},
		}
		if progress != nil {
			if pok, psum := progressSummarize(); pok {
				obj["progress"] = psum
				if s, ok := psum["save"]; ok {
					obj["save"] = s
				}
				if src, ok := psum["saveSource"]; ok {
					obj["saveSource"] = src
				}
				if mt, ok := psum["saveMtime"]; ok {
					obj["saveMtime"] = mt
				}
			}
		}
		sigBuf, err := json.Marshal(obj)
		if err != nil {
			continue
		}
		sig := string(sigBuf)
		if sig == lastSig {
			continue
		}
		obj["time"] = time.Now().Format(time.RFC3339)
		obj["ageSec"] = ageSec
		buf, err := json.MarshalIndent(obj, "", " ")
		if err != nil {
			continue
		}
		tmp := statusPath() + ".tmp"
		if os.WriteFile(tmp, buf, 0644) == nil {
			if os.Rename(tmp, statusPath()) == nil {
				lastSig = sig
			}
		}
	}
}
