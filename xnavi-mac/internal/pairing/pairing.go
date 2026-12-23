// Package pairing owns the optional LAN listener. The local map remains
// available when the user ends a sharing session or rotates its link.
package pairing

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"log"
	"net"
	"net/http"
	"net/netip"
	"strconv"
	"strings"
	"syscall"
)

func Listen(ip string) (net.Listener, error) {
	for port := 8766; port <= 8770; port++ {
		ln, err := net.Listen("tcp4", net.JoinHostPort(ip, strconv.Itoa(port)))
		if err == nil {
			return ln, nil
		}
		if !errors.Is(err, syscall.EADDRINUSE) {
			return nil, err
		}
	}
	return nil, errors.New("8766–8770 端口均已占用")
}

func token() (string, error) {
	var key [16]byte
	_, err := rand.Read(key[:])
	return hex.EncodeToString(key[:]), err
}

type Session struct {
	IP    string
	Serve func(net.Listener, string) *http.Server

	link string
	srv  *http.Server
}

// Open and Control are called serially, first at startup and then from the
// native panel's pipe. Never fall back to a wildcard listener.
func (s *Session) Open() (string, error) {
	if s.link != "" {
		return s.link, nil
	}
	ip := s.IP
	if ip == "" {
		ip = privateIP()
	}
	addr, err := netip.ParseAddr(ip)
	if err != nil || !addr.Is4() || !addr.IsPrivate() {
		return "", errors.New("手机配对需要本机私有 IPv4 地址，请检查 Wi-Fi 或指定 -lan")
	}
	key, err := token()
	if err != nil {
		return "", err
	}
	ln, err := Listen(ip)
	if err != nil {
		return "", err
	}
	s.srv = s.Serve(ln, key)
	s.link = "http://" + ln.Addr().String() + "/pair/" + key
	return s.link, nil
}

func (s *Session) Control(action string) string {
	switch action {
	case "off":
		if s.srv != nil {
			s.srv.Close()
			s.srv = nil
		}
		s.link = ""
	case "auto":
		if _, err := s.Open(); err != nil {
			log.Println("无法开启局域网访问", err)
		}
	case "status":
		if s.link != "" {
			return "on"
		}
		return ""
	default:
		return ""
	}
	return s.link
}

// Avoid selecting VPN/tunnel addresses. -lan provides an explicit override.
func privateIP() string {
	interfaces, _ := net.Interfaces()
	for _, iface := range interfaces {
		if !strings.HasPrefix(iface.Name, "en") || iface.Flags&net.FlagUp == 0 {
			continue
		}
		addrs, _ := iface.Addrs()
		for _, addr := range addrs {
			if n, ok := addr.(*net.IPNet); ok && n.IP.To4() != nil && n.IP.IsPrivate() {
				return n.IP.String()
			}
		}
	}
	return ""
}
