// tracker_savagewind.go — Savage Wind 插头（静态指针链 + 结构自证）。
//
// 收敛后只回答：进程在不在、怎么取锁（L0 缓存 → L1 静态区 → L2 锚点）、怎么读坐标、
// 锁还健康吗（结构自证）。主循环（神庙/传送/保持/发布/失锁重扫）在 locate_loop.go。
//
// 与模拟器三家的根本差别：它是**验身份**（+0x120 自指 + 首字段指向静态区），
// 所以 VerifyMode = skip（不需要玩家走两步）。

package main

import (
	"context"
	"fmt"
	"math"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
)

type swLocator struct {
	h        syscall.Handle
	procName string

	lock         chainLock
	obj          uintptr
	hasLock      bool
	cache        *chainCache
	fp           string
	lockVerified bool
	lockHow      string
	lockPos      [3]float32
	hasLockPos   bool

	// 相机锁（独立于玩家锁，失败不影响位置输出）
	camSlotOff  uintptr
	camObj      uintptr
	camPosOff   uintptr
	hasCamLock  bool
	lastCamScan time.Time
	camFail     int

	fail int

	pendingAnchor    [3]float32
	hasPendingAnchor bool
}

func newSavageWindLocator(name string) *swLocator {
	l := &swLocator{procName: name, lock: chainLock{Field: posFieldDefault}}
	l.cache = loadChainCache()
	return l
}

// attachGame 找到可定位的游戏进程：判据只有一条——能读到 guestBase 起 16 字节。
// Savage Wind 带启动参数会自我重启，同名的空壳进程读不到，自动跳过。
func attachGame(name string) (uint32, syscall.Handle, int) {
	cands := []uint32{swManualPID}
	if swManualPID == 0 {
		cands = findProcessPIDs(name)
	}
	dbg := debugProbe.Load()
	for _, pid := range cands {
		h := openProcessRO(pid)
		if h == 0 {
			if dbg {
				fmt.Printf("  [probe] pid %d 打不开，跳过\n", pid)
			}
			continue
		}
		if _, ok := readProcess(h, chainGuestBase, 16); !ok {
			syscall.CloseHandle(h)
			if dbg {
				fmt.Printf("  [probe] pid %d 无 guest 映射（空壳），跳过\n", pid)
			}
			continue
		}
		return pid, h, len(cands)
	}
	return 0, 0, len(cands)
}

// validTriple 校验坐标三元组物理合法性。
// PC 版靠静态链结构自证，不做模拟器版的大世界原点盒子过滤，原生放行神庙/室内小坐标。
func validTriple(x, alt, z float32) bool {
	if x != x || alt != alt || z != z {
		return false
	}
	if x == 0 && alt == 0 && z == 0 {
		return false
	}
	if x <= -7000 || x >= 7000 || z <= -7000 || z >= 7000 || alt <= -600 || alt >= 5000 {
		return false
	}
	for _, v := range []float32{x, alt, z} {
		a := math.Abs(float64(v))
		if a != 0 && a < 1e-6 {
			return false
		}
	}
	return true
}

func (l *swLocator) sampleCamFacing(pos [3]float32) (float64, bool) {
	if !l.hasCamLock {
		if time.Since(l.lastCamScan) >= 3*time.Second {
			l.lastCamScan = time.Now()
			if sOff, obj, pOff, ok := l.resolveCameraByStaticSlots(pos); ok {
				l.camSlotOff, l.camObj, l.camPosOff = sOff, obj, pOff
				l.hasCamLock, l.camFail = true, 0
				fmt.Printf("  [cam] 相机命中：槽 0x%X 对象 0x%X (+0x%X)\n", sOff, obj, pOff)
			}
		}
	}
	if !l.hasCamLock {
		return 0, false
	}
	cpos, ok := l.tripleRawAt(l.camObj + l.camPosOff)
	if !ok {
		if l.camFail++; l.camFail >= 5 {
			l.hasCamLock, l.camObj, l.camSlotOff, l.camFail = false, 0, 0, 0
		}
		return 0, false
	}
	l.camFail = 0
	dx := float64(pos[0] - cpos[0])
	dz := float64(pos[2] - cpos[2])
	if dx*dx+dz*dz < 0.04 {
		return 0, false
	}
	return math.Atan2(dz, dx) * 180.0 / math.Pi, true
}

// ---- L0 缓存 ----

