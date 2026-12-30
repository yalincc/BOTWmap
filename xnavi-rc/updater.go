// updater.go — 程序本体与离线地图的增量更新（S5）。
//
// 设计约束（老大定的三条）：
//  1. 更新源固定 https://botw.yalin.site/update/（可用 update-source.txt 或
//     XNAVI_UPDATE_BASE 覆盖，仅方便本地调试）。
//  2. 地图包装到 exe 同目录的 app/，不给自定义路径。
//  3. 版本号发布那刻才定；本文件不写死任何"未来版本号"。
//
// 增量 = 文件级：清单里每个文件带 sha256，本地哈希一致就跳过，只下不一样的那几个。
// 内容寻址（files/<sha256>）让"没变的文件"永远不用重新上传。
//
// 失败处理：下载/校验任何一步失败都不动现有文件；替换阶段中途失败按备份回滚。
// 程序自身（xnavi.exe）在运行时被占用，先改名成 xnavi.exe.old 再落新文件，
// 界面提示"重启生效"——不做自重启，避免把用户正在看的窗口杀掉。

package main

import (
	"archive/zip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"sort"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"
)

const updateDefaultBase = "https://botw.yalin.site/update/"

// 运行期产物：这些不进清单，也不参与比对（和 tools/gen_manifest.py 保持一致）。
var updateSkipFiles = map[string]bool{
	"status.json": true, "map_config.json": true, "xnavi-core-out.log": true,
	"xnavi.exe.new": true, "xnavi.exe.old": true, "update-source.txt": true,
	"map_dir.txt": true, "overlay_config.json": true, "ui_prefs.json": true,
	".shared_l1_hash": true,
}
var updateSkipDirs = map[string]bool{"app": true, ".update": true, "diagnostics": true, "backup": true, "profiles": true}
var updateSkipPrefix = []string{"known_", "chain_cache", "xnavi-diag-"}
var updateSkipSuffix = []string{".log", ".err", ".tmp"}

type updEntry struct {
	Path string `json:"p"`
	Hash string `json:"h"`
	Size int64  `json:"s"`
}

// updNotes 兼容清单中 notes 为 []string（标准）或单个 string（防异常清单锁死更新）。
type updNotes []string

func (n *updNotes) UnmarshalJSON(data []byte) error {
	var list []string
	if err := json.Unmarshal(data, &list); err == nil {
		*n = list
		return nil
	}
	var single string
	if err := json.Unmarshal(data, &single); err == nil {
		if s := strings.TrimSpace(single); s != "" {
			*n = []string{s}
		} else {
			*n = nil
		}
		return nil
	}
	return fmt.Errorf("notes must be string or []string")
}

type updSection struct {
	Version  string     `json:"version"`
	Build    string     `json:"build,omitempty"` // 内容指纹（同版本内区分构建），老的清单无此字段
	Notes    updNotes   `json:"notes"`
	Files    []updEntry `json:"files"`
	Count    int        `json:"count"`
	Bytes    int64      `json:"bytes"`
	FilesURL string     `json:"filesUrl,omitempty"` // 该段专属下载基址（地图走在线站点根）
	URLMode  string     `json:"urlMode,omitempty"`  // path=相对路径 / hash=内容寻址（默认 hash）
}

// updTiles 瓦片段：优先采用文件级 .pack 形态（63 个文件，urlMode=path 直连站点），
// 同时保留 URL/SHA256/Size 字段以向后兼容整包 zip 模式。
type updTiles struct {
	Version  string     `json:"version"`
	Build    string     `json:"build,omitempty"`
	FilesURL string     `json:"filesUrl,omitempty"`
	URLMode  string     `json:"urlMode,omitempty"`
	Files    []updEntry `json:"files,omitempty"`
	Count    int        `json:"count,omitempty"`
	Bytes    int64      `json:"bytes,omitempty"`
	URL      string     `json:"url,omitempty"`
	SHA256   string     `json:"sha256,omitempty"`
	Size     int64      `json:"size,omitempty"`
}

func (t *updTiles) hasFiles() bool { return t != nil && len(t.Files) > 0 }
func (t *updTiles) valid() bool    { return t != nil && (len(t.Files) > 0 || t.URL != "") }
func (t *updTiles) totalBytes() int64 {
	if t == nil {
		return 0
	}
	if t.Bytes > 0 {
		return t.Bytes
	}
	return t.Size
}
func (t *updTiles) asSection() *updSection {
	if t == nil {
		return nil
	}
	return &updSection{
		Version:  t.Version,
		Build:    t.Build,
		Files:    t.Files,
		Count:    t.Count,
		Bytes:    t.Bytes,
		FilesURL: t.FilesURL,
		URLMode:  t.URLMode,
	}
}

type updManifest struct {
	Schema    int         `json:"schema"`
	Generated string      `json:"generated"`
	FilesURL  string      `json:"filesUrl"`
	Nav       *updSection `json:"nav"`
	Map       *updSection `json:"map"`
	Tiles     *updTiles   `json:"tiles"`
}

// updState 一次更新的过程状态（界面轮询它画进度条）。
type updState struct {
	mu sync.Mutex

	man       *updManifest
	checkedAt time.Time
	checkErr  string

	busy   bool
	kind   string // nav | map
	phase  string // idle|checking|downloading|verifying|applying|done|error
	msg    string
	errMsg string

	bytesDone  int64
	bytesTotal int64
	filesDone  int
	filesTotal int

	baseUsed           string   // 本次实际使用的更新源（便于排查"读的是哪台服务器"）
	navLocal, mapLocal string   // 本地已装版本（读 state.json / 全等推断）
	navLocalBuild      string   // 本地已装导航内容指纹（老程序无此字段时为空）
	navRemoteBuild     string   // 线上清单的导航内容指纹
	tilesLocal         string   // 本地瓦片版本（装过才有）
	navReady, mapReady bool     // 是否"可更新"
	tilesReady         bool     // 瓦片可更新
	mapCanInstall      bool     // 独立版未装离线地图，且远端具备完整 map+tiles，可一键安装
	mapInstallBytes    int64    // 一键安装预计下载总字节
	pendingRestart     bool     // 任意段已下载待重启生效
	navPendingRestart  bool     // 程序本体待重启生效
	mapPendingRestart  bool     // 离线地图/瓦片待重启生效
	changed            []string // 本次要动的文件（给界面看数量）
}

const updStateFile = ".update/state.json"

type updApplied struct {
	NavVersion   string `json:"navVersion"`
	NavBuild     string `json:"navBuild,omitempty"` // 上次落地的导航内容指纹
	MapVersion   string `json:"mapVersion"`
	TilesVersion string `json:"tilesVersion"`
	AppliedAt    string `json:"appliedAt"`
	Pending      bool   `json:"pendingRestart"`
}

var upd = &updState{phase: "idle"}

// updateBase 更新源根地址（以 / 结尾）。
func updateBase(a *App) string {
	if v := strings.TrimSpace(os.Getenv("XNAVI_UPDATE_BASE")); v != "" {
		if !strings.HasSuffix(v, "/") {
			v += "/"
		}
		return v
	}
	if a != nil {
		p := filepath.Join(a.workDir, "update-source.txt")
		if b, err := os.ReadFile(p); err == nil {
			if v := strings.TrimSpace(string(b)); v != "" {
				if !strings.HasSuffix(v, "/") {
					v += "/"
				}
				return v
			}
		}
	}
	return updateDefaultBase
}

