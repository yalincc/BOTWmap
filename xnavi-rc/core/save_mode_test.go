package main

import (
	"encoding/binary"
	"math"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func makeTestGameData(t *testing.T, path string, playtime uint32, hardMode bool, clearOneShrine bool, modTime time.Time) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0755); err != nil {
		t.Fatal(err)
	}
	var buf []byte
	putU32 := func(v uint32) {
		var b [4]byte
		binary.LittleEndian.PutUint32(b[:], v)
		buf = append(buf, b[:]...)
	}
	// 12-byte header (valid LE version 0x471E)
	putU32(0x471E)
	putU32(0xFFFFFFFF)
	putU32(1)
	// PLAYER_POSITION (valid Hyrule coord: 1000, 200, 1500)
	putU32(playerPositionHash)
	putU32(math.Float32bits(1000))
	putU32(playerPositionHash)
	putU32(math.Float32bits(200))
	putU32(playerPositionHash)
	putU32(math.Float32bits(1500))
	// PlayTime
	putU32(playtimeHash)
	putU32(playtime)
	// AoC_HardMode_Enabled
	putU32(hardModeEnabledHash)
	if hardMode {
		putU32(1)
	} else {
		putU32(0)
	}
	// Optional 1 cleared shrine
	if clearOneShrine {
		hs := shrineDoneHashes()
		if len(hs) > 0 {
			putU32(hs[0])
			putU32(1)
		}
	}
	if err := os.WriteFile(path, buf, 0644); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(path, modTime, modTime); err != nil {
		t.Fatal(err)
	}
}

func makeTestOptionSav(t *testing.T, path string, lastPlayHard bool, modTime time.Time) {
	t.Helper()
	var buf []byte
	putU32 := func(v uint32) {
		var b [4]byte
		binary.LittleEndian.PutUint32(b[:], v)
		buf = append(buf, b[:]...)
	}
	putU32(0x471E)
	putU32(0xFFFFFFFF)
	putU32(1)
	putU32(lastPlayHardModeHash)
	if lastPlayHard {
		putU32(1)
	} else {
		putU32(0)
	}
	if err := os.WriteFile(path, buf, 0644); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(path, modTime, modTime); err != nil {
		t.Fatal(err)
	}
}

func TestSaveAnchorsMasterNormalIsolation(t *testing.T) {
	defer setSaveMode("auto")

	root := t.TempDir()
	now := time.Now()
	normalPath := filepath.Join(root, "0", "game_data.sav")
	masterPath := filepath.Join(root, "6", "game_data.sav")
	optPath := filepath.Join(root, "option.sav")

	// 场景 1：刚重温大师模式还在初始台地（shrines=0, playtime=60, 最新 mtime），
	// 普通模式老档有神庙完成且时长很高——绝不能跨模式回退读普通档。
	makeTestGameData(t, normalPath, 36000, false, true, now.Add(-10*time.Minute))
	makeTestGameData(t, masterPath, 60, true, false, now.Add(-1*time.Minute))

	plat := &savePlatform{name: "Cemu", roots: []string{root}}
	g := &gameBotw{}

	setSaveMode("auto")
	anchors := g.SaveAnchors(plat)
	if len(anchors) != 1 || anchors[0].Path != masterPath || !anchors[0].HardMode {
		t.Fatalf("scenario 1: want master %s, got %+v", masterPath, anchors)
	}

	// 场景 2：标题界面切换到普通模式写入 option.sav（mtime 最新）→ 自动切回普通模式档；
	// 再切回大师模式写入 option.sav → 自动切回大师模式档。
	makeTestOptionSav(t, optPath, false, now)
	anchors = g.SaveAnchors(plat)
	if len(anchors) != 1 || anchors[0].Path != normalPath || anchors[0].HardMode {
		t.Fatalf("scenario 2a (option=normal): want normal %s, got %+v", normalPath, anchors)
	}

	makeTestOptionSav(t, optPath, true, now.Add(5*time.Second))
	anchors = g.SaveAnchors(plat)
	if len(anchors) != 1 || anchors[0].Path != masterPath || !anchors[0].HardMode {
		t.Fatalf("scenario 2b (option=master): want master %s, got %+v", masterPath, anchors)
	}

	// 场景 3：手动锁定 normal / master 模式
	setSaveMode("normal")
	anchors = g.SaveAnchors(plat)
	if len(anchors) != 1 || anchors[0].Path != normalPath || anchors[0].HardMode {
		t.Fatalf("scenario 3a (forced normal): want normal %s, got %+v", normalPath, anchors)
	}

	setSaveMode("master")
	anchors = g.SaveAnchors(plat)
	if len(anchors) != 1 || anchors[0].Path != masterPath || !anchors[0].HardMode {
		t.Fatalf("scenario 3b (forced master): want master %s, got %+v", masterPath, anchors)
	}

	// 场景 4：强制 master 但目录里只有普通档 → 严格返回空，不混读普通档
	rootNormalOnly := t.TempDir()
	makeTestGameData(t, filepath.Join(rootNormalOnly, "0", "game_data.sav"), 36000, false, true, now)
	platNormalOnly := &savePlatform{name: "Ryujinx", roots: []string{rootNormalOnly}}
	setSaveMode("master")
	anchors = g.SaveAnchors(platNormalOnly)
	if len(anchors) != 0 {
		t.Fatalf("scenario 4 (forced master on normal-only dir): want empty, got %+v", anchors)
	}
}

