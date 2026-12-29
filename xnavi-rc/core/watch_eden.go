// watch_eden.go — Eden 插头（User Heap 动力学扫描 + RingBuffer 活槽跟踪）。
//
// 架构收敛：与 Cemu / Ryujinx / Savage Wind 共用 locate_loop.go 统一主循环
// （神庙进出 / 传送接管 / 保持 / 乒乓检测 / 验证 / 发布 / 失锁重扫），
// 本文件只负责 Eden 独有的：
//   1. User Heap 窗口扫描 + 运动学初筛（Acquire）
//   2. RingBuffer 副本活槽跟踪（Read）
//   3. 多候选走动仲裁（Arbitrate）

package main

import (
	"context"
	"encoding/binary"
	"math"
	"os"
	"sort"
	"sync"
	"sync/atomic"
	"time"
)

type candSlot struct {
	addr  uintptr
	init  [3]float32
	last  [3]float32 // 最近一次采样位置
	addrs []uintptr  // 组内全部副本地址（真身环形缓冲逐帧轮换槽位，仲裁需全读）
}

// edenArbitrationConfirmed 走动仲裁唯一硬标准：相对初始位置净位移 >=0.5m（且 <150m）。
// 0.1m 网格同组静态副本最大内部间距为 sqrt(3)*0.1 ≈ 0.173m，要求 >=0.5m 可彻底封死原地双副本乒乓假验证（Debug #2）。
func edenArbitrationConfirmed(initPos, curPos [3]float32) bool {
	d := dist3(curPos, initPos)
	return d >= 0.5 && d < 150.0
}

type EdenTracker struct {
	p        *edenPlatform
	rescanCh chan *RescanRequest
	stopCh   chan struct{}
}

func NewEdenTracker(p *edenPlatform) *EdenTracker {
	return &EdenTracker{
		p:        p,
		rescanCh: make(chan *RescanRequest, 4),
		stopCh:   make(chan struct{}),
	}
}

func (t *EdenTracker) Name() string { return "botw-eden" }

func (t *EdenTracker) Stop() {
	select {
	case <-t.stopCh:
	default:
		close(t.stopCh)
	}
}

func (t *EdenTracker) Rescan(req *RescanRequest) {
	select {
	case t.rescanCh <- req:
	default:
	}
}

// readEdenActor 直接按小端读取 12 字节并经 WorldCoordOK 校验。
func readEdenActor(h uintptr, addr uintptr) ([3]float32, bool) {
	return readEdenActorMode(h, addr, false)
}

// readEdenActorMode shrine=true 时用神庙本地尺度校验（ShrineCoordOK）。
func readEdenActorMode(h uintptr, addr uintptr, shrine bool) ([3]float32, bool) {
	buf := readMem(h, addr, 12)
	if len(buf) < 12 {
		return [3]float32{}, false
	}
	x := math.Float32frombits(binary.LittleEndian.Uint32(buf[0:]))
	y := math.Float32frombits(binary.LittleEndian.Uint32(buf[4:]))
	z := math.Float32frombits(binary.LittleEndian.Uint32(buf[8:]))
	if shrine {
		if !ShrineCoordOK(x, y, z) {
			return [3]float32{}, false
		}
		if math.Abs(float64(x)) > 7000 || math.Abs(float64(z)) > 7000 || y < -600 || y > 5000 {
			return [3]float32{}, false
		}
	} else if !WorldCoordOK(x, y, z) {
		return [3]float32{}, false
	}
	return [3]float32{x, y, z}, true
}

// edenPlug Eden 平台插头，接入 runLocateLoop。
type edenPlug struct {
	p           *edenPlatform
	ctx         context.Context
	stopCh      <-chan struct{}
	lockedAddr  uintptr
	prev        [3]float32
	hasPrev     bool
	shrineMode  bool
	bssLock     bool // true = L0 主模块 .bss 跨场景持久槽；false = L1 User Heap 动力学槽
	trackAddrs  []uintptr
	cands       []candSlot
	hasManual   bool
	manual      [3]float32
	lastWaitLog time.Time
}

func (e *edenPlug) stopped() bool {
	if e.ctx != nil && e.ctx.Err() != nil {
		return true
	}
	if e.stopCh != nil {
		select {
		case <-e.stopCh:
			return true
		default:
		}
	}
	return false
}

