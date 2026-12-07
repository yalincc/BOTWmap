// chain.go — Savage Wind（BOTW PC 重编译版）静态指针链定位。
//
// ★ 本文件是整个 SW 定位的地基，改动前请先读 docs/spec/LOCATE-SAVAGEWIND.md
// 来源：`xnavi-pc/chain.go` 原样搬入（2026-11-30 S2b 合并），只改了缓存文件名。
//
// 实机事实（2026-11-06 实测，PID 3784，跨传送/进出神庙验证）：
//
//   1) 宿主地址 = 0x7000000000 + guest VA，但是**稀疏映射**：
//      整个 guest 区由 56+ 段独立分配组成（映射起始处只有约 3.2GB），
//      玩家坐标在 guest VA 0x24486FBA8（9.7GB 处）。任何"固定窗口"都会漏，
//      枚举必须从 guestBase 起逐个 VirtualQueryEx。
//
//   2) 玩家对象结构（对象基址 obj，坐标在 obj+0xD8）：
//        obj+0x00   → 指向静态区的指针（类型/vtable）
//        obj+0xD8   → 世界坐标 X, Y, Z（三个连续 float32）
//        obj+0x120  → 自指（intrusive list 头：值 == obj+0x120）
//
//   3) 静态区（映射起始 512MB）里有两处"注册表记录"（间隔 0x18）指向该对象。
//      槽地址会随版本变，所以**不写死**，每次现场找。
//
//   4) 判别漏斗（实测唯一）：
//        静态区出站指针目标 155291 个
//        → 目标 +0xD8 是合法世界坐标      192~201 个
//        → 目标 +0x120 自指                    1 个 ← 玩家
//
// 这套判据里没有任何写死地址，游戏重新编译（堆地址全变、槽地址全变）后依然成立。
// 唯一写死的游戏常识是"坐标是三个连续 float32"。

package main

import (
	"encoding/binary"
	"encoding/json"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
	"unsafe"
)

const (
	chainGuestBase  = uintptr(0x7000000000)
	chainGuestLimit = uintptr(0x7000000000) + 0x20000000000 // 仅用于枚举上界
	staticScanSpan  = uintptr(512 << 20)                    // 静态区扫描范围（实测 49MB / 50ms）
	posFieldDefault = uintptr(0xD8)                         // 坐标在对象内的默认偏移（可自动学习）
	chainSelfRefOff = uintptr(0x120)                        // 自指字段偏移
	swScanChunk       = 8 << 20                               // 分块读取大小
	maxChainScan    = 12 * time.Second                      // 全窗口兜底硬超时
)

// chainLock 一次锁定的结果。槽位以「相对 guestBase 的偏移」保存，便于落盘。
type chainLock struct {
	SlotOff  uintptr `json:"slotOff"`  // 静态槽 guest VA 偏移（主）
	Slot2Off uintptr `json:"slot2Off"` // 第二槽（同一对象，间隔 0x18）
	Field    uintptr `json:"field"`    // 对象内坐标偏移
}

func (c chainLock) absSlot() uintptr  { return chainGuestBase + c.SlotOff }
func (c chainLock) absSlot2() uintptr { return chainGuestBase + c.Slot2Off }

// chainCache 落盘的定位缓存。指纹一致且经真实移动验证后可直接秒锁，不必重扫。
type chainCache struct {
	Fingerprint string  `json:"fingerprint"`
	SlotOff     uintptr `json:"slotOff"`
	Slot2Off    uintptr `json:"slot2Off"`
	Field       uintptr `json:"field"`
	ObjHint     uintptr `json:"objHint"`
	Verified    bool    `json:"verified"` // 仅在确认玩家真实移动后才置 true 并落盘，防假锁写死缓存
	SavedAt     string  `json:"savedAt"`
	Note        string  `json:"note"`
}

// chainCachePath 缓存落在核心 exe 同目录（发布包按规范禁带，.gitignore 已挡住）。
func chainCachePath() string { return filepath.Join(workDir(), "chain_cache.json") }

var chainCacheMu sync.Mutex

func loadChainCache() *chainCache {
	chainCacheMu.Lock()
	defer chainCacheMu.Unlock()
	buf, err := os.ReadFile(chainCachePath())
	if err != nil {
		return nil
	}
	var c chainCache
	if json.Unmarshal(buf, &c) != nil {
		return nil
	}
	return &c
}

