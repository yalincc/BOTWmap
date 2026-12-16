// watch_ryujinx.go — Ryujinx 插头（动力学根地址扫描）。
//
// 收敛后只回答：进程在不在、从哪扫、扫出谁、怎么仲裁。
// 主循环（神庙/传送/保持/发布/重扫）全在 locate_loop.go。
//
// Ryujinx 的特点：地址每会话都变，只能扫候选；候选是"猜"的，
// 所以 VerifyMode = motion（要玩家走两步确认），多候选时先仲裁"哪个在动"。

package main

import (
	"context"
	"os"
	"sort"
	"sync"
	"time"
)

type RyujinxTracker struct {
	p        *ryujinxPlatform
	rescanCh chan *RescanRequest
	stopCh   chan struct{}
}

func NewRyujinxTracker(p *ryujinxPlatform) *RyujinxTracker {
	return &RyujinxTracker{
		p:        p,
		rescanCh: make(chan *RescanRequest, 4),
		stopCh:   make(chan struct{}),
	}
}

func (t *RyujinxTracker) Name() string { return "botw-ryujinx" }

func (t *RyujinxTracker) Stop() {
	select {
	case <-t.stopCh:
	default:
		close(t.stopCh)
	}
}

func (t *RyujinxTracker) Rescan(req *RescanRequest) {
	select {
	case t.rescanCh <- req:
	default:
	}
}

// ryujinxPlug Ryujinx 插头。
type ryujinxPlug struct {
	p          *ryujinxPlatform
	cands      []candSlot
	lockedAddr uintptr
	cur        [3]float32
	copies     int
	hasManual  bool
	manual     [3]float32
}

func (r *ryujinxPlug) Name() string                 { return "Ryujinx" }
func (r *ryujinxPlug) Source() string               { return "player" }
func (r *ryujinxPlug) Attached() bool               { return r.p.Attach() }
func (r *ryujinxPlug) VerifyMode() verifyMode       { return verifyMotion }
func (r *ryujinxPlug) AcquireInterval() time.Duration { return time.Second }

// Read 读一个实体的世界坐标（动力学三元组校验）。
func (r *ryujinxPlug) Read(addr uintptr) ([3]float32, bool) {
	return readRyujinxActor(r.p.Handle(), addr)
}

func (r *ryujinxPlug) SetManualTarget(x, z float32) {
	r.hasManual = true
	r.manual = [3]float32{x, 0, z}
	logInfo("Ryujinx 手工校准目标: (%.1f, %.1f) / manual target set", x, z)
}

// pickCenter 扫描中心：手工目标 > 最新存档锚点；都没有就等用户存档。
func (r *ryujinxPlug) pickCenter() ([3]float32, float32, bool) {
	if r.hasManual {
		logInfo("Ryujinx 扫描手工定向窗口 150m (%.1f, %.1f)…", r.manual[0], r.manual[2])
		return r.manual, 150.0, true
	}
	anchors := currentGame.SaveAnchors(r.p)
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
		logInfo("Ryujinx 发现新鲜存档 (<=120s)，扫描 120m 锚点窗口 (%.1f, %.1f, %.1f)…", a.Pos[0], a.Pos[1], a.Pos[2])
	} else {
		logInfo("Ryujinx 扫描存档锚点 120m 窗口 (%.1f, %.1f, %.1f)…", a.Pos[0], a.Pos[1], a.Pos[2])
	}
	return a.Pos, 120.0, true
}

// Acquire 扫窗口取锁：先 120m，失败再 400m / 3000m 兜底（非手工目标时）。
func (r *ryujinxPlug) Acquire() (uintptr, [3]float32, int, bool) {
	center, radius, ok := r.pickCenter()
	if !ok {
		return 0, [3]float32{}, 0, false
	}
	if r.scanNear(center, radius) || (!r.hasManual && r.scanNear(center, 400)) || (!r.hasManual && r.scanNear(center, 3000)) {
		r.hasManual = false
		return r.lockedAddr, r.cur, r.copies, true
	}
	logInfo("Ryujinx 扫描未发现活动玩家 (等待进入 3D 游戏世界) / no live player found")
	return 0, [3]float32{}, 0, false
}

