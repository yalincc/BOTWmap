// platform_eden.go — Eden 平台驱动与内存扫描原语（移植自 enavi 极简成熟架构）。
//
// 架构遵循 PLAN-XNAVI-PIPELINE-REBUILD：
// - 彻底删除 known 磁盘缓存；
// - 专属 User Heap（Switch 内存 2.65GB）快速扫描与 WorldCoordOK 原语；
// - 强制 Run >= 2 门禁，绝不误锁静态死数据。

package main

import (
	"encoding/binary"
	"math"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
	"unsafe"
)

// ---------- 进程内动态参考中心（单测与运行时传送锚定） ----------

var (
	edenRefMu      sync.RWMutex
	edenRefCenterV [3]float32
	edenRefCenterS bool
)

func EdenClearRefCenter() {
	edenRefMu.Lock()
	edenRefCenterS = false
	edenRefCenterV = [3]float32{}
	edenRefMu.Unlock()
}

func edenSetRefCenter(pos [3]float32) {
	if !WorldCoordOK(pos[0], pos[1], pos[2]) {
		return
	}
	edenRefMu.Lock()
	edenRefCenterV = pos
	edenRefCenterS = true
	edenRefMu.Unlock()
}

func edenRefCenter() ([3]float32, bool) {
	edenRefMu.RLock()
	defer edenRefMu.RUnlock()
	return edenRefCenterV, edenRefCenterS
}

func edenSetRefCenterIfEmpty(pos [3]float32) bool {
	if !WorldCoordOK(pos[0], pos[1], pos[2]) {
		return false
	}
	edenRefMu.Lock()
	defer edenRefMu.Unlock()
	if !edenRefCenterS {
		edenRefCenterV = pos
		edenRefCenterS = true
		return true
	}
	return false
}

// ---------- 存档目录与平台驱动 ----------

var edenSaveDirOverride string

func setEdenSaveDirOverride(d string) {
	edenSaveDirOverride = d
}

type edenPlatform struct {
	mu  sync.Mutex
	h   uintptr
	pid uint32
}

func init() {
	registerPlatform(&edenPlatform{})
}

func (p *edenPlatform) Name() string { return "Eden" }

func (p *edenPlatform) Attach() bool {
	pid := edenFindPid()
	p.mu.Lock()
	defer p.mu.Unlock()
	if pid == 0 {
		if p.h != 0 {
			closeHandle(p.h)
		}
		p.h, p.pid = 0, 0
		return false
	}
	if pid == p.pid && p.h != 0 {
		if hLive(p.h) {
			return true
		}
		closeHandle(p.h)
		p.h = 0
	}
	if p.h != 0 {
		closeHandle(p.h)
	}
	h, err := openProcess(pid)
	if err != nil || h == 0 {
		p.h, p.pid = 0, 0
		return false
	}
	p.h, p.pid = h, pid
	return true
}

func (p *edenPlatform) Handle() uintptr {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.h
}
func (p *edenPlatform) PID() uint32 {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.pid
}
func (p *edenPlatform) LittleEndian() bool { return true }

// Blocks 返回 User Heap 内的 RW 块（2.65GB 范围）。
// 当 minMB>=256 且 User Heap 因碎片化均小于阈值、但真实 DRAM 已就绪时，
// 返回 DRAM 大块本身供上层判定 GameLoaded=true；DRAM 未就绪则返回 nil。
func (p *edenPlatform) Blocks(minMB float64) []MemBlock {
	h := p.Handle()
	if blocks := edenHeapBlocks(h, minMB); len(blocks) > 0 {
		return blocks
	}
	if minMB >= 256.0 {
		if arenaLow, sz, ok := findEdenDram(h); ok && sz > 0 && arenaLow >= sz {
			return []MemBlock{{Base: arenaLow - sz, Size: sz}}
		}
	}
	return nil
}

// LargestBlock 返回最大的 DRAM 块基址与大小。
func (p *edenPlatform) LargestBlock(minMB float64) (uintptr, uintptr) {
	arenaLow, size, ok := findEdenDram(p.h)
	if !ok {
		return 0, 0
	}
	return arenaLow, size
}

