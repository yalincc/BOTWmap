// HTTP API：供在线地图页（https://botw.yalin.site/）跨域连接。
// 端点：GET /pos、GET/POST /target、POST /config、GET /rescan、GET /progress。
// 所有响应带 CORS 头 + Private Network Access 预检头（Chrome 对
// "公网 HTTPS 页面 → http://127.0.0.1" 的请求强制要求）。
// /rescan 只向状态机发信号（ds 文档 4.8），不自行开 goroutine 扫描。

package main

import (
	_ "embed"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// lastWebHitUnix 最近一次 /pos 被网页命中的时刻（v3.2.2 诊断）。
// webConnState 连接状态机：0=未连接/已断开, 1=已收到预检 OPTIONS, 2=已连接（收到 GET /pos）。
var (
	lastWebHitUnix atomic.Int64
	webConnState   atomic.Int32
	lastWebOrigMu  sync.Mutex
	lastWebOrigin  string
)

func webConnectionInfo() (connected bool, origin string) {
	ts := lastWebHitUnix.Load()
	connected = ts > 0 && time.Now().Unix()-ts <= 10
	lastWebOrigMu.Lock()
	origin = lastWebOrigin
	lastWebOrigMu.Unlock()
	return connected, origin
}

type targetT struct {
	Name string  `json:"name"`
	X    float64 `json:"x"`
	Y    float64 `json:"y"`
	Type string  `json:"type"`
	Ts   float64 `json:"ts"`
}

var (
	targetMu sync.Mutex
	target   *targetT
)

type configT struct {
	Cats       []string `json:"cats"`
	DoneFilter string   `json:"doneFilter"`
	ShowAreas  bool     `json:"showAreas"`
}

var (
	configMu sync.Mutex
	cfg      = defaultConfig()
)

func defaultConfig() configT {
	return configT{Cats: []string{"神庙", "希卡塔", "克洛格果实"}, DoneFilter: "all", ShowAreas: true}
}

func configPath() string {
	exe, _ := os.Executable()
	return filepath.Join(filepath.Dir(exe), "data", "map_config.json")
}

func loadConfig() {
	configMu.Lock()
	defer configMu.Unlock()
	cfg = defaultConfig()
	if buf, err := os.ReadFile(configPath()); err == nil {
		var c configT
		if json.Unmarshal(buf, &c) == nil {
			merged := defaultConfig()
			if c.Cats != nil {
				merged.Cats = c.Cats
			}
			if c.DoneFilter != "" {
				merged.DoneFilter = c.DoneFilter
			}
			merged.ShowAreas = c.ShowAreas
			cfg = merged
		}
	}
}

func saveConfig() {
	configMu.Lock()
	c := cfg
	configMu.Unlock()
	os.MkdirAll(filepath.Dir(configPath()), 0755)
	buf, _ := json.MarshalIndent(c, "", " ")
	os.WriteFile(configPath(), buf, 0644)
}

// corsHeaders 写入跨域 + PNA 头。
func corsHeaders(w http.ResponseWriter) {
	h := w.Header()
	h.Set("Access-Control-Allow-Origin", "*")
	h.Set("Access-Control-Allow-Private-Network", "true")
	h.Set("Cache-Control", "no-store")
}

func writeJSON(w http.ResponseWriter, obj any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	corsHeaders(w)
	buf, _ := json.Marshal(obj)
	w.Write(buf)
}

// lanURL 移动端局域网镜像 URL（支持 20s 懒刷新，切 Wi-Fi / 热点或开关 Clash TUN 无需重启核心）
var (
	lanURLMu        sync.Mutex
	lanURL          string
	lanURLTLS       bool
	lanURLUpdatedAt time.Time
)

const lanURLRefreshInterval = 20 * time.Second

func currentLanURL() string {
	lanURLMu.Lock()
	cur := lanURL
	stale := lanURLUpdatedAt.IsZero() || time.Since(lanURLUpdatedAt) >= lanURLRefreshInterval
	tlsMode := lanURLTLS
	if stale {
		// 先前移时间戳防并发请求重复刷新
		lanURLUpdatedAt = time.Now()
	}
	lanURLMu.Unlock()
	if !stale {
		return cur
	}
	next := makeLanURL(primaryPort, currentGame.Name(), tlsMode)
	lanURLMu.Lock()
	if next != "" {
		if next != lanURL && lanURL != "" {
			logInfo("[net] lanURL updated -> %s", next)
		}
		lanURL = next
	}
	res := lanURL
	lanURLMu.Unlock()
	return res
}

type server struct{}

// BOTWmap 资产候选位置（v3.0.2 局域网镜像：存在即接管 /botw/，缺失不影响核心导航）
// v3.1.0 排序（重要）：
//  1. exe 同目录 app/ —— 发布形态，引导页就是这么教用户的，必须最优先
//  2. cwd 相对 app/   —— 开发/命令行形态兜底
//     3~4. 上级目录 / 开发机绝对路径 —— 历史遗留，保留兼容
//
// 注意：候选 1 必须基于 os.Executable() 而不是进程 cwd——从快捷方式或任意目录启动时
// cwd ≠ exe 目录，只看 cwd 会出现"用户明明解压到 exe 同目录却仍找不到"的翻车。
var botwRoots = []string{
	`app`,
	`..\BOTWmap\app`,
	`..\..\BOTWmap\app`,
}

// 强校验本地离线地图目录（与 GUI 侧 updater.go 口径一致）：
// 防止残缺 app/（只有 index.html 无瓦片，或 0 字节坏包）被挂载到 /botw/ 导致手机扫码黑屏。
var (
	coreRequiredPackTiles = []string{
		"tiles_z4_5.pack",
		"tiles_z6.pack",
		"tiles_z7_0.pack",
		"tiles_z7_1.pack",
		"tiles_z7_2.pack",
		"tiles_z7_3.pack",
	}
	coreMinPackFileSize   int64 = 1 << 20
	coreMinTilesIdxSize   int64 = 1024
	coreMinMapCoreSize    int64 = 1024
	coreMinLooseWebpCount       = 9000
)

func coreFileAtLeast(p string, minSize int64) bool {
	st, err := os.Stat(p)
	return err == nil && !st.IsDir() && st.Size() >= minSize
}

func hasLocalMapDir(root string) bool {
	if root == "" {
		return false
	}
	if !coreFileAtLeast(filepath.Join(root, "index.html"), coreMinMapCoreSize) {
		return false
	}
	if !coreFileAtLeast(filepath.Join(root, "js", "map.js"), coreMinMapCoreSize) {
		return false
	}
	tilesDir := filepath.Join(root, "assets", "tiles")
	// 形态 1：新 .pack 形态
	if coreFileAtLeast(filepath.Join(tilesDir, "1_0_0.webp"), 1) &&
		coreFileAtLeast(filepath.Join(tilesDir, "tiles_idx.js"), coreMinTilesIdxSize) {
		allPacks := true
		for _, fn := range coreRequiredPackTiles {
			if !coreFileAtLeast(filepath.Join(tilesDir, fn), coreMinPackFileSize) {
				allPacks = false
				break
			}
		}
		if allPacks {
			return true
		}
	}
	// 形态 2：老整合包散装 .webp 形态（z1/z2 样本 + z4~z7 每层至少 1 张非空 .webp + 总数 >= 9000）
	if !coreFileAtLeast(filepath.Join(tilesDir, "1_0_0.webp"), 1) ||
		!coreFileAtLeast(filepath.Join(tilesDir, "2_0_0.webp"), 1) {
		return false
	}
	entries, err := os.ReadDir(tilesDir)
	if err != nil {
		return false
	}
	webpCount := 0
	var highLevels uint8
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
			if highLevels&bit == 0 && coreFileAtLeast(filepath.Join(tilesDir, name), 1) {
				highLevels |= bit
			}
		}
	}
	const wantHighLevels = (1 << 4) | (1 << 5) | (1 << 6) | (1 << 7)
	return webpCount >= coreMinLooseWebpCount && (highLevels&wantHighLevels) == wantHighLevels
}