func (e *edenPlug) Name() string                 { return "Eden" }
func (e *edenPlug) Source() string               { return "player" }
func (e *edenPlug) Attached() bool               { return e.p.Attach() }
func (e *edenPlug) VerifyMode() verifyMode       { return verifyMotion }
func (e *edenPlug) AcquireInterval() time.Duration { return time.Second }

func (e *edenPlug) SetManualTarget(x, z float32) {
	e.hasManual = true
	e.manual = [3]float32{x, 0, z}
	logInfo("Eden 手工校准目标: (%.1f, %.1f) / Eden manual target set: (%.1f, %.1f)", x, z, x, z)
}

func (e *edenPlug) OnLockDropped() {
	e.lockedAddr = 0
	e.hasPrev = false
	e.shrineMode = false
	e.bssLock = false
	e.trackAddrs = nil
	e.cands = nil
	EdenClearRefCenter()
}

// Read 读取当前锁定坐标；L0 .bss 持久槽直读放行神庙中轴线，L1 堆槽支持 RingBuffer 活槽跟踪。
func (e *edenPlug) Read(addr uintptr) ([3]float32, bool) {
	h := e.p.Handle()
	readAddr := e.lockedAddr
	if readAddr == 0 {
		readAddr = addr
	}
	shrineMode := e.bssLock || e.shrineMode
	d, ok := readEdenActorMode(h, readAddr, shrineMode)
	if !ok {
		for i := 0; i < 3; i++ {
			time.Sleep(30 * time.Millisecond)
			if d, ok = readEdenActorMode(h, readAddr, shrineMode); ok {
				break
			}
		}
	}
	// 刚进神庙时坐标切到本地近零尺度，WorldCoordOK 可能拒收；试探一次 ShrineCoordOK。
	if !ok && !shrineMode {
		if ds, okS := readEdenActorMode(h, readAddr, true); okS && isShrineScale(ds) {
			d, ok = ds, true
		}
	}

	// L1 RingBuffer 活槽跟踪：真身每帧写不同槽位，在组内副本找离上一位置最近且确有变化的活槽。
	if ok && !e.bssLock && len(e.trackAddrs) > 1 && e.hasPrev {
		bestP := e.prev
		bestAddr := readAddr
		bestStep := float32(-1)
		for _, a := range e.trackAddrs {
			if a == readAddr {
				continue
			}
			p, okP := readEdenActorMode(h, a, e.shrineMode || isShrineScale(d))
			if !okP {
				continue
			}
			step := dist3(p, e.prev)
			if step < 0.05 || step >= 30.0 {
				continue
			}
			if bestStep < 0 || step < bestStep {
				bestStep, bestP, bestAddr = step, p, a
			}
		}
		if bestStep >= 0 {
			e.lockedAddr = bestAddr
			d = bestP
		}
	}

	if ok {
		e.shrineMode = isShrineScale(d)
		e.prev, e.hasPrev = d, true
	}
	return d, ok
}

