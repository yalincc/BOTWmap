// xnavi — BOTW 定位导航程序（单一状态机，双平台）。
//
// 用途：在本地为在线互动地图提供实时角色追踪：
//   BOTW https://botw.yalin.site/
// 原理：读模拟器进程内存定位玩家坐标 → HTTP API（127.0.0.1:8766）
// → 在线地图页跨域连接显示红点/轨迹/导航。
//
// 平台：auto（默认，Ryujinx 优先）| ryujinx | cemu —— 内存布局/字节序/存档
// 差异全部由平台驱动隔离；游戏：auto（默认）| botw —— 坐标语义/存档/
// 进度差异由游戏适配层隔离；定位核心（watch.go 单一状态机）不感知平台。
// （TOTK 已于 2026-10-02 拆分到 TOTKmap/live-go 独立工程，见交接文档。）
//
// 用法：xnavi.exe [port] [--no-open] [--no-save] [--emu=auto|ryujinx|cemu]
//                [--game=auto|botw] [--save-dir=...] [--dump]

package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"time"
)

// locateMode 定位方式：auto（默认，内存扫描）| mod-inject（Eden 模组注入信标）。
// 可由 --locate 显式指定，或从同目录 xnavi-gui-config.json 的 locateMode 字段读取。
var locateMode = "auto"

// readLocateModeConfig 从 GUI 配置文件读取定位方式（core 与 GUI 同目录运行）。
func readLocateModeConfig() string {
	buf, err := os.ReadFile("xnavi-gui-config.json")
	if err != nil {
		return ""
	}
	var c struct {
		LocateMode string `json:"locateMode"`
	}
	if json.Unmarshal(buf, &c) != nil {
		return ""
	}
	return c.LocateMode
}

