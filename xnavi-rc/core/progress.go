// progress.go — 收集进度同步（双平台统一，存档热重建 → /progress）。
//
// 合并自 live-go/progress.go 与 live-cemu/progress_cemu.go：
//   - 参考表 data/progress_points.json 通过 go:embed 内嵌 → exe 单文件分发
//   - 存档发现/主档策略经 Platform 接口（readSaveAnchors）
//   - 完成判定：done_hash 优先（shrine 通关看 done_hash）
//   - 每 2s 轮询存档路径/mtime 变化 → 重新解析 → 缓存 JSON

package main

import (
	"embed"
	"encoding/json"
	"os"
	"strings"
	"sync"
	"time"
)

//go:embed data/progress_points.json
var progressRefsFS embed.FS

// ProgressPoint 与 progress_points.json 单条参考点同构（前端 live.js 直接消费）。
type ProgressPoint struct {
	T        string  `json:"t"`
	Hash     uint32  `json:"hash"`
	DoneHash uint32  `json:"done_hash,omitempty"`
	En       string  `json:"en"`
	Cn       string  `json:"cn"`
	X        float64 `json:"x"`
	Y        float64 `json:"y"`
	Done     bool    `json:"done"`
	Entered  bool    `json:"entered,omitempty"`
	Dlc      bool    `json:"dlc,omitempty"`
	Tier     string  `json:"tier,omitempty"`    // 回忆分层：photo/auto/dlc
	PhotoNo  int     `json:"photoNo,omitempty"` // 照片编号 1-13（13=最终回忆）
}

type progressWatcher struct {
	warpMarker [3]float32
	mu         sync.RWMutex
	ok         bool
	refs       []ProgressPoint
	body       []byte
	gen        string
	save       string
	saveSource string
	saveKey    string // 当前存档所属钥匙（savagewind|cemu|ryujinx|eden）
	hardMode   bool   // 当前生效存档是否为大师模式
	modT       time.Time
	init       bool
	counts     map[string][2]int
	stats      map[string][2]int // v3.2.1：任务/收集/讨伐 12 项扩展统计（见 save_stats.go）
	playtime   uint32
	koroks     uint32
}

var progress *progressWatcher

// progressSource 进度 watcher 的公共只读视图。
type progressSource interface {
	snapshot() (bool, []byte, string)
}

// progressFor 进度源（xnavi 只服务 BOTW：done_hash + 神庙坐标点表口径，
// 只读 game_data.sav；TOTK 的 progress.sav 口径已随 TOTK 移交 live-go）。
func progressFor() progressSource {
	if progress != nil {
		return progress
	}
	return nil
}

// progressSummarize status.json 用的计数摘要。
func progressSummarize() (bool, map[string]any) {
	if progress != nil {
		return progress.summarize()
	}
	return false, nil
}

var progTypes = []string{"shrine", "tower", "korok", "memory", "beast"}

func progIdx(t string) int {
	switch t {
	case "shrine":
		return 0
	case "tower":
		return 1
	case "korok":
		return 2
	case "memory":
		return 3
	case "beast":
		return 4
	}
	return 0
}

func newProgressWatcher() *progressWatcher {
	w := &progressWatcher{}
	w.loadRefs()
	w.refresh()
	return w
}

func (w *progressWatcher) loadRefs() {
	w.mu.Lock()
	defer w.mu.Unlock()
	buf, err := progressRefsFS.ReadFile("data/progress_points.json")
	if err != nil {
		logInfo("embedded reference table unreadable: %v", err)
		w.ok = false
		return
	}
	var obj struct {
		Points []ProgressPoint `json:"points"`
	}
	if json.Unmarshal(buf, &obj) != nil || len(obj.Points) == 0 {
		logInfo("embedded reference table invalid")
		w.ok = false
		return
	}
	w.refs = obj.Points
	w.ok = true
	var n [5]int
	for _, p := range w.refs {
		n[progIdx(p.T)]++
	}
	logInfo("reference table: %d points (shrine %d, tower %d, korok %d, memory %d, beast %d)",
		len(w.refs), n[0], n[1], n[2], n[3], n[4])
}