// scanBss L0 扫描：主模块 .bss 全局持久槽（~48MB，约 43ms，全量通常仅 ~9 条候选）。
// 跨大传送、跨神庙进出地址永不销毁，零静物干扰；有手工目标或存档锚点时优先按距离排序。
func (e *edenPlug) scanBss() bool {
	h := e.p.Handle()
	blks := edenMainBssBlocks(h)
	if len(blks) == 0 {
		return false
	}
	var slots []EdenBssSlot
	const chunk = 8 << 20
	const overlap = 0x40
	for _, b := range blks {
		for off := uintptr(0); off < b.Size; off += chunk {
			if e.stopped() {
				return false
			}
			n := chunk
			if rem := int(b.Size - off); rem < n {
				n = rem
			}
			if uintptr(n) < b.Size-off {
				n += overlap
			}
			buf := readMem(h, b.Base+off, n)
			if len(buf) < 0x2C {
				continue
			}
			slots = append(slots, FindEdenBssSlots(buf, b.Base+off)...)
		}
	}
	if len(slots) == 0 {
		return false
	}

	// 去重（跨 chunk overlap 可能重复命中同一地址）
	seen := make(map[uintptr]struct{}, len(slots))
	uniq := slots[:0]
	for _, s := range slots {
		if _, dup := seen[s.Addr]; dup {
			continue
		}
		seen[s.Addr] = struct{}{}
		uniq = append(uniq, s)
	}
	slots = uniq

	// 若有手工目标或存档锚点，按距目标水平距离升序排，使最可能的真身排在首位。
	var refX, refZ float32
	hasRef := false
	if e.hasManual {
		refX, refZ, hasRef = e.manual[0], e.manual[2], true
	} else if anchors := currentGame.SaveAnchors(e.p); len(anchors) > 0 {
		refX, refZ, hasRef = anchors[0].Pos[0], anchors[0].Pos[2], true
	}
	if hasRef {
		distXZ := func(p [3]float32) float64 {
			dx := float64(p[0] - refX)
			dz := float64(p[2] - refZ)
			return dx*dx + dz*dz
		}
		sort.Slice(slots, func(i, j int) bool {
			return distXZ(slots[i].Pos) < distXZ(slots[j].Pos)
		})
	}

	best := slots[0]
	e.lockedAddr = best.Addr
	e.prev = best.Pos
	e.hasPrev = true
	e.shrineMode = isShrineScale(best.Pos)
	e.bssLock = true
	e.trackAddrs = nil

	e.cands = e.cands[:0]
	for i := 0; i < len(slots) && i < 64; i++ {
		e.cands = append(e.cands, candSlot{
			addr:  slots[i].Addr,
			init:  slots[i].Pos,
			last:  slots[i].Pos,
			addrs: []uintptr{slots[i].Addr},
		})
	}
	logInfo("Eden L0 主模块持久槽扫描命中 %d 条候选，首选 0x%X (%.1f, %.1f, %.1f) / L0 .bss persistent scan: %d candidates",
		len(slots), best.Addr, best.Pos[0], best.Pos[1], best.Pos[2], len(slots))
	return true
}

// pickCenter 扫描中心：手工目标 > 最新存档锚点；都没有就等用户存档。
func (e *edenPlug) pickCenter() ([3]float32, float32, bool) {
	if e.hasManual {
		logInfo("Eden 扫描手工定向窗口 150m (%.1f, %.1f)... / Scanning manual window 150m near (%.1f, %.1f)...",
			e.manual[0], e.manual[2], e.manual[0], e.manual[2])
		return e.manual, 150.0, true
	}
	anchors := currentGame.SaveAnchors(e.p)
	if len(anchors) == 0 {
		state.mu.Lock()
		state.ok = false
		state.source = "waiting for save anchor (press [+] in game)"
		state.mu.Unlock()
		return [3]float32{}, 0, false
	}
	a := anchors[0]
	fresh := false
	if fi, err := os.Stat(a.Path); err == nil && time.Since(fi.ModTime()) <= 120*time.Second {
		fresh = true
	}
	if fresh {
		logInfo("Eden 发现新鲜存档 (<=120s)，扫描 120m 锚点窗口 (%.1f, %.1f, %.1f)... / Fresh save detected, scanning window 120m...",
			a.Pos[0], a.Pos[1], a.Pos[2])
	} else {
		logInfo("Eden 扫描存档锚点 120m 窗口 (%.1f, %.1f, %.1f)... / Scanning save anchor window 120m...",
			a.Pos[0], a.Pos[1], a.Pos[2])
	}
	return a.Pos, 120.0, true
}

// selectEdenDistanceBucket 从按最大半径扫出的候选里，按 radii 升序返回首个非空距离档。
// 与连续扫 120m -> 400m -> 3000m 三遍完全等价，但只读一遍 User Heap。
func selectEdenDistanceBucket(hits []EdenHit, radii []float32) []EdenHit {
	if len(hits) == 0 || len(radii) == 0 {
		return nil
	}
	for _, r := range radii {
		if r <= 0 {
			return hits
		}
		var bucket []EdenHit
		for _, h := range hits {
			if h.Dist <= r {
				bucket = append(bucket, h)
			}
		}
		if len(bucket) > 0 {
			return bucket
		}
	}
	return nil
}