func sha256File(p string) (string, error) {
	f, err := os.Open(p)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

func skipUpdatePath(rel string, forNav bool) bool {
	base := filepath.Base(rel)
	if forNav {
		parts := strings.Split(filepath.ToSlash(rel), "/")
		if len(parts) > 1 && updateSkipDirs[parts[0]] {
			return true
		}
		if updateSkipFiles[base] {
			return true
		}
		for _, p := range updateSkipPrefix {
			if strings.HasPrefix(base, p) {
				return true
			}
		}
	}
	for _, s := range updateSkipSuffix {
		if strings.HasSuffix(base, s) {
			return true
		}
	}
	return false
}

// localNavBuildSection 算指定 nav 清单段在本地的内容指纹，和 gen_manifest.py 同算法：
// 清单 nav 段每个文件取本地实际 sha256 → 排序拼接 → sha256 前 8 位。
// 用于干净安装（没 state.json 记录）时判断本地 build，避免空值误判"有更新"。
func localNavBuildSection(workDir string, nav *updSection) string {
	if nav == nil {
		return ""
	}
	hashes := make([]string, 0, len(nav.Files))
	for _, e := range nav.Files {
		if skipUpdatePath(e.Path, true) {
			continue
		}
		full := filepath.Join(workDir, filepath.FromSlash(e.Path))
		h, err := sha256File(full)
		if err != nil {
			return "" // 有文件缺失/读不到 → 不猜 build
		}
		hashes = append(hashes, h)
	}
	if len(hashes) == 0 {
		return ""
	}
	sort.Strings(hashes)
	sum := sha256.Sum256([]byte(strings.Join(hashes, "")))
	return hex.EncodeToString(sum[:])[:8]
}

func localNavBuild(a *App) string {
	upd.mu.Lock()
	var nav *updSection
	if upd.man != nil {
		nav = upd.man.Nav
	}
	upd.mu.Unlock()
	return localNavBuildSection(a.workDir, nav)
}

// localPlan 比对清单与本地文件，返回需要下载的条目与总字节。
func localPlan(root string, sec *updSection, forNav bool) (need []updEntry, total int64) {
	if sec == nil {
		return nil, 0
	}
	for _, e := range sec.Files {
		if skipUpdatePath(e.Path, forNav) {
			continue
		}
		full := filepath.Join(root, filepath.FromSlash(e.Path))
		st, err := os.Stat(full)
		if err != nil || st.Size() != e.Size {
			need = append(need, e)
			total += e.Size
			continue
		}
		h, err := sha256File(full)
		if err != nil || h != e.Hash {
			need = append(need, e)
			total += e.Size
		}
	}
	return need, total
}

func readApplied(a *App) updApplied {
	var ap updApplied
	b, err := os.ReadFile(filepath.Join(a.workDir, filepath.FromSlash(updStateFile)))
	if err == nil {
		_ = json.Unmarshal(b, &ap)
	}
	return ap
}

func writeApplied(a *App, ap updApplied) {
	p := filepath.Join(a.workDir, filepath.FromSlash(updStateFile))
	_ = os.MkdirAll(filepath.Dir(p), 0755)
	b, _ := json.MarshalIndent(ap, "", "  ")
	_ = os.WriteFile(p, b, 0644)
}

// fetchManifest 拉清单（每次都带时间戳，绕开 CDN 长缓存）。
func fetchManifest(a *App) (*updManifest, error) {
	base := updateBase(a)
	url := base + "manifest.json?t=" + fmt.Sprint(time.Now().Unix())
	cli := &http.Client{Timeout: 15 * time.Second}
	resp, err := cli.Get(url)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return nil, fmt.Errorf("清单返回 %d", resp.StatusCode)
	}
	var m updManifest
	if err := json.NewDecoder(resp.Body).Decode(&m); err != nil {
		return nil, err
	}
	if m.Schema != 1 {
		return nil, fmt.Errorf("清单版本不支持：schema=%d", m.Schema)
	}
	if m.FilesURL == "" {
		m.FilesURL = base + "files/"
	}
	if !strings.HasSuffix(m.FilesURL, "/") {
		m.FilesURL += "/"
	}
	return &m, nil
}

const mapDirConfigFile = "map_dir.txt"

func (a *App) navRoot() string { return a.workDir }

// mapRoot 离线地图目录：优先读 workDir/map_dir.txt（用户在「连接」tab 自定义的目录），
// 未设置时默认程序同目录 app/。
func (a *App) mapRoot() string {
	if custom := a.GetMapDir(); custom != "" {
		return custom
	}
	return filepath.Join(a.workDir, "app")
}

// GetMapDir 返回用户自定义的离线地图目录（空字符串 = 使用默认 .\app）。
func (a *App) GetMapDir() string {
	b, err := os.ReadFile(filepath.Join(a.workDir, mapDirConfigFile))
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(b))
}

// SetMapDir 保存自定义离线地图目录（传空则删除配置文件、恢复默认 .\app）。
// 返回实际生效的目录路径。
func (a *App) SetMapDir(dir string) string {
	d := strings.TrimSpace(dir)
	cfg := filepath.Join(a.workDir, mapDirConfigFile)
	if d == "" {
		_ = os.Remove(cfg)
	} else {
		d = filepath.Clean(d)
		_ = os.WriteFile(cfg, []byte(d+"\n"), 0644)
	}
	// 清空本地已记录的地图版本缓存，让下一次检查更新按新目录重新比对
	upd.mu.Lock()
	upd.mapLocal = ""
	upd.mapReady = false
	upd.mu.Unlock()
	return a.mapRoot()
}

// 本地离线地图强校验阈值（防空目录、0 字节残文件或仅低倍图的残缺包误判）。
var (
	requiredPackTiles = []string{
		"tiles_z4_5.pack",
		"tiles_z6.pack",
		"tiles_z7_0.pack",
		"tiles_z7_1.pack",
		"tiles_z7_2.pack",
		"tiles_z7_3.pack",
	}
	minPackFileSize   int64 = 1 << 20 // 每个 .pack 至少 1 MB（实际 3.17~9.26 MB）
	minTilesIdxSize   int64 = 1024    // tiles_idx.js 至少 1 KB
	minMapCoreSize    int64 = 1024    // index.html / js/map.js 至少 1 KB
	minLooseWebpCount       = 9000    // 老整合包散装 webp 完整为 10,096 张
)

func fileAtLeast(p string, minSize int64) bool {
	st, err := os.Stat(p)
	return err == nil && !st.IsDir() && st.Size() >= minSize
}

// hasPackTiles 校验新形态 .pack 瓦片完整性：低倍样本 + tiles_idx.js + 全部 6 个 .pack（且文件大小达标）。
func hasPackTiles(tilesDir string) bool {
	if !fileAtLeast(filepath.Join(tilesDir, "1_0_0.webp"), 1) {
		return false
	}
	if !fileAtLeast(filepath.Join(tilesDir, "tiles_idx.js"), minTilesIdxSize) {
		return false
	}
	for _, fn := range requiredPackTiles {
		if !fileAtLeast(filepath.Join(tilesDir, fn), minPackFileSize) {
			return false
		}
	}
	return true
}

