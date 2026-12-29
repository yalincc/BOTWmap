// eden_motion_test.go — 候选运动学甄别排序测试。
// 背景（2026-11-18 真机）：Eden 动画/参数表能造出 Run=33 的长链，
// 真玩家 RingBuffer 被 ±300 哨兵污染 Run 常只有 2~7，纯 Run 排序
// 会锁到静态组导致"主角未确认走动"无限提示。

package main

import (
	"encoding/binary"
	"math"
	"testing"
)

func TestEdenMotionPredicates(t *testing.T) {
	var zero edenMotion
	if zero.changed() || zero.sustained() {
		t.Fatal("zero motion must be neither changed nor sustained")
	}
	// 单次小位移：changed 但非 sustained
	one := edenMotion{maxD: 0.1, changes: 1}
	if !one.changed() || one.sustained() {
		t.Fatal("single small step: changed=true sustained=false expected")
	}
	// 两次变化但累计位移不足：非 sustained
	two := edenMotion{maxD: 0.2, changes: 2}
	if two.sustained() {
		t.Fatal("two changes with maxD<0.3 must not be sustained")
	}
	// 持续平移：sustained
	walk := edenMotion{maxD: 1.5, changes: 3}
	if !walk.changed() || !walk.sustained() {
		t.Fatal("walking motion must be changed and sustained")
	}
}

func TestEdenMotionKeyMatchesGrouping(t *testing.T) {
	// 0.1m 网格：组内微小差异必须落到同一键
	a := edenMotionKey([3]float32{100.01, 200.01, 300.01})
	b := edenMotionKey([3]float32{100.04, 200.04, 300.04})
	if a != b {
		t.Fatalf("same 0.1m cell must share key: %s vs %s", a, b)
	}
	c := edenMotionKey([3]float32{100.1, 200.0, 300.0})
	if a == c {
		t.Fatal("different cells must have different keys")
	}
}

// TestGroupEdenHitsMotionRanking 复现真机故障场景：
// 静态组长 Run（动画表）vs 真身短 Run（哨兵污染）——有运动学证据时真身必须排第一。
func TestGroupEdenHitsMotionRanking(t *testing.T) {
	playerP := [3]float32{-785.2, 198.6, 450.2}
	staticP := [3]float32{300.0, -300.0, -300.0}
	hits := []EdenHit{
		{Addr: 0x1000, P: staticP, Run: 33, Quat: true, Rot: true, Dist: 1200},
		{Addr: 0x2000, P: playerP, Run: 2, Quat: true, Rot: true, Dist: 5},
	}
	// 无运动学证据：保持旧行为（长 Run 静态组在前）——Ryujinx 兼容路径
	old := GroupEdenHits(hits, nil)
	if len(old) != 2 || old[0].Addr != 0x1000 {
		t.Fatalf("legacy ranking must keep long-Run group first, got %+v", old)
	}
	// 有运动学证据：真身持续平移，必须反超静态组
	motion := map[string]edenMotion{
		edenMotionKey(playerP): {first: playerP, last: playerP, maxD: 1.2, changes: 3},
		edenMotionKey(staticP): {first: staticP, last: staticP},
	}
	ranked := GroupEdenHits(hits, motion)
	if len(ranked) != 2 || ranked[0].Addr != 0x2000 {
		t.Fatalf("moving player must outrank static long-Run group, got %+v", ranked)
	}
	// 双方都持续平移时退回 Run 排序
	motionBoth := map[string]edenMotion{
		edenMotionKey(playerP): {maxD: 1.2, changes: 3},
		edenMotionKey(staticP): {maxD: 2.0, changes: 4},
	}
	ranked2 := GroupEdenHits(hits, motionBoth)
	if ranked2[0].Addr != 0x1000 {
		t.Fatalf("both sustained: fall back to Run ranking, got %+v", ranked2)
	}
	// 单次变化 > 无变化（即便 Run 更短）
	motionOnce := map[string]edenMotion{
		edenMotionKey(playerP): {maxD: 0.1, changes: 1},
		edenMotionKey(staticP): {},
	}
	ranked3 := GroupEdenHits(hits, motionOnce)
	if ranked3[0].Addr != 0x2000 {
		t.Fatalf("single-change group must outrank frozen group, got %+v", ranked3)
	}
}

