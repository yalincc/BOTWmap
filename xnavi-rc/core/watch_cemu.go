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

// cemuPlug Cemu 插头。
type cemuPlug struct{ p *cemuPlatform }

func (c *cemuPlug) Name() string             { return "Cemu" }
func (c *cemuPlug) Source() string           { return "cemu-fixed" }
func (c *cemuPlug) Attached() bool           { return c.p.Attach() }
func (c *cemuPlug) VerifyMode() verifyMode   { return verifySkip }
func (c *cemuPlug) AcquireInterval() time.Duration { return 0 } // 固定偏移每拍试读即可

// Read 读坐标，读空时重试 3 次（过图黑屏/瞬态读空），与老行为一致。
func (c *cemuPlug) Read(addr uintptr) ([3]float32, bool) {
	h := c.p.Handle()
	if d, ok := readCemuActor(h, addr); ok {
		return d, true
	}
	for i := 0; i < 3; i++ {
		time.Sleep(30 * time.Millisecond)
		if d, ok := readCemuActor(h, addr); ok {
			return d, true
		}
	}
	return [3]float32{}, false
}

// Acquire 固定偏移秒锁：扫大块 × 候选偏移，第一个读得出合法坐标的就是玩家。
func (c *cemuPlug) Acquire() (uintptr, [3]float32, int, bool) {
	offsets := currentGame.KnownOffsets(c.p)
	for _, blk := range c.p.Blocks(256.0) {
		for _, off := range offsets {
			addr := blk.Base + off
			if d, ok := c.Read(addr); ok {
				return addr, d, 1, true
			}
		}
	}
	return 0, [3]float32{}, 0, false
}

func (t *CemuTracker) Start(ctx context.Context) {
	logInfo("Cemu 追踪管道已启动 (固定偏移 / Wii U 大端直读) / Cemu pipeline started (fixed-offset, big-endian)")
	runLocateLoop(ctx, t.stopCh, t.rescanCh, &cemuPlug{p: t.p})
}