// savePlatform 把"当前钥匙"包装成 Platform 视图，只供存档发现用（Name/SaveRoots）。
// 关键：SW（PC 版）不设置 currentPlatform()，存档必须按 key 走，否则会一直读上一个模拟器的残留档。
type savePlatform struct {
	Platform // 其余方法不会被 SaveAnchors 调用，留空满足接口
	name     string
	roots    []string
}

func (p *savePlatform) Name() string        { return p.name }
func (p *savePlatform) SaveRoots() []string { return p.roots }
func (p *savePlatform) Handle() uintptr     { return 0 }
func (p *savePlatform) PID() uint32         { return 0 }

// activeSavePlatform 统一取"当前真正该读存档的平台"：优先当前钥匙，兼容 PLatform 残留。
func activeSavePlatform() Platform {
	if k := currentKey(); k != nil {
		name := k.ID()
		// SaveAnchors 按 Name 决定选档策略：SW 走 default（playtime 优先），模拟器用原名
		switch name {
		case "cemu":
			name = "Cemu"
		case "eden":
			name = "Eden"
		case "ryujinx":
			name = "Ryujinx"
		default:
			name = "Savage Wind"
		}
		return &savePlatform{name: name, roots: k.SaveRoots()}
	}
	return currentPlatform()
}

// refresh 解析主档（平台策略）→ 按参考表 done_hash 现算 done → 缓存 JSON。
// 返回 true 表示本次解析成功，false 表示尚无存档或读取/解析失败（供 loop 下轮自动重试）。
func (w *progressWatcher) refresh() bool {
	w.mu.Lock()
	defer w.mu.Unlock()

	plat := activeSavePlatform()
	if plat == nil {
		w.ok = false
		return false
	}
	anchors := currentGame.SaveAnchors(plat)
	if len(anchors) == 0 {
		if !w.init {
			logInfo("尚未读到可用存档 —— 进游戏手动存一次档即可；仍无则用 GUI「手工指定存档目录」/ no usable save file yet — save once in game, or set the save dir in GUI")
		}
		w.ok = false
		w.init = true
		return false
	}
	primary := anchors[0]
	entries, snapshot := parseGameData(primary.Path)
	w.warpMarker = [3]float32{}
	if snapshot != nil {
		w.warpMarker = snapshot.WarpMarker
	}
	if entries == nil {
		if !w.init {
			logInfo("parse save failed: %s", primary.Path)
		}
		w.ok = false
		w.init = true
		return false
	}

	pts := make([]ProgressPoint, len(w.refs))
	copy(pts, w.refs)
	var doneN, totalN [5]int
	for i := range pts {
		key := pts[i].Hash
		if pts[i].DoneHash != 0 {
			key = pts[i].DoneHash
		}
		pts[i].Done = entries[key] != 0
		totalN[progIdx(pts[i].T)]++
		if pts[i].Done {
			doneN[progIdx(pts[i].T)]++
		}
	}
	counts := map[string][2]int{}
	for i, name := range progTypes {
		counts[name] = [2]int{doneN[i], totalN[i]}
	}
	// 回忆拆档：照片12（不含最终）/ 最终1（照片13）/ 主线自动5 / DLC EX5
	var mp, mf, ma, md [2]int
	for _, p := range pts {
		if p.T != "memory" {
			continue
		}
		switch {
		case p.Tier == "photo" && p.PhotoNo != 13:
			mp[1]++
			if p.Done {
				mp[0]++
			}
		case p.Tier == "photo" && p.PhotoNo == 13:
			mf[1]++
			if p.Done {
				mf[0]++
			}
		case p.Tier == "auto":
			ma[1]++
			if p.Done {
				ma[0]++
			}
		case p.Tier == "dlc":
			md[1]++
			if p.Done {
				md[0]++
			}
		}
	}
	counts["memory_photo"] = mp
	counts["memory_final"] = mf
	counts["memory_auto"] = ma
	counts["memory_dlc"] = md
	// v3.2.1：扩展 12 项（任务 4 / 收集 5 / 讨伐 3），与网页 18 项口径对齐
	stats := countSaveStats(entries)
	syncPayload := extractSaveSync(entries, stats, primary.Playtime)
	// PictureMemory_Spot_Int：还剩几处未造访（s32 倒计时）
	const hSpot uint32 = 0x73F13FBC
	gen := time.Now().Format("2006-01-02 15:04:05")
	obj := map[string]any{
		"ok":        true,
		"points":    pts,
		"counts":    counts,
		"spot_int":  int(entries[hSpot]),
		"hardMode":  primary.HardMode,
		"saveMode":  getSaveMode(),
		"generated": gen,
		"source":    "xnavi",
	}
	if syncPayload != nil {
		obj["sync"] = syncPayload
	}
	buf, _ := json.Marshal(obj)
	prevSave := w.save
	prevModT := w.modT
	w.body = buf
	w.gen = gen
	w.save = primary.Path
	w.saveSource = saveSourceTag(plat, primary.Path)
	w.hardMode = primary.HardMode
	if k := currentKey(); k != nil {
		w.saveKey = k.ID()
	} else if kp := keyForPlatform(plat); kp != nil {
		w.saveKey = kp.ID()
	} else {
		w.saveKey = strings.ToLower(plat.Name())
	}
	w.counts = counts
	w.stats = stats
	w.playtime = primary.Playtime
	w.koroks = primary.Koroks
	if fi, err := os.Stat(primary.Path); err == nil {
		w.modT = fi.ModTime()
	}
	w.ok = true
	chestDone := 0
	if stats != nil {
		chestDone = stats["chest"][0]
	}
	modeTag := "normal"
	if primary.HardMode {
		modeTag = "master"
	}
	if !w.init {
		logInfo("save=%s [%s]", primary.Path, modeTag)
		logInfo("done: shrines %d/%d, towers %d/%d, koroks %d/%d, memories %d/%d, beasts %d/%d, chests %d",
			doneN[0], totalN[0], doneN[1], totalN[1], doneN[2], totalN[2], doneN[3], totalN[3], doneN[4], totalN[4], chestDone)
	} else if primary.Path != prevSave || !w.modT.Equal(prevModT) {
		logInfo("[save] updated: %s [%s] (shrines %d, koroks %d, chests %d, gen=%s)",
			primary.Path, modeTag, doneN[0], doneN[2], chestDone, gen)
	}
	w.init = true
	return true
}

