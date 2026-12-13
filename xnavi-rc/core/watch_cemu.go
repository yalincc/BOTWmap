// watch_cemu.go — Cemu 插头（Wii U 大端直读，固定偏移）。
//
// 收敛后这里只回答三件事：进程在不在、从哪取锁、怎么读坐标。
// 主循环（神庙/传送/保持/发布/重扫）全在 locate_loop.go，四个平台共用。
//
// Cemu 的特点：固定偏移 blk.Base + 0x1055300C 社区长期验证，命中即可信，
// 所以 VerifyMode = skip（不需要走两步）。

package main

import (
	"context"
	"math"
	"path/filepath"
	"sync/atomic"
	"time"
)

type CemuTracker struct {
	p        *cemuPlatform
	rescanCh chan *RescanRequest
	stopCh   chan struct{}
}

func NewCemuTracker(p *cemuPlatform) *CemuTracker {
	return &CemuTracker{
		p:        p,
		rescanCh: make(chan *RescanRequest, 4),
		stopCh:   make(chan struct{}),
	}
}

func (t *CemuTracker) Name() string { return "botw-cemu" }

func (t *CemuTracker) Stop() {
	select {
	case <-t.stopCh:
	default:
		close(t.stopCh)
	}
}

func (t *CemuTracker) Rescan(req *RescanRequest) {
	select {
	case t.rescanCh <- req:
	default:
	}
}

// readCemuActor 按大端读 12 字节并经 WorldCoordOK 校验。
func readCemuActor(h uintptr, addr uintptr) ([3]float32, bool) {
	buf := readMem(h, addr, 12)
	if len(buf) < 12 {
		return [3]float32{}, false
	}
	x := math.Float32frombits(uint32(buf[0])<<24 | uint32(buf[1])<<16 | uint32(buf[2])<<8 | uint32(buf[3]))
	y := math.Float32frombits(uint32(buf[4])<<24 | uint32(buf[5])<<16 | uint32(buf[6])<<8 | uint32(buf[7]))
	z := math.Float32frombits(uint32(buf[8])<<24 | uint32(buf[9])<<16 | uint32(buf[10])<<8 | uint32(buf[11]))
	if !WorldCoordOK(x, y, z) {
		return [3]float32{}, false
	}
	return [3]float32{x, y, z}, true
}

// cemuForceL1Flag 由 /deep-scan 置位，强制 Cemu 下次 Acquire 跳过 L0 走 L1 内存扫描。
var cemuForceL1Flag atomic.Bool

func triggerCemuDeepScan() {
	cemuForceL1Flag.Store(true)
	requestRescan()
}

// cemuPlug Cemu 插头。
type cemuPlug struct {
	p           *cemuPlatform
	l0Fails     int
	pendingSave bool
	lastL1At    time.Time
	moveConfirm int
	lastPos     [3]float32
	hasLastPos  bool
}

func (c *cemuPlug) Name() string             { return "Cemu" }
func (c *cemuPlug) Source() string           { return "cemu-fixed" }
func (c *cemuPlug) Attached() bool           { return c.p.Attach() }
func (c *cemuPlug) VerifyMode() verifyMode   { return verifySkip }
func (c *cemuPlug) AcquireInterval() time.Duration { return 0 } // 固定偏移每拍试读即可

// Read 读坐标，读空时重试 3 次（过图黑屏/瞬态读空），与老行为一致。
// 若当前锁来自 L1 扫描（pendingSave），在确认玩家走动 3 次后自动保存本机 Cemu L1 配置单。
func (c *cemuPlug) Read(addr uintptr) ([3]float32, bool) {
	h := c.p.Handle()
	d, ok := readCemuActor(h, addr)
	if !ok {
		for i := 0; i < 3; i++ {
			time.Sleep(30 * time.Millisecond)
			if d, ok = readCemuActor(h, addr); ok {
				break
			}
		}
	}
	if ok && c.pendingSave {
		if !c.hasLastPos {
			c.lastPos = d
			c.hasLastPos = true
		} else if dist3(d, c.lastPos) >= 0.5 {
			c.moveConfirm++
			c.lastPos = d
			if c.moveConfirm >= 3 {
				c.pendingSave = false
				allocBase, _ := c.p.LargestBlock(256.0)
				if allocBase != 0 && addr > allocBase {
					off := addr - allocBase
					if off > 0 && off < 0x100000000 {
						if saved, err := saveLocalCemuProfile(off, emulatorExeVersion()); err == nil {
							logOK("Cemu L1 扫描已验证并写入本机配置单：%s (偏移 0x%X)",
								filepath.Join("profiles", filepath.Base(saved)), off)
						}
					}
				}
			}
		}
	}
	return d, ok
}