func (l *swLocator) tryCachedLock() bool {
	if l.cache == nil || l.cache.SlotOff == 0 {
		return false
	}
	if l.cache.Field != posFieldDefault {
		fmt.Printf("  [lock] 缓存里的坐标字段可疑（0x%X），忽略缓存\n", l.cache.Field)
		l.cache = nil
		return false
	}
	obj, ok := l.ptrAt(chainGuestBase + l.cache.SlotOff)
	if !ok || obj < chainGuestBase || obj >= chainGuestLimit {
		return false
	}
	if _, ok := l.tripleAt(obj + posFieldDefault); !ok {
		return false
	}
	if !l.selfRefOK(obj) || !l.staticPtrAt0(obj) {
		return false
	}
	l.lock = chainLock{SlotOff: l.cache.SlotOff, Slot2Off: l.cache.Slot2Off, Field: posFieldDefault}
	l.obj, l.hasLock = obj, true
	return true
}

// acquireLock 逐级降级找锁：指定锚点 → L0 缓存 → L1 静态区 → L2 全窗口。
func (l *swLocator) acquireLock() bool {
	if l.fp == "" {
		l.fp = gameFingerprint(getGameExePath())
	}

	if l.hasPendingAnchor {
		a := l.pendingAnchor
		l.hasPendingAnchor = false
		fmt.Printf("  [lock] 按指定坐标重找：%.2f/%.2f/%.2f…\n", a[0], a[1], a[2])
		if lk, obj, ok := l.fullScanWithAnchor(a); ok {
			l.lock, l.obj, l.hasLock = lk, obj, true
			l.rememberLock("指定坐标")
			return true
		}
		fmt.Println("  [lock] 指定坐标未命中，继续常规降级")
	}

	if l.cache != nil && l.cache.Fingerprint == l.fp {
		if l.tryCachedLock() {
			l.lockVerified = l.cache.Verified
			l.hasLockPos = false
			l.lockHow = l.cache.Note
			fmt.Printf("  [lock] 缓存槽命中（槽 0x%X）对象 0x%X\n", l.cache.SlotOff, l.obj)
			return true
		}
		fmt.Println("  [lock] 缓存槽失效，降级静态区重找")
		l.cache = nil
	}

	if lk, obj, diag, ok := l.resolveByStaticSlots(); ok {
		l.lock, l.obj, l.hasLock = lk, obj, true
		l.rememberLock("静态区漏斗")
		fmt.Printf("  [lock] 静态区命中：%s\n", diag)
		return true
	} else {
		fmt.Printf("  [lock] 静态区未命中：%s\n", diag)
	}

	anchor, okAnchor := latestPlaceAnchor(getGameExePath())
	if !okAnchor {
		return false
	}
	fmt.Printf("  [lock] 启用全窗口兜底，锚点 %.2f/%.2f/%.2f…\n", anchor[0], anchor[1], anchor[2])
	if lk, obj, ok := l.fullScanWithAnchor(anchor); ok {
		l.lock, l.obj, l.hasLock = lk, obj, true
		l.rememberLock("全窗口锚点")
		fmt.Printf("  [lock] 全窗口命中：对象 0x%X 槽 0x%X\n", obj, lk.SlotOff)
		return true
	}
	fmt.Println("  [lock] 全窗口兜底未命中")
	return false
}

// rememberLock 记录当前锁定的候选缓存，但不立即落盘；
// 待 Read() 确认玩家真实移动 >= 1.5m 后再调用 commitVerifiedCache() 落盘，防假锁写死缓存。
func (l *swLocator) rememberLock(how string) {
	l.lockVerified = false
	l.hasLockPos = false
	l.lockHow = how
}

func (l *swLocator) commitVerifiedCache() {
	if l.lockVerified || l.lock.SlotOff == 0 {
		return
	}
	l.lockVerified = true
	if l.fp == "" {
		l.fp = gameFingerprint(getGameExePath())
	}
	c := &chainCache{
		Fingerprint: l.fp,
		SlotOff:     l.lock.SlotOff,
		Slot2Off:    l.lock.Slot2Off,
		Field:       l.lock.Field,
		ObjHint:     l.obj,
		Verified:    true,
		SavedAt:     time.Now().Format("2006-01-02 15:04:05"),
		Note:        l.lockHow,
	}
	l.cache = c
	saveChainCache(c)
}

// ---- 插头 ----

type savageWindPlug struct {
	l         *swLocator
	rescanReq atomic.Bool
}

func (p *savageWindPlug) Name() string                   { return "Savage Wind" }
func (p *savageWindPlug) Source() string                 { return "chain" }
func (p *savageWindPlug) VerifyMode() verifyMode         { return verifySkip }
func (p *savageWindPlug) AcquireInterval() time.Duration { return 3 * time.Second }