// botwFS BOTWmap 静态文件处理器（StripPrefix "/botw"：/botw → 首页，相对路径资源照常）
// 惰性解析：见 resolveBotwFS（用户解压完 app/ 或修改 map_dir.txt 后 ≤2s 刷新即生效，无需重启 xnavi）
const botwFSCacheTTL = 2 * time.Second

var (
	botwFS          http.Handler
	botwFSRoot      string
	botwFSCheckedAt time.Time
	botwFSMu        sync.Mutex
)

// withStaticCacheHeaders 为本地 /botw/ 静态资源补充 HTTP 缓存头（对齐 TOTKnavi）：
// 瓦片目录缓存 7 天避免反复请求 core；HTML/JS/CSS/JSON 走 304 协商缓存确保更新及时生效。
func withStaticCacheHeaders(h http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p := strings.TrimPrefix(r.URL.Path, "/")
		if strings.HasPrefix(p, "assets/tiles/") {
			w.Header().Set("Cache-Control", "public, max-age=604800")
		} else {
			ext := strings.ToLower(filepath.Ext(p))
			if p == "" || ext == ".html" || ext == ".js" || ext == ".css" || ext == ".json" {
				w.Header().Set("Cache-Control", "no-cache")
			}
		}
		h.ServeHTTP(w, r)
	})
}

