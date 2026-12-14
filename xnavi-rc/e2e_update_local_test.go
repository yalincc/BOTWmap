package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// 端到端：本地服务器提供测试清单+blob，走真实 UpdateCheck/UpdateStart 全流程（已装完整离线地图场景）。
// 测完即删（临时文件），不碰线上、不碰发布包。
func TestE2EUpdateLocalServer(t *testing.T) {
	restore := withSmallTestThresholds(16, 16, 8, 10)
	defer restore()

	work := t.TempDir()
	// 旧版 data 文件（内容与清单哈希不同 → 判定需要更新）
	if err := os.MkdirAll(filepath.Join(work, "data"), 0755); err != nil {
		t.Fatal(err)
	}
	writeFile(t, filepath.Join(work, "data", "progress_points.json"), "OLD-PROGRESS-POINTS")
	writeFile(t, filepath.Join(work, "data", "save_stats.json"), "OLD-SAVE-STATS")
	// 预置一套完整的已装 .pack 离线地图（测试已装用户的日常增量更新）
	seedCompletePackMap(t, filepath.Join(work, "app"), "OLD-MAP-INDEX-CONTENT", "OLD-MAP-JS-CONTENT")

	// 新版内容（与 RELEASE/update/files 里的 blob 一致）
	newNav := map[string]string{
		"progress_points.json": "NEW-PROGRESS-POINTS-CONTENT",
		"save_stats.json":      "NEW-SAVE-STATS-CONTENT",
	}
	newMap := map[string]string{
		"index.html":      "NEW-MAP-INDEX-CONTENT-V2",
		"map_config.json": "NEW-MAP-CONFIG-CONTENT",
	}
	blobs := map[string][]byte{}
	for _, v := range newNav {
		blobs[shaBytes([]byte(v))] = []byte(v)
	}
	for _, v := range newMap {
		blobs[shaBytes([]byte(v))] = []byte(v)
	}

	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/manifest.json") {
			m := map[string]any{
				"schema":   1,
				"filesUrl": srv.URL + "/files/",
				"nav": map[string]any{
					"version": "v9.9.9-test",
					"files": []map[string]any{
						{"p": "data/progress_points.json", "h": shaBytes([]byte(newNav["progress_points.json"])), "s": len(newNav["progress_points.json"])},
						{"p": "data/save_stats.json", "h": shaBytes([]byte(newNav["save_stats.json"])), "s": len(newNav["save_stats.json"])},
					},
				},
				"map": map[string]any{
					"version":  "v9.9.9-test",
					"filesUrl": srv.URL + "/app/",
					"urlMode":  "path",
					"files": []map[string]any{
						{"p": "index.html", "h": shaBytes([]byte(newMap["index.html"])), "s": len(newMap["index.html"])},
						{"p": "map_config.json", "h": shaBytes([]byte(newMap["map_config.json"])), "s": len(newMap["map_config.json"])},
					},
				},
			}
			w.Header().Set("Content-Type", "application/json")
			json.NewEncoder(w).Encode(m)
			return
		}
		if strings.HasPrefix(r.URL.Path, "/files/") {
			h := strings.TrimPrefix(r.URL.Path, "/files/")
			if b, ok := blobs[h]; ok {
				w.Write(b)
				return
			}
			http.NotFound(w, r)
			return
		}
		if strings.HasPrefix(r.URL.Path, "/app/") {
			name := strings.TrimPrefix(r.URL.Path, "/app/")
			if b, ok := newMap[name]; ok {
				w.Write([]byte(b))
				return
			}
			http.NotFound(w, r)
			return
		}
		http.NotFound(w, r)
	}))
	defer srv.Close()
	t.Setenv("XNAVI_UPDATE_BASE", srv.URL+"/")

	a := testApp(t, work)

	// 1. 检查更新
	a.UpdateCheck()
	waitUpd(t, a, 10*time.Second)
	st := a.UpdateState()
	t.Logf("CHECK: phase=%v navReady=%v mapReady=%v files=%v bytes=%v msg=%v err=%v",
		st["phase"], st["navReady"], st["mapReady"], st["filesTotal"], st["bytesTotal"], st["msg"], st["checkErr"])
	if st["navReady"] != true {
		t.Fatalf("导航应判定需要更新，实际 %v", st["navReady"])
	}
	if st["mapReady"] != true {
		t.Fatalf("地图应判定需要更新，实际 %v", st["mapReady"])
	}

	// 2. 执行导航更新
	a.UpdateStart("nav")
	waitUpd(t, a, 10*time.Second)
	st = a.UpdateState()
	t.Logf("NAV UPDATE: phase=%v files=%v bytes=%v msg=%v err=%v", st["phase"], st["filesDone"], st["bytesDone"], st["msg"], st["error"])
	if st["phase"] != "done" {
		t.Fatalf("导航更新应完成，实际 %v / %v", st["phase"], st["error"])
	}
	// 设计：下载完不自动替换，新内容落在 pending，工作目录保持旧内容直到用户点重启
	got, err := os.ReadFile(filepath.Join(work, "data", "progress_points.json"))
	if err != nil || string(got) != "OLD-PROGRESS-POINTS" {
		t.Fatalf("下载阶段不应替换工作目录文件：got=%q err=%v", got, err)
	}
	pending := filepath.Join(work, ".update", "pending", "nav", "data", "progress_points.json")
	pb, err := os.ReadFile(pending)
	if err != nil || string(pb) != newNav["progress_points.json"] {
		t.Fatalf("pending 目录新内容不对：got=%q err=%v", pb, err)
	}
	st = a.UpdateState()
	if st["pendingRestart"] != true {
		t.Fatalf("应提示重启生效，实际 %v", st["pendingRestart"])
	}
	t.Logf("NAV OK: 检查→下载→校验→pending + 提示重启（未自动替换，符合设计）")

	// 3. 地图更新
	a.UpdateStart("map")
	waitUpd(t, a, 10*time.Second)
	st = a.UpdateState()
	t.Logf("MAP UPDATE: phase=%v files=%v msg=%v err=%v", st["phase"], st["filesDone"], st["msg"], st["error"])
	if st["phase"] != "done" {
		t.Fatalf("地图更新应完成，实际 %v / %v", st["phase"], st["error"])
	}
	mapPend := filepath.Join(work, ".update", "pending", "map", "index.html")
	if pb, err := os.ReadFile(mapPend); err != nil || string(pb) != newMap["index.html"] {
		t.Fatalf("地图 pending 内容不对：got=%q err=%v", pb, err)
	}

	// 4. 重启落地：applyPendingAll 替换工作目录文件 + 留备份
	if err := applyPendingAll(a); err != nil {
		t.Fatalf("应用待更新失败：%v", err)
	}
	got, err = os.ReadFile(filepath.Join(work, "data", "progress_points.json"))
	if err != nil || string(got) != newNav["progress_points.json"] {
		t.Fatalf("重启后新内容未生效：got=%q err=%v", got, err)
	}
	mapGot, err := os.ReadFile(filepath.Join(work, "app", "index.html"))
	if err != nil || string(mapGot) != newMap["index.html"] {
		t.Fatalf("重启后地图未生效：got=%q err=%v", mapGot, err)
	}
	// 备份目录应存在且含旧文件内容
	backs, _ := filepath.Glob(filepath.Join(work, ".update", "backup-*-nav"))
	if len(backs) == 0 {
		t.Fatal("应有备份目录")
	}
	bk, _ := os.ReadFile(filepath.Join(backs[0], "data", "progress_points.json"))
	if string(bk) != "OLD-PROGRESS-POINTS" {
		t.Fatalf("备份内容应是旧文件，实际 %q", bk)
	}
	t.Logf("APPLY OK: 重启后新内容生效、旧文件进备份 %s", filepath.Base(backs[0]))

	// 5. 损坏包拒绝：让 blob 返回错误内容，校验应失败且不落地
	corruptWork := t.TempDir()
	writeFile(t, filepath.Join(corruptWork, "data", "progress_points.json"), "OLD")
	a2 := testApp(t, corruptWork)
	// 直接调 runUpdate，blob 服务器返回内容与哈希不符
	sec := &updSection{Version: "v9", Files: []updEntry{
		{Path: "data/progress_points.json", Hash: shaBytes([]byte("EXPECTED")), Size: int64(len("EXPECTED"))},
	}}
	err = a2.runUpdate("nav", sec, corruptWork, sec.Files, int64(sec.Files[0].Size))
	if err == nil {
		t.Fatal("损坏包应被拒绝（下载 404 或校验失败），实际成功")
	}
	got, _ = os.ReadFile(filepath.Join(corruptWork, "data", "progress_points.json"))
	if string(got) != "OLD" {
		t.Fatalf("损坏包不应改动工作目录，实际 %q", got)
	}
	t.Logf("CORRUPT OK: 哈希不符被拒、工作目录未动：%v", err)
	t.Logf("E2E ALL OK: 检查→导航更新→地图更新→重启落地→备份→损坏拒绝，全流程通")
}