// loop 每 2s 检查最新存档 mtime 变化 → 变化则重算（游戏内保存后 ~1-2s 内 /progress 更新）。
func (w *progressWatcher) loop() {
	var lastPlatform string
	var lastScanPath string
	var lastScanModT time.Time
	var lastOptModT time.Time
	var lastSaveMode string
	for {
		time.Sleep(2 * time.Second)
		if !saveEnabled.Load() {
			continue
		}
		plat := activeSavePlatform()
		if plat == nil {
			continue
		}
		files := allSaveFiles(plat)
		latest, mtime := "", time.Time{}
		for _, p := range files {
			if fi, err := os.Stat(p); err == nil && fi.ModTime().After(mtime) {
				latest, mtime = p, fi.ModTime()
			}
		}
		_, optModT, _ := detectOptionHardMode(files)
		curSaveMode := getSaveMode()
		w.mu.Lock()
		// 平台切换 / option.sav 模式切换 / 手动模式切换也算变化；用独立状态判变化避免每 2s 无限重解析。
		platformChanged := plat.Name() != lastPlatform
		modeChanged := curSaveMode != lastSaveMode || !optModT.Equal(lastOptModT)
		changed := !w.init || platformChanged || modeChanged || latest != lastScanPath || !mtime.Equal(lastScanModT)
		if latest == "" {
			w.save, w.modT = "", time.Time{}
			w.saveKey = ""
			w.hardMode = false
			w.ok = false
		} else if changed {
			if k := currentKey(); k != nil {
				w.saveKey = k.ID()
			} else if kp := keyForPlatform(plat); kp != nil {
				w.saveKey = kp.ID()
			} else {
				w.saveKey = strings.ToLower(plat.Name())
			}
		}
		w.mu.Unlock()
		if changed {
			if w.refresh() {
				lastPlatform = plat.Name()
				lastScanPath, lastScanModT = latest, mtime
				lastOptModT, lastSaveMode = optModT, curSaveMode
			} else if modeChanged {
				// 手动切到尚无存档的模式时同步记录模式，避免每 2s 反复刷日志
				lastOptModT, lastSaveMode = optModT, curSaveMode
			}
		} else {
			lastPlatform = plat.Name()
		}
	}
}