// TestGroupEdenHitsMotionNilCompat 空运动学 map 等价于 nil（不改变旧排序）。
func TestGroupEdenHitsMotionNilCompat(t *testing.T) {
	hits := []EdenHit{
		{Addr: 0x1000, P: [3]float32{300, -300, -300}, Run: 33, Quat: true},
		{Addr: 0x2000, P: [3]float32{-785.2, 198.6, 450.2}, Run: 2, Quat: true},
	}
	a := GroupEdenHits(hits, nil)
	b := GroupEdenHits(hits, map[string]edenMotion{})
	if len(a) != len(b) || a[0].Addr != b[0].Addr {
		t.Fatal("empty motion map must behave like nil")
	}
}

// TestPickCemuL0PoolPrefersWorldOverShrine 回归 Debug #1：
// Cemu 多 >=256MB 块并存时，排在前面的杂块小浮点（落入 isShrineScale）不得抢锁。
func TestPickCemuL0PoolPrefersWorldOverShrine(t *testing.T) {
	junkShrine := OffsetCand{Addr: 0x218B05A300C, Pos: [3]float32{15.2, 0.3, -22.1}}
	realWorld := OffsetCand{Addr: 0x218CA7A300C, Pos: [3]float32{1794.6, 220.3, 1046.1}}
	pool := pickCemuL0Pool([]OffsetCand{junkShrine, realWorld})
	if len(pool) != 1 || pool[0].Addr != realWorld.Addr {
		t.Fatalf("expected only world candidate 0x%X, got %+v", realWorld.Addr, pool)
	}

	// 确实在神庙内启动（全部候选均为本地尺度）时保留神庙候选
	onlyShrine := pickCemuL0Pool([]OffsetCand{junkShrine})
	if len(onlyShrine) != 1 || onlyShrine[0].Addr != junkShrine.Addr {
		t.Fatalf("expected shrine fallback when no world candidate exists, got %+v", onlyShrine)
	}
}

// TestEdenArbitrationConfirmed 回归 Debug #2：
// 0.1m 网格内双静态副本乒乓（位移 0~0.173m）绝不能通过走动仲裁，必须真实走出 >=0.5m。
func TestEdenArbitrationConfirmed(t *testing.T) {
	initPos := [3]float32{4251.4, 232.7, -2745.5}
	// 同址回弹（0m）与 0.1m 网格内静态副本（~0.08m / ~0.17m）必须拒绝
	if edenArbitrationConfirmed(initPos, initPos) {
		t.Fatal("zero net displacement must not confirm arbitration")
	}
	if edenArbitrationConfirmed(initPos, [3]float32{4251.46, 232.74, -2745.53}) {
		t.Fatal("in-cell 0.08m jitter must not confirm arbitration")
	}
	if edenArbitrationConfirmed(initPos, [3]float32{4251.5, 232.8, -2745.4}) {
		t.Fatal("in-cell 0.17m diagonal must not confirm arbitration")
	}
	// 真实走动 >=0.5m 且 <150m 必须通过
	if !edenArbitrationConfirmed(initPos, [3]float32{4252.0, 232.7, -2745.5}) {
		t.Fatal("real 0.6m walk must confirm arbitration")
	}
	// 超大跳变 >=150m 必须拒绝
	if edenArbitrationConfirmed(initPos, [3]float32{4451.4, 232.7, -2745.5}) {
		t.Fatal(">=150m jump must not confirm arbitration")
	}
}

// TestFindEdenBssSlots 验证主模块 .bss 全局持久槽签名识别：
// 1. 合法大世界坐标 + 单位朝向 + (0,1,0) + 双 FOV 命中；
// 2. 神庙中轴线 x==0 放行；
// 3. 精确零坐标 / 非单位朝向 / 不一致 FOV 全部拦截。
func TestFindEdenBssSlots(t *testing.T) {
	writeSlot := func(dst []byte, pos [3]float32, dir [3]float32, flags [3]float32, fov1, fov2 float32) {
		vals := []float32{
			pos[0], pos[1], pos[2],
			dir[0], dir[1], dir[2],
			flags[0], flags[1], flags[2],
			fov1, fov2,
		}
		for i, v := range vals {
			binary.LittleEndian.PutUint32(dst[i*4:], math.Float32bits(v))
		}
	}

	buf := make([]byte, 0x180)
	// #0 合法大世界持久槽 @ +0x00
	writeSlot(buf[0x00:], [3]float32{-1433.87, 140.12, -589.50}, [3]float32{-0.3176, 0, 0.9482}, [3]float32{0, 1, 0}, 0.8727, 0.8727)
	// #1 合法神庙中轴线 x==0 @ +0x40
	writeSlot(buf[0x40:], [3]float32{0, 6.40, 27.96}, [3]float32{0, -0.1122, -0.9937}, [3]float32{0, 1, 0}, 0.8727, 0.8727)
	// #2 精确零向量（必须拒绝）@ +0x80
	writeSlot(buf[0x80:], [3]float32{0, 0, 0}, [3]float32{0, 0, 1}, [3]float32{0, 1, 0}, 0.8727, 0.8727)
	// #3 非单位朝向（必须拒绝）@ +0xC0
	writeSlot(buf[0xC0:], [3]float32{100, 50, 200}, [3]float32{2, 0, 0}, [3]float32{0, 1, 0}, 0.8727, 0.8727)
	// #4 双 FOV 不相等（必须拒绝）@ +0x100
	writeSlot(buf[0x100:], [3]float32{100, 50, 200}, [3]float32{0, 0, 1}, [3]float32{0, 1, 0}, 0.8727, 1.0)

	hits := FindEdenBssSlots(buf, 0x1000)
	if len(hits) != 2 {
		t.Fatalf("expected 2 valid .bss slots, got %d: %+v", len(hits), hits)
	}
	if hits[0].Addr != 0x1000 || hits[1].Addr != 0x1040 {
		t.Fatalf("unexpected hit addrs: %+v", hits)
	}
}