// SaveRoots 返回 Eden 存档根目录（优先级：手动指定 > 进程自省 > AppData > 盘符兜底）。
func (p *edenPlatform) SaveRoots() []string {
	// P0: 手动指定
	if sd := edenSaveDirOverride; sd != "" {
		return []string{sd}
	}
	var roots []string
	add := func(pp string) {
		if pp != "" {
			roots = append(roots, filepath.Clean(pp))
		}
	}
	if env := os.Getenv("BOTW_SAVE_DIR"); env != "" {
		add(env)
	}

	// P1: 进程自省（提取正在运行的 eden.exe 所在目录 edenDir）
	var edenExe string
	if p.h != 0 {
		edenExe = processExePath(p.h)
	} else if p.pid != 0 {
		edenExe = processExePathByPID(p.pid)
	}
	if edenExe != "" {
		dir := filepath.Dir(edenExe)
		for _, ini := range []string{
			filepath.Join(dir, "user", "config", "qt-config.ini"),
			filepath.Join(dir, "..", "user", "config", "qt-config.ini"),
		} {
			if nd := parseEdenNandDir(ini); nd != "" {
				add(filepath.Join(nd, "user", "save"))
			}
		}
		add(filepath.Join(dir, "user", "nand", "user", "save"))
		add(filepath.Join(dir, "..", "user", "nand", "user", "save"))
		add(filepath.Join(dir, "user", "save"))
		add(filepath.Join(dir, "..", "..", "user", "nand", "user", "save"))
	}

	// P2: 检查 %APPDATA%/Eden/user/nand/user/save 及 %APPDATA%/yuzu/nand/user/save（含 qt-config.ini 自定义路径）
	if appdata := os.Getenv("APPDATA"); appdata != "" {
		for _, ini := range []string{
			filepath.Join(appdata, "eden", "config", "qt-config.ini"),
			filepath.Join(appdata, "Eden", "config", "qt-config.ini"),
			filepath.Join(appdata, "yuzu", "config", "qt-config.ini"),
			filepath.Join(appdata, "Yuzu", "config", "qt-config.ini"),
		} {
			if nd := parseEdenNandDir(ini); nd != "" {
				add(filepath.Join(nd, "user", "save"))
			}
		}
		add(filepath.Join(appdata, "Eden", "user", "nand", "user", "save"))
		add(filepath.Join(appdata, "eden", "user", "nand", "user", "save"))
		add(filepath.Join(appdata, "yuzu", "nand", "user", "save"))
		add(filepath.Join(appdata, "Yuzu", "nand", "user", "save"))
		add(filepath.Join(appdata, "yuzu", "user", "nand", "user", "save"))
	}

	// P3: 盘符扫描兜底
	for _, drive := range []string{"C:", "D:", "E:", "F:", "G:", "H:", "I:", "J:", "K:", "L:"} {
		d := drive + `\`
		add(filepath.Join(d, "YUZU", "eden", "user", "nand", "user", "save"))
		add(filepath.Join(d, "yuzu", "eden", "user", "nand", "user", "save"))
		add(filepath.Join(d, "Eden", "user", "nand", "user", "save"))
		add(filepath.Join(d, "eden", "user", "nand", "user", "save"))
		add(filepath.Join(d, "YUZU", "user", "nand", "user", "save"))
		add(filepath.Join(d, "yuzu", "nand", "user", "save"))
	}
	return roots
}

// parseEdenNandDir 从 Eden/Yuzu 的 qt-config.ini 提取自定义 nand_directory（未设置时返回空）。
func parseEdenNandDir(iniPath string) string {
	data, err := os.ReadFile(iniPath)
	if err != nil {
		return ""
	}
	for _, line := range strings.Split(string(data), "\n") {
		line = strings.TrimSpace(line)
		if !strings.HasPrefix(line, "nand_directory=") {
			continue
		}
		val := strings.TrimSpace(strings.TrimPrefix(line, "nand_directory="))
		if val != "" && val != `""` {
			return strings.Trim(val, `"`)
		}
	}
	return ""
}

type edenPidCandidate struct {
	pid      uint32
	openable bool
	hasDram  bool
}

// selectEdenPid 从 eden.exe 候选中择优：
// 1. 可打开且已分配 Switch DRAM（hasDram=true）优先，同级取最大 PID；
// 2. 否则取可打开的最大 PID（最新启动实例）；
// 3. 均不可打开时返回首个候选，让 Attach 报告失败。
func selectEdenPid(cands []edenPidCandidate) (chosen uint32, skippedUnopenable int, chosenHasDram bool) {
	if len(cands) == 0 {
		return 0, 0, false
	}
	var bestOpen, bestDram uint32
	for _, c := range cands {
		if !c.openable {
			skippedUnopenable++
			continue
		}
		if c.hasDram && c.pid > bestDram {
			bestDram = c.pid
		}
		if c.pid > bestOpen {
			bestOpen = c.pid
		}
	}
	if bestDram != 0 {
		return bestDram, skippedUnopenable, true
	}
	if bestOpen != 0 {
		return bestOpen, skippedUnopenable, false
	}
	return cands[0].pid, skippedUnopenable, false
}