//go:embed mirror_fallback.html
var mirrorFallbackHTML string

// 内置手机镜像引导页：exe 旁无 app/ 时 / 与 /botw/ 返回此页（v3.1.0），
// 替代兜底 unknown endpoint 黑 JSON（终端用户手机扫码后至少知道缺什么、怎么补）。
// 编译进 exe，不依赖任何外部文件。
func writeMirrorFallback(w http.ResponseWriter) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	corsHeaders(w)
	w.Write([]byte(mirrorFallbackHTML))
}

// exeDirApp 返回 exe 所在目录下的 app/ 路径（引导页承诺的位置）。
func exeDirApp() string {
	if exe, err := os.Executable(); err == nil {
		if real, err2 := filepath.EvalSymlinks(exe); err2 == nil {
			exe = real
		}
		return filepath.Join(filepath.Dir(exe), "app")
	}
	return ""
}

// customMapDir 读取 exe 同目录的 map_dir.txt（GUI「连接」tab 设置的自定义离线地图目录）。
func customMapDir() string {
	exe, err := os.Executable()
	if err != nil {
		return ""
	}
	if real, err2 := filepath.EvalSymlinks(exe); err2 == nil {
		exe = real
	}
	b, err := os.ReadFile(filepath.Join(filepath.Dir(exe), "map_dir.txt"))
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(b))
}

// resolveBotwFS 返回本地地图静态处理器；没有就返回 nil（调用方回落到引导页）。
// 对齐 TOTKmap（totknavi-rc）：HTTP 热路径只做轻量的「目录 + index.html 存在」校验，
// 绝不在每次静态资源请求时重跑 hasLocalMapDir 扫描 9,000+ 张散装瓦片导致磁盘 I/O 飙升；
// 完整瓦片完整性校验只在 GUI 侧低频入口（启动/检查更新/诊断/打开浮窗前）执行。
func resolveBotwFS() http.Handler {
	botwFSMu.Lock()
	defer botwFSMu.Unlock()

	if botwFS != nil && time.Since(botwFSCheckedAt) < botwFSCacheTTL {
		return botwFS
	}

	cands := make([]string, 0, len(botwRoots)+2)
	if custom := customMapDir(); custom != "" {
		cands = append(cands, custom) // 最高优先：用户自定义离线地图目录
	}
	if p := exeDirApp(); p != "" {
		cands = append(cands, p) // 其次：exe 同目录 app/
	}
	cands = append(cands, botwRoots...)
	for _, c := range cands {
		if abs, err := filepath.Abs(c); err == nil {
			c = abs
		}
		if fi, err := os.Stat(c); err == nil && fi.IsDir() {
			if idx, idxErr := os.Stat(filepath.Join(c, "index.html")); idxErr == nil && !idx.IsDir() {
				botwFSCheckedAt = time.Now()
				if botwFS != nil && strings.EqualFold(botwFSRoot, c) {
					return botwFS
				}
				botwFS = http.StripPrefix("/botw", withStaticCacheHeaders(http.FileServer(http.Dir(c))))
				botwFSRoot = c
				logInfo("BOTWmap assets mounted: %s", c)
				return botwFS
			}
		}
	}
	botwFS = nil
	botwFSRoot = ""
	botwFSCheckedAt = time.Time{}
	return nil
}

