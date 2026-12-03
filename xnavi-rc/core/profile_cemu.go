// profile_cemu.go — Cemu 固定偏移配置单（L0 社区/本机配置单 + L1 扫描自学习落盘）。
//
// 职责：
//   - loadCemuProfileOffsets：读取 exe 同目录 profiles/*.json（含云端同步的 cloud-*.json
//     与本机 L1 扫描生成的 local-*.json），提取 platform=="cemu" 的相对 AllocationBase 偏移。
//   - saveLocalCemuProfile：Cemu L1 扫描并通过走动验证后，把 (addr - AllocationBase)
//     写入 profiles/local-cemu-<hex>.json，下次启动自动进入 L0 秒锁。

package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

// CemuProfile Cemu 固定偏移配置单（相对 4GB 预留基址 AllocationBase）。
type CemuProfile struct {
	ID       string   `json:"id"`
	Platform string   `json:"platform"`
	EmuVer   string   `json:"emuVer,omitempty"`
	Offsets  []string `json:"offsets"`
	Updated  string   `json:"updated"`
}

func cemuProfilesDir() string {
	exe, err := os.Executable()
	dir := "."
	if err == nil {
		dir = filepath.Dir(exe)
	}
	return filepath.Join(dir, "profiles")
}

// loadCemuProfileOffsets 从 profiles/*.json 读取所有 Cemu 偏移（0 < off < 4GB），去重返回。
// 本机 local-*.json 优先于云端 cloud-*.json，便于用户新扫出的偏移最先试读。
func loadCemuProfileOffsets() []uintptr {
	dir := cemuProfilesDir()
	matches, err := filepath.Glob(filepath.Join(dir, "*.json"))
	if err != nil || len(matches) == 0 {
		return nil
	}
	sort.Slice(matches, func(i, j int) bool {
		bi, bj := filepath.Base(matches[i]), filepath.Base(matches[j])
		li, lj := strings.HasPrefix(bi, "local-"), strings.HasPrefix(bj, "local-")
		if li != lj {
			return li
		}
		return bi < bj
	})

	var out []uintptr
	seen := map[uintptr]bool{}
	for _, p := range matches {
		b, err := os.ReadFile(p)
		if err != nil || len(b) == 0 {
			continue
		}
		var prof CemuProfile
		if json.Unmarshal(b, &prof) != nil {
			continue
		}
		if strings.ToLower(strings.TrimSpace(prof.Platform)) != "cemu" {
			continue
		}
		for _, s := range prof.Offsets {
			off := parseHex(s)
			if off > 0 && off < 0x100000000 && !seen[off] {
				seen[off] = true
				out = append(out, off)
			}
		}
	}
	return out
}

// saveLocalCemuProfile 将验证后的偏移写入 profiles/local-cemu-<hex>.json。
// 若已有任意 local-cemu-*.json 包含该偏移，则不重复写入。
func saveLocalCemuProfile(off uintptr, emuVer string) (string, error) {
	if off == 0 || off >= 0x100000000 {
		return "", fmt.Errorf("invalid cemu offset: 0x%X", off)
	}
	dir := cemuProfilesDir()
	if err := os.MkdirAll(dir, 0755); err != nil {
		return "", err
	}
	// 查重：已有本机配置单含该偏移则跳过
	existing, _ := filepath.Glob(filepath.Join(dir, "local-cemu-*.json"))
	for _, p := range existing {
		b, err := os.ReadFile(p)
		if err != nil {
			continue
		}
		var prof CemuProfile
		if json.Unmarshal(b, &prof) != nil {
			continue
		}
		for _, s := range prof.Offsets {
			if parseHex(s) == off {
				return p, nil
			}
		}
	}

	hexStr := fmt.Sprintf("0x%X", off)
	id := fmt.Sprintf("local-cemu-%x", off)
	prof := CemuProfile{
		ID:       id,
		Platform: "cemu",
		EmuVer:   strings.TrimSpace(emuVer),
		Offsets:  []string{hexStr},
		Updated:  time.Now().Format("2006-01-02 15:04:05"),
	}
	raw, err := json.MarshalIndent(prof, "", "  ")
	if err != nil {
		return "", err
	}
	dst := filepath.Join(dir, id+".json")
	if err := os.WriteFile(dst, append(raw, '\n'), 0644); err != nil {
		return "", err
	}
	return dst, nil
}