func main() {
	enableLogTimestamps()
	primaryPort = 8766 // 实际主端口由 listenOwnedPorts 回填（8766 被占时顺延）
	multiInst := false
	for _, a := range os.Args[1:] {
		if a == "--multi" {
			multiInst = true
			break
		}
	}
	// 单实例锁：防多开（与 xnavi-pc 共用同一互斥锁，避免双开抢端口/轮询）。
	// 已有实例（含残留）时本实例直接退出，提示用户先关旧实例（--multi 可跳过）。
	if !multiInst && !acquireSingleInstance("Local\\xnavi-core-v3") {
		fmt.Println("  !! 已有 xnavi 实例在运行（可能是残留进程），本实例退出；")
		fmt.Println("  !! 请先关闭旧实例（任务管理器结束 xnavi-core.exe / xnavi-pc.exe），再点开始定位")
		return
	}
	port := 8766
	autoOpen := true
	useSave := true
	emu := "auto"
	gameName := "auto"
	locateExplicit := false
	dump := false
	tlsMode := false // --tls：8766 起 HTTPS 双协议（v3.1.0，手机镜像页防息屏）
	certDir := "certs"
	for _, a := range os.Args[1:] {
		switch {
		case a == "--no-open":
			autoOpen = false
		case a == "--multi":
			// 已在 main 开头处理
		case a == "--no-save":
			useSave = false
		case a == "--dump":
			dump = true
		case a == "--debug":
			debugProbe.Store(true) // 进程枚举诊断（S2b 合并后 SW 钥匙共用这个开关）
		case a == "--autostart":
			// 命令行调试用：默认不开定位（Q3），加这个参数启动即开。
			locateEnabled.Store(true)
		case a == "--tls":
			tlsMode = true
		case strings.HasPrefix(a, "--tls-cert-dir="):
			certDir = strings.TrimPrefix(a, "--tls-cert-dir=")
		case strings.HasPrefix(a, "--emu="):
			emu = strings.TrimPrefix(a, "--emu=")
		case strings.HasPrefix(a, "--game="):
			gameName = strings.TrimPrefix(a, "--game=")
		case strings.HasPrefix(a, "--locate="):
			locateMode = strings.TrimPrefix(a, "--locate=")
			locateExplicit = true
		case strings.HasPrefix(a, "--save-dir="):
			// v3.0.0 通用存档路径已弃用（跨平台污染），改平台独立 --*-save-dir
		case strings.HasPrefix(a, "--cemu-save-dir="):
			setCemuSaveDirOverride(strings.TrimPrefix(a, "--cemu-save-dir="))
		case strings.HasPrefix(a, "--ryujinx-save-dir="):
			setRyujinxSaveDirOverride(strings.TrimPrefix(a, "--ryujinx-save-dir="))
		case strings.HasPrefix(a, "--eden-save-dir="):
			setEdenSaveDirOverride(strings.TrimPrefix(a, "--eden-save-dir="))
		case strings.HasPrefix(a, "--"):
			// ignore
		default:
			if n, err := strconv.Atoi(a); err == nil {
				port = n
			}
		}
	}

	// 平台选择：显式指定 or 自动探测（先全平台选，再按实际进程切换）
	var rp ryujinxPlatform
	var cp cemuPlatform
	var ep edenPlatform
	switch emu {
	case "ryujinx":
		setPlatform(&rp)
	case "cemu":
		setPlatform(&cp)
	case "eden":
		setPlatform(&ep)
	default: // auto
		// 游戏感知选择：优先"进程在跑且已加载游戏大块内存（≥256MB）"的平台，
		// 解决 Ryujinx 进程活着但游戏已关时启动永远选不中 Cemu 的问题；
		// 都没加载游戏则退回按进程存在选（Ryujinx 优先），后续状态机 0 块检测会再切。
		setAutoPlatform(true)
		switch {
		case rp.Attach() && len(rp.Blocks(256.0)) > 0:
			setPlatform(&rp)
		case cp.Attach() && len(cp.Blocks(256.0)) > 0:
			setPlatform(&cp)
		case ep.Attach() && len(ep.Blocks(256.0)) > 0:
			setPlatform(&ep)
		case rp.Attach():
			setPlatform(&rp)
		case cp.Attach():
			setPlatform(&cp)
		case ep.Attach():
			setPlatform(&ep)
		default:
			setPlatform(&rp) // 都没在跑：默认 Ryujinx，状态机等它出现
		}
	}

	// 游戏选择：xnavi 只服务 BOTW（TOTK 已移交 live-go），仍接受显式 --game=botw。
	switch gameName {
	case "botw":
		logInfo("explicit: botw")
		currentGame = &gameBotw{}
	default:
		currentGame = detectGame(currentPlatform())
	}

	setConsoleTitle("xnavi " + CoreVersion + " · " + strings.ToUpper(currentGame.Name()) + " Live")

	fmt.Println("=" + strings.Repeat("=", 61))
	fmt.Printf(" xnavi %s · %s live - auto locating player position\n", CoreVersion, strings.ToUpper(currentGame.Name()))
	fmt.Println("=" + strings.Repeat("=", 61))

	if !useSave {
		useSaveScan = false
	}

	// ---- --dump 诊断模式：只打印内存信息与定位结果，不启服务 ----
	if dump {
		dumpDiagnostics()
		return
	}

	loadConfig()
	if !locateExplicit {
		if m := readLocateModeConfig(); m != "" {
			locateMode = m
		}
	}
	if locateMode == "mod-inject" {
		logInfo("定位方式：模组注入（Eden 信标）")
	} else {
		logInfo("定位方式：内存探测")
	}
	// 进度 watcher：BOTW 只认 game_data.sav
	// （TOTK 的 progress.sav 口径已随 TOTK 一并移交 live-go）
	progress = newProgressWatcher()
	go progress.loop()

	// 服务器先于定位启动（踩坑固化：网页端要能第一时间连上）。
	// v3.2.2 端口自愈（PLAN-PORT-FAILOVER）：独占绑定 + 端口池 port..port+4。
	// 背景：Windows 默认允许双重绑定——8766 被残留程序（navicemu/旧版 core）占用时
	// Listen 仍"成功"，但连接全被先占者收走，表现为"定位正常、地图永远离线"且零报错。
	// 独占绑定（SO_EXCLUSIVEADDRUSE）让冲突变成真实报错，自动顺延下一个端口。
	tlsCfg := loadTLSCfgIfEnabled(tlsMode, certDir)
	if tlsCfg == nil {
		tlsMode = false // 证书缺失降级 http（定位照常，防息屏不可用）
	}
	owned, skipped, loopbackOnly := listenOwnedPorts(port, tlsCfg)
	if len(owned) == 0 {
		primaryPort = 0
		port = 0
		fmt.Printf("  !! HTTP 监听全部失败（含 127.0.0.1 动态端口）：GUI 无法连接控制核心，定位不会启动\n")
		fmt.Println("  !! 排查：检查防火墙/安全软件拦截，或管理员运行 netsh interface ipv4 show excludedportrange protocol=tcp")
	} else {
		port = owned[0] // 主端口 = 实际绑定端口（可能为 L3 动态回环端口）
		primaryPort = port
		if loopbackOnly {
			logInfo("HTTP 已降级到本机回环 127.0.0.1:%d（固定端口或通配绑定失败，局域网镜像暂不可用）", port)
		}
		if tlsCfg != nil {
			fmt.Printf("  API -> https://127.0.0.1:%d/pos (http + https dual mode)\n", port)
		} else {
			fmt.Printf("  API -> http://127.0.0.1:%d/pos\n", port)
		}
		if len(skipped) > 0 {
			logInfo("owned ports: %s  (跳过: %s)", joinPorts(owned), joinPorts(skipped))
		} else {
			logInfo("owned ports: %s", joinPorts(owned))
		}
	}
	lanURLMu.Lock()
	lanURLTLS = tlsMode
	if primaryPort > 0 && !loopbackOnly {
		lanURL = makeLanURL(port, currentGame.Name(), tlsMode) // 手机镜像 URL（/pos.lanUrl 供网页二维码面板读取）
	} else {
		lanURL = ""
	}
	lanURLUpdatedAt = time.Now()
	lanURLMu.Unlock()

	// 单一状态机：唯一写 lock.addr 的 goroutine
	go stateMachine()
	go statusLoop()

	time.Sleep(500 * time.Millisecond)

	state.mu.RLock()
	st, _ := json.Marshal(map[string]any{
		"ok": state.ok, "gx": state.gx, "gy": state.gy, "gz": state.gz,
		"mx": state.mx, "my": state.my, "layer": state.layer,
		"age": state.age, "verified": state.verified, "copies": state.copies,
		"source": state.source,
	})
	state.mu.RUnlock()
	fmt.Println("")
	fmt.Printf("  serving -> %s\n", st)
	fmt.Printf("  live map -> %s\n", currentGame.MapURL())
	// v3.0.2 移动端镜像入口：手机/iPad 同一 WiFi 打开下列任一地址即可跟随红点+导航
	// v3.1.0：tls 模式横幅输出 https（与 /pos.lanUrl 一致，避免误导）
	scheme := "http"
	if tlsMode {
		scheme = "https"
	}
	for _, ip := range lanIPv4s() {
		fmt.Printf("  LAN -> %s://%s:%d/botw/?follow=1&game=%s\n", scheme, ip, port, currentGame.Name())
	}
	fmt.Println("  (Ctrl+C to stop)")

	if autoOpen {
		openBrowser(currentGame.MapURL())
	}

	select {}
}