func init() {
	// 预热：启动时挂载则打印日志；未挂载不打印（每次请求都会重试，不吵启动日志）
	resolveBotwFS()
}

func (s *server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	path := r.URL.Path
	if path == "" {
		path = "/"
	}
	if r.Method == http.MethodOptions {
		if orig := r.Header.Get("Origin"); orig != "" && webConnState.CompareAndSwap(0, 1) {
			logInfo("preflight OPTIONS from %s (waiting GET /pos)", orig)
		}
		w.Header().Set("Access-Control-Allow-Origin", "*")
		w.Header().Set("Access-Control-Allow-Private-Network", "true")
		w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type")
		w.WriteHeader(http.StatusOK)
		return
	}

	// 根路径（手机用户最自然的动作是只输 IP:端口）→ 有 app/ 302 跳镜像入口；
	// 无 app/ 直接返回内置引导页（v3.1.0，替代 unknown endpoint）
	isBotwPath := path == "/botw" || strings.HasPrefix(path, "/botw/")
	if path == "/" || isBotwPath {
		fs := resolveBotwFS()
		if fs == nil {
			writeMirrorFallback(w)
			return
		}
		if path == "/" {
			http.Redirect(w, r, "/botw/?follow=1&game=botw", http.StatusFound)
			return
		}
		fs.ServeHTTP(w, r)
		return
	}

	switch path {
	case "/pos":
		s.handlePos(w, r)
	case "/target":
		if r.Method == http.MethodPost {
			s.handleTargetPost(w, r)
		} else {
			writeJSON(w, map[string]any{"ok": false})
		}
	case "/config":
		if r.Method == http.MethodPost {
			s.handleConfigPost(w, r)
		} else {
			configMu.Lock()
			c := cfg
			configMu.Unlock()
			writeJSON(w, c)
		}
	case "/control":
		s.handleControl(w, r)
	case "/save-dirs":
		s.handleSaveDirs(w, r)
	case "/processes":
		s.handleProcesses(w, r)
	case "/ui-prefs":
		s.handleUiPrefs(w, r)
	case "/deep-scan":
		s.handleDeepScan(w, r)
	case "/rescan":
		if r.Method == http.MethodGet {
			q := r.URL.Query()
			xs, zs := q.Get("x"), q.Get("z")
			if xs != "" && zs != "" {
				var x, z float64
				if _, err1 := fmt.Sscanf(xs, "%f", &x); err1 == nil {
					if _, err2 := fmt.Sscanf(zs, "%f", &z); err2 == nil {
						requestRescanWithTarget(float32(x), float32(z))
						logInfo("/rescan manual target: (%.1f, %.1f)", x, z)
						writeJSON(w, map[string]any{"started": true, "manual": true, "x": x, "z": z})
						return
					}
				}
			}
			requestRescan() // 只发信号，状态机下一个 tick 处理
			writeJSON(w, map[string]any{"started": true})
		} else {
			writeJSON(w, map[string]any{"ok": false})
		}
	case "/progress":
		s.handleProgress(w, r)
	case "/save":
		s.handleSaveDownload(w, r)
	case "/open-save":
		s.handleOpenSave(w, r)
	case "/save-override":
		if r.Method == http.MethodPost {
			s.handleSaveOverride(w, r)
		} else {
			writeJSON(w, map[string]any{"ok": false})
		}
	default:
		writeJSON(w, map[string]any{"ok": false, "error": "unknown endpoint"})
	}
}

// handleSaveDownload 将当前生效的 game_data.sav 二进制数据直传给前端进行全量探索度同步。
func (s *server) handleSaveDownload(w http.ResponseWriter, r *http.Request) {
	corsHeaders(w)
	if r.Method == http.MethodOptions {
		return
	}
	savePath := currentSavePath()
	if savePath == "" {
		http.Error(w, "no active save found", http.StatusNotFound)
		return
	}
	data, err := readFileShared(savePath)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Disposition", "attachment; filename=\"game_data.sav\"")
	w.Header().Set("X-Save-Path", savePath)
	w.Write(data)
}

