package server

import (
	"crypto/subtle"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"xnavi-mac/internal/coordinates"
	"xnavi-mac/internal/progress"
	"xnavi-mac/web"
)

const MapURL = "/botw/?game=botw&follow=1&positionOnly=1"

type target struct {
	Name string  `json:"name"`
	Type string  `json:"type"`
	X    float64 `json:"x"`
	Y    float64 `json:"y"`
	Ts   float64 `json:"ts"`
}

type Session struct {
	mu            sync.RWMutex
	xyz           [3]float32
	seen          time.Time
	target        *target
	Panel         http.Handler
	Progress      func() *progress.Snapshot
	ShareProgress bool
}

// Every view consumes the same sample. An invalid frame clears the fix immediately.
func (s *Session) Consume(r io.Reader) error {
	var xyz [3]float32
	for {
		err := binary.Read(r, binary.LittleEndian, &xyz)
		if err != nil {
			s.publish([3]float32{}, time.Time{})
			return err
		}
		s.publish(xyz, time.Now())
	}
}

func (s *Session) publish(xyz [3]float32, now time.Time) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !coordinates.ValidTriple(xyz[0], xyz[1], xyz[2]) {
		s.seen = time.Time{}
		return
	}
	s.xyz, s.seen = xyz, now
}

func (s *Session) position(now time.Time) map[string]any {
	s.mu.RLock()
	xyz, seen, dest := s.xyz, s.seen, s.target
	s.mu.RUnlock()
	age := now.Sub(seen)
	ok := !seen.IsZero() && age < time.Second
	data := map[string]any{
		"app": "xnavi", "game": "botw", "key": "macnativegames", "gameVer": "1.9.0",
		"source": "PlayerInfo", "ok": ok, "verified": ok, "target": dest,
		"hasCam": false, "layer": 0,
	}
	if ok {
		data["gx"], data["gy"], data["gz"] = xyz[0], xyz[1], xyz[2]
		data["mx"], data["my"] = coordinates.ToMap(xyz[0], xyz[2])
		data["age"] = max(int64(0), age.Milliseconds())
	}
	return data
}

func (s *Session) setTarget(r io.Reader) (*target, error) {
	var req struct {
		Clear      bool
		Name, Type string
		X, Y       *float64
	}
	body, err := io.ReadAll(r)
	if err != nil || json.Unmarshal(body, &req) != nil {
		return nil, errors.New("invalid target")
	}
	var dest *target
	if !req.Clear {
		if req.X == nil || req.Y == nil || math.Abs(*req.X-12000) > 14000 ||
			math.Abs(*req.Y-10000) > 14000 || len(req.Name) > 512 || len(req.Type) > 80 {
			return nil, errors.New("invalid target coordinates")
		}
		dest = &target{req.Name, req.Type, *req.X, *req.Y, float64(time.Now().UnixMilli()) / 1000}
	}
	s.mu.Lock()
	s.target = dest
	s.mu.Unlock()
	return dest, nil
}

// Serve regular files only, including byte ranges for the packed map tiles.
func serveMap(w http.ResponseWriter, r *http.Request, root string) {
	name := strings.TrimPrefix(r.URL.Path, "/botw/")
	if name == "" {
		name = "index.html"
	}
	if name == "data/progress_points.json" || !filepath.IsLocal(name) || filepath.Clean(name) != name || strings.Contains(name, "/.") || strings.HasPrefix(name, ".") {
		http.NotFound(w, r)
		return
	}
	file := filepath.Join(root, name)
	resolved, err := filepath.EvalSymlinks(file)
	if err != nil || resolved != file {
		http.NotFound(w, r)
		return
	}
	f, err := os.Open(file)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer f.Close()
	fi, err := f.Stat()
	if err != nil || !fi.Mode().IsRegular() {
		http.NotFound(w, r)
		return
	}
	if web.ServeAdapted(w, r, name, f) {
		return
	}
	http.ServeContent(w, r, name, fi.ModTime(), f)
}

func (s *Session) Handler(root, host, key string) http.Handler {
	allowProgress := s.Progress != nil && ((key == "" && strings.HasPrefix(host, "127.0.0.1:")) || (key != "" && s.ShareProgress))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("Cross-Origin-Resource-Policy", "same-origin")
		w.Header().Set("X-Frame-Options", "DENY")
		w.Header().Set("Cache-Control", "no-store")
		if r.Host != host || (r.Header.Get("Origin") != "" && r.Header.Get("Origin") != "http://"+host) {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		if r.URL.Path == "/mac-panel" {
			if key != "" || s.Panel == nil || !strings.HasPrefix(host, "127.0.0.1:") {
				http.NotFound(w, r)
				return
			}
			s.Panel.ServeHTTP(w, r)
			return
		}
		if key != "" {
			if r.Method == http.MethodGet && r.URL.Path == "/pair/"+key {
				http.SetCookie(w, &http.Cookie{Name: "xnavi", Value: key, HttpOnly: true, Path: "/", SameSite: http.SameSiteStrictMode})
				http.Redirect(w, r, MapURL, http.StatusSeeOther)
				return
			}
			cookie, err := r.Cookie("xnavi")
			if err != nil || subtle.ConstantTimeCompare([]byte(cookie.Value), []byte(key)) != 1 {
				http.Error(w, "请使用本次启动时生成的配对地址", http.StatusForbidden)
				return
			}
		}
		switch r.Method {
		case http.MethodGet, http.MethodHead:
			switch {
			case r.URL.Path == "/" || r.URL.Path == "/botw":
				http.Redirect(w, r, MapURL, http.StatusFound)
			case strings.HasPrefix(r.URL.Path, "/mac/"):
				web.ServeAsset(w, r)
			case strings.HasPrefix(r.URL.Path, "/botw/"):
				w.Header().Set("Cache-Control", "private, no-cache")
				serveMap(w, r, root)
			case r.URL.Path == "/pos":
				w.Header().Set("Content-Type", "application/json")
				sample := s.position(time.Now())
				if allowProgress {
					snap := s.Progress()
					sample["progressGen"] = snap.Generation
					sample["progressStatus"] = snap.Status
				}
				json.NewEncoder(w).Encode(sample)
			case r.URL.Path == "/progress" && allowProgress:
				snap := s.Progress()
				if len(snap.Body) == 0 {
					http.NotFound(w, r)
					return
				}
				w.Header().Set("Content-Type", "application/json")
				w.Header().Set("X-Content-Type-Options", "nosniff")
				w.Write(snap.Body)
			default:
				http.NotFound(w, r)
			}
		case http.MethodPost:
			if r.URL.Path != "/target" {
				http.NotFound(w, r)
				return
			}
			if r.Header.Get("Origin") != "http://"+host || r.Header.Get("Content-Type") != "application/json" {
				http.Error(w, "same-origin JSON required", http.StatusForbidden)
				return
			}
			dest, err := s.setTarget(http.MaxBytesReader(w, r.Body, 4096))
			if err != nil {
				http.Error(w, err.Error(), http.StatusBadRequest)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			json.NewEncoder(w).Encode(map[string]any{"ok": true, "target": dest})
		default:
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		}
	})
}