// edenFindPid 枚举全部 eden.exe 候选，优先选择已加载 Switch DRAM 的可打开实例。
// 踩坑固化（2026-11-18 真机）：残留/提权的 eden.exe（僵尸进程、管理员实例）
// 在快照枚举中排在真正跑游戏的进程前面，旧实现"取第一个名字匹配"会永远
// 撞上打不开的进程 → 状态机无限等待。与 findLiveCemu 同思路：打不开就跳过，
// 多实例均可打开时优先选已分配 DRAM 的真身。
func edenFindPid() uint32 {
	self := uint32(os.Getpid())
	snap, _, _ := procCreateToolhelp32Snapshot.Call(th32csSnapprocess, 0)
	if snap == 0 || snap == uintptr(^uintptr(0)) {
		return 0
	}
	defer closeHandle(snap)
	var pids []uint32
	var e ProcessEntry32W
	e.Size = uint32(unsafe.Sizeof(e))
	r, _, _ := procProcess32FirstW.Call(snap, uintptr(unsafe.Pointer(&e)))
	for r != 0 {
		if e.ProcessID != self {
			name := strings.ToLower(utf16ToString(e.ExeFile[:]))
			if strings.TrimSuffix(name, ".exe") == "eden" && !strings.Contains(name, "core") {
				pids = append(pids, e.ProcessID)
			}
		}
		r, _, _ = procProcess32NextW.Call(snap, uintptr(unsafe.Pointer(&e)))
	}
	cands := make([]edenPidCandidate, 0, len(pids))
	for _, pid := range pids {
		h, err := openProcess(pid)
		if err != nil || h == 0 {
			cands = append(cands, edenPidCandidate{pid: pid})
			continue
		}
		_, _, hasDram := findEdenDram(h)
		closeHandle(h)
		cands = append(cands, edenPidCandidate{pid: pid, openable: true, hasDram: hasDram})
	}
	chosen, skipped, hasDram := selectEdenPid(cands)
	if len(pids) > 1 && chosen != 0 {
		stateTag := "未加载游戏内存"
		if hasDram {
			stateTag = "已加载游戏内存"
		}
		if skipped > 0 {
			logInfo("Eden 多实例：%d 个候选，跳过 %d 个打不开的进程，选用 PID %d（%s）\n", len(pids), skipped, chosen, stateTag)
		} else {
			logInfo("Eden 多实例：%d 个候选，选用 PID %d（%s）\n", len(pids), chosen, stateTag)
		}
	}
	return chosen
}

// ---------- Eden User Heap 内存枚举 ----------

const (
	guestBssHi  = uintptr(0x1000000000) // 主模块 / subsdk 静态段上限（排除 >=0x10_0000_0000 线程栈与 >=0x20_0000_0000 堆）
	guestHeapLo = uintptr(0x2000000000)
	guestHeapHi = uintptr(0x3000000000)
)

// findEdenDram 定位 Switch DRAM 大块。
// 优先取最大的已提交 PAGE_READWRITE ≥1GB 块——真实 DRAM  backing 恒为 RW；
// 只读 MEM_MAPPED 大块是镜像/别名映射，它与 DRAM 的相对位置在游戏重启
// （尤其 TOTK↔BOTW 切换）后会变化，拿它当锚会算出错误的堆窗口
// （2026-11-18 真机：重启后固定窗口 0 块，持续"未发现活动玩家"）。
// 找不到 RW 大块时退回旧判据（MEM_MAPPED ≥1GB 最大块），保持老版本行为下限。
func findEdenDram(h uintptr) (arenaLow uintptr, size uintptr, ok bool) {
	if h == 0 {
		return 0, 0, false
	}
	const limit = uintptr(0x7FFFFFFFFFFF)
	scan := func(match func(mbi *MemoryBasicInformation) bool) (uintptr, uintptr) {
		var maxBase, maxSize uintptr
		addr := uintptr(0)
		for addr < limit {
			var mbi MemoryBasicInformation
			rr, _, _ := procVirtualQueryEx.Call(h, addr, uintptr(unsafe.Pointer(&mbi)), unsafe.Sizeof(mbi))
			if rr == 0 {
				break
			}
			b, sz := mbi.BaseAddress, mbi.RegionSize
			if match(&mbi) && sz > maxSize {
				maxBase = b
				maxSize = sz
			}
			nxt := b + sz
			if nxt > addr {
				addr = nxt
			} else {
				addr += 0x1000
			}
		}
		return maxBase, maxSize
	}
	// ① 真实 DRAM：已提交 + PAGE_READWRITE + ≥1GB
	b, sz := scan(func(mbi *MemoryBasicInformation) bool {
		return mbi.State == memCommit && mbi.Protect == 0x04 && mbi.RegionSize >= 1<<30
	})
	if sz == 0 {
		// ② 兜底：旧判据 MEM_MAPPED ≥1GB
		b, sz = scan(func(mbi *MemoryBasicInformation) bool {
			return mbi.State == memCommit && mbi.Type == memMapped && mbi.RegionSize >= 1<<30
		})
	}
	if sz == 0 {
		return 0, 0, false
	}
	return b + sz, sz, true
}

