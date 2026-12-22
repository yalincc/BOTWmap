// key.go — 四把钥匙的统一入口。
//
// 一把钥匙 = 一个平台的完整适配：探测进程（Probe）→ 选中候选 → 建定位管道
// （NewTracker）→ 给出存档根（SaveRoots）。分发器与状态上报只面向 Key 编程，
// 不写平台特判。
//
// 为什么另外造一层：Savage Wind 的内存是 8TB 稀疏映射，"列出大内存块"对它
// 没有意义，套不进 Platform 接口。Key 是更薄的一层——只管"谁在跑游戏"和
// "给它建哪条管道"，模拟器三家内部照旧走 Platform。
//
// 纪律（TOTK 事故教训）：钥匙之间不共享状态，一把钥匙只碰自己的进程与管道。

package main

import (
	"strings"
	"sync"
)

// Candidate 一次探测命中的一个候选进程。
type Candidate struct {
	PID        uint32
	Exe        string
	GameLoaded bool   // 是否已加载游戏内存（模拟器=有 ≥256MB guest 块；SW=guest 基址可读）
	ProbeErr   uint32 // 探测失败时的 Win32 错误码（0=无错误；5=拒绝访问；299=部分读取失败）
	ProbeStep  string // 失败环节："open" | "read" | ""
}

// Key 一把钥匙。
type Key interface {
	ID() string     // savagewind | cemu | eden | ryujinx（小写；同时作 known_ 文件名后缀）
	Family() string // emu | pc —— 界面圆环 3/4 段、文案切换的依据
	Probe() []Candidate
	NewTracker(c Candidate) Tracker
	SaveRoots() []string
}

var (
	keyMu   sync.Mutex
	keyList []Key
	curKey  Key
)

// allKeys 懒建钥匙表：首次调用时把已注册的平台驱动各包成一把钥匙。
// 必须懒建——模拟器平台是在各自 init() 里注册的，包初始化顺序按文件名排，
// 用 init 建表会拿到空列表。
func allKeys() []Key {
	keyMu.Lock()
	defer keyMu.Unlock()
	if keyList == nil {
		for _, p := range probeList {
			if p == nil {
				continue
			}
			keyList = append(keyList, &emuKey{id: strings.ToLower(p.Name()), p: p})
		}
		// 第四把钥匙：Savage Wind（PC 移植版）。探测判据与模拟器完全不同（验身份而非猜身份）。
		keyList = append(keyList, &savageWindKey{})
	}
	return keyList
}

func keyByID(id string) Key {
	for _, k := range allKeys() {
		if k.ID() == id {
			return k
		}
	}
	return nil
}

// keyIDsJoined 启动日志用：一眼看出这一版认哪几把钥匙（也是"跑的是新版还是旧版"的判据）。
func keyIDsJoined() string {
	ks := allKeys()
	ids := make([]string, 0, len(ks))
	for _, k := range ks {
		ids = append(ids, k.ID())
	}
	return strings.Join(ids, " / ")
}

// keyForPlatform 把当前平台驱动映射回它对应的那把钥匙。
func keyForPlatform(p Platform) Key {
	if p == nil {
		return nil
	}
	return keyByID(strings.ToLower(p.Name()))
}

func setKey(k Key) {
	keyMu.Lock()
	prev := curKey
	curKey = k
	keyMu.Unlock()
	if k != nil && (prev == nil || prev.ID() != k.ID()) {
		logInfo("[key] %s / %s", k.ID(), k.Family())
	}
}

func currentKey() Key {
	keyMu.Lock()
	defer keyMu.Unlock()
	return curKey
}

// selectedKeyID 当前真正在用的钥匙 ID。
// 未开启定位且未选中钥匙时返回空串，避免把启动兜底的 Ryujinx 误报进 status.json。
func selectedKeyID() string {
	if k := currentKey(); k != nil {
		return k.ID()
	}
	if !locateEnabled.Load() {
		return ""
	}
	if p := currentPlatform(); p != nil {
		return strings.ToLower(p.Name())
	}
	return "unknown"
}

// selectedFamily 当前钥匙的族：emu | pc。未选中时按模拟器处理（现状行为）。
func selectedFamily() string {
	if k := currentKey(); k != nil {
		return k.Family()
	}
	return "emu"
}

// ---- 手动指定（重新定位页 Q5）----
//
// 自动选择永远是默认：谁在跑游戏就用谁。手动指定只是把范围收窄到一把钥匙，
// 不改变"必须真的在跑游戏"这个判据——指定的钥匙没在跑，仍然什么都不锁。

var (
	forceMu  sync.Mutex
	forceKey string // "" = 自动；否则是钥匙 ID
	forcePID uint32 // 非 0 = 指定进程（SWMM+ 双进程排查用）
)

// setForcedKey 手动指定钥匙（id="" 或 "auto" 恢复自动）。
func setForcedKey(id string, pid uint32) {
	id = strings.ToLower(strings.TrimSpace(id))
	if id == "auto" {
		id = ""
	}
	forceMu.Lock()
	changed := forceKey != id || (pid != 0 && forcePID != pid)
	forceKey, forcePID = id, pid
	forceMu.Unlock()
	// 手动指定 = 只认这一把钥匙；"自动"才允许平台之间自己换
	setAutoPlatform(id == "")
	if id != "" && id != "savagewind" {
		setKey(nil) // 下一拍由分发器按指定钥匙重新选
	}
	if changed {
		if id == "" {
			logInfo("[key] 恢复自动选择")
		} else {
			logInfo("[key] 手动指定：%s（pid %d）", id, pid)
		}
	}
}

// forcedKeySel 返回当前手动指定（空 = 自动）。
func forcedKeySel() (string, uint32) {
	forceMu.Lock()
	defer forceMu.Unlock()
	return forceKey, forcePID
}

// platformOfKey 把模拟器钥匙映射回它的平台驱动；SW 钥匙或未知 ID 返回 nil。
func platformOfKey(k Key) Platform {
	if ek, ok := k.(*emuKey); ok {
		return ek.p
	}
	return nil
}

// selectedKeyName 给人看的平台名（写进 status.json 的 emulator 字段，界面文案靠它切换）。
// 未开启定位且未选中钥匙时返回空串，避免把未探测前的兜底值 Ryujinx 当成真实已选平台。
func selectedKeyName() string {
	if k := currentKey(); k != nil && k.Family() == "pc" {
		return "Savage Wind"
	}
	if !locateEnabled.Load() && currentKey() == nil {
		return ""
	}
	if p := currentPlatform(); p != nil {
		return p.Name()
	}
	return ""
}

// forcedKeyOrAuto 给界面显示当前是自动还是手动指定。
func forcedKeyOrAuto() string {
	id, _ := forcedKeySel()
	if id == "" {
		return "auto"
	}
	return id
}

// keyDisplayName 钥匙 ID → 给人看的名字（日志与等待提示用）。
func keyDisplayName(id string) string {
	if id == "savagewind" {
		return "Savage Wind"
	}
	if k := keyByID(id); k != nil {
		if p := platformOfKey(k); p != nil {
			return p.Name()
		}
	}
	return id
}