// hasLooseWebpTiles 校验老整合包散装 .webp 瓦片完整性：
// z1/z2 样本存在，且 z4/z5/z6/z7 每层均至少有 1 张非空 .webp（不硬编码 0_0 避免外圈海域缺失），总 .webp 数 >= 9000。
func hasLooseWebpTiles(tilesDir string) bool {
	if !fileAtLeast(filepath.Join(tilesDir, "1_0_0.webp"), 1) ||
		!fileAtLeast(filepath.Join(tilesDir, "2_0_0.webp"), 1) {
		return false
	}
	entries, err := os.ReadDir(tilesDir)
	if err != nil {
		return false
	}
	webpCount := 0
	var highLevels uint8 // bit 4..7 对应 z4..z7
	for _, e := range entries {
		if e.IsDir() {
			continue
		}
		name := e.Name()
		low := strings.ToLower(name)
		if !strings.HasSuffix(low, ".webp") {
			continue
		}
		webpCount++
		if len(low) >= 2 && low[1] == '_' && low[0] >= '4' && low[0] <= '7' {
			bit := uint8(1 << (low[0] - '0'))
			if highLevels&bit == 0 && fileAtLeast(filepath.Join(tilesDir, name), 1) {
				highLevels |= bit
			}
		}
	}
	const wantHighLevels = (1 << 4) | (1 << 5) | (1 << 6) | (1 << 7)
	return webpCount >= minLooseWebpCount && (highLevels&wantHighLevels) == wantHighLevels
}

// hasLocalTiles 检测离线地图目录里是否真的存在完整底图瓦片（同时兼容新 .pack 形态与老整合包散装 .webp 形态）。
func hasLocalTiles(mapRoot string) bool {
	if mapRoot == "" {
		return false
	}
	tilesDir := filepath.Join(mapRoot, "assets", "tiles")
	return hasPackTiles(tilesDir) || hasLooseWebpTiles(tilesDir)
}

// hasLocalMap 强校验完整离线地图：核心入口文件（index.html + js/map.js）大小达标且底图瓦片完整。
func hasLocalMap(mapRoot string) bool {
	if mapRoot == "" {
		return false
	}
	if !fileAtLeast(filepath.Join(mapRoot, "index.html"), minMapCoreSize) {
		return false
	}
	if !fileAtLeast(filepath.Join(mapRoot, "js", "map.js"), minMapCoreSize) {
		return false
	}
	return hasLocalTiles(mapRoot)
}

// OpenMapDir 打开当前生效的离线地图目录（不存在时回退打开程序目录）。
func (a *App) OpenMapDir() string {
	target := a.mapRoot()
	if st, err := os.Stat(target); err != nil || !st.IsDir() {
		target = a.workDir
	}
	_ = exec.Command("explorer", target).Start()
	return target
}

// UpdateCheck 检查更新：拉清单 + 与本地比对。慢活（要哈希几千个文件）放后台且在锁外执行，
// 界面用 UpdateState() 轮询进度不会被磁盘 I/O 阻塞。
func (a *App) UpdateCheck() map[string]any {
	upd.mu.Lock()
	if upd.busy {
		snap := upd.snapshotLocked()
		upd.mu.Unlock()
		return snap
	}
	upd.busy, upd.kind, upd.phase, upd.msg, upd.errMsg = true, "", "checking", "正在检查…", ""
	upd.mu.Unlock()

	go func() {
		base := updateBase(a)
		m, err := fetchManifest(a)
		if err != nil {
			upd.mu.Lock()
			upd.busy, upd.phase, upd.checkErr = false, "idle", err.Error()
			upd.msg = "检查失败"
			upd.mu.Unlock()
			logToFile(a, "[update] check failed: "+err.Error())
			return
		}

		// 磁盘哈希比对全部在锁外完成，避免阻塞前端 UpdateState() 轮询
		mr := a.mapRoot()
		ap := readApplied(a)
		fullLocal := hasLocalMap(mr)
		hasTiles := hasLocalTiles(mr)
		hasPack := hasPackTiles(filepath.Join(mr, "assets", "tiles"))
		hasRemoteFull := m.Map != nil && m.Tiles.valid()

		var navNeed, mapNeed, tilesNeed int
		var navBytes, mapBytes, tilesBytes int64
		if m.Nav != nil {
			need, b := localPlan(a.navRoot(), m.Nav, true)
			navNeed, navBytes = len(need), b
		}
		if m.Map != nil {
			need, b := localPlan(mr, m.Map, false)
			mapNeed, mapBytes = len(need), b
		}
		if m.Tiles.valid() {
			if m.Tiles.hasFiles() {
				need, b := localPlan(mr, m.Tiles.asSection(), false)
				tilesNeed, tilesBytes = len(need), b
			} else if !hasTiles {
				tilesNeed, tilesBytes = 1, m.Tiles.Size
			}
		}

		tilesLocal := ""
		tilesReady := false
		if m.Tiles.valid() {
			tilesLocal = ap.TilesVersion
			if tilesLocal == "" && hasTiles {
				tilesLocal = m.Tiles.Version
			}
			// 仅对已装 .pack 形态的用户检查瓦片版本升级；老整合包散装 .webp 用户不强推 41MB .pack
			if fullLocal && hasPack && tilesLocal != "" && tilesLocal != m.Tiles.Version {
				tilesReady = !m.Tiles.hasFiles() || tilesNeed > 0
			}
		}

		navLocal := ap.NavVersion
		navLocalBuild := ap.NavBuild
		mapLocal := ap.MapVersion
		navRemoteBuild := ""
		if navLocal == "" || compareVersion(appVersion, navLocal) > 0 {
			navLocal = appVersion // 干净安装或手动覆盖了更新版本时，以程序自身版本为准
		}
		if m.Nav != nil {
			navRemoteBuild = m.Nav.Build
			if navLocalBuild == "" {
				navLocalBuild = localNavBuildSection(a.workDir, m.Nav)
			}
			if navNeed == 0 && compareVersion(m.Nav.Version, navLocal) >= 0 {
				navLocal = m.Nav.Version
				navLocalBuild = m.Nav.Build
			}
		}

		if !fullLocal {
			// 未装完整离线地图（含历史残缺 app/）：界面诚实显示未安装，且零打扰不弹红点
			mapLocal = ""
		} else {
			if mapLocal == "" {
				mapLocal = "已安装"
			}
			if m.Map != nil && mapNeed == 0 && (mapLocal == "已安装" || compareVersion(m.Map.Version, mapLocal) >= 0) {
				mapLocal = m.Map.Version
			}
		}

		// 仅在线上版本号严格大于本机版本号时才提示更新，避免本地新版测试或同版本热编译误触发更新/降级提示。
		navReady := m.Nav != nil && compareVersion(m.Nav.Version, navLocal) > 0 && navNeed > 0
		if !navReady {
			navNeed, navBytes = 0, 0
		}
		mapReady := false
		if fullLocal && m.Map != nil && mapNeed > 0 {
			if mapLocal == "已安装" || compareVersion(m.Map.Version, mapLocal) > 0 {
				mapReady = true
			}
		}
		mapCanInstall := !fullLocal && hasRemoteFull
		var mapInstallBytes int64
		if mapCanInstall {
			mapInstallBytes = mapBytes
			if !hasTiles {
				mapInstallBytes += tilesBytes
			}
		}
		if !mapReady {
			mapNeed, mapBytes = 0, 0
		}
		navPending, mapPending := pendingKinds(a)

		upd.mu.Lock()
		upd.man, upd.checkedAt, upd.checkErr, upd.baseUsed = m, time.Now(), "", base
		upd.navReady = navReady
		upd.mapReady = mapReady
		upd.mapCanInstall = mapCanInstall
		upd.mapInstallBytes = mapInstallBytes
		upd.tilesLocal = tilesLocal
		upd.tilesReady = tilesReady
		upd.navLocal = navLocal
		upd.navLocalBuild = navLocalBuild
		upd.navRemoteBuild = navRemoteBuild
		upd.mapLocal = mapLocal
		upd.busy, upd.phase = false, "idle"
		upd.navPendingRestart = navPending
		upd.mapPendingRestart = mapPending
		upd.pendingRestart = navPending || mapPending || ap.Pending
		upd.filesTotal, upd.bytesTotal = navNeed+mapNeed, navBytes+mapBytes
		upd.msg = fmt.Sprintf("检查完成：程序 %d 个文件、地图 %d 个文件需要更新", navNeed, mapNeed)
		upd.mu.Unlock()
		logToFile(a, fmt.Sprintf("[update] checked: nav %d files / map %d files (fullLocal=%v, canInstall=%v)", navNeed, mapNeed, fullLocal, mapCanInstall))
	}()
	return map[string]any{"ok": true, "started": true}
}