// edenHeapBlocks 枚举 Switch User Heap 的已提交可读写块。
// 严格限定在 DRAM 锚点 + guestHeap 固定窗口内，绝不回退全进程 MEM_MAPPED 盲扫，
// 避免在游戏尚未加载完成时触碰 Vulkan/GPU 显存、着色器缓存或 Qt 共享段（Debug #73）。
func edenHeapBlocks(h uintptr, minMB float64) []MemBlock {
	if h == 0 {
		return nil
	}
	arenaLow, _, ok := findEdenDram(h)
	if !ok {
		return nil
	}
	minSize := uintptr(minMB * 1048576.0)
	if minSize == 0 {
		minSize = 64 << 10 // 64KB 去噪下限
	}
	isRW := func(mbi *MemoryBasicInformation) bool {
		p := mbi.Protect & 0xFF
		return (p == 0x04 /*PAGE_READWRITE*/ || p == 0x40 /*PAGE_EXECUTE_READWRITE*/) && (mbi.Protect&pageGuard == 0)
	}
	var blocks []MemBlock
	addr := arenaLow + guestHeapLo
	end := arenaLow + guestHeapHi
	for addr < end {
		var mbi MemoryBasicInformation
		rr, _, _ := procVirtualQueryEx.Call(h, addr, uintptr(unsafe.Pointer(&mbi)), unsafe.Sizeof(mbi))
		if rr == 0 {
			break
		}
		b, sz := mbi.BaseAddress, mbi.RegionSize
		if mbi.State == memCommit && isRW(&mbi) && sz >= minSize {
			blocks = append(blocks, MemBlock{Base: b, Size: sz})
		}
		nxt := b + sz
		if nxt > addr {
			addr = nxt
		} else {
			addr += 0x1000
		}
	}
	return blocks
}

// edenMainBssBlocks 枚举 Switch 主模块 / subsdk 静态段（[arenaLow, arenaLow+guestBssHi)，~48MB）。
// 用于 L0 极速扫描跨传送/跨神庙永不销毁的全局持久槽。
func edenMainBssBlocks(h uintptr) []MemBlock {
	if h == 0 {
		return nil
	}
	arenaLow, _, ok := findEdenDram(h)
	if !ok {
		return nil
	}
	isRW := func(mbi *MemoryBasicInformation) bool {
		p := mbi.Protect & 0xFF
		return (p == 0x04 /*PAGE_READWRITE*/ || p == 0x40 /*PAGE_EXECUTE_READWRITE*/) && (mbi.Protect&pageGuard == 0)
	}
	var blocks []MemBlock
	addr := arenaLow
	end := arenaLow + guestBssHi
	for addr < end {
		var mbi MemoryBasicInformation
		rr, _, _ := procVirtualQueryEx.Call(h, addr, uintptr(unsafe.Pointer(&mbi)), unsafe.Sizeof(mbi))
		if rr == 0 {
			break
		}
		b, sz := mbi.BaseAddress, mbi.RegionSize
		if mbi.State == memCommit && isRW(&mbi) && b >= arenaLow && b < end && sz >= 4096 {
			blocks = append(blocks, MemBlock{Base: b, Size: sz})
		}
		nxt := b + sz
		if nxt > addr {
			addr = nxt
		} else {
			addr += 0x1000
		}
	}
	return blocks
}

// EdenBssSlot 主模块 .bss 全局持久变换槽（跨大传送、跨神庙进出地址永不销毁）。
// 实机布局（BOTW 1.6.0）：
//   +0x00..+0x0B  (X, Y, Z) 坐标（大世界或神庙本地中轴线）
//   +0x0C..+0x17  3D 单位朝向向量 (fx, fy, fz)，模长≈1
//   +0x18..+0x23  固定标志 (0.0, 1.0, 0.0)
//   +0x24..+0x2B  双 FOV 弧度（常为 0.8727 = 50°，允许任意合法 FOV）
type EdenBssSlot struct {
	Addr uintptr
	Pos  [3]float32
}

