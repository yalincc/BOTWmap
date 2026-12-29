// Package web adds Mac-only controls to the response served by this process.
// The map directory stays read-only, including its JavaScript and HTML.
package web

import (
	"bytes"
	"embed"
	"errors"
	"io"
	"net/http"
	"path"
	"strings"
	"time"
)

//go:embed *.js *.css
var assets embed.FS

const extensions = `<link rel="stylesheet" href="/mac/mac-panel.css">
<script src="/mac/bootstrap.js"></script>
<script src="/mac/live-adapter.js"></script>
<script src="/mac/voice-adapter.js"></script>
<script defer src="/mac/mac-panel.js"></script>
`

// Keep the upstream source intact inside each wrapper. Only the live module
// receives a restricted fetch, and only the audio modules see voiceStorage.
const liveStart = `const { LIVE_MIRROR, LIVE_API, LIVE } = (function (fetch) {
`
const liveEnd = `
return { LIVE_MIRROR, LIVE_API, LIVE };
})(window.XnaviMac.liveFetch);
window.XnaviMac.liveReady();
`
const voiceStart = `if (!window.XnaviMac.mini) {
(function (localStorage) {
`
const voiceEnd = `
}).call(window, window.XnaviMac.voiceStorage);
}
`

func ServeAsset(w http.ResponseWriter, r *http.Request) {
	name := strings.TrimPrefix(r.URL.Path, "/mac/")
	if name == "" || path.Base(name) != name {
		http.NotFound(w, r)
		return
	}
	data, err := assets.ReadFile(name)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("X-Content-Type-Options", "nosniff")
	http.ServeContent(w, r, name, time.Time{}, bytes.NewReader(data))
}

func adapt(name string, src []byte) ([]byte, error) {
	var prefix, suffix string
	switch name {
	case "index.html":
		end := bytes.Index(bytes.ToLower(src), []byte("</head>"))
		if end < 0 {
			return nil, errors.New("地图页面缺少 head 结束标签，请检查 app 版本")
		}
		return bytes.Join([][]byte{src[:end], []byte(extensions), src[end:]}, nil), nil
	case "js/live.js":
		prefix, suffix = liveStart, liveEnd
	case "voice/voice-nav.js", "voice-memories-botw/vm-player.js":
		prefix, suffix = voiceStart, voiceEnd
	default:
		return src, nil
	}
	return bytes.Join([][]byte{[]byte(prefix), src, []byte(suffix)}, nil), nil
}

// ServeAdapted deliberately bypasses disk modification timestamps: a new
// extension build can change these responses without changing any map files.
func ServeAdapted(w http.ResponseWriter, r *http.Request, name string, f io.Reader) bool {
	switch name {
	case "index.html", "js/live.js", "voice/voice-nav.js", "voice-memories-botw/vm-player.js":
	default:
		return false
	}
	w.Header().Set("Cache-Control", "no-store")
	src, err := io.ReadAll(f)
	if err != nil {
		http.Error(w, "无法读取地图资源", http.StatusInternalServerError)
		return true
	}
	data, err := adapt(name, src)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return true
	}
	http.ServeContent(w, r, name, time.Time{}, bytes.NewReader(data))
	return true
}
