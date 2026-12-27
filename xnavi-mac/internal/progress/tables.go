// Package progress projects saved BOTW flags into the map's /progress format.
// Only the unprivileged map process runs this code.
package progress

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
)

type point struct {
	Type     string  `json:"t"`
	Hash     uint32  `json:"hash"`
	DoneHash uint32  `json:"done_hash,omitempty"`
	En       string  `json:"en"`
	X        float64 `json:"x"`
	Y        float64 `json:"y"`
	Tier     string  `json:"tier,omitempty"`
	Photo    int     `json:"photoNo,omitempty"`
	Done     bool    `json:"done"`
}

type xy [2]float64
type tables struct {
	points                                 []point
	Quest                                  map[string][]uint32
	Boss                                   map[string][]uint32
	Chest, Weapon, PBEquip, PBMat, PBEnemy []uint32
	Sync                                   struct {
		ChestPts, BossPts                          map[uint32]xy
		QuestFlags, PBWeapons, KsFlags, LynelFlags map[uint32]string
	}
}

func loadTables(dir string) (*tables, error) {
	// The upstream fixture contains another player's example progress and paths.
	// Only load the mapping fields and recompute every completion bit.
	var refs struct{ Points []point }
	var t tables
	for name, out := range map[string]any{"progress_points.json": &refs, "save_stats.json": &t} {
		b, err := os.ReadFile(filepath.Join(dir, name))
		if err != nil {
			return nil, err
		}
		if err = json.Unmarshal(b, out); err != nil {
			return nil, err
		}
	}
	t.points = refs.Points
	if len(t.points) < 1000 || len(t.Chest) < 1000 || len(t.Sync.ChestPts) != len(t.Chest) ||
		len(t.Sync.QuestFlags) == 0 || len(t.Sync.BossPts) == 0 || len(t.Sync.PBWeapons) == 0 {
		return nil, errors.New("地图进度表不完整")
	}
	return &t, nil
}

type counts map[string][2]int

func (c counts) add(key string, done bool) {
	pair := c[key]
	pair[1]++
	if done {
		pair[0]++
	}
	c[key] = pair
}

func hits[T any](mapping map[uint32]T, flags map[uint32]uint32) []T {
	out := make([]T, 0)
	for hash, v := range mapping {
		if flags[hash] != 0 {
			out = append(out, v)
		}
	}
	return out
}

func quantities(mapping map[uint32]string, flags map[uint32]uint32) map[string]uint32 {
	out := make(map[string]uint32)
	for h, k := range mapping {
		out[k] += flags[h]
	}
	return out
}

func (t *tables) render(flags map[uint32]uint32, master bool, gen string) ([]byte, error) {
	pts := append([]point(nil), t.points...)
	totals := counts{}
	for i := range pts {
		p := &pts[i]
		h := p.DoneHash
		if h == 0 {
			h = p.Hash
		}
		v, ok := flags[h]
		if !ok {
			return nil, errInvalid
		}
		p.Done = v != 0
		totals.add(p.Type, p.Done)
		if p.Type == "memory" {
			tier := p.Tier
			if tier == "photo" && p.Photo == 13 {
				tier = "final"
			}
			totals.add("memory_"+tier, p.Done)
		}
	}
	stats := counts{}
	groups := map[string][]uint32{"chest": t.Chest, "weapon": t.Weapon, "pb_equip": t.PBEquip, "pb_mat": t.PBMat, "pb_enemy": t.PBEnemy}
	for k, list := range t.Quest {
		groups["quest_"+k] = list
	}
	for k, list := range t.Boss {
		groups["boss_"+k] = list
	}
	for k, list := range groups {
		for _, h := range list {
			v, ok := flags[h]
			if k == "chest" && (!ok || v > 1) {
				return nil, errInvalid
			}
			stats.add(k, v != 0)
		}
	}
	s := t.Sync
	return json.Marshal(map[string]any{
		"ok": true, "source": "xnavi", "generated": gen, "hardMode": master,
		"counts": totals, "points": pts,
		"sync": map[string]any{
			"stats": stats, "chestPts": hits(s.ChestPts, flags), "questFlags": hits(s.QuestFlags, flags),
			"pbWeapons": hits(s.PBWeapons, flags), "bossPts": hits(s.BossPts, flags),
			"ksCnt": quantities(s.KsFlags, flags), "lynelCnt": quantities(s.LynelFlags, flags),
		},
	})
}