// detectGame 自动识别当前游戏（--game=auto）。
// xnavi 只服务 BOTW，此函数用于确认当前运行的游戏确实是 BOTW：
//  1. 窗口标题判定（Q8 主判定）：模拟器自报的硬标识，零内存扫描；
//     若识别到 TOTK，明确提示用户改用 live-go（TOTKmap 项目）。
//  2. 内存感知（重试 3 次）：BOTW 任一已知偏移读出合法坐标 → BOTW。
//     读数有瞬时性（传送/加载瞬间全 invalid），一次失败不能下结论。
func detectGame(p Platform) Game {
	if p != nil && p.Attach() {
		h := p.Handle()
		for attempt := 0; attempt < 3; attempt++ {
			if attempt > 0 {
				time.Sleep(time.Second)
			}
			// 0) 窗口标题判定（Q8 主判定）：模拟器自报的硬标识，零内存扫描
			if game := detectGameByTitle(p.PID()); game != "" {
				if game == "totk" {
					// xnavi 只服务 BOTW；检测到 TOTK 就明确提示，
					// 免得用户对着一个永远锁不上的界面找原因
					logInfo("检测到 TOTK：本程序只服务 BOTW，TOTK 请改用 live-go（TOTKmap 项目）")
				} else {
					logInfo("auto-detected: botw (window title TID)")
					return &gameBotw{}
				}
			}
			blks := p.Blocks(256.0)
			if len(blks) == 0 {
				continue
			}
			// BOTW：任一已知偏移读出合法坐标 → BOTW
			gb := &gameBotw{}
			botwOffs := []uintptr{0xA77FCBBC, 0x1055300C, 0xC1F8BF4}
			for _, blk := range blks {
				for _, off := range botwOffs {
					if d := gb.DecodeAt(h, blk.Base+off); d != nil {
						logInfo("auto-detected: botw (fixed offset live @0x%X)", blk.Base+off)
						return gb
					}
				}
			}
		}
	}
	// xnavi 只服务 BOTW，不再做"存档兜底猜游戏"——那套逻辑当初是为了在
	// BOTW / TOTK 之间做选择，现在没有第二个游戏可选了。
	logInfo("auto-detected: botw (default)")
	return &gameBotw{}
}