func saveChainCache(c *chainCache) {
	chainCacheMu.Lock()
	defer chainCacheMu.Unlock()
	buf, _ := json.MarshalIndent(c, "", " ")
	_ = os.WriteFile(chainCachePath(), buf, 0644)
}

// gameFingerprint 游戏构建指纹：exe 与 swgame.dll 的大小+mtime，外加 dll.id。
// 指纹变化 = 游戏更新过 → 缓存槽位作废，必须重找。
func gameFingerprint(exePath string) string {
	dir := filepath.Dir(exePath)
	part := func(p string) string {
		fi, err := os.Stat(p)
		if err != nil {
			return "0-0"
		}
		return fmt.Sprintf("%d-%d", fi.Size(), fi.ModTime().Unix())
	}
	id := ""
	if b, err := os.ReadFile(filepath.Join(dir, "extracted", "swgame.dll.id")); err == nil {
		id = strings.TrimSpace(string(b))
	}
	return fmt.Sprintf("%s|%s|%s", part(exePath), part(filepath.Join(dir, "extracted", "swgame.dll")), id)
}

// ---- 小缓冲读取（漏斗要读十几万次，避免每次分配） ----
var tinyBuf [64]byte

func (l *swLocator) readSmall(addr uintptr, n uintptr) ([]byte, bool) {
	if l.h == 0 || n > uintptr(len(tinyBuf)) {
		return nil, false
	}
	var got uintptr
	r, _, _ := pReadProcessMemory.Call(
		uintptr(l.h), addr,
		uintptr(unsafe.Pointer(&tinyBuf[0])), n,
		uintptr(unsafe.Pointer(&got)),
	)
	if r == 0 || got != n {
		return nil, false
	}
	return tinyBuf[:n], true
}

func (l *swLocator) ptrAt(addr uintptr) (uintptr, bool) {
	b, ok := l.readSmall(addr, 8)
	if !ok {
		return 0, false
	}
	return uintptr(binary.LittleEndian.Uint64(b)), true
}

// tripleAt 读 12 字节并校验为合法世界坐标。
func (l *swLocator) tripleAt(addr uintptr) ([3]float32, bool) {
	b, ok := l.readSmall(addr, 12)
	if !ok {
		return [3]float32{}, false
	}
	x := math.Float32frombits(binary.LittleEndian.Uint32(b[0:4]))
	y := math.Float32frombits(binary.LittleEndian.Uint32(b[4:8]))
	z := math.Float32frombits(binary.LittleEndian.Uint32(b[8:12]))
	if !validTriple(x, y, z) {
		return [3]float32{}, false
	}
	return [3]float32{x, y, z}, true
}

// selfRefOK 判断 obj+0x120 是否为合法双向循环链表头（sead::ListNode）：
//   - 空链表：p0 == head && p1 == head（普通场景）
//   - 非空链表：鼓隆城高温/状态效果等挂载节点时，p0/p1 指向 guest 堆节点，
//     且无论字段顺序是 {prev,next} 还是 {next,prev}，必满足 *(p0+8)==head && *(p1+0)==head。
func (l *swLocator) selfRefOK(obj uintptr) bool {
	head := obj + chainSelfRefOff
	b, ok := l.readSmall(head, 16)
	if !ok {
		return false
	}
	p0 := uintptr(binary.LittleEndian.Uint64(b[0:8]))
	p1 := uintptr(binary.LittleEndian.Uint64(b[8:16]))
	if p0 == head && p1 == head {
		return true
	}
	if p0 < chainGuestBase || p0 >= chainGuestLimit || p1 < chainGuestBase || p1 >= chainGuestLimit {
		return false
	}
	if (p0&7) != 0 || (p1&7) != 0 {
		return false
	}
	back0, ok0 := l.ptrAt(p0 + 8)
	if !ok0 || back0 != head {
		return false
	}
	back1, ok1 := l.ptrAt(p1)
	return ok1 && back1 == head
}

// staticPtrAt0 obj+0x00 是否指向静态区（类型/vtable）。
func (l *swLocator) staticPtrAt0(obj uintptr) bool {
	v, ok := l.ptrAt(obj)
	return ok && v >= chainGuestBase && v < chainGuestBase+staticScanSpan
}

// ---- L1：静态区重找 ----