// FindEdenBssSlots 在主模块静态段缓冲中按结构签名扫描全局持久槽（全量通常仅命中 ~9 条）。
func FindEdenBssSlots(buf []byte, base uintptr) []EdenBssSlot {
	var out []EdenBssSlot
	for i := 0; i+0x2C <= len(buf); i += 4 {
		v18 := math.Float32frombits(binary.LittleEndian.Uint32(buf[i+0x18:]))
		v1c := math.Float32frombits(binary.LittleEndian.Uint32(buf[i+0x1C:]))
		v20 := math.Float32frombits(binary.LittleEndian.Uint32(buf[i+0x20:]))
		if v18 != 0 || v1c != 1.0 || v20 != 0 {
			continue
		}
		fov1 := math.Float32frombits(binary.LittleEndian.Uint32(buf[i+0x24:]))
		fov2 := math.Float32frombits(binary.LittleEndian.Uint32(buf[i+0x28:]))
		if math.IsNaN(float64(fov1)) || math.IsNaN(float64(fov2)) || fov1 < 0.2 || fov1 > 2.0 || math.Abs(float64(fov1-1.0)) < 0.01 || math.Abs(float64(fov1-fov2)) > 0.001 {
			continue
		}
		fx := float64(math.Float32frombits(binary.LittleEndian.Uint32(buf[i+0x0C:])))
		fy := float64(math.Float32frombits(binary.LittleEndian.Uint32(buf[i+0x10:])))
		fz := float64(math.Float32frombits(binary.LittleEndian.Uint32(buf[i+0x14:])))
		n2 := fx*fx + fy*fy + fz*fz
		if math.IsNaN(n2) || math.Abs(n2-1.0) > 0.02 {
			continue
		}
		x := math.Float32frombits(binary.LittleEndian.Uint32(buf[i:]))
		y := math.Float32frombits(binary.LittleEndian.Uint32(buf[i+4:]))
		z := math.Float32frombits(binary.LittleEndian.Uint32(buf[i+8:]))
		if !ShrineCoordOK(x, y, z) {
			continue
		}
		if math.Abs(float64(x)) > 7000 || math.Abs(float64(z)) > 7000 || y < -600 || y > 5000 {
			continue
		}
		out = append(out, EdenBssSlot{
			Addr: base + uintptr(i),
			Pos:  [3]float32{x, y, z},
		})
	}
	return out
}

// edenGameReady 判断游戏是否已加载进模拟器：已分配真实 Switch DRAM（≥1GB）。
// 用于区分"游戏没开或未加载完"与"游戏已就绪"，避免在启动窗口期触发扫描。
func edenGameReady(h uintptr) bool {
	if h == 0 {
		return false
	}
	_, _, ok := findEdenDram(h)
	return ok
}

// edenGuestBlocksWithOptions 向后兼容辅助方法。
func edenGuestBlocksWithOptions(h uintptr, minMB float64, userHeapOnly bool, pid uint32) []MemBlock {
	return edenHeapBlocks(h, minMB)
}

// ---------- 坐标校验与扫描原语 (移植自 enavi) ----------

// WorldCoordOK 严格的海拉鲁世界坐标判据（移植自 enavi/internal/scan）。
func WorldCoordOK(x, y, z float32) bool {
	fx, fy, fz := float64(x), float64(y), float64(z)
	if math.IsNaN(fx) || math.IsNaN(fy) || math.IsNaN(fz) {
		return false
	}
	if math.IsInf(fx, 0) || math.IsInf(fy, 0) || math.IsInf(fz, 0) {
		return false
	}
	if math.Abs(fx) > 7000 || math.Abs(fz) > 7000 {
		return false
	}
	if fy < -600 || fy > 5000 {
		return false
	}
	// 近零向量剔除
	if math.Abs(fx) < 0.001 && math.Abs(fz) < 0.001 {
		return false
	}
	// ① X 与 Z 不能同时为 0
	if x == 0 && z == 0 {
		return false
	}
	// ② 排除世界原点附近的退化噪声
	if math.Abs(fx) < 10 && math.Abs(fz) < 10 && math.Abs(fy) < 5 {
		return false
	}
	// ③ 排除轴上退化坐标（参数表特征：X==0 或 Z==0 且贴地低空 |y|<5）
	if (x == 0 || z == 0) && math.Abs(fy) < 5.0 {
		return false
	}
	// ④ 排除 (0, 0, Z) 或 (X, 0, 0) 等退化标志位向量（如骑乘/盾滑时外观槽被置为 (0, 0, Z)）
	if (x == 0 || math.Abs(fx) < 0.001) && math.Abs(fy) < 0.001 {
		return false
	}
	if (z == 0 || math.Abs(fz) < 0.001) && math.Abs(fy) < 0.001 {
		return false
	}
	return true
}