func waitUpd(t *testing.T, a *App, timeout time.Duration) {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		st := a.UpdateState()
		if st["busy"] == false {
			return
		}
		time.Sleep(50 * time.Millisecond)
	}
	t.Fatal("更新流程超时")
}

func withSmallTestThresholds(packSz, idxSz, coreSz int64, looseCount int) func() {
	oldPack, oldIdx, oldCore, oldLoose := minPackFileSize, minTilesIdxSize, minMapCoreSize, minLooseWebpCount
	minPackFileSize, minTilesIdxSize, minMapCoreSize, minLooseWebpCount = packSz, idxSz, coreSz, looseCount
	return func() {
		minPackFileSize, minTilesIdxSize, minMapCoreSize, minLooseWebpCount = oldPack, oldIdx, oldCore, oldLoose
	}
}

func seedCompletePackMap(t *testing.T, appDir, indexContent, mapJSContent string) {
	t.Helper()
	writeFile(t, filepath.Join(appDir, "index.html"), indexContent)
	writeFile(t, filepath.Join(appDir, "js", "map.js"), mapJSContent)
	tilesDir := filepath.Join(appDir, "assets", "tiles")
	writeFile(t, filepath.Join(tilesDir, "1_0_0.webp"), "WEBP1")
	writeFile(t, filepath.Join(tilesDir, "tiles_idx.js"), strings.Repeat("I", 32))
	for _, fn := range requiredPackTiles {
		writeFile(t, filepath.Join(tilesDir, fn), strings.Repeat("P", 32))
	}
}