// resolveByStaticSlots 扫静态区收集出站指针 → 排除无坐标的 → 用自指唯一化。
// 返回锁、对象地址与人类可读的诊断串。
func (l *swLocator) resolveByStaticSlots() (chainLock, uintptr, string, bool) {
	t0 := time.Now()
	regs := enumRegions(l.h, chainGuestBase, chainGuestBase+staticScanSpan)
	if len(regs) == 0 {
		return chainLock{}, 0, "静态区不可读", false
	}

	// 目标 → 前两个引用槽
	refs := make(map[uintptr][2]uintptr, 1<<18)
	var ptrCount int
	for _, r := range regs {
		if r.protect != pageReadWrite {
			continue
		}
		for off := uintptr(0); off < r.size; off += swScanChunk {
			n := uintptr(swScanChunk)
			if off+n > r.size {
				n = r.size - off
			}
			buf, ok := readProcess(l.h, r.base+off, int(n))
			if !ok {
				continue
			}
			for i := 0; i+8 <= len(buf); i += 8 {
				v := uintptr(binary.LittleEndian.Uint64(buf[i:]))
				if v < chainGuestBase || v >= chainGuestLimit {
					continue
				}
				ptrCount++
				at := r.base + off + uintptr(i)
				e := refs[v]
				if e[0] == 0 {
					e[0] = at
				} else if e[1] == 0 {
					e[1] = at
				}
				refs[v] = e
			}
		}
	}
	scanMS := time.Since(t0).Milliseconds()

	// 漏斗 ①：+0xD8 是合法坐标
	var stage1 []uintptr
	for tgt := range refs {
		if _, ok := l.tripleAt(tgt + posFieldDefault); ok {
			stage1 = append(stage1, tgt)
		}
	}
	// 漏斗 ②：+0x120 自指 + +0x00 指向静态区
	var stage2 []uintptr
	for _, tgt := range stage1 {
		if l.selfRefOK(tgt) && l.staticPtrAt0(tgt) {
			stage2 = append(stage2, tgt)
		}
	}

	diag := fmt.Sprintf("静态区 %d 指针 / %d 目标 → 坐标合法 %d → 自指 %d（%dms）",
		ptrCount, len(refs), len(stage1), len(stage2), scanMS)

	if len(stage2) == 1 {
		obj := stage2[0]
		lk := chainLock{Field: posFieldDefault}
		if e := refs[obj]; e[0] != 0 {
			lk.SlotOff = e[0] - chainGuestBase
		}
		if e := refs[obj]; e[1] != 0 {
			lk.Slot2Off = e[1] - chainGuestBase
		}
		return lk, obj, diag, true
	}

	// ★ 不在这里"猜"坐标偏移。2026-11-06 踩过：游戏加载未完成时 +0xD8 还是 0，
	// 旧代码会去对象内乱找，把 +0x8 处的指针字节当成坐标（denormal 混过值域校验），
	// 并把 field=0x8 写进缓存 → 之后永久读垃圾。
	// 现在只认 posFieldDefault；认不出就返回失败，由 L2（日志真值锚点）兜底。
	if len(stage2) == 0 {
		diag += " / 无自指对象：游戏可能未加载完成，或注册表结构已变"
	}
	return chainLock{}, 0, diag, false
}

// ---- L2：全窗口兜底（需要真值锚点） ----