// UpdateStart 开始更新。kind = nav | map。
func (a *App) UpdateStart(kind string) map[string]any {
	upd.mu.Lock()
	if upd.busy {
		snap := upd.snapshotLocked()
		upd.mu.Unlock()
		return snap
	}
	if upd.man == nil {
		upd.mu.Unlock()
		return map[string]any{"ok": false, "error": "请先检查更新"}
	}
	if kind == "tiles" {
		t := upd.man.Tiles
		if !t.valid() {
			upd.mu.Unlock()
			return map[string]any{"ok": false, "error": "清单里没有瓦片包"}
		}
		if t.hasFiles() {
			sec := t.asSection()
			need, total := localPlan(a.mapRoot(), sec, false)
			if len(need) == 0 {
				upd.mu.Unlock()
				return map[string]any{"ok": true, "uptodate": true}
			}
			upd.busy, upd.kind, upd.phase = true, "tiles", "downloading"
			upd.bytesDone, upd.bytesTotal = 0, total
			upd.filesDone, upd.filesTotal = 0, len(need)
			upd.msg, upd.errMsg = "正在下载底图瓦片…", ""
			upd.mu.Unlock()
			go func() {
				err := a.runUpdate("tiles", sec, a.mapRoot(), need, total)
				upd.mu.Lock()
				upd.busy = false
				if err != nil {
					_ = os.RemoveAll(filepath.Join(pendingRoot(a), "tiles"))
					upd.phase, upd.errMsg, upd.msg = "error", err.Error(), "瓦片更新失败"
				} else {
					upd.phase, upd.msg = "done", "底图瓦片已下载，重启后生效"
					ap := readApplied(a)
					ap.Pending = true
					writeApplied(a, ap)
					upd.pendingRestart = true
					upd.mapPendingRestart = true
					upd.tilesReady = false
				}
				upd.mu.Unlock()
				if err != nil {
					logToFile(a, "[update] tiles download failed: "+err.Error())
				}
			}()
			return map[string]any{"ok": true, "started": true}
		}
		upd.busy, upd.kind, upd.phase = true, "tiles", "downloading"
		upd.bytesDone, upd.bytesTotal = 0, t.Size
		upd.filesDone, upd.filesTotal = 0, 1
		upd.msg, upd.errMsg = "正在下载瓦片包…", ""
		upd.mu.Unlock()
		go a.runTilesUpdate(t)
		return map[string]any{"ok": true, "started": true}
	}

	if kind == "map" {
		sec := upd.man.Map
		tiles := upd.man.Tiles
		if sec == nil {
			upd.mu.Unlock()
			return map[string]any{"ok": false, "error": "清单里没有离线地图段"}
		}
		mr := a.mapRoot()
		needTiles := !hasLocalTiles(mr)
		if needTiles && !tiles.valid() {
			upd.mu.Unlock()
			return map[string]any{"ok": false, "error": "清单缺少底图瓦片，无法安装完整离线地图"}
		}
		mapNeed, mapBytes := localPlan(mr, sec, false)
		var tilesNeed []updEntry
		var tilesBytes int64
		tilesFilesTotal := 0
		if needTiles {
			if tiles.hasFiles() {
				tilesNeed, tilesBytes = localPlan(mr, tiles.asSection(), false)
				tilesFilesTotal = len(tilesNeed)
			} else {
				tilesBytes = tiles.Size
				tilesFilesTotal = 1
			}
		}
		if len(mapNeed) == 0 && tilesFilesTotal == 0 {
			upd.mu.Unlock()
			return map[string]any{"ok": true, "uptodate": true}
		}
		upd.busy, upd.kind, upd.phase = true, "map", "downloading"
		upd.bytesDone, upd.bytesTotal = 0, tilesBytes+mapBytes
		upd.filesDone, upd.filesTotal = 0, tilesFilesTotal+len(mapNeed)
		if needTiles {
			upd.msg = "正在下载底图瓦片…"
		} else {
			upd.msg = "正在下载离线地图…"
		}
		upd.errMsg = ""
		upd.mu.Unlock()

		go func() {
			var err error
			if needTiles {
				if tiles.hasFiles() {
					err = a.runUpdateStage("tiles", tiles.asSection(), mr, tilesNeed)
				} else {
					err = a.downloadTilesZipToPending(tiles)
				}
			}
			if err == nil && len(mapNeed) > 0 {
				upd.mu.Lock()
				upd.msg = "正在下载离线地图数据…"
				upd.mu.Unlock()
				err = a.runUpdateStage("map", sec, mr, mapNeed)
			}
			upd.mu.Lock()
			upd.busy = false
			if err != nil {
				// 任一步失败即清理本次 pending，绝不落地半套残缺包
				if needTiles {
					_ = os.RemoveAll(filepath.Join(pendingRoot(a), "tiles"))
				}
				_ = os.RemoveAll(filepath.Join(pendingRoot(a), "map"))
				upd.phase, upd.errMsg, upd.msg = "error", err.Error(), "离线地图下载失败"
			} else {
				upd.phase = "done"
				if needTiles {
					upd.msg = "离线地图已下载完成，重启后生效"
				} else {
					upd.msg = "已下载完成，重启后生效"
				}
				ap := readApplied(a)
				ap.Pending = true
				writeApplied(a, ap)
				upd.pendingRestart = true
				upd.mapPendingRestart = true
				upd.mapReady = false
				upd.mapCanInstall = false
				if needTiles {
					upd.tilesReady = false
				}
			}
			upd.mu.Unlock()
			if err != nil {
				logToFile(a, "[update] map install/update failed: "+err.Error())
			} else {
				logToFile(a, fmt.Sprintf("[update] map staged -> %s (withTiles=%v)", sec.Version, needTiles))
			}
		}()
		return map[string]any{"ok": true, "started": true}
	}

	sec := upd.man.Nav
	root := a.navRoot()
	if sec == nil {
		upd.mu.Unlock()
		return map[string]any{"ok": false, "error": "清单里没有这一项"}
	}
	need, total := localPlan(root, sec, true)
	if len(need) == 0 {
		upd.mu.Unlock()
		return map[string]any{"ok": true, "uptodate": true}
	}
	upd.busy, upd.kind, upd.phase = true, "nav", "downloading"
	upd.bytesDone, upd.bytesTotal = 0, total
	upd.filesDone, upd.filesTotal = 0, len(need)
	upd.msg, upd.errMsg = "正在下载导航程序…", ""
	upd.mu.Unlock()

	go func() {
		err := a.runUpdate("nav", sec, root, need, total)
		upd.mu.Lock()
		upd.busy = false
		if err != nil {
			_ = os.RemoveAll(filepath.Join(pendingRoot(a), "nav"))
			upd.phase, upd.errMsg, upd.msg = "error", err.Error(), "更新失败"
		} else {
			upd.phase, upd.msg = "done", "已下载完成，重启后生效"
			ap := readApplied(a)
			ap.Pending = true
			writeApplied(a, ap)
			upd.pendingRestart = true
			upd.navPendingRestart = true
			upd.navReady = false
		}
		upd.mu.Unlock()
		if err != nil {
			logToFile(a, "[update] apply failed: "+err.Error())
		} else {
			logToFile(a, fmt.Sprintf("[update] nav updated to %s", sec.Version))
		}
	}()
	return map[string]any{"ok": true, "started": true}
}

