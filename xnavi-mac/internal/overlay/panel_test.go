//go:build darwin && arm64

package overlay

import (
	"bufio"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"xnavi-mac/internal/server"
)

// Synthetic pipes only. No game process, GUI, preferences or network listeners.
func TestPanelControlIsolation(t *testing.T) {
	const local = "127.0.0.1:8766"
	const remote = "192.168.1.12:8766"
	reader, writer := io.Pipe()
	defer reader.Close()
	defer writer.Close()
	p := &Bridge{input: writer, pending: make(map[uint64]chan json.RawMessage)}
	p.publish(`{"id":0,"visible":false}`)
	s := server.Session{Panel: p}
	request := func(host, key, method, origin, body string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, "http://"+host+"/mac-panel", strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("Origin", origin)
		r.AddCookie(&http.Cookie{Name: "xnavi", Value: "paired"})
		w := httptest.NewRecorder()
		s.Handler("", host, key).ServeHTTP(w, r)
		return w
	}
	const cmd = `{"id":90,"key":"mode","value":"show"}`
	for _, method := range []string{"GET", "POST"} {
		if request(remote, "paired", method, "http://"+remote, cmd).Code != 404 {
			t.Fatal("paired phone could access panel")
		}
	}
	for _, origin := range []string{"", "https://example.org"} {
		if request(local, "", "POST", origin, cmd).Code != 403 {
			t.Fatal("missing or foreign origin accepted")
		}
	}
	if request(local, "", "GET", "", "").Body.String() != `{"id":0,"visible":false}` {
		t.Fatal("missing native state")
	}
	go func() {
		line, _ := bufio.NewReader(reader).ReadString('\n')
		var sent panelCommand
		if !strings.HasPrefix(line, "command ") || json.Unmarshal([]byte(strings.TrimPrefix(line, "command ")), &sent) != nil ||
			sent.ID != 1 || sent.Key != "mode" || sent.Value != "show" {
			t.Error("unexpected panel command")
			p.disconnect()
			return
		}
		p.publish(fmt.Sprintf(`{"id":%d,"visible":true}`, sent.ID))
	}()
	w := request(local, "", "POST", "http://"+local, cmd)
	if w.Code != 200 || w.Body.String() != `{"id":1,"visible":true}` {
		t.Fatal("missing command acknowledgement")
	}
	p.disconnect()
	if request(local, "", "POST", "http://"+local, cmd).Code != 503 {
		t.Fatal("disconnected panel accepted command")
	}
}

func TestPairingReplyIsPrivate(t *testing.T) {
	reply := make(chan json.RawMessage, 1)
	p := Bridge{pending: map[uint64]chan json.RawMessage{7: reply}}
	const status = `{"id":0,"sharing":true}`
	const result = `{"id":7,"link":"sample","png":"sample"}`
	p.publish(status)
	p.deliver(result, false)
	select {
	case data := <-reply:
		if string(data) != result {
			t.Fatal("missing private pairing data")
		}
	default:
		t.Fatal("request not acknowledged")
	}
	// Even a late response with no waiting request must never be cached.
	p.deliver(result, false)
	if string(p.state) != status {
		t.Fatal("pairing data leaked into status")
	}
}
