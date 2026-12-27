package progress

import (
	"context"
	"errors"
	"sync/atomic"
	"time"
)

// Snapshot is immutable once published. HTTP clients never see paths, raw
// flags or save bytes, and the sampling loop never waits on filesystem I/O.
type Snapshot struct {
	Generation string
	Body       []byte
	Status     string
}

type Watcher struct {
	root             string
	table            *tables
	pending, applied slot
	current          atomic.Pointer[Snapshot]
}

func New(root, dataDir string) (*Watcher, error) {
	t, err := loadTables(dataDir)
	if err != nil {
		return nil, err
	}
	w := &Watcher{root: root, table: t}
	w.current.Store(&Snapshot{Status: "等待游戏保存"})
	return w, nil
}

func (w *Watcher) Snapshot() *Snapshot { return w.current.Load() }

func (w *Watcher) Run(ctx context.Context) {
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	for {
		w.poll()
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func (w *Watcher) poll() {
	status := w.refresh()
	old := w.Snapshot()
	if status != old.Status {
		next := *old
		next.Status = status
		w.current.Store(&next)
	}
}

func (w *Watcher) refresh() string {
	dir, err := profile(w.root)
	if err != nil {
		w.pending = slot{}
		return err.Error()
	}
	candidate, err := newest(dir)
	if err != nil {
		w.pending = slot{}
		if errors.Is(err, errWaiting) {
			return errWaiting.Error()
		}
		return errInvalid.Error()
	}
	if candidate == w.applied {
		w.pending = slot{}
		return ""
	}
	// A slot may briefly disappear during replacement. Do not roll back to a
	// different, older save while the game is writing the current one.
	if candidate.master == w.applied.master && candidate.saved < w.applied.saved {
		w.pending = slot{}
		return "等待更新的存档"
	}
	if candidate != w.pending {
		w.pending = candidate
		return "正在确认存档"
	}
	flags, err := decode(candidate.data, gameSize)
	if err != nil {
		return errInvalid.Error()
	}
	gen := time.Now().UTC().Format(time.RFC3339Nano)
	body, err := w.table.render(flags, candidate.master, gen)
	if err != nil {
		return errInvalid.Error()
	}
	if check, err := newest(dir); err != nil || check != candidate {
		w.pending = slot{}
		return "正在确认存档"
	}
	w.current.Store(&Snapshot{Generation: gen, Body: body})
	w.applied = candidate
	w.pending = slot{}
	return ""
}
