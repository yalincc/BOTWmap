package main

// 接口契约回归测试（协议 v1 §3，2026-10-01 定稿）：
// /pos 与 /progress 的字段集与类型是 xnavi ↔ 两个地图站的跨程序契约，
// 任何一端改动都应先让本文件变红——杜绝"对接对不上半天排查"复发。
// 进度 watcher 的 body 以注入方式构造（HTTP 边界契约锁定；
// 解析正确性由真机冒烟覆盖：BOTW 104/136）。

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"
	"time"
)

func topLevelKeys(t *testing.T, body []byte) []string {
	t.Helper()
	var m map[string]any
	if err := json.Unmarshal(body, &m); err != nil {
		t.Fatalf("response is not a JSON object: %v", err)
	}
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}

func assertHasKeys(t *testing.T, body []byte, want ...string) {
	t.Helper()
	have := map[string]bool{}
	for _, k := range topLevelKeys(t, body) {
		have[k] = true
	}
	for _, k := range want {
		if !have[k] {
			t.Errorf("contract missing field %q in response: %s", k, body)
		}
	}
}

func TestContractPosFieldSet(t *testing.T) {
	origGame, origProgress := currentGame, progress
	defer func() { currentGame, progress = origGame, origProgress }()

	currentGame = &gameBotw{}
	state.mu.Lock()
	state.ok = true
	state.gx, state.gy, state.gz = 709.2, -1381.7, 1585.3
	state.mx, state.my = 1381.7, 709.2
	state.verified = true
	state.mu.Unlock()
	progress = &progressWatcher{ok: true, body: []byte(`{}`), gen: "gen-botw"}

	s := &server{}
	rec := httptest.NewRecorder()
	s.handlePos(rec, httptest.NewRequest(http.MethodGet, "/pos", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("/pos status = %d", rec.Code)
	}
	// 协议 §2.1：ok/mx/my/gx/gy/gz/verified/progressGen/target/game 必备（layer/age/copies/source 为既有扩展）
	assertHasKeys(t, rec.Body.Bytes(),
		"ok", "mx", "my", "gx", "gy", "gz", "verified", "progressGen", "target", "game")

	// xnavi 只服务 BOTW：game=botw 且 gen 来自 BOTW watcher
	var m map[string]any
	json.Unmarshal(rec.Body.Bytes(), &m)
	if m["game"] != "botw" {
		t.Errorf("game = %v, want botw", m["game"])
	}
	if m["progressGen"] != "gen-botw" {
		t.Errorf("progressGen = %v, want gen-botw", m["progressGen"])
	}
}

func TestContractProgressBotwShape(t *testing.T) {
	origGame, origProgress := currentGame, progress
	defer func() { currentGame, progress = origGame, origProgress }()

	// BOTW 口径（协议 §2.2）：ok/points/counts/generated（+source/spot_int）
	currentGame = &gameBotw{}
	progress = &progressWatcher{
		ok:   true,
		body: []byte(`{"ok":true,"points":[{"t":"shrine","hash":1,"done_hash":2,"en":"a","cn":"甲","x":1.0,"y":2.0,"done":true}],"counts":{"shrine":[1,136]},"spot_int":0,"generated":"2026-10-01 12:00:00","source":"xnavi"}`),
		gen:  "gen-botw",
	}

	s := &server{}
	rec := httptest.NewRecorder()
	s.handleProgress(rec, httptest.NewRequest(http.MethodGet, "/progress", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("/progress status = %d", rec.Code)
	}
	assertHasKeys(t, rec.Body.Bytes(), "ok", "points", "counts", "generated")
	var m struct {
		Points []struct {
			T    string  `json:"t"`
			X    float64 `json:"x"`
			Y    float64 `json:"y"`
			Done bool    `json:"done"`
		} `json:"points"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &m); err != nil {
		t.Fatalf("bad BOTW body: %v", err)
	}
	if len(m.Points) == 0 {
		t.Fatal("points empty")
	}
	p0 := m.Points[0]
	if p0.T == "" || p0.X == 0 && p0.Y == 0 {
		t.Errorf("points[0] missing t/x/y: %+v", p0)
	}
}

func hasJSONKey(body, key string) bool {
	var m map[string]any
	if err := json.Unmarshal([]byte(body), &m); err != nil {
		return false
	}
	_, ok := m[key]
	return ok
}

func TestHasLocalMapDirStrictValidation(t *testing.T) {
	write := func(p, body string) {
		t.Helper()
		if err := os.MkdirAll(filepath.Dir(p), 0755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(body), 0644); err != nil {
			t.Fatal(err)
		}
	}

	// 1. 真实生产阈值：残缺目录/0字节/小 pack 必须拒挂
	partial := t.TempDir()
	write(filepath.Join(partial, "index.html"), strings.Repeat("H", 2048))
	write(filepath.Join(partial, "js", "map.js"), strings.Repeat("J", 2048))
	write(filepath.Join(partial, "assets", "tiles", "1_0_0.webp"), "W")
	write(filepath.Join(partial, "assets", "tiles", "tiles_idx.js"), strings.Repeat("I", 2048))
	for _, fn := range coreRequiredPackTiles {
		write(filepath.Join(partial, "assets", "tiles", fn), "SMALL")
	}
	if hasLocalMapDir(partial) {
		t.Fatal("残缺小 pack 目录不应通过 hasLocalMapDir")
	}

	// 2. 调低阈值验证双形态兼容
	oldPack, oldIdx, oldCore, oldLoose := coreMinPackFileSize, coreMinTilesIdxSize, coreMinMapCoreSize, coreMinLooseWebpCount
	coreMinPackFileSize, coreMinTilesIdxSize, coreMinMapCoreSize, coreMinLooseWebpCount = 16, 16, 8, 6
	defer func() {
		coreMinPackFileSize, coreMinTilesIdxSize, coreMinMapCoreSize, coreMinLooseWebpCount = oldPack, oldIdx, oldCore, oldLoose
	}()

	packDir := t.TempDir()
	write(filepath.Join(packDir, "index.html"), "INDEX-HTML")
	write(filepath.Join(packDir, "js", "map.js"), "MAP-JS-CODE")
	write(filepath.Join(packDir, "assets", "tiles", "1_0_0.webp"), "W")
	write(filepath.Join(packDir, "assets", "tiles", "tiles_idx.js"), strings.Repeat("I", 32))
	for _, fn := range coreRequiredPackTiles {
		write(filepath.Join(packDir, "assets", "tiles", fn), strings.Repeat("P", 32))
	}
	if !hasLocalMapDir(packDir) {
		t.Fatal("完整 .pack 目录应通过 hasLocalMapDir")
	}

	looseDir := t.TempDir()
	write(filepath.Join(looseDir, "index.html"), "INDEX-HTML")
	write(filepath.Join(looseDir, "js", "map.js"), "MAP-JS-CODE")
	for _, s := range []string{"1_0_0.webp", "2_0_0.webp", "4_0_0.webp", "5_0_0.webp", "6_0_0.webp", "7_0_0.webp"} {
		write(filepath.Join(looseDir, "assets", "tiles", s), "W")
	}
	if !hasLocalMapDir(looseDir) {
		t.Fatal("完整散装 .webp 老整合包目录应通过 hasLocalMapDir")
	}
}

func TestResolveBotwFSLightweightMount(t *testing.T) {
	oldRoots := botwRoots
	oldFS, oldRoot, oldAt := botwFS, botwFSRoot, botwFSCheckedAt
	defer func() {
		botwFSMu.Lock()
		botwRoots = oldRoots
		botwFS = oldFS
		botwFSRoot = oldRoot
		botwFSCheckedAt = oldAt
		botwFSMu.Unlock()
	}()

	dir := t.TempDir()
	idx := filepath.Join(dir, "index.html")
	if err := os.WriteFile(idx, []byte("<html></html>"), 0644); err != nil {
		t.Fatal(err)
	}
	tile := filepath.Join(dir, "assets", "tiles", "1_0_0.webp")
	if err := os.MkdirAll(filepath.Dir(tile), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(tile, []byte("WEBP"), 0644); err != nil {
		t.Fatal(err)
	}

	botwFSMu.Lock()
	botwRoots = []string{dir}
	botwFS = nil
	botwFSRoot = ""
	botwFSCheckedAt = time.Time{}
	botwFSMu.Unlock()

	h1 := resolveBotwFS()
	if h1 == nil {
		t.Fatal("热路径 resolveBotwFS 应仅凭目录 + index.html 挂载（不扫瓦片目录）")
	}
	// 验证静态缓存头：瓦片 7 天强缓存，HTML 304 协商缓存
	recTile := httptest.NewRecorder()
	h1.ServeHTTP(recTile, httptest.NewRequest(http.MethodGet, "/botw/assets/tiles/1_0_0.webp", nil))
	if cc := recTile.Header().Get("Cache-Control"); cc != "public, max-age=604800" {
		t.Fatalf("tile Cache-Control = %q, want %q", cc, "public, max-age=604800")
	}
	recHTML := httptest.NewRecorder()
	h1.ServeHTTP(recHTML, httptest.NewRequest(http.MethodGet, "/botw/index.html", nil))
	if cc := recHTML.Header().Get("Cache-Control"); cc != "no-cache" {
		t.Fatalf("html Cache-Control = %q, want %q", cc, "no-cache")
	}

	h2 := resolveBotwFS()
	if h2 == nil || botwFSRoot != dir {
		t.Fatalf("重复调用应复用已挂载 root=%q, got=%q", dir, botwFSRoot)
	}
	if err := os.Remove(idx); err != nil {
		t.Fatal(err)
	}
	// TTL 内复用缓存；过期后重新探测并卸载
	if hCached := resolveBotwFS(); hCached == nil {
		t.Fatal("TTL 内应命中缓存")
	}
	botwFSMu.Lock()
	botwFSCheckedAt = time.Time{}
	botwFSMu.Unlock()
	if h3 := resolveBotwFS(); h3 != nil {
		t.Fatal("index.html 移除且 TTL 过期后 resolveBotwFS 应返回 nil")
	}
}
