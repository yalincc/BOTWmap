// keys_savagewind.go — 第四把钥匙：Savage Wind（BOTW PC 移植版）。
//
// 与模拟器三家的根本差别：它是**验身份**（结构自指 + 指针校验），不是猜身份。
// 所以这把钥匙的探测判据只有一条——能不能读到 guest 基址（0x7000000000）起的 16 字节。
// 读得到 = 游戏主体；读不到 = 空壳 / 正在启动或退出。
//
// 存档根：Savage Wind 的存档在游戏目录 save/ 下，也支持环境变量覆盖。

package main

import (
	"os"
	"path/filepath"
	"syscall"
)

type savageWindKey struct{}

func (k *savageWindKey) ID() string     { return "savagewind" }
func (k *savageWindKey) Family() string { return "pc" }

// Probe 同名进程可能有多个（SWMM+ 启动会自我重启一次，一空壳一真身），全部返回。
func (k *savageWindKey) Probe() []Candidate {
	// 宽松名字匹配（改名 / 版本号 / mod 启动），为空再用精确+tasklist 兜底（受限环境）。
	pids := findPidsLoose("savagewind")
	if len(pids) == 0 {
		pids = findProcessPIDs("savagewind.exe")
	}
	if len(pids) == 0 {
		return nil
	}
	out := make([]Candidate, 0, len(pids))
	for _, pid := range pids {
		h, openErr := openProcessROErr(pid)
		if h == 0 {
			out = append(out, Candidate{PID: pid, Exe: "savagewind.exe", ProbeStep: "open", ProbeErr: openErr})
			continue
		}
		_, loaded, readErr := readProcessErr(h, chainGuestBase, 16)
		syscall.CloseHandle(h)
		c := Candidate{PID: pid, Exe: "savagewind.exe", GameLoaded: loaded}
		if !loaded {
			c.ProbeStep = "read"
			c.ProbeErr = readErr
		}
		out = append(out, c)
	}
	return out
}

func (k *savageWindKey) NewTracker(c Candidate) Tracker {
	return newSavageWindTracker(c.PID)
}

// savageWindSaveDirOverride 由 GUI 存档页指定（等价 --savagewind-save-dir）。
var savageWindSaveDirOverride string

func setSavageWindSaveDirOverride(d string) { savageWindSaveDirOverride = d }

// SaveRoots 存档候选根（顺序即优先级）。
func (k *savageWindKey) SaveRoots() []string {
	var out []string
	if v := savageWindSaveDirOverride; v != "" {
		out = append(out, v)
	}
	if v := os.Getenv("SAVAGEWIND_SAVE_DIR"); v != "" {
		out = append(out, v)
	}
	if v := os.Getenv("SAVAGEWIND_DATA_ROOT"); v != "" {
		out = append(out, filepath.Join(v, "save"))
	}
	if exe := getGameExePath(); exe != "" {
		out = append(out, filepath.Join(filepath.Dir(exe), "save"))
	}
	return out
}