// Acquire 取锁：先确认真实 Switch DRAM 已就绪（避免启动窗口期空扫）；
// L0 优先扫主模块 .bss 持久槽；未命中则降级 L1 User Heap 单遍扫描按距离分桶。
func (e *edenPlug) Acquire() (uintptr, [3]float32, int, bool) {
	if e.stopped() {
		return 0, [3]float32{}, 0, false
	}
	if !edenGameReady(e.p.Handle()) {
		if time.Since(e.lastWaitLog) >= 10*time.Second {
			e.lastWaitLog = time.Now()
			logInfo("Eden 已检测到，等待进入游戏加载内存（暂不扫描） / Eden detected, waiting for game DRAM…")
		}
		return 0, [3]float32{}, 0, false
	}
	if e.scanBss() {
		e.hasManual = false
		return e.lockedAddr, e.prev, len(e.cands), true
	}
	if e.stopped() {
		return 0, [3]float32{}, 0, false
	}
	center, radius, ok := e.pickCenter()
	if !ok {
		return 0, [3]float32{}, 0, false
	}
	radii := []float32{radius}
	if !e.hasManual {
		radii = []float32{radius, 400, 3000}
	}
	if e.scanNearMulti(center, radii) {
		e.hasManual = false
		return e.lockedAddr, e.prev, len(e.cands), true
	}
	if !e.stopped() {
		logInfo("Eden 扫描未发现活动玩家 (等待进入 3D 游戏世界)... / No live player found (waiting for 3D world)...")
	}
	return 0, [3]float32{}, 0, false
}

// Arbitrate 多候选走动仲裁：从初始位置净位移 >=0.5m（且 <150m）的候选组胜出。
func (e *edenPlug) Arbitrate() (uintptr, [3]float32, bool) {
	if len(e.cands) == 0 {
		return 0, [3]float32{}, false
	}
	h := e.p.Handle()
	for ci := range e.cands {
		c := &e.cands[ci]
		scanAddrs := c.addrs
		if len(scanAddrs) == 0 {
			scanAddrs = []uintptr{c.addr}
		}
		var bestP [3]float32
		var bestAddr uintptr
		bestStep := float32(-1)
		for _, a := range scanAddrs {
			p, okP := readEdenActorMode(h, a, e.bssLock)
			if !okP {
				continue
			}
			step := dist3(p, c.last)
			if step < 0.05 || step >= 150.0 {
				continue
			}
			if bestStep < 0 || step < bestStep {
				bestStep, bestP, bestAddr = step, p, a
			}
		}
		if bestStep < 0 {
			continue
		}
		c.last = bestP
		if edenArbitrationConfirmed(c.init, bestP) {
			e.lockedAddr = bestAddr
			e.prev, e.hasPrev = bestP, true
			e.shrineMode = isShrineScale(bestP)
			if !e.bssLock {
				e.trackAddrs = c.addrs
			}
			e.cands = nil
			edenSetRefCenter(bestP)
			return bestAddr, bestP, true
		}
	}
	return 0, [3]float32{}, false
}