// fullScanWithAnchor 用真值坐标扫全部 guest 区，找对象。
// 只在 L1 完全失败时使用（罕见），耗时 1.5~3s，带硬超时。
func (l *swLocator) fullScanWithAnchor(anchor [3]float32) (chainLock, uintptr, bool) {
	deadline := time.Now().Add(maxChainScan)
	field := posFieldDefault
	if l.lock.Field != 0 {
		field = l.lock.Field
	}
	// 直接用 float32 比较：IEEE 754 负数转补码 int32 后大小顺序会反转，导致西半区 (X<0) 恒不命中。
	minX := anchor[0] - 0.05
	maxX := anchor[0] + 0.05

	regs := enumRegions(l.h, chainGuestBase, chainGuestLimit)
	for _, r := range regs {
		if r.protect != pageReadWrite {
			continue
		}
		for off := uintptr(0); off < r.size; off += swScanChunk {
			if time.Now().After(deadline) {
				return chainLock{}, 0, false
			}
			n := uintptr(swScanChunk)
			if off+n > r.size {
				n = r.size - off
			}
			buf, ok := readProcess(l.h, r.base+off, int(n))
			if !ok {
				continue
			}
			for i := 0; i+12 <= len(buf); i += 4 {
				x := math.Float32frombits(binary.LittleEndian.Uint32(buf[i:]))
				if !(x >= minX && x <= maxX) {
					continue
				}
				y := math.Float32frombits(binary.LittleEndian.Uint32(buf[i+4:]))
				z := math.Float32frombits(binary.LittleEndian.Uint32(buf[i+8:]))
				xMatch := math.Abs(float64(x-anchor[0])) <= 0.05
				yMatch := (anchor[1] == 0) || (math.Abs(float64(y-anchor[1])) <= 0.05)
				zMatch := math.Abs(float64(z-anchor[2])) <= 0.05
				if !xMatch || !yMatch || !zMatch {
					continue
				}
				addr := r.base + off + uintptr(i)
				// 验证对象身份：自指 或 首字段指向静态区
				if obj := addr - field; l.selfRefOK(obj) || l.staticPtrAt0(obj) {
					lk := chainLock{Field: field}
					if slot, ok := l.findSlotFor(obj); ok {
						lk.SlotOff = slot - chainGuestBase
					}
					return lk, obj, true
				}
			}
		}
	}
	return chainLock{}, 0, false
}

// findSlotFor 在静态区里找指向 obj 的槽（L2 命中后补槽位，供缓存）。
func (l *swLocator) findSlotFor(obj uintptr) (uintptr, bool) {
	regs := enumRegions(l.h, chainGuestBase, chainGuestBase+staticScanSpan)
	for _, r := range regs {
		if r.protect != pageReadWrite {
			continue
		}
		for off := uintptr(0); off < r.size; off += swScanChunk {
			n := uintptr(swScanChunk)
			if off+n > r.size {
				n = r.size - off
			}
			buf, ok := readProcess(l.h, r.base+off, int(n))
			if !ok {
				continue
			}
			for i := 0; i+8 <= len(buf); i += 8 {
				if uintptr(binary.LittleEndian.Uint64(buf[i:])) == obj {
					return r.base + off + uintptr(i), true
				}
			}
		}
	}
	return 0, false
}

// ---- 真值锚点：游戏日志 [place] 行 ----

// latestPlaceAnchor 从 savagewind.log 尾部取最近的 [place] 行。
// 格式：[place] swr:1 x=900.10 y=131.34 z=157.02 yaw=-106.8 pitch=-0.0 hour=1.17
// 游戏在每次场景切换（读档/传送/进出神庙）时打印，正好是需要重锚的时刻。
func latestPlaceAnchor(exePath string) ([3]float32, bool) {
	var out [3]float32
	if exePath == "" {
		return out, false
	}
	p := filepath.Join(filepath.Dir(exePath), "savagewind.log")
	fi, err := os.Stat(p)
	if err != nil {
		return out, false
	}
	// 太旧的锚点没意义（玩家早走远了）
	if time.Since(fi.ModTime()) > 60*time.Second {
		return out, false
	}
	f, err := os.Open(p)
	if err != nil {
		return out, false
	}
	defer f.Close()
	const tail = 128 << 10
	start := int64(0)
	if fi.Size() > tail {
		start = fi.Size() - tail
	}
	if _, err := f.Seek(start, 0); err != nil {
		return out, false
	}
	buf := make([]byte, fi.Size()-start)
	n, _ := f.Read(buf)
	lines := strings.Split(string(buf[:n]), "\n")
	for i := len(lines) - 1; i >= 0; i-- {
		ln := strings.TrimSpace(lines[i])
		if !strings.HasPrefix(ln, "[place]") {
			continue
		}
		var x, y, z float64
		if _, err := fmt.Sscanf(ln[7:], " swr:1 x=%f y=%f z=%f", &x, &y, &z); err != nil {
			continue
		}
		return [3]float32{float32(x), float32(y), float32(z)}, true
	}
	return out, false
}

// ---- 相机（视野方向）静态链自动发现 ----

const (
	camPosOffDefault = uintptr(0x2A0)
	camRotOffDefault = uintptr(0x270)
)

