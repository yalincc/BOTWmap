package main

import (
	"fmt"
	"net"
	"testing"
)

func TestListenOwnedPortsFallbackToEphemeral(t *testing.T) {
	// 占住连续 5 个临时端口，模拟 L1/L2 固定窗口全部失败
	var listeners []net.Listener
	base := 0
	for p := 39100; p < 39500; p++ {
		ln, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", p))
		if err != nil {
			for _, old := range listeners {
				old.Close()
			}
			listeners = nil
			base = 0
			continue
		}
		if len(listeners) == 0 {
			base = p
		}
		listeners = append(listeners, ln)
		if len(listeners) == 5 {
			break
		}
	}
	if len(listeners) != 5 {
		t.Skip("could not allocate 5 contiguous free loopback ports")
	}
	defer func() {
		for _, ln := range listeners {
			ln.Close()
		}
	}()

	owned, _, loopbackOnly := listenOwnedPorts(base, nil)
	if len(owned) != 1 || owned[0] <= 0 {
		t.Fatalf("expected L3 ephemeral port fallback, got owned=%v", owned)
	}
	if !loopbackOnly {
		t.Fatalf("expected loopbackOnly=true when fixed window occupied")
	}
	for _, p := range owned {
		if p >= base && p < base+5 {
			t.Fatalf("fallback port %d must differ from occupied window %d..%d", p, base, base+4)
		}
	}
}

func TestSelectedKeyEmptyWhenIdle(t *testing.T) {
	prevLocate := locateEnabled.Load()
	prevKey := currentKey()
	prevPlat := currentPlatform()
	defer func() {
		locateEnabled.Store(prevLocate)
		setKey(prevKey)
		setPlatform(prevPlat)
	}()

	locateEnabled.Store(false)
	setKey(nil)
	var rp ryujinxPlatform
	setPlatform(&rp)

	if got := selectedKeyID(); got != "" {
		t.Fatalf("expected empty key ID when idle, got %q", got)
	}
	if got := selectedKeyName(); got != "" {
		t.Fatalf("expected empty key name when idle, got %q", got)
	}
}