func TestHasLocalMapStrictValidation(t *testing.T) {
	// 1. 生产真实阈值：0 字节 / 小文件 / 缺 pack / 少量散装 webp 全部必须拦截
	dir := t.TempDir()
	if hasLocalMap(dir) {
		t.Fatal("空目录不应判为完整离线地图")
	}
	// 仅 index.html（历史残缺 app/）
	writeFile(t, filepath.Join(dir, "index.html"), strings.Repeat("H", 2048))
	writeFile(t, filepath.Join(dir, "js", "map.js"), strings.Repeat("J", 2048))
	if hasLocalMap(dir) {
		t.Fatal("缺瓦片时不应判为完整离线地图")
	}
	// 塞入 0 字节或过小 .pack（< 1MB）应被拒绝
	tilesDir := filepath.Join(dir, "assets", "tiles")
	writeFile(t, filepath.Join(tilesDir, "1_0_0.webp"), "W")
	writeFile(t, filepath.Join(tilesDir, "tiles_idx.js"), strings.Repeat("I", 2048))
	for _, fn := range requiredPackTiles {
		writeFile(t, filepath.Join(tilesDir, fn), "TOO-SMALL")
	}
	if hasLocalTiles(dir) {
		t.Fatal("小于 1MB 的残缺 .pack 不应通过强校验")
	}
	// 塞入少量散装 webp（< 9000）应被拒绝
	for _, s := range []string{"2_0_0.webp", "4_0_0.webp", "5_0_0.webp", "6_0_0.webp", "7_0_0.webp"} {
		writeFile(t, filepath.Join(tilesDir, s), "W")
	}
	if hasLocalTiles(dir) {
		t.Fatal("只有 6 张散装 webp 不应通过老整合包强校验")
	}

	// 2. 调低阈值测试两种完整形态均被认可
	restore := withSmallTestThresholds(16, 16, 8, 6)
	defer restore()

	packDir := t.TempDir()
	seedCompletePackMap(t, packDir, "INDEX-CONTENT", "MAP-JS-CONTENT")
	if !hasLocalMap(packDir) {
		t.Fatal("完整 .pack 离线地图应通过校验")
	}

	looseDir := t.TempDir()
	writeFile(t, filepath.Join(looseDir, "index.html"), "INDEX-CONTENT")
	writeFile(t, filepath.Join(looseDir, "js", "map.js"), "MAP-JS-CONTENT")
	for _, s := range []string{"1_0_0.webp", "2_0_0.webp", "4_0_0.webp", "5_0_0.webp", "6_0_0.webp", "7_0_0.webp"} {
		writeFile(t, filepath.Join(looseDir, "assets", "tiles", s), "W")
	}
	if !hasLocalMap(looseDir) {
		t.Fatal("完整散装 .webp 老整合包应通过校验")
	}
}