// pickCemuL0Pool 从全部 L0 命中候选中按语义过滤：
// 大世界坐标（!isShrineScale）天然优先于神庙小坐标（防止杂块原点附近的引擎小浮点抢锁）；
// 仅当全部候选均为神庙本地尺度时（玩家确实在试炼场内启动），才返回神庙候选。
func pickCemuL0Pool(cands []OffsetCand) []OffsetCand {
	if len(cands) == 0 {
		return nil
	}
	var world []OffsetCand
	for _, cd := range cands {
		if !isShrineScale(cd.Pos) {
			world = append(world, cd)
		}
	}
	if len(world) > 0 {
		return world
	}
	return cands
}

// Acquire L0 配置单 + 内置固定偏移秒锁；连续未命中或主动触发扩大扫描时，降级到 L1 内存结构扫描。
func (c *cemuPlug) Acquire() (uintptr, [3]float32, int, bool) {
	forceL1 := cemuForceL1Flag.Swap(false)

	// L0：合并 profiles/*.json 中的 Cemu 偏移与内置 KnownOffsets，
	// 收集全部块命中候选再择优（大世界优先于神庙小坐标，多候选由 PickOffset 按存档距离裁决），
	// 避免 Cemu 多 ≥256MB 块并存时被排在前面的杂块小浮点抢锁（Debug #1）。
	if !forceL1 {
		var offsets []uintptr
		seen := map[uintptr]bool{}
		for _, off := range loadCemuProfileOffsets() {
			if !seen[off] {
				seen[off] = true
				offsets = append(offsets, off)
			}
		}
		for _, off := range currentGame.KnownOffsets(c.p) {
			if !seen[off] {
				seen[off] = true
				offsets = append(offsets, off)
			}
		}

		var cands []OffsetCand
		for _, blk := range c.p.Blocks(256.0) {
			for _, off := range offsets {
				addr := blk.Base + off
				if d, ok := readCemuActor(c.p.Handle(), addr); ok {
					cands = append(cands, OffsetCand{Addr: addr, Pos: d})
				}
			}
		}
		if pool := pickCemuL0Pool(cands); len(pool) > 0 {
			best := pool[0]
			if len(pool) > 1 {
				if picked, _, ok := currentGame.PickOffset(pool, c.p); ok {
					best = picked
				}
			}
			c.l0Fails = 0
			c.pendingSave = false
			c.hasLastPos = false
			return best.Addr, best.Pos, len(pool), true
		}
		c.l0Fails++
	}

	// L1：L0 连续 20 拍未命中（约 2s）或强制扩大扫描 → 走存档锚点/结构扫描兜底
	if forceL1 || (c.l0Fails >= 20 && time.Since(c.lastL1At) >= 5*time.Second) {
		c.lastL1At = time.Now()
		c.l0Fails = 0
		if currentPlatform() != c.p {
			setPlatform(c.p)
		}
		logInfo("Cemu L0 偏移未命中，启动 L1 内存扫描（适用其他游戏版本/MOD）…")
		res := locate(c.p.PID(), 120.0, nil, func(s string) { logInfo("[cemu-L1] %s", s) })
		if res != nil && res.Addr != 0 {
			if d, ok := readCemuActor(c.p.Handle(), res.Addr); ok {
				c.pendingSave = true
				c.moveConfirm = 0
				c.lastPos = d
				c.hasLastPos = true
				logInfo("Cemu L1 扫描命中候选 0x%X，走动几步验证后将自动生成本机配置单", res.Addr)
				return res.Addr, d, res.Copies, true
			}
		}
	}
	return 0, [3]float32{}, 0, false
}

func (t *CemuTracker) Start(ctx context.Context) {
	logInfo("Cemu 追踪管道已启动 (固定偏移 / Wii U 大端直读) / Cemu pipeline started (fixed-offset, big-endian)")
	runLocateLoop(ctx, t.stopCh, t.rescanCh, &cemuPlug{p: t.p})
}
