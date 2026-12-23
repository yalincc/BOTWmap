package web

import (
	"bytes"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestExtensionOrder(t *testing.T) {
	page := []byte("<html><head><title>地图</title></head><body><script src='js/live.js?v=99'></script></body></html>")
	result, err := adapt("index.html", page)
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Count(result, []byte(extensions)) != 1 ||
		!bytes.Equal(bytes.Replace(result, []byte(extensions), nil, 1), page) ||
		bytes.Index(result, []byte("/mac/bootstrap.js")) >= bytes.Index(result, []byte("js/live.js")) {
		t.Fatal("expected a single bootstrap before the original scripts")
	}
	if _, err := adapt("index.html", []byte("<body>no head</body>")); err == nil {
		t.Fatal("missing HTML insertion point should produce an explicit error")
	}
}

func TestScriptScopes(t *testing.T) {
	original := []byte("/* upstream */\n'use strict';\n")
	for _, name := range []string{"js/live.js", "voice/voice-nav.js", "voice-memories-botw/vm-player.js"} {
		result, err := adapt(name, original)
		if err != nil || bytes.Count(result, original) != 1 {
			t.Fatalf("upstream source changed for %s", name)
		}
		if name == "js/live.js" {
			if !bytes.Contains(result, []byte("XnaviMac.liveFetch")) {
				t.Fatal("live requests must be scoped")
			}
		} else if !bytes.Contains(result, []byte("!window.XnaviMac.mini")) {
			t.Fatal("overlay audio should be disabled")
		}
	}
	if ServeAdapted(nil, nil, "assets/tiles/0.pack", nil) {
		t.Fatal("packed tiles must retain native byte-range handling")
	}
}

func TestEmbeddedAssets(t *testing.T) {
	for _, file := range []string{"bootstrap.js", "mac-panel.js", "mac-panel.css", "live-adapter.js", "voice-adapter.js"} {
		w := httptest.NewRecorder()
		ServeAsset(w, httptest.NewRequest("GET", "/mac/"+file, nil))
		if w.Code != 200 || w.Body.Len() == 0 {
			t.Fatal(file)
		}
	}
	for _, file := range []string{"../go.mod", "assets.go", "internal/reader/reader.py"} {
		w := httptest.NewRecorder()
		ServeAsset(w, httptest.NewRequest("GET", "/mac/"+file, nil))
		if w.Code != 404 || strings.Contains(w.Body.String(), "package web") {
			t.Fatal("unexpected embedded resource", file)
		}
	}
}