// ShrineCoordOK 神庙本地尺度坐标校验。试炼场是独立小场景，坐标范围小
// （|x|,|z|<300、y<50），玩家可能恰好站在本地原点附近或轴上——大世界
// 校验里的近零/轴上退化剔除会把这些合法位置误杀（2026-11-19 真机：
// 进庙后读空 20s 掉锁）。这里只保留 NaN/Inf 与精确零向量剔除。
func ShrineCoordOK(x, y, z float32) bool {
	fx, fy, fz := float64(x), float64(y), float64(z)
	if math.IsNaN(fx) || math.IsNaN(fy) || math.IsNaN(fz) {
		return false
	}
	if math.IsInf(fx, 0) || math.IsInf(fy, 0) || math.IsInf(fz, 0) {
		return false
	}
	if x == 0 && y == 0 && z == 0 {
		return false
	}
	return true
}

type EdenHit struct {
	Addr   uintptr
	P      [3]float32
	Copies int
	Rot    bool
	Quat   bool
	Run    int
	Dist   float32
}

const (
	edenRecStride       = 0x40 // 64 字节步长
	edenQuatWindowBytes = 0x0C + 16
)

func IsQuatUnit(buf []byte, off int) bool {
	if off < 0 || off+16 > len(buf) {
		return false
	}
	n := 0.0
	for i := 0; i < 4; i++ {
		v := float64(math.Float32frombits(binary.LittleEndian.Uint32(buf[off+i*4:])))
		if math.IsNaN(v) || math.IsInf(v, 0) {
			return false
		}
		n += v * v
	}
	return math.Abs(n-1.0) < 0.02
}

func isValidRec(buf []byte, off int) bool {
	if off < 0 || off+edenQuatWindowBytes > len(buf) {
		return false
	}
	x := math.Float32frombits(binary.LittleEndian.Uint32(buf[off:]))
	y := math.Float32frombits(binary.LittleEndian.Uint32(buf[off+4:]))
	z := math.Float32frombits(binary.LittleEndian.Uint32(buf[off+8:]))
	if !WorldCoordOK(x, y, z) {
		return false
	}
	return IsQuatUnit(buf, off+0x0C)
}

func RunLength(buf []byte, off int) int {
	if !isValidRec(buf, off) {
		return 0
	}
	n := 1
	for k := 1; k <= 16; k++ {
		if !isValidRec(buf, off+k*edenRecStride) {
			break
		}
		n++
	}
	for k := 1; k <= 16; k++ {
		if off-k*edenRecStride < 0 || !isValidRec(buf, off-k*edenRecStride) {
			break
		}
		n++
	}
	return n
}

func IsAxisMatrix(buf []byte, off int) bool {
	if off < 0 || off+36 > len(buf) {
		return false
	}
	nz, ones := 0, 0
	for i := 0; i < 9; i++ {
		v := math.Abs(float64(math.Float32frombits(binary.LittleEndian.Uint32(buf[off+i*4:]))))
		if v > 1e-6 {
			nz++
			if math.Abs(v-1.0) < 1e-4 {
				ones++
			}
		}
	}
	return nz == 3 && ones == 3
}

func Rot3OK(buf []byte, off int) bool {
	if off < 0 || off+36 > len(buf) {
		return false
	}
	var m [9]float64
	for i := 0; i < 9; i++ {
		f := math.Float32frombits(binary.LittleEndian.Uint32(buf[off+i*4:]))
		if math.IsNaN(float64(f)) || math.IsInf(float64(f), 0) {
			return false
		}
		m[i] = float64(f)
	}
	for c := 0; c < 3; c++ {
		n := m[c]*m[c] + m[3+c]*m[3+c] + m[6+c]*m[6+c]
		if math.Abs(n-1.0) > 0.05 {
			return false
		}
	}
	dot := func(a, b int) float64 {
		return m[a]*m[b] + m[3+a]*m[3+b] + m[6+a]*m[6+b]
	}
	if math.Abs(dot(0, 1)) > 0.05 || math.Abs(dot(0, 2)) > 0.05 || math.Abs(dot(1, 2)) > 0.05 {
		return false
	}
	return true
}

func FindEdenTriples(buf []byte, base uintptr, anchor *[3]float32, radius float32) []EdenHit {
	var hits []EdenHit
	for off := 0; off+12+16 <= len(buf); off += 4 {
		x := math.Float32frombits(binary.LittleEndian.Uint32(buf[off:]))
		y := math.Float32frombits(binary.LittleEndian.Uint32(buf[off+4:]))
		z := math.Float32frombits(binary.LittleEndian.Uint32(buf[off+8:]))
		if !WorldCoordOK(x, y, z) {
			continue
		}
		d := float32(0)
		if anchor != nil {
			d = dist3([3]float32{x, y, z}, *anchor)
			if radius > 0 && d > radius {
				continue
			}
		}
		h := EdenHit{
			Addr: base + uintptr(off),
			P:    [3]float32{x, y, z},
			Dist: d,
		}
		if off+12+36 <= len(buf) && Rot3OK(buf, off+12) && !IsAxisMatrix(buf, off+12) {
			h.Rot = true
		}
		h.Quat = IsQuatUnit(buf, off+0x0C)
		if h.Quat {
			h.Run = RunLength(buf, off)
		}
		hits = append(hits, h)
	}
	return hits
}

