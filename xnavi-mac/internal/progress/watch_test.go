package progress

import (
	"encoding/binary"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// Only synthetic data under t.TempDir. No home directory discovery.
func synthetic(t *testing.T, path string, size int, records ...uint32) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		t.Fatal(err)
	}
	b := make([]byte, size)
	for i, v := range append([]uint32{0x4730, 0xffffffff, 1}, records...) {
		binary.LittleEndian.PutUint32(b[i*4:], v)
	}
	if err := os.WriteFile(path, b, 0600); err != nil {
		t.Fatal(err)
	}
}

func TestProgressAcrossAutosaves(t *testing.T) {
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(root, strings.Repeat("a", 32))
	option := filepath.Join(dir, "option.sav")
	synthetic(t, option, optionSize, lastHardMode, 0)
	slotData := func(n string, ts, mode, chest uint32) {
		synthetic(t, filepath.Join(dir, n, "caption.sav"), captionSize, saveTime, ts, hardMode, mode)
		synthetic(t, filepath.Join(dir, n, "game_data.sav"), gameSize, 10, 1, 11, 0, 12, 1, 13, chest, 14, 1)
	}
	slotData("1", 20, 0, 0)
	slotData("5", 10, 0, 1)
	slotData("6", 50, 1, 0)
	table := &tables{points: []point{{Type: "shrine", Hash: 10, DoneHash: 11, Done: true}, {Type: "korok", Hash: 12}}, Chest: []uint32{13}}
	table.Sync.ChestPts = map[uint32]xy{13: {11, 22}}
	table.Sync.QuestFlags = map[uint32]string{14: "example"}
	w := &Watcher{root: root, table: table}
	w.current.Store(&Snapshot{})
	check := func(chests int, master bool) {
		t.Helper()
		var d struct {
			Generated string
			HardMode  bool
			Counts    counts
			Sync      struct {
				ChestPts   []xy
				QuestFlags []string
			}
		}
		s := w.Snapshot()
		if err := json.Unmarshal(s.Body, &d); err != nil {
			t.Fatal(err, s.Status)
		}
		if d.Generated != s.Generation || d.HardMode != master || len(d.Sync.ChestPts) != chests || len(d.Sync.QuestFlags) != 1 || d.Counts["shrine"] != [2]int{0, 1} || d.Counts["korok"] != [2]int{1, 1} {
			t.Fatal(d)
		}
		if strings.Contains(string(s.Body), dir) {
			t.Fatal("leaked path")
		}
	}
	w.poll()
	if w.Snapshot().Generation != "" {
		t.Fatal("no stability check")
	}
	w.poll()
	check(0, false)
	first := w.Snapshot().Generation
	w.poll()
	if w.Snapshot().Generation != first {
		t.Fatal("reloaded unchanged slot")
	}
	slotData("2", 30, 0, 1)
	w.poll()
	check(0, false)
	w.poll()
	check(1, false)
	last := w.Snapshot().Generation
	if last == first {
		t.Fatal("generation did not advance")
	}
	// Interrupted save and a full-sized file with missing flags must retain the last good snapshot.
	slotData("3", 40, 0, 0)
	path := filepath.Join(dir, "3", "game_data.sav")
	for _, size := range []int{96, gameSize} {
		synthetic(t, path, size, 10, 1)
		w.poll()
		w.poll()
		if w.Snapshot().Generation != last || w.Snapshot().Status == "" {
			t.Fatal("accepted incomplete data")
		}
		check(1, false)
	}
	synthetic(t, option, optionSize, lastHardMode, 1)
	w.poll()
	w.poll()
	check(0, true)
	if err := os.Mkdir(filepath.Join(root, strings.Repeat("b", 32)), 0700); err != nil {
		t.Fatal(err)
	}
	w.poll()
	if w.Snapshot().Status == "" {
		t.Fatal("ambiguous profile")
	}
	check(0, true)
}

func TestRejectLinksAndUnknownVersion(t *testing.T) {
	dir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(dir, "slot")
	synthetic(t, file, optionSize, lastHardMode, 0)
	link := filepath.Join(dir, "option.sav")
	if err := os.Symlink(file, link); err != nil {
		t.Fatal(err)
	}
	if _, err := inspect(link, optionSize); err == nil {
		t.Fatal("symlink accepted")
	}
	if err := os.WriteFile(file, make([]byte, optionSize), 0600); err != nil {
		t.Fatal(err)
	}
	s, err := inspect(file, optionSize)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := decode(s, optionSize); err == nil {
		t.Fatal("unknown version accepted")
	}
}
