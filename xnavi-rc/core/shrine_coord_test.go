// shrine_coord_test.go — 神庙本地尺度坐标校验测试。
// 背景（2026-11-19 真机）：进庙后读空 20s 掉锁——试炼场本地坐标可能
// 位于原点/轴上，大世界校验的近零剔除把合法位置误杀。

package main

import (
	"context"
	"math"
	"sync"
	"testing"
	"time"
)

func TestShrineCoordOK(t *testing.T) {
	// 试炼场内合法位置（含大世界校验会误杀的近零/轴上坐标）
	valid := [][3]float32{
		{0.5, 2.0, -3.0}, // 本地原点附近：WorldCoordOK 拒绝，神庙必须接受
		{0.0, 5.0, 12.0}, // 轴上（x=0）
		{12.0, 5.0, 0.0}, // 轴上（z=0）
		{0.0, 0.0, 25.0}, // (0,0,Z)：庙内沿轴走廊合法
		{-120.0, 30.0, 80.0},
		{299.0, 49.0, -299.0},
	}
	for _, p := range valid {
		if !ShrineCoordOK(p[0], p[1], p[2]) {
			t.Fatalf("shrine-local coord should be accepted: %v", p)
		}
	}
	// 精确零向量（演员槽被清零）必须拒绝
	if ShrineCoordOK(0, 0, 0) {
		t.Fatal("exact zero vector must be rejected")
	}
	// NaN / Inf 必须拒绝
	if ShrineCoordOK(float32(math.NaN()), 1, 1) {
		t.Fatal("NaN must be rejected")
	}
	if ShrineCoordOK(float32(math.Inf(1)), 1, 1) {
		t.Fatal("Inf must be rejected")
	}
	// 对照：同样的近零坐标大世界校验确实拒绝（证明误杀存在且已被旁路）
	if WorldCoordOK(0.5, 2.0, -3.0) {
		t.Fatal("sanity: WorldCoordOK should reject near-origin (shrine bypass needed)")
	}
}

// TestShrineBoxVsScale 回归 Debug 53#：
// 达科·塔瓦神庙等立体多层神庙内部坐标 Y 可高达 131.5m，isShrineBox 必须放行，
// 而 isShrineScale 仍保留 Y<50 专供冷启动/杂块筛选，避免海拉鲁平原中心冷启动误判。
func TestShrineBoxVsScale(t *testing.T) {
	highShrine := [3]float32{-44.5, 131.5, -8.9}
	if !isShrineBox(highShrine) {
		t.Fatalf("isShrineBox(%v) = false, want true", highShrine)
	}
	if isShrineScale(highShrine) {
		t.Fatalf("isShrineScale(%v) = true, want false (cold-start guard)", highShrine)
	}
	overworld := [3]float32{-3310.4, 146.1, 2164.0}
	if isShrineBox(overworld) {
		t.Fatalf("isShrineBox(%v) = true, want false", overworld)
	}
}

type fakeShrinePlug struct {
	mu    sync.Mutex
	pos   [3]float32
	reads int
}