// dumpDiagnostics 打印当前平台进程/内存/定位诊断信息（联调用，不开服务器）。
func dumpDiagnostics() {
	p := currentPlatform()
	if p == nil {
		logInfo("no platform selected")
		return
	}
	if !p.Attach() {
		logInfo("emulator not running - nothing to dump")
		return
	}
	h := p.Handle()
	logInfo("platform: %s pid=%d", p.Name(), p.PID())
	fmt.Println("  --- memory blocks (committed RW, >=16MB) ---")
	blocks := p.Blocks(16.0)
	for _, b := range blocks {
		fmt.Printf("    block 0x%012X  %8.0f MB\n", b.Base, float64(b.Size)/1048576.0)
	}
	anchor, anchorSize := p.LargestBlock(0)
	logInfo("anchor (largest block) = 0x%012X  (%8.0f MB)", anchor, float64(anchorSize)/1048576.0)

	// Cemu 特有：memory_base 反推 + 社区链探针
	if p.Name() == "Cemu" {
		base, mem2, ok := findCemuBase(h)
		if !ok {
			logInfo("memory_base NOT found (chains skipped; structural scan still works)")
		} else {
			logInfo("memory_base = 0x%012X  MEM2 host = 0x%012X", base, mem2)
			for _, c := range cemuChains {
				va, rok := resolveChain(h, base, c)
				if rok {
					logInfo("chain %-8s resolve OK  actor=0x%012X (host 0x%012X)", c.Name, va, base+va)
				} else {
					logInfo("chain %-8s resolve failed", c.Name)
				}
			}
			if res := chainLocate(h, base); res != nil {
				logInfo("chainLocate -> slot 0x%012X mem=(%.1f, %.1f, %.1f)",
					res.Addr, res.Hud[0], res.Hud[1], res.Hud[2])
			} else {
				logInfo("chainLocate: no slot candidate")
			}
		}
	}

	// 结构扫描 top 组
	logInfo("structural scan (top groups) ...")
	big := p.Blocks(minBlockMB)
	hits := structuralScan(h, big, nil)
	if len(hits) > 0 {
		groups, _ := groupAndRank(h, hits)
		for i := 0; i < len(groups) && i < 10; i++ {
			g := groups[i]
			fmt.Printf("    copies=%d struct=%d  mem=(%.1f, %.1f, %.1f)  ex0x%012X\n",
				g.Copies, g.Struct, g.X, g.Y, g.Z, g.Addrs[0])
		}
	} else {
		logInfo("no structural candidates")
	}

	// remembered offsets 当前是否可用（锚 = 最大块）
	if anchor != 0 {
		for _, o := range loadOffsets() {
			if d := decodeTripleAt(h, anchor+o); d != nil {
				logInfo("known offset 0x%012X -> mem=(%.1f, %.1f, %.1f)", o, d[0], d[1], d[2])
			} else {
				logInfo("known offset 0x%012X -> unreadable", o)
			}
		}
	}
	logInfo("done")
}