// scanNearMulti 在 center 附近按 max(radii) 单遍扫 User Heap 动力学三元组，
// 再按 radii 升序选取首个非空距离档（与多遍扫描结果等价，读量降为 1/3）。
// 扫描期间感知取消信号与句柄失效，避免进程退出后继续空扫。
func (e *edenPlug) scanNearMulti(center [3]float32, radii []float32) bool {
	if len(radii) == 0 || e.stopped() {
		return false
	}
	maxRadius := radii[0]
	for _, r := range radii[1:] {
		if r > maxRadius {
			maxRadius = r
		}
	}
	h := e.p.Handle()
	blks := edenHeapBlocks(h, 0.0625)
	if len(blks) == 0 {
		return false
	}

	var allHits []EdenHit
	var mu sync.Mutex
	var aborted atomic.Bool

	const chunk = 8 << 20
	const overlap = 256
	const sleepPerChunk = 4 * time.Millisecond
	workers := 4

	type scanJob struct {
		addr uintptr
		n    int
	}
	var jobs []scanJob
	for _, b := range blks {
		if b.Size == 0 {
			continue
		}
		for off := uintptr(0); off < b.Size; off += uintptr(chunk) {
			n := chunk
			if remain := int(b.Size - off); remain < n {
				n = remain
			}
			if uintptr(n) < b.Size-off {
				n += overlap
			}
			jobs = append(jobs, scanJob{b.Base + off, n})
		}
	}
	if len(jobs) == 0 {
		return false
	}

	ch := make(chan scanJob, workers*2)
	var wg sync.WaitGroup
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for j := range ch {
				if aborted.Load() || e.stopped() {
					continue
				}
				buf := readMem(h, j.addr, j.n)
				if len(buf) == 0 {
					if !hLive(h) {
						aborted.Store(true)
					}
					continue
				}
				time.Sleep(sleepPerChunk)
				if len(buf) < 12 {
					continue
				}
				hits := FindEdenTriples(buf, j.addr, &center, maxRadius)
				if len(hits) == 0 {
					continue
				}
				mu.Lock()
				allHits = append(allHits, hits...)
				mu.Unlock()
			}
		}()
	}
	for _, j := range jobs {
		if aborted.Load() || e.stopped() {
			break
		}
		ch <- j
	}
	close(ch)
	wg.Wait()

	if aborted.Load() || e.stopped() {
		return false
	}

	var rawIdentHits []EdenHit
	for _, hit := range allHits {
		if !WorldCoordOK(hit.P[0], hit.P[1], hit.P[2]) {
			continue
		}
		if hit.Run >= 2 {
			rawIdentHits = append(rawIdentHits, hit)
		}
	}
	identHits := selectEdenDistanceBucket(rawIdentHits, radii)
	if len(identHits) == 0 {
		return false
	}

	groups := GroupEdenHits(identHits, nil)
	if len(groups) == 0 {
		return false
	}

	addrsByCell := make(map[string][]uintptr)
	for _, hit := range identHits {
		k := edenMotionKey(hit.P)
		if len(addrsByCell[k]) < 64 {
			addrsByCell[k] = append(addrsByCell[k], hit.Addr)
		}
	}

	// 运动学初筛放宽至前 256 组，避免多静物区把 Run=2 真玩家截断在池外（Debug 50#）。
	var motion map[string]edenMotion
	if len(groups) > 1 {
		top := groups
		if len(top) > 256 {
			top = top[:256]
		}
		motion = edenSampleMotionAddrsMode(h, top, addrsByCell, 3, false)
		groups = GroupEdenHits(identHits, motion)
	}

	best := groups[0]
	if motion != nil {
		var bestM edenMotion
		for _, g := range groups {
			m := motion[edenMotionKey(g.P)]
			if m.sustained() && m.maxD > bestM.maxD {
				best, bestM = g, m
			}
		}
	}

	e.lockedAddr = best.Addr
	e.prev = best.P
	e.hasPrev = true
	e.shrineMode = false
	e.bssLock = false
	e.trackAddrs = addrsByCell[edenMotionKey(best.P)]

	// L1 仲裁池混合入池：前 32 个按运动/Run 排，另保留 32 个距锚点最近的未入池组，
	// 防止静物密集区高 Run 静态表把低 Run 真玩家挤出仲裁池（Debug 50#）。
	e.cands = e.cands[:0]
	added := make(map[string]struct{}, 64)
	addCand := func(g EdenHit) {
		k := edenMotionKey(g.P)
		if _, ok := added[k]; ok {
			return
		}
		added[k] = struct{}{}
		e.cands = append(e.cands, candSlot{
			addr:  g.Addr,
			init:  g.P,
			last:  g.P,
			addrs: addrsByCell[k],
		})
	}
	for i := 0; i < len(groups) && len(e.cands) < 32; i++ {
		addCand(groups[i])
	}
	if len(groups) > 32 {
		byDist := append([]EdenHit(nil), groups...)
		sort.Slice(byDist, func(i, j int) bool {
			return dist3(byDist[i].P, center) < dist3(byDist[j].P, center)
		})
		for i := 0; i < len(byDist) && len(e.cands) < 64; i++ {
			addCand(byDist[i])
		}
	}
	return true
}

func (t *EdenTracker) Start(ctx context.Context) {
	logInfo("Eden 追踪管道已启动 (Run>=2 动力学门禁 / 统一主循环) / Eden pipeline started (Run>=2 gate, unified loop)")
	runLocateLoop(ctx, t.stopCh, t.rescanCh, &edenPlug{p: t.p, ctx: ctx, stopCh: t.stopCh})
}