// downloadTilesZipToPending 下载旧版 zip 形态瓦片包到待应用区并校验哈希。
func (a *App) downloadTilesZipToPending(t *updTiles) error {
	dir := filepath.Join(a.workDir, ".update", "pending", "tiles")
	_ = os.RemoveAll(dir)
	if err := os.MkdirAll(dir, 0755); err != nil {
		return err
	}
	zipPath := filepath.Join(dir, "tiles.zip")
	cli := &http.Client{Timeout: 0}
	if err := downloadTo(cli, t.URL, zipPath, t.Size, func(n int64) {
		upd.mu.Lock()
		upd.bytesDone += n
		upd.mu.Unlock()
	}); err != nil {
		_ = os.Remove(zipPath)
		return err
	}
	h, herr := sha256File(zipPath)
	if herr != nil || h != t.SHA256 {
		_ = os.Remove(zipPath)
		return fmt.Errorf("瓦片包校验不通过（可能没下完整，重试即可）")
	}
	if err := writePlan(a, updPlan{Kind: "tiles", Version: t.Version,
		Files: []string{"tiles.zip"}, Created: time.Now().Format(time.RFC3339)}); err != nil {
		return err
	}
	upd.mu.Lock()
	upd.filesDone++
	upd.mu.Unlock()
	return nil
}

// runTilesUpdate 下载瓦片整包到待应用区（不在运行中解压/替换）。
func (a *App) runTilesUpdate(t *updTiles) {
	err := a.downloadTilesZipToPending(t)
	upd.mu.Lock()
	upd.busy = false
	if err != nil {
		_ = os.RemoveAll(filepath.Join(pendingRoot(a), "tiles"))
		upd.phase, upd.errMsg, upd.msg = "error", err.Error(), "瓦片更新失败"
	} else {
		upd.phase, upd.msg = "done", "瓦片包已下载，重启后生效"
		upd.pendingRestart = true
		upd.mapPendingRestart = true
		upd.tilesReady = false
		ap := readApplied(a)
		ap.Pending = true
		writeApplied(a, ap)
	}
	upd.mu.Unlock()
	if err != nil {
		logToFile(a, "[update] tiles download failed: "+err.Error())
	}
}

// runUpdateStage 8 并发下载 + 校验 + 写 plan.json（供单段或串联安装复用，不提前切全局完成态）。
func (a *App) runUpdateStage(kind string, sec *updSection, root string, need []updEntry) error {
	pendingDir := filepath.Join(a.workDir, ".update", "pending", kind)
	_ = os.RemoveAll(pendingDir)
	if err := os.MkdirAll(pendingDir, 0755); err != nil {
		return err
	}
	sort.Slice(need, func(i, j int) bool { return need[i].Path < need[j].Path })
	// 每段可用自己的下载基址：导航走 /update/files/<hash>，地图与瓦片走在线站点根/<相对路径>。
	filesURL := upd.man.FilesURL
	urlMode := "hash"
	if sec != nil {
		if sec.FilesURL != "" {
			base := sec.FilesURL
			if !strings.HasSuffix(base, "/") {
				base += "/"
			}
			filesURL = base
		}
		if sec.URLMode != "" {
			urlMode = sec.URLMode
		}
	}
	const workers = 8
	cli := &http.Client{
		Timeout: 0,
		Transport: &http.Transport{
			MaxIdleConns:        workers * 2,
			MaxIdleConnsPerHost: workers,
			MaxConnsPerHost:     workers,
			IdleConnTimeout:     30 * time.Second,
		},
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	jobs := make(chan updEntry, len(need))
	for _, e := range need {
		jobs <- e
	}
	close(jobs)

	var (
		wg       sync.WaitGroup
		errMu    sync.Mutex
		firstErr error
	)
	setErr := func(err error) {
		errMu.Lock()
		if firstErr == nil {
			firstErr = err
			cancel()
		}
		errMu.Unlock()
	}

	nw := workers
	if len(need) < nw {
		nw = len(need)
	}
	for w := 0; w < nw; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for e := range jobs {
				if ctx.Err() != nil {
					return
				}
				dst := filepath.Join(pendingDir, filepath.FromSlash(e.Path))
				if err := os.MkdirAll(filepath.Dir(dst), 0755); err != nil {
					setErr(err)
					return
				}
				remote := filesURL + e.Hash
				if urlMode == "path" {
					remote = filesURL + strings.TrimPrefix(filepath.ToSlash(e.Path), "/")
				}
				if err := downloadToCtx(ctx, cli, remote, dst, e.Size, func(n int64) {
					upd.mu.Lock()
					upd.bytesDone += n
					upd.mu.Unlock()
				}); err != nil {
					_ = os.Remove(dst)
					if ctx.Err() == nil {
						setErr(fmt.Errorf("下载 %s 失败：%w", e.Path, err))
					}
					return
				}
				h, err := sha256File(dst)
				if err != nil || h != e.Hash {
					_ = os.Remove(dst)
					setErr(fmt.Errorf("%s 校验不通过（文件可能损坏，重试即可）", e.Path))
					return
				}
				upd.mu.Lock()
				upd.filesDone++
				upd.mu.Unlock()
			}
		}()
	}
	wg.Wait()
	if firstErr != nil {
		return firstErr
	}

	rels := make([]string, 0, len(need))
	for _, e := range need {
		rels = append(rels, e.Path)
	}
	plan := updPlan{
		Kind: kind, Version: sec.Version, Build: sec.Build, Files: rels,
		Created: time.Now().Format(time.RFC3339),
	}
	return writePlan(a, plan)
}

// runUpdate 只做"下载 + 校验 + 落成待应用计划"，**一个正在用的文件都不动**。
func (a *App) runUpdate(kind string, sec *updSection, root string, need []updEntry, total int64) error {
	if err := a.runUpdateStage(kind, sec, root, need); err != nil {
		return err
	}
	upd.mu.Lock()
	upd.phase = "ready"
	upd.pendingRestart = true
	if kind == "nav" {
		upd.navPendingRestart = true
	} else {
		upd.mapPendingRestart = true
	}
	upd.msg = "已下载完成，重启后生效"
	upd.mu.Unlock()
	return nil
}

// ---- 待应用计划（下载完 → 重启 → 退出后替换）----

type updPlan struct {
	Kind     string   `json:"kind"` // nav | map
	Version  string   `json:"version"`
	Build    string   `json:"build,omitempty"` // 清单里的内容指纹，落地后记进 state.json
	Files    []string `json:"files"`
	Created  string   `json:"created"`
	Attempts int      `json:"attempts"`
}

func pendingRoot(a *App) string { return filepath.Join(a.workDir, ".update", "pending") }

func planPath(a *App, kind string) string {
	return filepath.Join(pendingRoot(a), kind, "plan.json")
}

func writePlan(a *App, p updPlan) error {
	b, _ := json.MarshalIndent(p, "", "  ")
	return os.WriteFile(planPath(a, p.Kind), b, 0644)
}

func readPlan(a *App, kind string) (updPlan, bool) {
	var p updPlan
	b, err := os.ReadFile(planPath(a, kind))
	if err != nil {
		return p, false
	}
	if json.Unmarshal(b, &p) != nil || len(p.Files) == 0 {
		return p, false
	}
	return p, true
}

