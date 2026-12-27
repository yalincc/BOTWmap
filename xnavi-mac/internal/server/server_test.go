package server

import (
	"bytes"
	"encoding/binary"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"xnavi-mac/internal/progress"
)

func TestPositionLifecycle(t *testing.T) {
	var s Session
	now := time.Now()
	s.publish([3]float32{120, 250, -360}, now)
	p := s.position(now)
	if p["ok"] != true || p["gy"] != float32(250) || p["mx"] != float32(12240) || p["my"] != float32(9280) {
		t.Fatal(p)
	}
	if s.position(now.Add(2 * time.Second))["ok"] != false {
		t.Fatal("stale position")
	}
	s.publish([3]float32{}, now)
	if p := s.position(now); p["ok"] != false || p["gx"] != nil {
		t.Fatal(p)
	}
	var data bytes.Buffer
	if err := binary.Write(&data, binary.LittleEndian, [3]float32{120, 250, -360}); err != nil {
		t.Fatal(err)
	}
	if err := s.Consume(&data); err != io.EOF || s.position(time.Now())["ok"] != false {
		t.Fatal("reader exit")
	}
}

func TestTargetAndIsolation(t *testing.T) {
	var s Session
	const host = "127.0.0.1:8766"
	h := s.Handler(t.TempDir(), host, "")
	request := func(method, path, origin, body string) int {
		r := httptest.NewRequest(method, "http://"+host+path, strings.NewReader(body))
		r.Header.Set("Origin", origin)
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w.Code
	}
	for _, path := range []string{"/save", "/progress", "/save-dirs", "/botw/data/progress_points.json", "/control", "/open-save", "/ui-prefs"} {
		if request("GET", path, "", "") != 404 {
			t.Fatal(path)
		}
	}
	const dest = `{"name":"塔","x":12500,"y":8200}`
	if request("POST", "/target", "https://example.org", dest) != 403 ||
		request("POST", "/target", "http://"+host, "{}") != 400 ||
		request("POST", "/target", "http://"+host, dest) != 200 || s.target == nil ||
		request("POST", "/target", "http://"+host, `{"clear":true}`) != 200 || s.target != nil {
		t.Fatal("target handling")
	}
}

func TestPairingAndTileRanges(t *testing.T) {
	const host = "192.168.1.12:8766"
	const base = "http://" + host
	// Match run() on macOS, where /var is a symlink to /private/var.
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "tile.pack"), []byte("abcdef"), 0600); err != nil {
		t.Fatal(err)
	}
	var s Session
	h := s.Handler(root, host, "sample")
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest("GET", base+"/pos", nil))
	if w.Code != 403 {
		t.Fatal("unpaired client")
	}
	w = httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest("GET", base+"/pair/sample", nil))
	if w.Code != 303 || len(w.Result().Cookies()) != 1 {
		t.Fatal("pairing")
	}
	r := httptest.NewRequest("GET", base+"/botw/tile.pack", nil)
	r.AddCookie(w.Result().Cookies()[0])
	r.Header.Set("Range", "bytes=1-3")
	w = httptest.NewRecorder()
	h.ServeHTTP(w, r)
	if w.Code != http.StatusPartialContent || !bytes.Equal(w.Body.Bytes(), []byte("bcd")) {
		t.Fatal(w.Code, w.Body.String())
	}
}

func TestProgressAccess(t *testing.T) {
	root := t.TempDir()
	snap := &progress.Snapshot{Generation: "example-gen", Body: []byte(`{"generated":"example-gen"}`)}
	s := Session{Progress: func() *progress.Snapshot { return snap }}
	local := "127.0.0.1:8766"
	phone := "192.168.0.4:8766"
	check := func(host, key string, paired bool, path string, status int, visible bool) {
		t.Helper()
		req := httptest.NewRequest(http.MethodGet, "http://"+host+path, nil)
		if paired {
			req.AddCookie(&http.Cookie{Name: "xnavi", Value: key})
		}
		w := httptest.NewRecorder()
		s.Handler(root, host, key).ServeHTTP(w, req)
		if w.Code != status || strings.Contains(w.Body.String(), "example-gen") != visible || (visible && w.Header().Get("Cache-Control") != "no-store") {
			t.Fatalf("%s %s %d %s", host, path, w.Code, w.Body.String())
		}
	}
	for _, path := range []string{"/progress", "/pos"} {
		check(local, "", false, path, 200, true)
		check(phone, "key", false, path, 403, false)
		status := 404
		if path == "/pos" {
			status = 200
		}
		check(phone, "key", true, path, status, false)
		s.ShareProgress = true
		check(phone, "key", true, path, 200, true)
		check(phone, "key", false, path, 403, false)
		check(phone, "key", true, "/save", 404, false)
		s.ShareProgress = false
	}
	check(local, "", false, "/save", 404, false)
	check(local, "", false, "/botw/data/progress_points.json", 404, false)
	snap = &progress.Snapshot{Status: "waiting"}
	check(local, "", false, "/progress", 404, false)
}