func openBrowser(url string) {
	cmd := exec.Command("rundll32", "url.dll,FileProtocolHandler", url)
	if err := cmd.Start(); err != nil {
		fmt.Printf("  (could not open browser: %v)\n", err)
	}
}

// defaultRouteIPv4 取本机出公网的默认路由 IPv4（UDP dial 不发包，仅选路）；
// 手机与 PC 同 WiFi 时，这个 IP 就是手机能直达的局域网地址。
func defaultRouteIPv4() string {
	conn, err := net.Dial("udp", "8.8.8.8:80")
	if err != nil {
		return ""
	}
	defer conn.Close()
	if la, ok := conn.LocalAddr().(*net.UDPAddr); ok {
		return la.IP.String()
	}
	return ""
}

// makeLanURL 构造移动端镜像 URL：http(s)://<IP>:<port>/botw/?follow=1&game=<game>
// v3.1.0：tlsMode 时输出 https（手机镜像页 secure context，wakeLock 防息屏生效）。
func makeLanURL(port int, game string, tlsMode bool) string {
	ip := pickBestLanIPv4()
	if ip == "" {
		return ""
	}
	scheme := "http"
	if tlsMode {
		scheme = "https"
	}
	return fmt.Sprintf("%s://%s:%d/botw/?follow=1&game=%s", scheme, ip, port, game)
}

type lanCandidate struct {
	iface string
	ip    net.IP
}

// isVirtualIfaceName 过滤 Clash TUN / WSL / Docker / 虚拟机 / VPN 等常见虚拟网卡。
func isVirtualIfaceName(name string) bool {
	low := strings.ToLower(strings.TrimSpace(name))
	if low == "" {
		return false
	}
	keywords := []string{
		"clash", "mihomo", "flclash", "sing-box", "nekobox", "meta",
		"wintun", "utun", "tun", "tap", "wireguard", "tailscale", "zerotier",
		"vethernet", "hyper-v", "wsl", "docker", "vmware", "vmnet",
		"virtualbox", "vbox", "loopback", "hamachi", "radmin", "npcap",
		"bluetooth", "isatap", "teredo", "vpn", "nordlynx", "clashmeta",
	}
	for _, kw := range keywords {
		if strings.Contains(low, kw) {
			return true
		}
	}
	return false
}

// isUsableLanIPv4 判断 IPv4 是否适合作为局域网镜像地址（排除回环、链路本地、Clash TUN 198.18/15、CGNAT 100.64/10）。
func isUsableLanIPv4(ip net.IP) bool {
	if ip == nil {
		return false
	}
	v4 := ip.To4()
	if v4 == nil || v4.IsLoopback() || v4.IsLinkLocalUnicast() || v4.IsLinkLocalMulticast() || v4.IsUnspecified() {
		return false
	}
	// Clash / Mihomo TUN 默认网段 198.18.0.0/15
	if v4[0] == 198 && (v4[1] == 18 || v4[1] == 19) {
		return false
	}
	// Tailscale / 运营商 CGNAT 100.64.0.0/10
	if v4[0] == 100 && v4[1] >= 64 && v4[1] <= 127 {
		return false
	}
	return true
}

