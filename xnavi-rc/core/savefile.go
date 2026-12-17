// savefile.go — 存档发现与解析（双平台统一）。
//
// 合并自 live-go/savefile.go（Switch 小端）与 live-cemu/savefile_cemu.go（Wii U 大端）：
//   - 格式：game_data.sav，12 字节头 + 0x0C 起 [hash u32][value u32] 扁平表；
//     玩家坐标 = PLAYER_POSITION hash 连续三个 8 字节块（同 hash 重复三次）
//   - 字节序：Switch=小端，Wii U=大端，按头部版本字段自动识别（版本表两平台共用）
//   - 主档策略：Ryujinx=最高 playtime 槽（同位置去重）；Cemu=最新 mtime 槽
//     （BotW 轮转写入 6 个槽位，槽号固定不可靠，Cemu 实测按 mtime 取最新）

package main

import (
	"encoding/binary"
	"fmt"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

const (
	playerPositionHash   = 0xA40BA103         // PLAYER_POSITION
	playtimeHash         = 0x73C29681         // PlayTime
	korokCounterHash     = 0x8A94E07A         // HiddenKorok_Number
	hardModeEnabledHash  = 0xE51256E2         // AoC_HardMode_Enabled (caption.sav)
	lastPlayHardModeHash = 0x63AC9976         // IsLastPlayHardMode (option.sav)
	captionSaveTimeHash  = 0x0BA7CF40         // SaveTime (caption.sav, 本地墙钟秒级时间戳)
	botwTitleID          = "01007EF00011E000" // BOTW Switch 标题 ID（Eden 存档根过滤用）
)

// saveModeOverride 存档模式选择："auto"（自动识别）| "normal"（仅普通模式）| "master"（仅大师模式）。
var (
	saveModeMu       sync.RWMutex
	saveModeOverride = "auto"
)

func getSaveMode() string {
	saveModeMu.RLock()
	defer saveModeMu.RUnlock()
	if saveModeOverride == "" {
		return "auto"
	}
	return saveModeOverride
}

func setSaveMode(m string) {
	switch strings.ToLower(strings.TrimSpace(m)) {
	case "normal":
		m = "normal"
	case "master", "hard":
		m = "master"
	default:
		m = "auto"
	}
	saveModeMu.Lock()
	saveModeOverride = m
	saveModeMu.Unlock()
}

// validSaveVersions 存档格式版本号（Switch/Wii U/Savage Wind 共用，仅字节序相反）。
var validSaveVersions = []uint32{0x24E2, 0x24EE, 0x2588, 0x29C0, 0x2A46, 0x3EF8, 0x3EF9, 0x471A, 0x471B, 0x471E, 0x4730}

// SaveAnchor 一条存档的解析结果：内存三元组 = (X east, Y altitude, Z south+)。
type SaveAnchor struct {
	WarpMarker [3]float32
	Path       string
	Playtime   uint32
	Koroks     uint32
	HardMode   bool
	Pos        [3]float32 // (X, alt, Z) 内存序
}

// captionMeta 同目录 caption.sav 中 BOTW 官方写入的元数据。
// 实机字节验证（2026-12-17 Savage Wind）：
//   - SaveTime（0x0BA7CF40）存的是本地墙钟秒（如 UTC+8 比文件 mtime 快 +28800s），
//     仅可与另一份 caption.sav 的 SaveTime 同口径比较，严禁与文件 mtime 跨口径混排；
//   - AoC_HardMode_Enabled（0xE51256E2）仅存在于 caption.sav（普通=0 / 大师=1），不在 game_data.sav 中。
type captionMeta struct {
	saveTime time.Time
	hasTime  bool
	hardMode bool
	hasHard  bool
}

// readCaptionMeta 一次读取同目录 caption.sav 的 SaveTime 与 AoC_HardMode_Enabled。
func readCaptionMeta(gameDataPath string) captionMeta {
	var m captionMeta
	capPath := filepath.Join(filepath.Dir(gameDataPath), "caption.sav")
	data, err := readFileShared(capPath)
	if err != nil || len(data) < 0x14 {
		return m
	}
	little := detectEndian(data)
	u32 := binary.BigEndian.Uint32
	if little {
		u32 = binary.LittleEndian.Uint32
	}
	for o := 0x0C; o+8 <= len(data); o += 8 {
		switch u32(data[o:]) {
		case captionSaveTimeHash:
			if ts := u32(data[o+4:]); ts != 0 {
				m.saveTime = time.Unix(int64(ts), 0)
				m.hasTime = true
			}
		case hardModeEnabledHash:
			m.hardMode = u32(data[o+4:]) != 0
			m.hasHard = true
		}
		if m.hasTime && m.hasHard {
			break
		}
	}
	return m
}

// readCaptionSaveTime 读取同目录 caption.sav 中 BOTW 官方写入的 SaveTime（0x0BA7CF40）。
// 这是游戏读档界面排序的唯一真源，可彻底免疫 Ryujinx 事务提交把 0~5 槽 mtime 全部刷成同一秒的问题。
func readCaptionSaveTime(gameDataPath string) (time.Time, bool) {
	m := readCaptionMeta(gameDataPath)
	return m.saveTime, m.hasTime
}

// isHardModeSave 判断单个存档槽位是否为大师模式：
//  1. 优先读同目录 caption.sav 中的 AoC_HardMode_Enabled（0xE51256E2，实机真源，不依赖目录名）；
//  2. 其次兼容 entries 中可能出现的同 hash（老单测/特殊导出）；
//  3. 缺失时兜底看父槽位目录名（BOTW 固定 0~5 为普通模式，6~7 为大师模式）。
func isHardModeSave(path string, entries map[uint32]uint32) bool {
	if m := readCaptionMeta(path); m.hasHard {
		return m.hardMode
	}
	if v, ok := entries[hardModeEnabledHash]; ok {
		return v != 0
	}
	slot := filepath.Base(filepath.Dir(path))
	return slot == "6" || slot == "7"
}

// detectOptionHardMode 读取存档根目录的 option.sav 中 IsLastPlayHardMode 标志。
// BOTW 在标题界面切换大师/普通模式时会立即写入 option.sav，早于玩家在游戏内手动存档。
func detectOptionHardMode(savePaths []string) (hard bool, mod time.Time, ok bool) {
	seen := map[string]bool{}
	var candidates []string
	for _, p := range savePaths {
		dir1 := filepath.Dir(p)
		dir2 := filepath.Dir(dir1)
		for _, d := range []string{dir2, dir1} {
			opt := filepath.Join(d, "option.sav")
			low := strings.ToLower(filepath.Clean(opt))
			if seen[low] {
				continue
			}
			seen[low] = true
			candidates = append(candidates, opt)
		}
	}
	for _, opt := range candidates {
		fi, err := os.Stat(opt)
		if err != nil || fi.IsDir() {
			continue
		}
		if ok && !fi.ModTime().After(mod) {
			continue
		}
		data, err := readFileShared(opt)
		if err != nil || len(data) < 0x14 {
			continue
		}
		little := detectEndian(data)
		u32 := binary.BigEndian.Uint32
		if little {
			u32 = binary.LittleEndian.Uint32
		}
		for o := 0x0C; o+8 <= len(data); o += 8 {
			if u32(data[o:]) == lastPlayHardModeHash {
				hard = u32(data[o+4:]) != 0
				mod = fi.ModTime()
				ok = true
				break
			}
		}
	}
	return hard, mod, ok
}

// detectEndian 按头部版本字段判定：返回 true=小端（Switch），false=大端（Wii U/Cemu）。
// 兜底默认小端。
func detectEndian(data []byte) bool {
	if len(data) >= 4 {
		vLE := binary.LittleEndian.Uint32(data[0:4])
		vBE := binary.BigEndian.Uint32(data[0:4])
		for _, v := range validSaveVersions {
			if v == vLE {
				return true
			}
			if v == vBE {
				return false
			}
		}
	}
	return true
}

// parseGameData 解析单个存档 → hash 表 + 玩家坐标 + 元信息（字节序自适应）。
func parseGameData(path string) (map[uint32]uint32, *SaveAnchor) {
	data, err := readFileShared(path)
	if err != nil {
		return nil, nil
	}
	little := detectEndian(data)
	u32 := binary.BigEndian.Uint32
	if little {
		u32 = binary.LittleEndian.Uint32
	}
	entries := map[uint32]uint32{}
	o := 0x0C
	for o+8 <= len(data) {
		h := u32(data[o:])
		entries[h] = u32(data[o+4:])
		o += 8
	}

	var marker [3]float32
	const warpPosHash = 0x51f28649 // WarpDLC_DestPos, vector3f, default (0,0,0)
	for i := 0x0C; i+24 <= len(data); i += 8 {
		if u32(data[i:]) == warpPosHash && u32(data[i+8:]) == warpPosHash && u32(data[i+16:]) == warpPosHash {
			for j := range marker {
				marker[j] = math.Float32frombits(u32(data[i+4+j*8:]))
			}
			break
		}
	}
	var pos [3]float32
	hasPos := false
	for i := 0x0C; i+24 <= len(data); i += 8 {
		if u32(data[i:]) == playerPositionHash {
			pos = [3]float32{
				math.Float32frombits(u32(data[i+4:])),
				math.Float32frombits(u32(data[i+12:])),
				math.Float32frombits(u32(data[i+20:])),
			}
			hasPos = true
			break
		}
	}
	if !hasPos || !gameValidTriple(pos[0], pos[1], pos[2]) {
		return entries, nil
	}
	return entries, &SaveAnchor{
		WarpMarker: marker,
		Path:       path,
		Playtime:   entries[playtimeHash],
		Koroks:     entries[korokCounterHash],
		HardMode:   isHardModeSave(path, entries),
		Pos:        pos,
	}
}

// foundSave 记录一个命中的存档文件。
// realPath 用于打开/统计文件；logicalPath 保留链接目录名——Eden「同步存档到
// Ryujinx」会把标题存档目录替换成指向 Ryujinx 便携存储的符号链接，此时真实
// 路径不含标题 ID，只有逻辑路径（链接名）才带 01007EF00011E000，供过滤用。
type foundSave struct {
	realPath    string
	logicalPath string
}

// findSaveFilesMaxDepth 递归深度上限：防符号链接成环（链接指向祖先目录等）。
const findSaveFilesMaxDepth = 12

// findSaveFiles 在根目录下递归找当前游戏存档文件（不区分大小写）。
// 支持 root 直接指向单个 .sav 文件。
// 文件名清单来自游戏适配层（game.SaveFileNames），BOTW 为 game_data.sav。
// 目录符号链接会被解析后跟随（Eden「同步存档到 Ryujinx」功能即以链接实现）。
func findSaveFiles(root string, names []string) []foundSave {
	if root == "" {
		return nil
	}
	fi, err := os.Stat(root)
	if err != nil {
		return nil
	}
	if !fi.IsDir() {
		for _, n := range names {
			if strings.EqualFold(fi.Name(), n) {
				return []foundSave{{root, root}}
			}
		}
		return nil
	}
	var out []foundSave
	var walk func(realDir, logicalDir string, depth int)
	walk = func(realDir, logicalDir string, depth int) {
		if depth > findSaveFilesMaxDepth {
			return
		}
		entries, err := os.ReadDir(realDir)
		if err != nil {
			return
		}
		for _, e := range entries {
			real := filepath.Join(realDir, e.Name())
			logical := filepath.Join(logicalDir, e.Name())
			isDir := e.IsDir()
			if !isDir && e.Type()&os.ModeSymlink != 0 {
				// 符号链接：Stat 解析目标，指向目录则跟随（深度+2 计入防环预算）。
				if fi, err := os.Stat(real); err == nil && fi.IsDir() {
					walk(real, logical, depth+2)
				}
				continue
			}
			if isDir {
				walk(real, logical, depth+1)
				continue
			}
			for _, n := range names {
				if strings.EqualFold(e.Name(), n) {
					out = append(out, foundSave{real, logical})
					break
				}
			}
		}
	}
	walk(root, root, 0)
	return out
}

// allSaveFiles 按优先级探测当前平台的存档候选根目录（首个命中优先）。
// 平台手动路径（--<平台>-save-dir，GUI 设置）由各平台 SaveRoots 最优先返回；
// Eden 存档根可能混入其他 Switch 游戏存档（同目录多个 title），按 BOTW 标题 ID 过滤。
// 过滤针对逻辑路径：跟随「同步存档到 Ryujinx」链接后，真实路径不含标题 ID，
// 标题 ID 只在链接名（逻辑路径）上。返回真实路径供打开/统计。
func allSaveFiles(p Platform) []string {
	names := currentGame.SaveFileNames()
	for _, root := range p.SaveRoots() {
		if root == "" {
			continue
		}
		files := findSaveFiles(root, names)
		if p.Name() == "Eden" && edenSaveDirOverride == "" {
			var ef []foundSave
			for _, f := range files {
				if strings.Contains(strings.ToUpper(f.logicalPath), botwTitleID) {
					ef = append(ef, f)
				}
			}
			files = ef
		}
		if len(files) > 0 {
			seen := map[string]bool{}
			var uniq []string
			for _, f := range files {
				if !seen[f.realPath] {
					seen[f.realPath] = true
					uniq = append(uniq, f.realPath)
				}
			}
			sort.Strings(uniq)
			return uniq
		}
	}
	return nil
}

// saveSourceTag 根据当前平台与存档路径，识别并返回来源标签。
func saveSourceTag(p Platform, savePath string) string {
	if savePath == "" {
		return ""
	}
	saveClean := strings.ToLower(filepath.Clean(savePath))

	checkMatch := func(ov string) bool {
		if ov == "" {
			return false
		}
		ovClean := strings.ToLower(filepath.Clean(ov))
		return strings.HasPrefix(saveClean, ovClean) || saveClean == ovClean
	}

	if checkMatch(savageWindSaveDirOverride) || checkMatch(cemuSaveDirOverride) || checkMatch(edenSaveDirOverride) || checkMatch(ryujinxSaveDirOverride) {
		return "手动指定"
	}

	platName := ""
	if p != nil {
		platName = p.Name()
	}

	var procExe string
	if p != nil {
		if p.Handle() != 0 {
			procExe = processExePath(p.Handle())
		} else if p.PID() != 0 {
			procExe = processExePathByPID(p.PID())
		}
	}
	if procExe != "" {
		exeDir := strings.ToLower(filepath.Dir(procExe))
		switch platName {
		case "Cemu":
			if mlc := parseCemuMlcPath(filepath.Join(filepath.Dir(procExe), "settings.xml")); mlc != "" {
				if strings.HasPrefix(saveClean, strings.ToLower(filepath.Clean(mlc))) {
					return "自省命中: Cemu 便携版"
				}
			}
			if strings.HasPrefix(saveClean, exeDir) {
				return "自省命中: Cemu 便携版"
			}
		case "Eden":
			parentDir := strings.ToLower(filepath.Clean(filepath.Join(filepath.Dir(procExe), "..")))
			if strings.HasPrefix(saveClean, exeDir) || strings.HasPrefix(saveClean, parentDir) {
				return "自省命中: Eden 便携版"
			}
		case "Ryujinx":
			if strings.HasPrefix(saveClean, exeDir) {
				return "自省命中: Ryujinx 便携版"
			}
		}
	}

	if platName == "Savage Wind" {
		return "Savage Wind 游戏目录"
	}

	appdata := strings.ToLower(os.Getenv("APPDATA"))
	if appdata != "" && strings.HasPrefix(saveClean, appdata) {
		return "系统标准: AppData"
	}
	if strings.Contains(saveClean, "appdata") {
		return "系统标准: AppData"
	}

	return "盘符扫描兜底"
}

// openSaveLocation 在资源管理器中直接高亮显示 savePath（若为文件）；若文件不存在则打开所在目录。
func openSaveLocation(savePath string) error {
	if savePath == "" {
		return fmt.Errorf("无有效存档路径")
	}
	savePath = filepath.Clean(savePath)
	fi, err := os.Stat(savePath)
	if err == nil {
		if !fi.IsDir() {
			return exec.Command("explorer.exe", "/select,", savePath).Start()
		}
		return exec.Command("explorer.exe", savePath).Start()
	}
	dir := filepath.Dir(savePath)
	if _, err := os.Stat(dir); err == nil {
		return exec.Command("explorer.exe", dir).Start()
	}
	return fmt.Errorf("路径不存在: %s", savePath)
}

// round1 四舍五入到 1 位小数（×10 取整）。
func round1(v float32) float32 {
	return float32(math.Round(float64(v)*10) / 10)
}