func TestStandaloneInstallPackOfflineMap(t *testing.T) {
	restore := withSmallTestThresholds(16, 16, 8, 10)
	defer restore()

	work := t.TempDir()
	remoteFiles := map[string]string{
		"index.html":               "FULL-INDEX-HTML-V2",
		"js/map.js":                "FULL-MAP-JS-V2",
		"assets/tiles/1_0_0.webp":  "WEBP-Z1",
		"assets/tiles/tiles_idx.js": strings.Repeat("I", 32),
	}
	for _, fn := range requiredPackTiles {
		remoteFiles["assets/tiles/"+fn] = strings.Repeat("P", 32) + fn
	}

	var mapEntries, tileEntries []map[string]any
	var mapBytes, tileBytes int
	for p, content := range remoteFiles {
		ent := map[string]any{"p": p, "h": shaBytes([]byte(content)), "s": len(content)}
		if strings.HasPrefix(p, "assets/tiles/") {
			tileEntries = append(tileEntries, ent)
			tileBytes += len(content)
		} else {
			mapEntries = append(mapEntries, ent)
			mapBytes += len(content)
		}
	}

	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/manifest.json") {
			m := map[string]any{
				"schema":   1,
				"filesUrl": srv.URL + "/files/",
				"map": map[string]any{
					"version": "v1.9.0", "filesUrl": srv.URL + "/site/", "urlMode": "path",
					"files": mapEntries, "count": len(mapEntries), "bytes": mapBytes,
				},
				"tiles": map[string]any{
					"version": "v1", "filesUrl": srv.URL + "/site/", "urlMode": "path",
					"files": tileEntries, "count": len(tileEntries), "bytes": tileBytes,
				},
			}
			w.Header().Set("Content-Type", "application/json")
			json.NewEncoder(w).Encode(m)
			return
		}
		if strings.HasPrefix(r.URL.Path, "/site/") {
			rel := strings.TrimPrefix(r.URL.Path, "/site/")
			if body, ok := remoteFiles[rel]; ok {
				w.Write([]byte(body))
				return
			}
		}
		http.NotFound(w, r)
	}))
	defer srv.Close()
	t.Setenv("XNAVI_UPDATE_BASE", srv.URL+"/")

	a := testApp(t, work)
	// 1. 独立版空目录检查：零打扰（mapReady=false）但可一键安装（mapCanInstall=true）
	a.UpdateCheck()
	waitUpd(t, a, 10*time.Second)
	st := a.UpdateState()
	if st["mapReady"] != false {
		t.Fatalf("独立版未装离线地图时不应亮更新红点：mapReady=%v", st["mapReady"])
	}
	if st["mapCanInstall"] != true {
		t.Fatalf("独立版应暴露 mapCanInstall=true，实际 %v", st["mapCanInstall"])
	}
	if gotBytes, _ := st["mapInstallBytes"].(int64); gotBytes != int64(mapBytes+tileBytes) {
		t.Fatalf("预计安装大小不对：got=%v want=%d", st["mapInstallBytes"], mapBytes+tileBytes)
	}

	// 2. 一键串联下载 tiles(.pack) + map
	res := a.UpdateStart("map")
	if res["ok"] != true {
		t.Fatalf("UpdateStart(map) 失败：%v", res)
	}
	waitUpd(t, a, 10*time.Second)
	st = a.UpdateState()
	if st["phase"] != "done" {
		t.Fatalf("一键安装应完成，实际 phase=%v err=%v", st["phase"], st["error"])
	}
	if st["navPendingRestart"] != false || st["mapPendingRestart"] != true {
		t.Fatalf("重启态应按 kind 隔离：nav=%v map=%v", st["navPendingRestart"], st["mapPendingRestart"])
	}

	// 3. 重启落地并验证完整离线地图
	if err := applyPendingAll(a); err != nil {
		t.Fatalf("applyPendingAll 失败：%v", err)
	}
	if !hasLocalMap(a.mapRoot()) {
		t.Fatal("落地后应通过 hasLocalMap 强校验")
	}

	// 4. 再次检查：均已最新、不重下
	a.UpdateCheck()
	waitUpd(t, a, 10*time.Second)
	st = a.UpdateState()
	if st["mapInstalled"] != true || st["mapReady"] != false || st["tilesReady"] != false || st["mapCanInstall"] != false {
		t.Fatalf("安装完成后二次检查状态异常：installed=%v mapReady=%v tilesReady=%v canInstall=%v",
			st["mapInstalled"], st["mapReady"], st["tilesReady"], st["mapCanInstall"])
	}
}