// GroupEdenHits 按 0.1m 网格分组去重。motion 可选（Eden 动力学快照）：
// 提供时按“运动学证据优先”排序，nil 时保持旧版 Run 优先排序（Ryujinx 兼容）。
func GroupEdenHits(hits []EdenHit, motion map[string]edenMotion) []EdenHit {
	if len(hits) == 0 {
		return nil
	}
	type key struct{ x, y, z int32 }
	idx := make(map[key]int, len(hits))
	out := make([]EdenHit, 0, len(hits))
	for _, h := range hits {
		k := key{
			int32(math.Round(float64(h.P[0]) * 10)),
			int32(math.Round(float64(h.P[1]) * 10)),
			int32(math.Round(float64(h.P[2]) * 10)),
		}
		if i, ok := idx[k]; ok {
			out[i].Copies++
			out[i].Rot = out[i].Rot || h.Rot
			out[i].Quat = out[i].Quat || h.Quat
			if h.Run > out[i].Run {
				out[i].Run = h.Run
			}
			continue
		}
		h.Copies = 1
		idx[k] = len(out)
		out = append(out, h)
	}
	// 运动学快照（可选）：Eden 实测动画/参数表能造出 Run=33 的长链，
	// 真玩家 RingBuffer 被 ±300 哨兵污染 Run 常只有 2~7——纯 Run 排序会把
	// 真身埋在噪声组下面（2026-11-18 真机：锁定 (300,-300,-300) 静态组 6 分钟）。
	// 有运动学证据时按“持续平移 > 单次变化 > 结构特征”排序；无证据时保持旧排序。
	motionOf := func(g EdenHit) (edenMotion, bool) {
		if motion == nil {
			return edenMotion{}, false
		}
		m, ok := motion[edenMotionKey(g.P)]
		return m, ok
	}
	sort.SliceStable(out, func(i, j int) bool {
		// ⓪ 运动学证据：持续平移（真身走动）> 单次变化 > 无证据
		mi, oki := motionOf(out[i])
		mj, okj := motionOf(out[j])
		if oki && okj {
			si, sj := mi.sustained(), mj.sustained()
			if si != sj {
				return si // 持续平移者优先
			}
			ci, cj := mi.changed(), mj.changed()
			if ci != cj {
				return ci // 单次变化者次之
			}
		}
		// ① 连续 Run 越长越优先（活玩家当前帧是一整条 Run）
		if (out[i].Run > 0) != (out[j].Run > 0) {
			return out[i].Run > 0
		}
		if out[i].Run != out[j].Run {
			return out[i].Run > out[j].Run
		}
		// ② 有四元数指纹优先
		if out[i].Quat != out[j].Quat {
			return out[i].Quat
		}
		// ③ 有 3x3 旋转矩阵优先
		if out[i].Rot != out[j].Rot {
			return out[i].Rot
		}
		// ④ 距锚点近优先
		return out[i].Dist < out[j].Dist
	})
	return out
}

// ---------- 候选运动学快照（锁定前甄别真身） ----------

// edenMotion 记录一个候选组在锁定前的两次位置采样。
// 真玩家坐标持续更新；静态参数/动画表坐标冻结——这是比 Run 长度更硬的活体判据。
type edenMotion struct {
	first, last [3]float32
	maxD        float32 // 相对首次采样的最大位移
	changes     int     // 发生 >=0.05m 变化的采样次数
}

func (m edenMotion) changed() bool { return m.maxD >= 0.05 }

// sustained 持续平移：>=2 次变化且累计位移 >=0.3m（真身走动特征）。
func (m edenMotion) sustained() bool { return m.changes >= 2 && m.maxD >= 0.3 }

// edenMotionKey 与 GroupEdenHits 相同的 0.1m 网格键。
func edenMotionKey(p [3]float32) string {
	return strconv.Itoa(int(math.Round(float64(p[0])*10))) + "," +
		strconv.Itoa(int(math.Round(float64(p[1])*10))) + "," +
		strconv.Itoa(int(math.Round(float64(p[2])*10)))
}