// lanCandidateScore 数值越小越优先：真实私网（192.168 > 172.16/12 > 10/8）且 WLAN/以太网优先。
func lanCandidateScore(c lanCandidate) int {
	v4 := c.ip.To4()
	score := 100
	if v4 != nil {
		switch {
		case v4[0] == 192 && v4[1] == 168:
			score = 10
		case v4[0] == 172 && v4[1] >= 16 && v4[1] <= 31:
			score = 20
		case v4[0] == 10:
			score = 30
		default:
			score = 50
		}
	}
	low := strings.ToLower(c.iface)
	if strings.Contains(low, "wi-fi") || strings.Contains(low, "wifi") || strings.Contains(low, "wlan") || strings.Contains(low, "无线") {
		score -= 5
	} else if strings.Contains(low, "ethernet") || strings.Contains(low, "以太网") || strings.Contains(low, "本地连接") {
		score -= 3
	}
	return score
}

func selectBestLanIP(cands []lanCandidate, defIP string) string {
	if defIP != "" {
		for _, c := range cands {
			if c.ip.String() == defIP {
				return defIP
			}
		}
	}
	if len(cands) == 0 {
		return ""
	}
	best := cands[0]
	bestScore := lanCandidateScore(best)
	for _, c := range cands[1:] {
		if sc := lanCandidateScore(c); sc < bestScore {
			best = c
			bestScore = sc
		}
	}
	return best.ip.String()
}

// pickBestLanIPv4 优先选真实物理网卡的局域网 IPv4，跳过 Clash TUN / 虚拟机等虚拟网卡。
func pickBestLanIPv4() string {
	defIP := defaultRouteIPv4()
	ifas, err := net.Interfaces()
	if err == nil {
		var cands []lanCandidate
		for _, ifa := range ifas {
			if ifa.Flags&net.FlagUp == 0 || ifa.Flags&net.FlagLoopback != 0 {
				continue
			}
			if isVirtualIfaceName(ifa.Name) {
				continue
			}
			addrs, err := ifa.Addrs()
			if err != nil {
				continue
			}
			for _, a := range addrs {
				var ip net.IP
				switch v := a.(type) {
				case *net.IPNet:
					ip = v.IP
				case *net.IPAddr:
					ip = v.IP
				}
				if !isUsableLanIPv4(ip) {
					continue
				}
				cands = append(cands, lanCandidate{iface: ifa.Name, ip: ip.To4()})
			}
		}
		if picked := selectBestLanIP(cands, defIP); picked != "" {
			return picked
		}
	}
	if parsed := net.ParseIP(defIP); isUsableLanIPv4(parsed) {
		return defIP
	}
	return ""
}

// lanIPv4s 列出本机可用的物理局域网 IPv4 地址（移动端局域网镜像 URL 用）
func lanIPv4s() []string {
	var out []string
	ifas, err := net.Interfaces()
	if err != nil {
		return out
	}
	for _, ifa := range ifas {
		if ifa.Flags&net.FlagUp == 0 || ifa.Flags&net.FlagLoopback != 0 {
			continue
		}
		if isVirtualIfaceName(ifa.Name) {
			continue
		}
		addrs, err := ifa.Addrs()
		if err != nil {
			continue
		}
		for _, a := range addrs {
			var ip net.IP
			switch v := a.(type) {
			case *net.IPNet:
				ip = v.IP
			case *net.IPAddr:
				ip = v.IP
			}
			if !isUsableLanIPv4(ip) {
				continue
			}
			out = append(out, ip.To4().String())
		}
	}
	return out
}