// Attached 保证句柄有效；进程退出会自动丢句柄，下一拍重新挑真身。
func (p *savageWindPlug) Attached() bool {
	l := p.l
	if l.h != 0 {
		var code uint32
		if err := syscall.GetExitCodeProcess(l.h, &code); err == nil && code != 259 /* STILL_ACTIVE */ {
			syscall.CloseHandle(l.h)
			l.h = 0
			l.hasLock, l.obj = false, 0
			l.cache, l.fp = nil, ""
			return false
		}
		return true
	}
	pid, h, _ := attachGame(l.procName)
	if h == 0 {
		return false
	}
	l.h = h
	setGameExePath(swProcessExePath(h))
	l.cache = loadChainCache()
	l.fp = ""
	procPID = pid
	fmt.Printf("  [game] 已附加 savagewind.exe，PID %d\n", pid)
	return true
}

// Acquire 取锁（L0/L1/L2），返回对象地址与当前坐标。
func (p *savageWindPlug) Acquire() (uintptr, [3]float32, int, bool) {
	l := p.l
	l.hasLock = false
	if !l.acquireLock() {
		return 0, [3]float32{}, 0, false
	}
	pos, ok := l.tripleAt(l.obj + l.lock.Field)
	if !ok {
		return 0, [3]float32{}, 0, false
	}
	return l.obj, pos, 1, true
}

// Read 读锁对象坐标，并顺带更新相机朝向（SW 有真实相机）。
func (p *savageWindPlug) Read(addr uintptr) ([3]float32, bool) {
	l := p.l
	if l.h == 0 {
		return [3]float32{}, false
	}
	field := l.lock.Field
	if field == 0 {
		field = posFieldDefault
	}
	pos, ok := l.tripleAt(addr + field)
	if !ok {
		if l.fail++; l.fail >= 5 {
			l.hasLock = false
		}
		return [3]float32{}, false
	}
	l.fail = 0
	if !l.lockVerified {
		if !l.hasLockPos {
			l.lockPos = pos
			l.hasLockPos = true
		} else if dist3(pos, l.lockPos) >= 1.5 {
			l.commitVerifiedCache()
		}
	}
	if facing, okCam := l.sampleCamFacing(pos); okCam {
		setCamFacing(facing, true)
	}
	return pos, true
}

// OnLockDropped 丢锁或重扫时清空内存缓存，避免假锁反复命中旧缓存死循环。
func (p *savageWindPlug) OnLockDropped() {
	l := p.l
	l.hasLock = false
	l.lockVerified = false
	l.hasLockPos = false
	l.cache = nil
}

// Healthy 结构自证：+0x120 自指 + 首字段指向静态区（结构坏了才是坏锁）。
func (p *savageWindPlug) Healthy() bool {
	l := p.l
	if l.obj == 0 {
		return false
	}
	return l.selfRefOK(l.obj) && l.staticPtrAt0(l.obj)
}

func (p *savageWindPlug) SetManualTarget(x, z float32) {
	p.l.pendingAnchor = [3]float32{x, 0, z}
	p.l.hasPendingAnchor = true
}

// ---- Tracker 外壳 ----

type swTracker struct {
	plug     *savageWindPlug
	done     chan struct{}
	rescanCh chan *RescanRequest
	once     sync.Once
}

func newSavageWindTracker(pid uint32) *swTracker {
	_ = pid // 自动探测不写 swManualPID（游戏重启会换 PID，写死会永远附加不上）
	plug := &savageWindPlug{l: newSavageWindLocator("savagewind.exe")}
	return &swTracker{plug: plug, done: make(chan struct{}), rescanCh: make(chan *RescanRequest, 4)}
}

func (t *swTracker) Name() string { return "savagewind" }

func (t *swTracker) Start(ctx context.Context) {
	defer func() {
		if t.plug != nil && t.plug.l != nil && t.plug.l.h != 0 {
			syscall.CloseHandle(t.plug.l.h)
			t.plug.l.h = 0
		}
	}()
	logInfo("Savage Wind 追踪管道已启动 (静态指针链 / 结构自证) / SW pipeline started (static chain, structural verify)")
	runLocateLoop(ctx, t.done, t.rescanCh, t.plug)
}

func (t *swTracker) Stop() { t.once.Do(func() { close(t.done) }) }

// Rescan 重新定位；带目标坐标时以该坐标为锚点。
func (t *swTracker) Rescan(req *RescanRequest) {
	select {
	case t.rescanCh <- req:
	default:
	}
}