// edenSampleMotion 对候选组代表地址做 rounds 次采样（间隔 250ms），
// 返回每个 0.1m 网格组的运动学证据。只读候选自身地址（每组 28 字节），开销可忽略。
// 背景：Eden 的动画/参数表能造出 Run=33 的长链，真玩家 RingBuffer 被 ±300
// 哨兵污染 Run 常只有 2~7，纯结构排序会锁到静态组（2026-11-18 真机 6 分钟不验证）。
func edenSampleMotion(h uintptr, groups []EdenHit, rounds int) map[string]edenMotion {
	out := make(map[string]edenMotion, len(groups))
	if h == 0 || len(groups) == 0 || rounds < 2 {
		return out
	}
	addrs := make([]uintptr, len(groups))
	for i, g := range groups {
		addrs[i] = g.Addr
		out[edenMotionKey(g.P)] = edenMotion{first: g.P, last: g.P}
	}
	for r := 0; r < rounds; r++ {
		if r > 0 {
			time.Sleep(250 * time.Millisecond)
		}
		for i, addr := range addrs {
			buf := readMem(h, addr, 12)
			if len(buf) < 12 {
				continue
			}
			p := [3]float32{
				math.Float32frombits(binary.LittleEndian.Uint32(buf[0:])),
				math.Float32frombits(binary.LittleEndian.Uint32(buf[4:])),
				math.Float32frombits(binary.LittleEndian.Uint32(buf[8:])),
			}
			if !WorldCoordOK(p[0], p[1], p[2]) {
				continue
			}
			k := edenMotionKey(groups[i].P)
			m := out[k]
			if dist3(p, m.last) >= 0.05 {
				m.changes++
			}
			if dd := dist3(p, m.first); dd > m.maxD {
				m.maxD = dd
			}
			m.last = p
			out[k] = m
		}
	}
	return out
}

// edenSampleMotionAddrs 对候选组的全部副本地址采样（每轮间隔 250ms）。
// 真身是环形缓冲：每帧写入不同槽位、旧帧冻结——只采单一代表地址会漏掉
// 真身（2026-11-19 真机：真身 40+ 个运动槽位，代表地址却是冻结帧）。
// 每轮对每组取“离上次位置最近且 >=0.05m”的读值作为活槽证据；
// 冻结组的所有副本读数恒定，自然记为无运动。
func edenSampleMotionAddrs(h uintptr, groups []EdenHit, addrsByCell map[string][]uintptr, rounds int) map[string]edenMotion {
	return edenSampleMotionAddrsMode(h, groups, addrsByCell, rounds, false)
}

// edenSampleMotionAddrsMode shrine=true 时用 ShrineCoordOK 校验采样读值
// （试炼场本地坐标可能位于原点/轴上，大世界校验会误杀）。
func edenSampleMotionAddrsMode(h uintptr, groups []EdenHit, addrsByCell map[string][]uintptr, rounds int, shrine bool) map[string]edenMotion {
	out := make(map[string]edenMotion, len(groups))
	if h == 0 || len(groups) == 0 || rounds < 2 {
		return out
	}
	type job struct {
		key   string
		addrs []uintptr
	}
	jobs := make([]job, 0, len(groups))
	for _, g := range groups {
		k := edenMotionKey(g.P)
		addrs := addrsByCell[k]
		if len(addrs) == 0 {
			addrs = []uintptr{g.Addr}
		}
		jobs = append(jobs, job{key: k, addrs: addrs})
		out[k] = edenMotion{first: g.P, last: g.P}
	}
	for r := 0; r < rounds; r++ {
		if r > 0 {
			time.Sleep(250 * time.Millisecond)
		}
		for _, j := range jobs {
			m := out[j.key]
			bestStep := float32(-1)
			var bestP [3]float32
			for _, addr := range j.addrs {
				buf := readMem(h, addr, 12)
				if len(buf) < 12 {
					continue
				}
				p := [3]float32{
					math.Float32frombits(binary.LittleEndian.Uint32(buf[0:])),
					math.Float32frombits(binary.LittleEndian.Uint32(buf[4:])),
					math.Float32frombits(binary.LittleEndian.Uint32(buf[8:])),
				}
				if shrine {
					if !ShrineCoordOK(p[0], p[1], p[2]) {
						continue
					}
				} else if !WorldCoordOK(p[0], p[1], p[2]) {
					continue
				}
				step := dist3(p, m.last)
				if step < 0.05 || step >= 30.0 {
					continue // 冻结旧帧 / 异常跳变不计入走动证据
				}
				if bestStep < 0 || step < bestStep {
					bestStep, bestP = step, p
				}
			}
			if bestStep >= 0 {
				m.changes++
				if dd := dist3(bestP, m.first); dd > m.maxD {
					m.maxD = dd
				}
				m.last = bestP
				out[j.key] = m
			}
		}
	}
	return out
}