func listPlans(a *App) []updPlan {
	var out []updPlan
	for _, k := range []string{"nav", "tiles", "map"} {
		if p, ok := readPlan(a, k); ok {
			out = append(out, p)
		}
	}
	return out
}

func pendingKinds(a *App) (navPending, mapPending bool) {
	_, navPending = readPlan(a, "nav")
	_, m := readPlan(a, "map")
	_, t := readPlan(a, "tiles")
	mapPending = m || t
	return navPending, mapPending
}

func hasPending(a *App) bool { return len(listPlans(a)) > 0 }

// applyPending 把 plan 里的文件从 pending 搬到目标目录；有备份，失败回滚。
func applyPending(a *App, p updPlan) error {
	if p.Kind == "tiles" && len(p.Files) == 1 && p.Files[0] == "tiles.zip" {
		return applyTiles(a, p)
	}
	root := a.workDir
	if p.Kind == "map" || p.Kind == "tiles" {
		root = a.mapRoot()
	}
	srcDir := filepath.Join(pendingRoot(a), p.Kind)
	backupRoot := filepath.Join(a.workDir, ".update", "backup-"+time.Now().Format("20060102-150405")+"-"+p.Kind)

	done := make([]string, 0, len(p.Files))
	rollback := func() {
		for _, rel := range done {
			bk := filepath.Join(backupRoot, filepath.FromSlash(rel))
			dst := filepath.Join(root, filepath.FromSlash(rel))
			if _, err := os.Stat(bk); err == nil {
				_ = os.MkdirAll(filepath.Dir(dst), 0755)
				_ = copyFile(bk, dst)
			} else {
				_ = os.Remove(dst)
			}
		}
	}

	for _, rel := range p.Files {
		src := filepath.Join(srcDir, filepath.FromSlash(rel))
		dst := filepath.Join(root, filepath.FromSlash(rel))
		if err := os.MkdirAll(filepath.Dir(dst), 0755); err != nil {
			rollback()
			return err
		}
		if _, err := os.Stat(dst); err == nil {
			bk := filepath.Join(backupRoot, filepath.FromSlash(rel))
			if err := os.MkdirAll(filepath.Dir(bk), 0755); err != nil {
				rollback()
				return fmt.Errorf("创建备份目录失败：%w", err)
			}
			if err := copyFile(dst, bk); err != nil {
				rollback()
				return fmt.Errorf("备份 %s 失败：%w", rel, err)
			}
		}
		if err := replaceFile(src, dst); err != nil {
			rollback()
			return fmt.Errorf("写入 %s 失败：%w", rel, err)
		}
		done = append(done, rel)
	}

	_ = os.RemoveAll(srcDir)
	_ = os.Remove(pendingRoot(a))
	pruneUpdateBackups(a, 1)

	ap := readApplied(a)
	switch p.Kind {
	case "nav":
		ap.NavVersion = p.Version
		ap.NavBuild = p.Build
		upd.mu.Lock()
		upd.navLocal, upd.navReady = p.Version, false
		upd.navLocalBuild = p.Build
		upd.navPendingRestart = false
		upd.mu.Unlock()
	case "tiles":
		ap.TilesVersion = p.Version
		upd.mu.Lock()
		upd.tilesLocal, upd.tilesReady = p.Version, false
		upd.mu.Unlock()
	default:
		ap.MapVersion = p.Version
		upd.mu.Lock()
		upd.mapLocal, upd.mapReady = p.Version, false
		upd.mapPendingRestart = false
		upd.mapCanInstall = false
		upd.mu.Unlock()
	}
	ap.AppliedAt = time.Now().Format(time.RFC3339)
	ap.Pending = hasPending(a)
	upd.mu.Lock()
	upd.pendingRestart = ap.Pending
	if !ap.Pending {
		upd.navPendingRestart = false
		upd.mapPendingRestart = false
	}
	upd.mu.Unlock()
	writeApplied(a, ap)
	logToFile(a, fmt.Sprintf("[update] applied %s -> %s (%d files)", p.Kind, p.Version, len(p.Files)))
	return nil
}

// applyTiles 解压旧版瓦片整包 zip 并同盘符原子替换（向后兼容）。
func applyTiles(a *App, p updPlan) error {
	pendingZip := filepath.Join(pendingRoot(a), "tiles", "tiles.zip")
	mr := a.mapRoot()
	target := filepath.Join(mr, "assets", "tiles")
	// 临时解压与备份目录建在 mapRoot 同盘符下，避免跨盘符 os.Rename 触发 EXDEV
	tmp := filepath.Join(mr, ".tiles-new")
	_ = os.RemoveAll(tmp)
	if err := os.MkdirAll(tmp, 0755); err != nil {
		return err
	}
	n, err := unzipTo(pendingZip, tmp)
	if err != nil {
		_ = os.RemoveAll(tmp)
		return fmt.Errorf("解压瓦片包失败：%w", err)
	}
	if n == 0 {
		_ = os.RemoveAll(tmp)
		return fmt.Errorf("瓦片包是空的")
	}

	backup := filepath.Join(mr, ".tiles-old-"+time.Now().Format("20060102-150405"))
	hadOld := false
	if _, err := os.Stat(target); err == nil {
		if err := os.Rename(target, backup); err != nil {
			_ = os.RemoveAll(tmp)
			return fmt.Errorf("备份旧瓦片失败：%w", err)
		}
		hadOld = true
	} else {
		_ = os.MkdirAll(filepath.Dir(target), 0755)
	}
	if err := os.Rename(tmp, target); err != nil {
		if hadOld {
			_ = os.Rename(backup, target)
		}
		_ = os.RemoveAll(tmp)
		return fmt.Errorf("替换瓦片目录失败：%w", err)
	}
	if hadOld {
		_ = os.RemoveAll(backup)
	}

	_ = os.RemoveAll(filepath.Join(pendingRoot(a), "tiles"))
	_ = os.Remove(pendingRoot(a))

	ap := readApplied(a)
	ap.TilesVersion = p.Version
	ap.AppliedAt = time.Now().Format(time.RFC3339)
	ap.Pending = hasPending(a)
	writeApplied(a, ap)
	upd.mu.Lock()
	upd.tilesLocal, upd.tilesReady = p.Version, false
	upd.pendingRestart = ap.Pending
	upd.mu.Unlock()
	logToFile(a, fmt.Sprintf("[update] applied tiles -> %s (%d files)", p.Version, n))
	return nil
}

// unzipTo 解压到目标目录（拒绝越界路径，防 zip-slip）。
func unzipTo(zipPath, dst string) (int, error) {
	zr, err := zip.OpenReader(zipPath)
	if err != nil {
		return 0, err
	}
	defer zr.Close()
	n := 0
	for _, f := range zr.File {
		name := filepath.Clean(filepath.FromSlash(f.Name))
		if strings.HasPrefix(name, "..") || filepath.IsAbs(name) {
			return n, fmt.Errorf("压缩包里有非法路径：%s", f.Name)
		}
		full := filepath.Join(dst, name)
		if f.FileInfo().IsDir() {
			_ = os.MkdirAll(full, 0755)
			continue
		}
		if err := os.MkdirAll(filepath.Dir(full), 0755); err != nil {
			return n, err
		}
		rc, err := f.Open()
		if err != nil {
			return n, err
		}
		out, err := os.Create(full)
		if err != nil {
			rc.Close()
			return n, err
		}
		_, err = io.Copy(out, rc)
		out.Close()
		rc.Close()
		if err != nil {
			return n, err
		}
		n++
	}
	return n, nil
}