func (s *server) handleOpenSave(w http.ResponseWriter, r *http.Request) {
	savePath := currentSavePath()
	if savePath == "" {
		writeJSON(w, map[string]any{"ok": false, "error": "暂无生效的存档"})
		return
	}
	err := openSaveLocation(savePath)
	if err != nil {
		writeJSON(w, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	writeJSON(w, map[string]any{"ok": true, "path": savePath})
}

func (s *server) handleSaveOverride(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Path  string `json:"path"`
		Clear bool   `json:"clear"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	if req.Clear || req.Path == "" {
		setSavageWindSaveDirOverride("")
		setCemuSaveDirOverride("")
		setRyujinxSaveDirOverride("")
		setEdenSaveDirOverride("")
		if progress != nil {
			progress.refresh()
		}
		logInfo("/save-override: restored auto detection")
		writeJSON(w, map[string]any{"ok": true, "cleared": true})
		return
	}
	p := currentPlatform()
	platName := ""
	if p != nil {
		platName = p.Name()
	}
	applySaveOverride(platName, req.Path)
	if progress != nil {
		progress.refresh()
	}
	logInfo("/save-override: applied %s", req.Path)
	writeJSON(w, map[string]any{"ok": true, "path": req.Path})
}

func applySaveOverride(platName, path string) {
	switch platName {
	case "Cemu":
		setCemuSaveDirOverride(path)
	case "Ryujinx":
		setRyujinxSaveDirOverride(path)
	case "Eden":
		setEdenSaveDirOverride(path)
	default:
		lower := strings.ToLower(path)
		if strings.Contains(lower, "00050000") || strings.Contains(lower, "cemu") {
			setCemuSaveDirOverride(path)
		} else if strings.Contains(lower, "bis") || strings.Contains(lower, "ryujinx") {
			setRyujinxSaveDirOverride(path)
		} else if strings.Contains(lower, "nand") || strings.Contains(lower, "eden") || strings.Contains(lower, "yuzu") {
			setEdenSaveDirOverride(path)
		} else {
			setCemuSaveDirOverride(path)
			setRyujinxSaveDirOverride(path)
			setEdenSaveDirOverride(path)
		}
	}
}

func (s *server) handlePos(w http.ResponseWriter, r *http.Request) {
	state.mu.RLock()
	gameOK := state.ok
	payload := map[string]any{
		"ok":       state.ok,
		"app":      "xnavi", // 身份指纹（PLAN-PORT-FAILOVER）：网页据此认出本服务，跳过占用端口的无关程序
		"ver":      CoreVersion,
		"game":     currentGame.Name(),
		"gx":       state.gx,
		"gy":       state.gy,
		"gz":       state.gz,
		"mx":       state.mx,
		"my":       state.my,
		"layer":    state.layer,
		"age":      state.age,
		"verified": state.verified,
		"copies":   state.copies,
		"source":   state.source,
		"gameVer":  CoreVersion,
		"hasCam":   state.hasCam, // 本帧是否有真实相机角（pc 版短暂缺失时网页沿用上次）
	}
	if state.hasCam {
		payload["camFacing"] = state.camFacing
	}
	state.mu.RUnlock()
	// 必须在释放 state.mu.RLock() 后再调查询函数（内部可能再次 RLock），
	// 否则与定位线程的 state.mu.Lock() 并发时会触发 Go sync.RWMutex 递归读锁死锁。
	payload["emuVer"] = emulatorExeVersion()
	payload["key"] = selectedKeyID()     // 当前钥匙：savagewind/cemu/eden/ryujinx
	payload["family"] = selectedFamily() // emu | pc —— 网页按这个决定"要不要视野扇形"
	if gameOK {
		lastWebHitUnix.Store(time.Now().Unix())
		orig := r.Header.Get("Origin")
		if orig == "" {
			orig = "direct"
		}
		lastWebOrigMu.Lock()
		lastWebOrigin = orig
		lastWebOrigMu.Unlock()
		if webConnState.Swap(2) != 2 {
			logInfo("connected (origin=%s)", orig)
		}
	}
	targetMu.Lock()
	payload["target"] = target
	targetMu.Unlock()
	configMu.Lock()
	payload["config"] = cfg
	configMu.Unlock()
	if progress != nil {
		_, _, gen := progressFor().snapshot()
		payload["progressGen"] = gen
		if pok, psum := progressSummarize(); pok {
			payload["save"] = psum["save"]
			payload["saveSource"] = psum["saveSource"]
			payload["saveKey"] = psum["saveKey"]
			payload["hardMode"] = psum["hardMode"]
			payload["saveMode"] = psum["saveMode"]
			payload["saveMtime"] = psum["saveMtime"]
			payload["playtime"] = psum["playtime"]
			payload["koroks"] = psum["koroks"]
		}
	}
	payload["lanUrl"] = currentLanURL()
	payload["uiPrefsGen"] = getUiPrefsGen()
	writeJSON(w, payload)
}

func (s *server) handleDeepScan(w http.ResponseWriter, r *http.Request) {
	corsHeaders(w)
	if r.Method == http.MethodOptions {
		return
	}
	var req struct {
		X float32 `json:"x"`
		Y float32 `json:"y"`
		Z float32 `json:"z"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)
	switch selectedKeyID() {
	case "cemu":
		triggerCemuDeepScan()
	default:
		if req.X != 0 || req.Z != 0 {
			requestRescanWithTarget(req.X, req.Z)
		} else {
			requestRescan()
		}
	}
	writeJSON(w, map[string]any{"ok": true})
}

// handleProgress 返回当前游戏的收集进度：
//   - BOTW（Cemu/Ryujinx）：done_hash + 神庙坐标点表（progress_points.json 口径）
//
// 参考表缺失或尚无存档时返回 503，前端据此降级到本地/静态路径。
// 存档隔离：watcher 只读自家存档文件名（game_data.sav）。
func (s *server) handleProgress(w http.ResponseWriter, r *http.Request) {
	pw := progressFor()
	if pw == nil {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		corsHeaders(w)
		w.WriteHeader(http.StatusServiceUnavailable)
		w.Write([]byte(`{"ok":false}`))
		return
	}
	ok, body, _ := pw.snapshot()
	if !ok || len(body) == 0 {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		corsHeaders(w)
		w.WriteHeader(http.StatusServiceUnavailable)
		w.Write([]byte(`{"ok":false}`))
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	corsHeaders(w)
	w.Write(body)
}

func (s *server) handleTargetPost(w http.ResponseWriter, r *http.Request) {
	var obj map[string]any
	if err := json.NewDecoder(r.Body).Decode(&obj); err != nil {
		obj = map[string]any{}
	}
	if clear, _ := obj["clear"].(bool); clear {
		clearTarget()
		writeJSON(w, map[string]any{"ok": true, "target": nil})
		return
	}
	t := &targetT{
		Name: str(obj["name"]),
		X:    flt(obj["x"]),
		Y:    flt(obj["y"]),
		Type: str(obj["type"]),
		Ts:   float64(time.Now().UnixNano()) / 1e9,
	}
	setTarget(t)
	writeJSON(w, map[string]any{"ok": true, "target": t})
}

func (s *server) handleConfigPost(w http.ResponseWriter, r *http.Request) {
	var obj map[string]any
	if err := json.NewDecoder(r.Body).Decode(&obj); err != nil {
		obj = map[string]any{}
	}
	configMu.Lock()
	if v, ok := obj["cats"].([]any); ok {
		var cats []string
		for _, c := range v {
			if s, ok := c.(string); ok {
				cats = append(cats, s)
			}
		}
		if cats != nil {
			cfg.Cats = cats
		}
	}
	if v, ok := obj["doneFilter"].(string); ok && v != "" {
		cfg.DoneFilter = v
	}
	if v, ok := obj["showAreas"].(bool); ok {
		cfg.ShowAreas = v
	}
	c := cfg
	configMu.Unlock()
	saveConfig()
	logInfo("cats=%d doneFilter=%s showAreas=%v", len(c.Cats), c.DoneFilter, c.ShowAreas)
	writeJSON(w, map[string]any{"ok": true, "config": c})
}

func str(v any) string {
	if s, ok := v.(string); ok {
		return s
	}
	return ""
}

func flt(v any) float64 {
	switch n := v.(type) {
	case float64:
		return n
	case float32:
		return float64(n)
	case int:
		return float64(n)
	}
	return 0
}