// ---- 双协议监听（v3.1.0）：同端口 http + https 共存 ----
// 原理：Accept 后预读首字节；0x16（TLS 记录头）→ TLS 通道，否则明文 HTTP 通道。
// 连接被立即关闭（如 GUI 的 TCP 端口探测）→ 首字节读取失败 → 静默丢弃，
// 不再走到 TLS 握手，因此不产生 "TLS handshake error: EOF" 之类刷屏日志。

// bufConn 保存预读缓冲的 bufio.Reader，首字节已在其中。
type bufConn struct {
	net.Conn
	r *bufio.Reader
}

func (c *bufConn) Read(p []byte) (int, error) { return c.r.Read(p) }

// chanListener 从 channel 接收连接（http.Server.Serve 的 listener 接口）。
type chanListener struct {
	addr net.Addr
	ch   chan net.Conn
	done chan struct{}
}

func (l *chanListener) Accept() (net.Conn, error) {
	select {
	case c := <-l.ch:
		return c, nil
	case <-l.done:
		return nil, net.ErrClosed
	}
}
func (l *chanListener) Close() error {
	select {
	case <-l.done:
	default:
		close(l.done)
	}
	return nil
}
func (l *chanListener) Addr() net.Addr { return l.addr }

// exclusiveAddrControl 给 socket 设 SO_EXCLUSIVEADDRUSE（仅 Windows 生效）：
// 禁止其他进程再绑定同一端口，确保"绑定成功 = 独占拥有"，
// 根治 Windows 双重绑定下"Listen 成功但连接被先占者收走"的静默饥饿（PLAN-PORT-FAILOVER）。
// 注意：Winsock 里 SO_EXCLUSIVEADDRUSE = (int)(~SO_REUSEADDR) = -5，不是 0x04（那是 SO_REUSEADDR 本尊）。
const soExclusiveAddrUse = -5

func exclusiveAddrControl(network, address string, c syscall.RawConn) error {
	if runtime.GOOS != "windows" {
		return nil
	}
	var serr error
	if err := c.Control(func(fd uintptr) {
		serr = syscall.SetsockoptInt(syscall.Handle(fd), syscall.SOL_SOCKET, soExclusiveAddrUse, 1)
	}); err != nil {
		return err
	}
	return serr
}

// loadTLSCfgIfEnabled --tls 模式加载证书；缺失/无效时打印降级提示并返回 nil（走明文）。
func loadTLSCfgIfEnabled(tlsMode bool, certDir string) *tls.Config {
	if !tlsMode {
		return nil
	}
	certFile := filepath.Join(certDir, "server.pem")
	keyFile := filepath.Join(certDir, "server.key")
	cert, err := tls.LoadX509KeyPair(certFile, keyFile)
	if err != nil {
		fmt.Printf("  !! --tls 证书缺失/无效（%s），已降级 http 模式；先运行 certs/gen-cert.ps1 生成证书\n", certFile)
		return nil
	}
	return &tls.Config{Certificates: []tls.Certificate{cert}, MinVersion: tls.VersionTLS12}
}