func applyPendingAll(a *App) error {
	for _, p := range listPlans(a) {
		if err := applyPending(a, p); err != nil {
			return err
		}
	}
	return nil
}

// waitProcessGone 等旧进程退出（退出后文件才不会被占用）。
func waitProcessGone(pid int, d time.Duration) bool {
	if pid <= 0 {
		return true
	}
	deadline := time.Now().Add(d)
	for time.Now().Before(deadline) {
		h, err := syscall.OpenProcess(syscall.PROCESS_QUERY_INFORMATION, false, uint32(pid))
		if err != nil {
			return true // 打不开 ＝ 已经没了
		}
		var code uint32
		err = syscall.GetExitCodeProcess(h, &code)
		syscall.CloseHandle(h)
		if err != nil || code != 259 { // 259 = STILL_ACTIVE
			return true
		}
		time.Sleep(200 * time.Millisecond)
	}
	return false
}

// spawnHelper 复制自身到 .update/upd.exe 并以助手模式启动：等旧进程退出 → 替换文件
// → 重新拉起界面。助手跑的是副本，所以 xnavi.exe 本身没有被占用，可以直接覆盖。
func spawnHelper(a *App, relaunch bool) error {
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	dir := filepath.Join(a.workDir, ".update")
	if err := os.MkdirAll(dir, 0755); err != nil {
		return err
	}
	helper := filepath.Join(dir, "upd.exe")
	_ = os.Remove(helper)
	if err := copyFile(exe, helper); err != nil {
		return err
	}
	args := []string{"--apply-update", fmt.Sprintf("--pid=%d", os.Getpid()), "--workdir=" + a.workDir}
	if relaunch {
		args = append(args, "--relaunch")
	}
	cmd := exec.Command(helper, args...)
	cmd.Dir = a.workDir
	cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: 0x00000008}
	return cmd.Start()
}

// runUpdateHelper 助手模式：--apply-update [--pid=N] [--relaunch]
func runUpdateHelper() (int, bool) {
	apply, relaunch, pid := false, false, 0
	for _, s := range os.Args[1:] {
		switch {
		case s == "--apply-update":
			apply = true
		case s == "--relaunch":
			relaunch = true
		case strings.HasPrefix(s, "--pid="):
			fmt.Sscanf(strings.TrimPrefix(s, "--pid="), "%d", &pid)
		}
	}
	if !apply {
		return 0, false
	}
	a := NewApp()
	if !waitProcessGone(pid, 60*time.Second) {
		logToFile(a, "[update] helper: 旧进程 60 秒未退出，继续尝试替换")
	}
	if err := applyPendingAll(a); err != nil {
		logToFile(a, "[update] helper: apply failed: "+err.Error())
	}
	if relaunch {
		exe, err := os.Executable()
		if err == nil {
			// 助手自己不是 xnavi.exe，目标路径固定
			target := filepath.Join(a.workDir, "xnavi.exe")
			if _, err := os.Stat(target); err != nil {
				target = exe
			}
			cmd := exec.Command(target)
			cmd.Dir = a.workDir
			cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: 0x00000008}
			_ = cmd.Start()
		}
	}
	return 0, true
}

func downloadTo(cli *http.Client, url, dst string, want int64, onBytes func(int64)) error {
	return downloadToCtx(context.Background(), cli, url, dst, want, onBytes)
}

func downloadToCtx(ctx context.Context, cli *http.Client, url, dst string, want int64, onBytes func(int64)) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return err
	}
	resp, err := cli.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	f, err := os.Create(dst)
	if err != nil {
		return err
	}
	defer f.Close()
	var got int64
	buf := make([]byte, 64*1024)
	for {
		n, err := resp.Body.Read(buf)
		if n > 0 {
			if _, werr := f.Write(buf[:n]); werr != nil {
				return werr
			}
			got += int64(n)
			if onBytes != nil {
				onBytes(int64(n))
			}
		}
		if err == io.EOF {
			break
		}
		if err != nil {
			return err
		}
	}
	if want > 0 && got != want {
		return fmt.Errorf("大小不符：期望 %d，实际 %d", want, got)
	}
	return nil
}

// replaceFile 先写临时文件再原子改名，避免"写一半断电"留下半个文件。
func replaceFile(src, dst string) error {
	tmp := dst + ".tmp"
	if err := copyFile(src, tmp); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	if err := os.Rename(tmp, dst); err != nil {
		// Windows 上目标存在时 Rename 会失败：先删再改
		if rmErr := os.Remove(dst); rmErr == nil {
			if err2 := os.Rename(tmp, dst); err2 == nil {
				return nil
			}
		}
		_ = os.Remove(tmp)
		return err
	}
	return nil
}

func copyFile(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.Create(dst)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		return err
	}
	return out.Close()
}

// UpdateState 界面轮询用。
func (a *App) UpdateState() map[string]any {
	upd.mu.Lock()
	snap := upd.snapshotLocked()
	upd.mu.Unlock()
	mr := a.mapRoot()
	fullLocal := hasLocalMap(mr)
	if !fullLocal {
		snap["mapLocal"] = ""
	} else if snap["mapLocal"] == "" {
		snap["mapLocal"] = "已安装"
	}
	navPending, mapPending := pendingKinds(a)
	snap["navPendingRestart"] = navPending
	snap["mapPendingRestart"] = mapPending
	snap["pendingRestart"] = navPending || mapPending || snap["pendingRestart"] == true
	snap["tilesInstalled"] = hasLocalTiles(mr)
	snap["mapInstalled"] = fullLocal
	return snap
}

func (s *updState) snapshotLocked() map[string]any {
	out := map[string]any{
		"busy": s.busy, "kind": s.kind, "phase": s.phase, "msg": s.msg,
		"error": s.errMsg, "checkError": s.checkErr,
		"bytesDone": s.bytesDone, "bytesTotal": s.bytesTotal,
		"filesDone": s.filesDone, "filesTotal": s.filesTotal,
		"navLocal": s.navLocal, "mapLocal": s.mapLocal,
		"navLocalBuild": s.navLocalBuild, "navRemoteBuild": s.navRemoteBuild,
		"tilesLocal": s.tilesLocal, "tilesReady": s.tilesReady,
		"navReady": s.navReady, "mapReady": s.mapReady,
		"mapCanInstall": s.mapCanInstall, "mapInstallBytes": s.mapInstallBytes,
		"pendingRestart":    s.pendingRestart,
		"navPendingRestart": s.navPendingRestart, "mapPendingRestart": s.mapPendingRestart,
		"base":    s.baseUsed,
		"version": appVersion,
	}
	if out["base"] == "" {
		out["base"] = updateBase(nil)
	}
	if s.man != nil {
		out["checkedAt"] = s.checkedAt.Format("2006-01-02 15:04")
		if s.man.Nav != nil {
			out["navVersion"] = s.man.Nav.Version
			out["navBuild"] = s.man.Nav.Build
			out["navNotes"] = s.man.Nav.Notes
			out["navBytes"] = s.man.Nav.Bytes
		}
		if s.man.Map != nil {
			out["mapVersion"] = s.man.Map.Version
			out["mapNotes"] = s.man.Map.Notes
			out["mapBytes"] = s.man.Map.Bytes
		}
		if s.man.Tiles != nil {
			out["tilesVersion"] = s.man.Tiles.Version
			out["tilesBytes"] = s.man.Tiles.totalBytes()
			out["tilesURL"] = s.man.Tiles.URL
		}
	}
	return out
}