// TestSaveAnchorsUsesCaptionSaveTime 回归 Ryujinx 事务批量刷盘场景：
// 槽 5 的文件 mtime 晚于槽 1（同秒顺序写盘），但 caption.sav 的官方 SaveTime
// 显示槽 1 才是真正最新保存的槽位 → 必须选中槽 1，不受文件 mtime 干扰。
func TestSaveAnchorsUsesCaptionSaveTime(t *testing.T) {
	defer setSaveMode("auto")
	setSaveMode("auto")

	root := t.TempDir()
	now := time.Now()
	slot1 := filepath.Join(root, "1", "game_data.sav")
	slot5 := filepath.Join(root, "5", "game_data.sav")

	// 模拟 Ryujinx 顺序刷盘：slot5 的文件系统 mtime 晚 20ms
	makeTestGameData(t, slot1, 322961, false, true, now)
	makeTestGameData(t, slot5, 320157, false, true, now.Add(20*time.Millisecond))

	writeCaption := func(gameDataPath string, saveUnix uint32) {
		capPath := filepath.Join(filepath.Dir(gameDataPath), "caption.sav")
		buf := make([]byte, 0x14)
		binary.LittleEndian.PutUint32(buf[0:], 0x4730)
		binary.LittleEndian.PutUint32(buf[0x0C:], captionSaveTimeHash)
		binary.LittleEndian.PutUint32(buf[0x10:], saveUnix)
		if err := os.WriteFile(capPath, buf, 0644); err != nil {
			t.Fatal(err)
		}
	}
	// caption.sav 官方保存时间：slot1 是刚存的，slot5 是几天前的旧档
	writeCaption(slot1, uint32(now.Unix()))
	writeCaption(slot5, uint32(now.Add(-48*time.Hour).Unix()))

	g := &gameBotw{}
	plat := &savePlatform{name: "Ryujinx", roots: []string{root}}
	anchors := g.SaveAnchors(plat)
	if len(anchors) != 1 || anchors[0].Path != slot1 {
		t.Fatalf("want slot1 (%s) via caption.sav SaveTime, got %+v", slot1, anchors)
	}
}