func ortho3x4OK(r0, r1, r2 [3]float32) bool {
	rows := [3][3]float32{r0, r1, r2}
	for i := 0; i < 3; i++ {
		for j := 0; j < 3; j++ {
			if rows[i][j] != rows[i][j] {
				return false
			}
		}
		n := math.Sqrt(float64(rows[i][0]*rows[i][0] + rows[i][1]*rows[i][1] + rows[i][2]*rows[i][2]))
		if math.Abs(n-1.0) >= 0.05 {
			return false
		}
	}
	for i := 0; i < 3; i++ {
		for j := i + 1; j < 3; j++ {
			dot := rows[i][0]*rows[j][0] + rows[i][1]*rows[j][1] + rows[i][2]*rows[j][2]
			if math.Abs(float64(dot)) >= 0.08 {
				return false
			}
		}
	}
	return true
}

func hasMat3x4InBuf(b []byte) bool {
	if len(b) < 48 {
		return false
	}
	n := len(b) / 4
	fl := make([]float32, n)
	for i := range fl {
		fl[i] = math.Float32frombits(binary.LittleEndian.Uint32(b[i*4:]))
	}
	for i := 0; i+12 <= len(fl); i++ {
		if ortho3x4OK(
			[3]float32{fl[i], fl[i+1], fl[i+2]},
			[3]float32{fl[i+4], fl[i+5], fl[i+6]},
			[3]float32{fl[i+8], fl[i+9], fl[i+10]},
		) {
			return true
		}
	}
	return false
}

// tripleRawAt 读 12 字节坐标（不走大世界原点过滤，供相机神庙内/外通用）。
func (l *swLocator) tripleRawAt(addr uintptr) ([3]float32, bool) {
	b, ok := l.readSmall(addr, 12)
	if !ok {
		return [3]float32{}, false
	}
	x := math.Float32frombits(binary.LittleEndian.Uint32(b[0:4]))
	y := math.Float32frombits(binary.LittleEndian.Uint32(b[4:8]))
	z := math.Float32frombits(binary.LittleEndian.Uint32(b[8:12]))
	if x != x || y != y || z != z || x < -7000 || x > 7000 || z < -7000 || z > 7000 || y < -600 || y > 5000 {
		return [3]float32{}, false
	}
	return [3]float32{x, y, z}, true
}

// resolveCameraByStaticSlots 依据玩家当前位置，在静态区出站指针目标中定位唯一的相机对象。
func (l *swLocator) resolveCameraByStaticSlots(playerPos [3]float32) (slotOff, obj, posOff uintptr, ok bool) {
	regs := enumRegions(l.h, chainGuestBase, chainGuestBase+staticScanSpan)
	if len(regs) == 0 {
		return 0, 0, 0, false
	}
	refs := make(map[uintptr]uintptr, 1<<17)
	for _, r := range regs {
		if r.protect != pageReadWrite {
			continue
		}
		for off := uintptr(0); off < r.size; off += swScanChunk {
			n := uintptr(swScanChunk)
			if off+n > r.size {
				n = r.size - off
			}
			buf, rok := readProcess(l.h, r.base+off, int(n))
			if !rok {
				continue
			}
			for i := 0; i+8 <= len(buf); i += 8 {
				v := uintptr(binary.LittleEndian.Uint64(buf[i:]))
				if v < chainGuestBase || v >= chainGuestLimit {
					continue
				}
				if _, exists := refs[v]; !exists {
					refs[v] = r.base + off + uintptr(i) - chainGuestBase
				}
			}
		}
	}

	type camHit struct {
		slotOff uintptr
		obj     uintptr
		posOff  uintptr
	}
	var hits []camHit
	for tgt, sOff := range refs {
		// 快速路径：优先试已知相机偏移 +0x2A0 及其前方的 3x4 矩阵 (+0x270)
		if cpos, cok := l.tripleRawAt(tgt + camPosOffDefault); cok {
			d := dist3(cpos, playerPos)
			if d >= 0.6 && d <= 16.0 {
				if mbuf, mok := readProcess(l.h, tgt+camRotOffDefault, 48); mok && hasMat3x4InBuf(mbuf) {
					hits = append(hits, camHit{slotOff: sOff, obj: tgt, posOff: camPosOffDefault})
					if len(hits) > 1 {
						return 0, 0, 0, false
					}
					continue
				}
			}
		}
	}
	if len(hits) == 1 {
		return hits[0].slotOff, hits[0].obj, hits[0].posOff, true
	}
	return 0, 0, 0, false
}
