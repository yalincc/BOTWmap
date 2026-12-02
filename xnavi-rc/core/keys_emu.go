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
// 使用独立临时平台实例做无副作用只读探测，绝不触碰活跃 Platform 的进程句柄，
// 防止 GET /processes 与定位循环并发 Attach() 造成句柄 Use-After-Close。
func (k *emuKey) Probe() []Candidate {
	var tmp Platform
	switch k.id {
	case "cemu":
		tmp = &cemuPlatform{}
	case "ryujinx":
		tmp = &ryujinxPlatform{}
	case "eden":
		tmp = &edenPlatform{}
	default:
		return nil
	}
	if !tmp.Attach() {
		return nil
	}
	defer func() {
		if h := tmp.Handle(); h != 0 {
			closeHandle(h)
		}
	}()
	loaded := len(tmp.Blocks(256.0)) > 0
	return []Candidate{{PID: tmp.PID(), Exe: tmp.Name(), GameLoaded: loaded}}
}

func (k *emuKey) NewTracker(c Candidate) Tracker { return createTrackerForPlatform(k.p) }

func (k *emuKey) SaveRoots() []string {
	if k.p == nil {
		return nil
	}
	return k.p.SaveRoots()
}