// listenOwnedPorts 三级端口绑定，返回 (成功端口, 跳过端口, 是否仅回环)：
//   L1: :base..:base+4 独占通配绑定（兼容局域网手机镜像 + 固定端口）
//   L2: 127.0.0.1:base..:base+4 仅回环绑定（隔离局域网/防火墙/双栈或选项冲突）
//   L3: 127.0.0.1:0 系统分配动态回环端口（彻底免疫固定端口段被占或系统保留）
// 每一级失败均记录真实 err，不再吞错误报"全部被占用"。
func listenOwnedPorts(base int, tlsCfg *tls.Config) (owned []int, skipped []int, loopbackOnly bool) {
	hdl := &server{}
	errLog := log.New(&errFilter{w: os.Stderr}, "", log.LstdFlags)
	serve := func(ln net.Listener) {
		if tlsCfg != nil {
			dl := newDualListener(ln, tlsCfg)
			go dl.run()
			go (&http.Server{Handler: hdl, ErrorLog: log.New(io.Discard, "", 0)}).Serve(dl.secure)
			go (&http.Server{Handler: hdl, ErrorLog: errLog}).Serve(dl.plain)
		} else {
			go http.Serve(ln, hdl)
		}
	}
	actualPort := func(ln net.Listener, fallback int) int {
		if ta, ok := ln.Addr().(*net.TCPAddr); ok && ta.Port > 0 {
			return ta.Port
		}
		return fallback
	}

	// L1：通配独占绑定（port..port+4）
	lc := net.ListenConfig{Control: exclusiveAddrControl}
	for p := base; p < base+5; p++ {
		ln, err := lc.Listen(context.Background(), "tcp", fmt.Sprintf(":%d", p))
		if err != nil {
			logWarn("[net] L1 bind :%d failed: %v", p, err)
			skipped = append(skipped, p)
			continue
		}
		owned = append(owned, actualPort(ln, p))
		serve(ln)
		return owned, skipped, false
	}

	// L2：仅回环绑定（去掉 SO_EXCLUSIVEADDRUSE，绕过双栈/局域网防火墙/选项冲突）
	for p := base; p < base+5; p++ {
		ln, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", p))
		if err != nil {
			logWarn("[net] L2 bind 127.0.0.1:%d failed: %v", p, err)
			continue
		}
		owned = append(owned, actualPort(ln, p))
		serve(ln)
		return owned, skipped, true
	}

	// L3：系统分配动态回环端口（GUI 经 status.json 读取真实端口）
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		logWarn("[net] L3 bind 127.0.0.1:0 failed: %v", err)
		return nil, skipped, true
	}
	owned = append(owned, actualPort(ln, 0))
	serve(ln)
	return owned, skipped, true
}

func joinPorts(ps []int) string {
	parts := make([]string, len(ps))
	for i, p := range ps {
		parts[i] = strconv.Itoa(p)
	}
	return strings.Join(parts, " ")
}

// dualListener 分派器：底层 tcp 监听 → 按首字节分派到明文/TLS 通道。
type dualListener struct {
	ln     net.Listener
	tlsCfg *tls.Config
	plain  *chanListener
	secure *chanListener
}

func newDualListener(ln net.Listener, tlsCfg *tls.Config) *dualListener {
	return &dualListener{
		ln:     ln,
		tlsCfg: tlsCfg,
		plain:  &chanListener{addr: ln.Addr(), ch: make(chan net.Conn, 16), done: make(chan struct{})},
		secure: &chanListener{addr: ln.Addr(), ch: make(chan net.Conn, 16), done: make(chan struct{})},
	}
}

func (d *dualListener) run() {
	for {
		c, err := d.ln.Accept()
		if err != nil {
			d.plain.Close()
			d.secure.Close()
			return
		}
		go d.dispatch(c)
	}
}

func (d *dualListener) dispatch(c net.Conn) {
	br := bufio.NewReader(c)
	first, err := br.Peek(1)
	if err != nil {
		c.Close() // 连接立即关闭（探测类）→ 静默丢弃
		return
	}
	if first[0] == 0x16 { // TLS ClientHello 首字节
		select {
		case d.secure.ch <- tls.Server(&bufConn{Conn: c, r: br}, d.tlsCfg):
		default:
			c.Close()
		}
		return
	}
	select {
	case d.plain.ch <- &bufConn{Conn: c, r: br}:
	default:
		c.Close()
	}
}

// errFilter 过滤预期内的 TLS 握手错误日志，其余原样输出。
type errFilter struct{ w io.Writer }

func (f *errFilter) Write(p []byte) (int, error) {
	if bytes.Contains(p, []byte("TLS handshake error")) {
		return len(p), nil
	}
	return f.w.Write(p)
}
