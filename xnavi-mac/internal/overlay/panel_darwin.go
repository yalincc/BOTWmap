//go:build darwin && arm64

package overlay

import (
	"bufio"
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"sync"
	"time"
)

//go:embed panel.swift
var panel string

func New() *Bridge {
	return &Bridge{restart: make(chan struct{}, 1)}
}

// Only the loopback handler can reach the panel. Swift owns the preferences
// and publishes snapshots after both native and browser changes.
type Bridge struct {
	mu      sync.Mutex
	input   io.Writer
	state   json.RawMessage
	next    uint64
	pending map[uint64]chan json.RawMessage
	restart chan struct{}
	stopped bool
}

type panelCommand struct {
	ID    uint64 `json:"id"`
	Key   string `json:"key"`
	Value string `json:"value"`
}

func (p *Bridge) publish(line string) {
	p.deliver(line, true)
}

func (p *Bridge) deliver(line string, snapshot bool) {
	var ack struct {
		ID uint64 `json:"id"`
	}
	if json.Unmarshal([]byte(line), &ack) != nil {
		return
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	data := json.RawMessage(line)
	if snapshot {
		p.state = data
	}
	if reply := p.pending[ack.ID]; reply != nil {
		reply <- data
		delete(p.pending, ack.ID)
	}
}

func (p *Bridge) disconnect() {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.input, p.state, p.stopped = nil, nil, true
	for id, reply := range p.pending {
		close(reply)
		delete(p.pending, id)
	}
}

func (p *Bridge) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	if r.Method == http.MethodGet {
		p.mu.Lock()
		state, stopped := p.state, p.stopped
		p.mu.Unlock()
		if state == nil {
			json.NewEncoder(w).Encode(map[string]bool{"stopped": stopped, "starting": !stopped})
		} else {
			w.Write(state)
		}
		return
	}
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if r.Header.Get("Origin") != "http://"+r.Host || r.Header.Get("Content-Type") != "application/json" {
		http.Error(w, "same-origin JSON required", http.StatusForbidden)
		return
	}
	var cmd panelCommand
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 512))
	if err != nil || json.Unmarshal(body, &cmd) != nil || cmd.Key == "" {
		http.Error(w, "invalid panel command", http.StatusBadRequest)
		return
	}
	p.mu.Lock()
	if cmd.Key == "restart" && p.stopped {
		p.stopped = false
		p.mu.Unlock()
		p.restart <- struct{}{}
		io.WriteString(w, `{"starting":true}`)
		return
	}
	if p.input == nil || p.state == nil || len(p.pending) >= 8 {
		p.mu.Unlock()
		http.Error(w, "panel unavailable", http.StatusServiceUnavailable)
		return
	}
	p.next++
	cmd.ID = p.next
	reply := make(chan json.RawMessage, 1)
	p.pending[cmd.ID] = reply
	input := p.input
	p.mu.Unlock()
	defer func() {
		p.mu.Lock()
		delete(p.pending, cmd.ID)
		p.mu.Unlock()
	}()
	// Re-encode one message per line. The web client cannot send pairing replies.
	data, _ := json.Marshal(cmd)
	if _, err := fmt.Fprintf(input, "command %s\n", data); err == nil {
		select {
		case state := <-reply:
			if state != nil {
				w.Write(state)
				return
			}
		case <-r.Context().Done():
			return
		case <-time.After(3 * time.Second):
		}
	}
	http.Error(w, "no panel response", http.StatusServiceUnavailable)
}

// The GET snapshot never includes a pairing link or QR code.
func (p *Bridge) run(ctx context.Context, pid, url string, sharing bool, share func(string) string) error {
	window := exec.CommandContext(ctx, "/usr/bin/swift", "-e", panel)
	window.Env = append(os.Environ(), "XNAVI_MAP_URL="+url, "XNAVI_GAME_PID="+pid,
		"XNAVI_SHARING="+strconv.FormatBool(sharing))
	window.Stderr = os.Stderr
	requests, err := window.StdoutPipe()
	if err != nil {
		return err
	}
	replies, err := window.StdinPipe()
	if err != nil {
		return err
	}
	defer replies.Close()
	if err := window.Start(); err != nil {
		return err
	}
	p.mu.Lock()
	p.input, p.pending = replies, make(map[uint64]chan json.RawMessage)
	p.mu.Unlock()
	scanner := bufio.NewScanner(requests)
	for scanner.Scan() {
		line := scanner.Text()
		if state, ok := strings.CutPrefix(line, "state "); ok {
			p.publish(state)
		} else if result, ok := strings.CutPrefix(line, "pairing "); ok {
			p.deliver(result, false)
		} else if line == "share off" {
			share("off")
			if _, err := fmt.Fprintln(replies, "unshared"); err != nil {
				break
			}
		} else if line == "share auto" {
			if _, err := fmt.Fprintln(replies, "pair "+share("auto")); err != nil {
				break
			}
		}
	}
	replies.Close()
	return errors.Join(scanner.Err(), window.Wait())
}

// Run keeps the browser controls available after the user quits the native panel.
func (p *Bridge) Run(ctx context.Context, pid, url string, share func(string) string) {
	for {
		err := p.run(ctx, pid, url, share("status") != "", share)
		p.disconnect()
		if err != nil && ctx.Err() == nil {
			log.Println("悬浮窗不可用，仍可使用浏览器", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-p.restart:
		}
	}
}