// TestCaptionHardModeOverridesSlotName 回归 Debug 54#（实机字节铁证）：
// 真实 BOTW 存档中 AoC_HardMode_Enabled(0xE51256E2) 在 caption.sav 而不在 game_data.sav。
// 即使目录名不是 "6"/"7"（如用户手改为 "07"），也必须凭 caption.sav 正确识别为大师模式。
func TestCaptionHardModeOverridesSlotName(t *testing.T) {
	root := t.TempDir()
	now := time.Now()
	slot07 := filepath.Join(root, "07", "game_data.sav")

	// 构造不含 0xE51256E2 的真实 game_data.sav
	if err := os.MkdirAll(filepath.Dir(slot07), 0755); err != nil {
		t.Fatal(err)
	}
	var buf []byte
	putU32 := func(v uint32) {
		var b [4]byte
		binary.LittleEndian.PutUint32(b[:], v)
		buf = append(buf, b[:]...)
	}
	putU32(0x471E)
	putU32(0xFFFFFFFF)
	putU32(1)
	putU32(playerPositionHash)
	putU32(math.Float32bits(1000))
	putU32(playerPositionHash)
	putU32(math.Float32bits(200))
	putU32(playerPositionHash)
	putU32(math.Float32bits(1500))
	putU32(playtimeHash)
	putU32(1200)
	if err := os.WriteFile(slot07, buf, 0644); err != nil {
		t.Fatal(err)
	}

	// 同目录 caption.sav 写入 SaveTime + AoC_HardMode_Enabled=1
	capPath := filepath.Join(filepath.Dir(slot07), "caption.sav")
	capBuf := make([]byte, 0x1C)
	binary.LittleEndian.PutUint32(capBuf[0:], 0x4730)
	binary.LittleEndian.PutUint32(capBuf[0x0C:], captionSaveTimeHash)
	binary.LittleEndian.PutUint32(capBuf[0x10:], uint32(now.Unix()+28800))
	binary.LittleEndian.PutUint32(capBuf[0x14:], hardModeEnabledHash)
	binary.LittleEndian.PutUint32(capBuf[0x18:], 1)
	if err := os.WriteFile(capPath, capBuf, 0644); err != nil {
		t.Fatal(err)
	}

	_, anchor := parseGameData(slot07)
	if anchor == nil || !anchor.HardMode {
		t.Fatalf("slot 07 with caption AoC_HardMode_Enabled=1 should be HardMode=true, got %+v", anchor)
	}
}

// TestSaveAnchorsNoCrossTimezoneMix 回归 Debug 54#（+28800s 跨口径混排）：
// 槽 6 为 10 分钟前的旧手动档且有 caption.sav（UTC+8 墙钟秒比 UTC mtime 快 +28800s），
// 槽 7 为刚写入的新自动档但缺失 caption.sav → 必须退回同口径 mtime 比较选中槽 7，
// 绝不可被槽 6 的 +8 小时 SaveTime 压死。
func TestSaveAnchorsNoCrossTimezoneMix(t *testing.T) {
	defer setSaveMode("auto")
	setSaveMode("auto")

	root := t.TempDir()
	now := time.Now()
	slot6 := filepath.Join(root, "6", "game_data.sav")
	slot7 := filepath.Join(root, "7", "game_data.sav")

	oldT := now.Add(-10 * time.Minute)
	makeTestGameData(t, slot6, 1000, true, true, oldT)
	makeTestGameData(t, slot7, 1600, true, true, now)

	// 仅槽 6 有 caption.sav，且 SaveTime 按真实 BOTW 存 UTC+8 墙钟秒（+28800s）
	cap6 := filepath.Join(filepath.Dir(slot6), "caption.sav")
	buf := make([]byte, 0x1C)
	binary.LittleEndian.PutUint32(buf[0:], 0x4730)
	binary.LittleEndian.PutUint32(buf[0x0C:], captionSaveTimeHash)
	binary.LittleEndian.PutUint32(buf[0x10:], uint32(oldT.Unix()+28800))
	binary.LittleEndian.PutUint32(buf[0x14:], hardModeEnabledHash)
	binary.LittleEndian.PutUint32(buf[0x18:], 1)
	if err := os.WriteFile(cap6, buf, 0644); err != nil {
		t.Fatal(err)
	}

	g := &gameBotw{}
	plat := &savePlatform{name: "Savage Wind", roots: []string{root}}
	anchors := g.SaveAnchors(plat)
	if len(anchors) != 1 || anchors[0].Path != slot7 {
		t.Fatalf("want newer slot7 (%s) via same-scale mtime fallback, got %+v", slot7, anchors)
	}
}