func (f *fakeShrinePlug) Name() string                   { return "FakeSW" }
func (f *fakeShrinePlug) Source() string                 { return "chain" }
func (f *fakeShrinePlug) Attached() bool                 { return true }
func (f *fakeShrinePlug) VerifyMode() verifyMode         { return verifySkip }
func (f *fakeShrinePlug) AcquireInterval() time.Duration { return 0 }
func (f *fakeShrinePlug) Acquire() (uintptr, [3]float32, int, bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return 0x724486FAD0, f.pos, 1, true
}
func (f *fakeShrinePlug) Read(addr uintptr) ([3]float32, bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.reads++
	return f.pos, true
}
func (f *fakeShrinePlug) setPos(p [3]float32) {
	f.mu.Lock()
	f.pos = p
	f.mu.Unlock()
}
func (f *fakeShrinePlug) waitNextRead(t *testing.T, prev int) int {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		f.mu.Lock()
		n := f.reads
		f.mu.Unlock()
		if n > prev {
			return n
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatalf("timeout waiting for locate loop read (stuck at %d)", prev)
	return prev
}

// TestLocateLoopHighAltitudeShrineHold 端到端回归 Debug 53#：
// 1. 达科·塔瓦神庙门口 -> 进庙内 Y=131.5m -> 必须进入 shrineMode 并锚定门口；
// 2. 庙内升至更高处 Y=165m -> 仍保持锚定门口，不中途误判出庙；
// 3. 出庙回到神庙门口 -> 立即恢复大世界追踪；
// 4. 大世界步行跨入原点盒 (305->295) -> 不误判进庙；
// 5. 传送至放在原点盒内的 DLC 传送标注器 -> 走大传送而不误判进庙。
func TestLocateLoopHighAltitudeShrineHold(t *testing.T) {
	oldProg := progress
	progress = &progressWatcher{}
	defer func() { progress = oldProg }()

	entr := [3]float32{-3310.4, 146.1, 2164.0}
	plug := &fakeShrinePlug{pos: entr}
	ctx, cancel := context.WithCancel(context.Background())
	stop := make(chan struct{})
	rescan := make(chan *RescanRequest, 1)
	done := make(chan struct{})
	go func() {
		defer close(done)
		runLocateLoop(ctx, stop, rescan, plug)
	}()
	defer func() {
		cancel()
		<-done
	}()

	// 等首次锁定并稳定读取一拍
	n := plug.waitNextRead(t, 0)

	// 1. 进达科·塔瓦神庙（Y=131.5m >= 50m）
	plug.setPos([3]float32{-44.5, 131.5, -8.9})
	n = plug.waitNextRead(t, n)
	n = plug.waitNextRead(t, n)
	state.mu.RLock()
	gx, gy, gz, src := state.gx, state.gy, state.gz, state.source
	state.mu.RUnlock()
	if src != "shrine" || gx != entr[0] || gy != entr[1] || gz != entr[2] {
		t.Fatalf("entered high-Y shrine: got src=%q pos=(%.1f,%.1f,%.1f), want src=shrine pos=%v", src, gx, gy, gz, entr)
	}

	// 2. 庙内爬高到 Y=165m：必须继续锚定门口，不得误判出庙
	plug.setPos([3]float32{-12.0, 165.0, 25.0})
	n = plug.waitNextRead(t, n)
	n = plug.waitNextRead(t, n)
	state.mu.RLock()
	gx, gy, gz, src = state.gx, state.gy, state.gz, state.source
	state.mu.RUnlock()
	if src != "shrine" || gx != entr[0] || gy != entr[1] || gz != entr[2] {
		t.Fatalf("elevated in shrine: got src=%q pos=(%.1f,%.1f,%.1f), want src=shrine pos=%v", src, gx, gy, gz, entr)
	}

	// 3. 出庙回到神庙门口：恢复大世界追踪
	plug.setPos(entr)
	n = plug.waitNextRead(t, n)
	n = plug.waitNextRead(t, n)
	state.mu.RLock()
	gx, gy, gz, src = state.gx, state.gy, state.gz, state.source
	state.mu.RUnlock()
	if src != "chain" || gx != entr[0] || gy != entr[1] || gz != entr[2] {
		t.Fatalf("left shrine: got src=%q pos=(%.1f,%.1f,%.1f), want src=chain pos=%v", src, gx, gy, gz, entr)
	}

	// 4. 传送到海拉鲁原点盒边缘外 (305, 130, 0)，再步行跨入 (295, 130, 0)：不应误判进庙
	plug.setPos([3]float32{305.0, 130.0, 0.0})
	n = plug.waitNextRead(t, n)
	n = plug.waitNextRead(t, n)
	plug.setPos([3]float32{295.0, 130.0, 0.0})
	n = plug.waitNextRead(t, n)
	n = plug.waitNextRead(t, n)
	state.mu.RLock()
	gx, src = state.gx, state.source
	state.mu.RUnlock()
	if src != "chain" || gx != 295.0 {
		t.Fatalf("walk into origin box: got src=%q gx=%.1f, want src=chain gx=295.0", src, gx)
	}

	// 5. 从远处传送至放在原点盒内的 DLC 传送标注器：应走大传送而非进庙
	plug.setPos(entr)
	n = plug.waitNextRead(t, n)
	n = plug.waitNextRead(t, n)
	marker := [3]float32{-44.5, 131.5, -8.9}
	progress.mu.Lock()
	progress.ok = true
	progress.warpMarker = marker
	progress.mu.Unlock()
	plug.setPos(marker)
	n = plug.waitNextRead(t, n)
	_ = plug.waitNextRead(t, n)
	state.mu.RLock()
	gx, gy, gz, src = state.gx, state.gy, state.gz, state.source
	state.mu.RUnlock()
	if src != "chain" || gx != marker[0] || gy != marker[1] || gz != marker[2] {
		t.Fatalf("warp to travel medallion inside origin box: got src=%q pos=(%.1f,%.1f,%.1f), want src=chain pos=%v", src, gx, gy, gz, marker)
	}
}