// Arbitrate 多候选时挑"从初始位置动过 >=0.5m"的那个 = 真玩家（防锁静止 NPC）。
func (r *ryujinxPlug) Arbitrate() (uintptr, [3]float32, bool) {
	if len(r.cands) <= 1 {
		return 0, [3]float32{}, false
	}
	h := r.p.Handle()
	for _, c := range r.cands {
		if c.addr == r.lockedAddr {
			continue
		}
		cd, ok := readRyujinxActor(h, c.addr)
		if !ok {
			continue
		}
		if d := dist3(cd, c.init); d >= 0.5 && d < 150.0 {
			r.lockedAddr = c.addr
			return c.addr, cd, true
		}
	}
	return 0, [3]float32{}, false
}

// scanNear 在 center 附近 radius 米内扫动力学 RingBuffer 三元组，取最活跃的一组。
func (r *ryujinxPlug) scanNear(center [3]float32, radius float32) bool {
	h := r.p.Handle()
	blks := r.p.Blocks(256.0)
	if len(blks) == 0 {
		return false
	}

	var allHits []EdenHit
	var mu sync.Mutex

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
				buf := readMem(h, j.addr, j.n)
				time.Sleep(sleepPerChunk)
				if len(buf) < 12 {
					continue
				}
				hits := FindEdenTriples(buf, j.addr, &center, radius)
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
		ch <- j
	}
	close(ch)
	wg.Wait()

	// 门禁①：坐标通过 WorldCoordOK　门禁②：Run >= 2（真林克 RingBuffer 特征）
	var ident []EdenHit
	for _, hit := range allHits {
		if !WorldCoordOK(hit.P[0], hit.P[1], hit.P[2]) {
			continue
		}
		if hit.Run >= 2 {
			ident = append(ident, hit)
		}
	}
	if len(ident) == 0 {
		return false
	}
	groups := GroupEdenHits(ident, nil)
	if len(groups) == 0 {
		return false
	}

	best := groups[0]
	r.lockedAddr = best.Addr
	r.cur = best.P
	r.copies = len(groups)
	// 混合入池：前 32 组按 Run 排序，另保留 32 组距锚点最近的未入池组，防静物密集区把真玩家挤出仲裁池。
	r.cands = r.cands[:0]
	added := make(map[string]struct{}, 64)
	addCand := func(g EdenHit) {
		k := edenMotionKey(g.P)
		if _, ok := added[k]; ok {
			return
		}
		added[k] = struct{}{}
		r.cands = append(r.cands, candSlot{addr: g.Addr, init: g.P})
	}
	for i := 0; i < len(groups) && len(r.cands) < 32; i++ {
		addCand(groups[i])
	}
	if len(groups) > 32 {
		byDist := append([]EdenHit(nil), groups...)
		sort.Slice(byDist, func(i, j int) bool {
			return dist3(byDist[i].P, center) < dist3(byDist[j].P, center)
		})
		for i := 0; i < len(byDist) && len(r.cands) < 64; i++ {
			addCand(byDist[i])
		}
	}
	return true
}

// readRyujinxActor 读小端 guest 12 字节坐标（与 readEdenActor 同口径）。
func readRyujinxActor(h uintptr, addr uintptr) ([3]float32, bool) {
	return readEdenActor(h, addr)
}

func (t *RyujinxTracker) Start(ctx context.Context) {
	logInfo("Ryujinx 追踪管道已启动 (动力学根运动缓冲 / Run>=2 门禁) / Ryujinx pipeline started (dynamic root core: Run>=2 gate)")
	runLocateLoop(ctx, t.stopCh, t.rescanCh, &ryujinxPlug{p: t.p})
}