// applyPendingExe 启动时收尾：上次把 xnavi.exe 换成了 .new/.old 的话，这里不再
// 需要做事（换名已完成），只清理残留的 .old 和多余的历史更新备份，避免目录里堆垃圾。
func applyPendingExe(a *App) {
	old := filepath.Join(a.workDir, "xnavi.exe.old")
	if _, err := os.Stat(old); err == nil {
		if err := os.Remove(old); err == nil {
			logToFile(a, "[update] cleaned previous xnavi.exe.old")
		}
	}
	pruneUpdateBackups(a, 1)
}

// pruneUpdateBackups 按 kind（nav/map/tiles）只保留最新 keep 份 .update/backup-* 目录。
func pruneUpdateBackups(a *App, keep int) {
	if a == nil || keep < 0 {
		return
	}
	updateDir := filepath.Join(a.workDir, ".update")
	entries, err := os.ReadDir(updateDir)
	if err != nil {
		return
	}
	byKind := make(map[string][]string)
	for _, e := range entries {
		if !e.IsDir() {
			continue
		}
		name := e.Name()
		if !strings.HasPrefix(name, "backup-") {
			continue
		}
		kind := "other"
		if idx := strings.LastIndex(name, "-"); idx >= 0 && idx+1 < len(name) {
			k := name[idx+1:]
			if k == "nav" || k == "map" || k == "tiles" {
				kind = k
			}
		}
		byKind[kind] = append(byKind[kind], name)
	}
	for _, list := range byKind {
		if len(list) <= keep {
			continue
		}
		sort.Strings(list)
		for _, old := range list[:len(list)-keep] {
			_ = os.RemoveAll(filepath.Join(updateDir, old))
		}
	}
}

// logToFile 更新日志追加到 GUI 日志，便于"反馈问题"带出去。
func logToFile(a *App, line string) {
	if a == nil {
		return
	}
	f, err := os.OpenFile(a.logPath, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0644)
	if err != nil {
		return
	}
	defer f.Close()
	fmt.Fprintf(f, "%s   %s\n", time.Now().Format("2006-01-02 15:04:05.000"), line)
}


// ---- 无界面自检（脚本与排查用）----
//
//	xnavi.exe --update-check            只检查，打印状态 JSON
//	xnavi.exe --update-apply=nav|map    检查并执行更新，打印结果 JSON
//
// 不改变正常启动路径；有任何 unknown 参数时照旧进界面。

func runUpdateCLI() (int, bool) {
	var check bool
	var applyKind, downloadKind string
	for _, a := range os.Args[1:] {
		switch {
		case a == "--update-check":
			check = true
		case strings.HasPrefix(a, "--update-apply="):
			applyKind = strings.TrimPrefix(a, "--update-apply=")
			check = true
		case strings.HasPrefix(a, "--update-download="):
			downloadKind = strings.TrimPrefix(a, "--update-download=")
			applyKind = downloadKind
			check = true
		}
	}
	stageOnly := downloadKind != ""
	if !check {
		return 0, false
	}

	a := NewApp()
	a.startup(nil)
	a.UpdateCheck()
	waitIdle := func(limit time.Duration) {
		deadline := time.Now().Add(limit)
		for time.Now().Before(deadline) {
			st := a.UpdateState()
			if st["busy"] == false && st["phase"] != "checking" {
				return
			}
			time.Sleep(120 * time.Millisecond)
		}
	}
	waitIdle(60 * time.Second)

	if applyKind != "" {
		a.UpdateStart(applyKind)
		time.Sleep(300 * time.Millisecond) // 等后台协程把 busy 置上，避免立刻就"看起来空闲"
		deadline := time.Now().Add(30 * time.Minute)
		for time.Now().Before(deadline) {
			st := a.UpdateState()
			if st["busy"] == false {
				ph := st["phase"]
				if ph == "done" || ph == "error" || ph == "idle" {
					break // idle = 已是最新，没有可下的
				}
			}
			time.Sleep(150 * time.Millisecond)
		}
	}
	// 下载完成后：--update-apply 立即落地；--update-download 只留待应用计划。
	// 判定看"有没有待应用计划"，不看本次检查是否成功——断网也能把已下好的应用掉。
	if applyKind != "" && !stageOnly && hasPending(a) {
		if err := applyPendingAll(a); err != nil {
			fmt.Println("apply error:", err.Error())
		}
	}
	b, _ := json.MarshalIndent(a.UpdateState(), "", "  ")
	fmt.Println(string(b))
	if st := a.UpdateState(); st["phase"] == "error" || st["checkError"] != "" {
		return 1, true
	}
	return 0, true
}

// bumpAttempts 计划尝试次数 +1；超过 3 次说明环境有问题（权限/被杀软拦），
// 不能再无限重启下去，交给调用方放弃。
func bumpAttempts(a *App) int {
	maxN := 0
	for _, p := range listPlans(a) {
		p.Attempts++
		if p.Attempts > maxN {
			maxN = p.Attempts
		}
		_ = writePlan(a, p)
	}
	return maxN
}

// abandonPending 放弃待应用更新（清掉计划与暂存文件），程序照常运行。
func abandonPending(a *App, why string) {
	_ = os.RemoveAll(pendingRoot(a))
	ap := readApplied(a)
	ap.Pending = false
	writeApplied(a, ap)
	logToFile(a, "[update] abandoned pending update: "+why)
}

// cleanupHelper 删掉上次留下的助手副本（正被占用就下次再说）。
func cleanupHelper(a *App) {
	_ = os.Remove(filepath.Join(a.workDir, ".update", "upd.exe"))
}

// compareVersion 比较语义化版本号（如 v4.0.0-rc2 < v4.0.0-rc3 < v4.0.0 < v4.0.1）。
// 返回 -1 (a < b)、0 (a == b)、1 (a > b)。
func compareVersion(a, b string) int {
	pa := parseSemver(a)
	pb := parseSemver(b)
	for i := 0; i < 3; i++ {
		if pa.nums[i] != pb.nums[i] {
			if pa.nums[i] < pb.nums[i] {
				return -1
			}
			return 1
		}
	}
	if pa.preRank != pb.preRank {
		if pa.preRank < pb.preRank {
			return -1
		}
		return 1
	}
	if pa.preNum != pb.preNum {
		if pa.preNum < pb.preNum {
			return -1
		}
		return 1
	}
	return 0
}

type parsedSemver struct {
	nums    [3]int
	preRank int // 0=alpha, 1=beta, 2=rc, 3=release
	preNum  int
}

func parseSemver(raw string) parsedSemver {
	s := strings.TrimSpace(strings.ToLower(raw))
	s = strings.TrimPrefix(s, "v")
	out := parsedSemver{preRank: 3}
	core, pre, hasPre := strings.Cut(s, "-")
	parts := strings.Split(core, ".")
	for i := 0; i < 3 && i < len(parts); i++ {
		var n int
		for _, ch := range parts[i] {
			if ch >= '0' && ch <= '9' {
				n = n*10 + int(ch-'0')
			} else {
				break
			}
		}
		out.nums[i] = n
	}
	if hasPre && pre != "" {
		switch {
		case strings.HasPrefix(pre, "alpha"):
			out.preRank = 0
		case strings.HasPrefix(pre, "beta"):
			out.preRank = 1
		case strings.HasPrefix(pre, "rc"):
			out.preRank = 2
		default:
			out.preRank = 1
		}
		for _, ch := range pre {
			if ch >= '0' && ch <= '9' {
				out.preNum = out.preNum*10 + int(ch-'0')
			}
		}
	}
	return out
}
