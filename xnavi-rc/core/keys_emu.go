// keys_emu.go — 模拟器三家的钥匙包装。
//
// 只做一层薄壳：探测 = 现有驱动 Attach + 看有没有 ≥256MB 的 guest 块；
// 建管道 = 复用原有 createTrackerForPlatform；存档根 = 原有 SaveRoots。
// **定位算法一行没动**，三家行为与改造前完全一致。

package main

// emuKey 把现有 Platform 驱动包成一把钥匙。
type emuKey struct {
	id string // cemu | ryujinx | eden
	p  Platform
}

func (k *emuKey) ID() string     { return k.id }
func (k *emuKey) Family() string { return "emu" }

// Probe 进程在不在 + 是否已加载游戏内存。
func (k *emuKey) Probe() []Candidate {
	if k.p == nil || !k.p.Attach() {
		return nil
	}
	loaded := len(k.p.Blocks(256.0)) > 0
	return []Candidate{{PID: k.p.PID(), Exe: k.p.Name(), GameLoaded: loaded}}
}

func (k *emuKey) NewTracker(c Candidate) Tracker { return createTrackerForPlatform(k.p) }

func (k *emuKey) SaveRoots() []string {
	if k.p == nil {
		return nil
	}
	return k.p.SaveRoots()
}