// ---- 存档"空档"判定用的轻量查询（SaveAnchors 调用；不依赖 progress watcher 实例）----
//
// 台账 #25 空档陷阱：Eden 6 个轮转槽按 mtime 取"最新"会取到**空档/新档**
// （日志 `save=…\6\game_data.sav` + `done: shrines 0/136`）。空档坐标是初始位置
// （实测锚点 (-1026.5, 252.3, 1803.2)，而玩家在阿卡莱 5000 米外），整轮扫描围着
// 废弃锚点转，最后只能在全堆里锁到伪坐标簇。
// 这里只按"参考表里的神庙完成哈希"数一下，供 SaveAnchors 排除空档。
var (
	shrineDoneOnce sync.Once
	shrineDoneKeys []uint32
)

// shrineDoneHashes 参考表里所有神庙的完成哈希（done_hash 优先，与 refresh 同口径）。
func shrineDoneHashes() []uint32 {
	shrineDoneOnce.Do(func() {
		buf, err := progressRefsFS.ReadFile("data/progress_points.json")
		if err != nil {
			return
		}
		var obj struct {
			Points []ProgressPoint `json:"points"`
		}
		if json.Unmarshal(buf, &obj) != nil {
			return
		}
		for _, p := range obj.Points {
			if p.T != "shrine" {
				continue
			}
			key := p.Hash
			if p.DoneHash != 0 {
				key = p.DoneHash
			}
			shrineDoneKeys = append(shrineDoneKeys, key)
		}
	})
	return shrineDoneKeys
}

// shrineDoneCount 存档里已完成的神庙数（0 = 空档/新档）。
func shrineDoneCount(entries map[uint32]uint32) int {
	if len(entries) == 0 {
		return 0
	}
	n := 0
	for _, h := range shrineDoneHashes() {
		if entries[h] != 0 {
			n++
		}
	}
	return n
}

// snapshot 返回 (可用, 最新 JSON body, 进度代次)。
func (w *progressWatcher) snapshot() (bool, []byte, string) {
	w.mu.RLock()
	defer w.mu.RUnlock()
	return w.ok, w.body, w.gen
}

// currentSavePath 返回当前正在生效的存档文件绝对路径。
func currentSavePath() string {
	if progress != nil {
		progress.mu.RLock()
		s := progress.save
		progress.mu.RUnlock()
		if s != "" {
			return s
		}
	}
	// 兜底：若 progress watcher 尚未运行，直接从当前平台探测
	if plat := currentPlatform(); plat != nil && currentGame != nil {
		if anchors := currentGame.SaveAnchors(plat); len(anchors) > 0 {
			return anchors[0].Path
		}
	}
	return ""
}

// summarize 返回给 GUI 状态面板用的轻量摘要（不含 points 全表）。
func (w *progressWatcher) summarize() (bool, map[string]any) {
	w.mu.RLock()
	defer w.mu.RUnlock()
	if !w.ok {
		return false, nil
	}
	c := map[string]any{}
	for k, v := range w.counts {
		c[k] = v
	}
	return true, map[string]any{
		"save":       w.save,
		"saveSource": w.saveSource,
		"saveKey":    w.saveKey,
		"hardMode":   w.hardMode,
		"saveMode":   getSaveMode(),
		"saveMtime":  w.modT.Unix(),
		"playtime":   w.playtime,
		"koroks":     w.koroks,
		"counts":     c,
		"stats":      w.stats,
	}
}