func TestLegacyLooseWebpSkipsPackDownload(t *testing.T) {
	restore := withSmallTestThresholds(16, 16, 8, 6)
	defer restore()

	work := t.TempDir()
	appDir := filepath.Join(work, "app")
	writeFile(t, filepath.Join(appDir, "index.html"), "OLD-INDEX-HTML")
	writeFile(t, filepath.Join(appDir, "js", "map.js"), "OLD-MAP-JS-CONTENT")
	for _, s := range []string{"1_0_0.webp", "2_0_0.webp", "4_0_0.webp", "5_0_0.webp", "6_0_0.webp", "7_0_0.webp"} {
		writeFile(t, filepath.Join(appDir, "assets", "tiles", s), "W")
	}

	packFetched := false
	newIndex := "NEW-INDEX-HTML-V2"
	newPack := strings.Repeat("P", 32)
	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/manifest.json") {
			m := map[string]any{
				"schema":   1,
				"filesUrl": srv.URL + "/files/",
				"map": map[string]any{
					"version": "v1.9.1", "filesUrl": srv.URL + "/site/", "urlMode": "path",
					"files": []map[string]any{
						{"p": "index.html", "h": shaBytes([]byte(newIndex)), "s": len(newIndex)},
					},
				},
				"tiles": map[string]any{
					"version": "v1", "filesUrl": srv.URL + "/site/", "urlMode": "path",
					"files": []map[string]any{
						{"p": "assets/tiles/tiles_z4_5.pack", "h": shaBytes([]byte(newPack)), "s": len(newPack)},
					},
				},
			}
			w.Header().Set("Content-Type", "application/json")
			json.NewEncoder(w).Encode(m)
			return
		}
		if r.URL.Path == "/site/index.html" {
			w.Write([]byte(newIndex))
			return
		}
		if strings.HasSuffix(r.URL.Path, ".pack") {
			packFetched = true
			w.Write([]byte(newPack))
			return
		}
		http.NotFound(w, r)
	}))
	defer srv.Close()
	t.Setenv("XNAVI_UPDATE_BASE", srv.URL+"/")

	a := testApp(t, work)
	a.UpdateCheck()
	waitUpd(t, a, 10*time.Second)
	st := a.UpdateState()
	if st["mapReady"] != true || st["tilesReady"] != false {
		t.Fatalf("老整合包用户应仅提示 map 更新、不提示 tiles：mapReady=%v tilesReady=%v", st["mapReady"], st["tilesReady"])
	}
	a.UpdateStart("map")
	waitUpd(t, a, 10*time.Second)
	if packFetched {
		t.Fatal("老整合包散装 .webp 用户增量更新时不应下载 .pack")
	}
}

func TestStandaloneRejectsMapWithoutTilesAndFallbacksOnline(t *testing.T) {
	work := t.TempDir()
	// 造一个残缺 app/（只有 index.html，无瓦片）
	writeFile(t, filepath.Join(work, "app", "index.html"), strings.Repeat("H", 2048))
	a := testApp(t, work)

	// 1. resolveMapURL 遇到残缺 app/ 必须回退在线地图防黑屏
	u, src := a.resolveMapURL("local", false, true, "rect")
	if src != "online" || !strings.HasPrefix(u, "https://botw.yalin.site/") {
		t.Fatalf("残缺 app/ 应回退在线地图：src=%s url=%s", src, u)
	}

	// 2. 清单无 tiles 段时，禁止往空/残缺目录灌入残缺 map
	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		m := map[string]any{
			"schema": 1, "filesUrl": srv.URL + "/files/",
			"map": map[string]any{
				"version": "v1.9.0", "filesUrl": srv.URL + "/site/", "urlMode": "path",
				"files": []map[string]any{{"p": "index.html", "h": shaBytes([]byte("X")), "s": 1}},
			},
		}
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(m)
	}))
	defer srv.Close()
	t.Setenv("XNAVI_UPDATE_BASE", srv.URL+"/")

	a.UpdateCheck()
	waitUpd(t, a, 10*time.Second)
	res := a.UpdateStart("map")
	if res["ok"] != false {
		t.Fatalf("清单缺少 tiles 时应拒绝安装残缺地图，实际 %v", res)
	}
}