// TestSelectEdenPid 验证 Eden 多实例择优策略（Debug #73）：
// 优先选已分配 DRAM 的可打开实例；均未加载 DRAM 时选最大 PID；均不可打开时退回首个候选。
func TestSelectEdenPid(t *testing.T) {
	// 无候选
	if pid, skipped, hasDram := selectEdenPid(nil); pid != 0 || skipped != 0 || hasDram {
		t.Fatalf("expected zero result for empty slice, got %d %d %v", pid, skipped, hasDram)
	}
	// 跳过打不开的进程，优先选有 DRAM 的真身（即使 PID 较小）
	pid, skipped, hasDram := selectEdenPid([]edenPidCandidate{
		{pid: 100, openable: false},
		{pid: 200, openable: true, hasDram: true},
		{pid: 300, openable: true, hasDram: false},
	})
	if pid != 200 || skipped != 1 || !hasDram {
		t.Fatalf("expected DRAM candidate 200 (skipped=1, hasDram=true), got %d %d %v", pid, skipped, hasDram)
	}
	// 均未加载 DRAM：选最新（最大 PID）的可打开实例
	pid, skipped, hasDram = selectEdenPid([]edenPidCandidate{
		{pid: 100, openable: true, hasDram: false},
		{pid: 250, openable: true, hasDram: false},
	})
	if pid != 250 || skipped != 0 || hasDram {
		t.Fatalf("expected newest openable 250 (skipped=0, hasDram=false), got %d %d %v", pid, skipped, hasDram)
	}
	// 均不可打开：退回首个候选
	pid, skipped, hasDram = selectEdenPid([]edenPidCandidate{
		{pid: 111, openable: false},
		{pid: 222, openable: false},
	})
	if pid != 111 || skipped != 2 || hasDram {
		t.Fatalf("expected first fallback 111 (skipped=2, hasDram=false), got %d %d %v", pid, skipped, hasDram)
	}
}

// TestSelectEdenDistanceBucket 验证单遍扫描按半径升序分桶（Debug #73）：
// 与 120m -> 400m -> 3000m 多遍扫描等价。
func TestSelectEdenDistanceBucket(t *testing.T) {
	hits := []EdenHit{
		{Addr: 0x1, Dist: 80},
		{Addr: 0x2, Dist: 250},
		{Addr: 0x3, Dist: 1500},
	}
	radii := []float32{120, 400, 3000}

	// 有 120m 内命中时只返回 120m 档
	b1 := selectEdenDistanceBucket(hits, radii)
	if len(b1) != 1 || b1[0].Addr != 0x1 {
		t.Fatalf("expected 120m bucket [0x1], got %+v", b1)
	}
	// 无 120m 内命中时自动落 400m 档
	b2 := selectEdenDistanceBucket(hits[1:], radii)
	if len(b2) != 1 || b2[0].Addr != 0x2 {
		t.Fatalf("expected 400m bucket [0x2], got %+v", b2)
	}
	// 仅剩 3000m 档
	b3 := selectEdenDistanceBucket(hits[2:], radii)
	if len(b3) != 1 || b3[0].Addr != 0x3 {
		t.Fatalf("expected 3000m bucket [0x3], got %+v", b3)
	}
	// 零句柄安全检查
	if edenGameReady(0) || edenHeapBlocks(0, 0.0625) != nil {
		t.Fatal("zero handle must not be ready or return blocks")
	}
}
