//go:build darwin && arm64

// Command xnavi-mac provides live BOTW positions and reads saved exploration flags without changing game files.
package main

import (
	"bytes"
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/netip"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"syscall"
	"time"

	"xnavi-mac/internal/overlay"
	"xnavi-mac/internal/pairing"
	"xnavi-mac/internal/progress"
	"xnavi-mac/internal/reader"
	"xnavi-mac/internal/server"
)

func run(ctx context.Context) error {
	dir := flag.String("map-dir", "../app", "BOTWmap app 目录")
	lan := flag.String("lan", "", "指定本机的局域网 IPv4 地址以开启手机配对")
	withPanel := flag.Bool("overlay", false, "显示 Mac 悬浮小地图")
	noOpen := flag.Bool("no-open", false, "不打开浏览器")
	noProgress := flag.Bool("no-progress", false, "仅定位，不访问存档")
	shareProgress := flag.Bool("share-progress", false, "允许已配对设备查看探索进度")
	flag.Parse()
	if os.Geteuid() == 0 {
		return errors.New("请勿用 sudo 启动整个地图服务")
	}
	abs, err := filepath.Abs(*dir)
	if err != nil {
		return err
	}
	root, err := filepath.EvalSymlinks(abs)
	if err != nil {
		return err
	}
	for _, file := range []string{"index.html", "js/live.js", "assets/tiles/tiles_idx.js"} {
		fi, err := os.Stat(filepath.Join(root, file))
		if err != nil || !fi.Mode().IsRegular() {
			return errors.New("请通过 -map-dir 指定仓库的 app 目录")
		}
	}

	pid, err := reader.GamePID()
	if err != nil {
		return err
	}
	local, err := pairing.Listen("127.0.0.1")
	if err != nil {
		return err
	}
	defer local.Close()
	if *lan != "" {
		ip, err := netip.ParseAddr(*lan)
		if err != nil || !ip.Is4() || !ip.IsPrivate() {
			return errors.New("-lan 需要本机私有 IPv4 地址")
		}
	}

	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	// sudo reads the password from the controlling terminal. The interpreter
	// takes only the embedded script on stdin and sends fixed-size frames out.
	log.Println("只读定位需要一次系统授权。请在终端输入 Mac 管理员密码，输入时不会回显。")
	cmd, pipe, err := reader.Start(ctx, pid)
	if err != nil {
		return err
	}
	defer pipe.Close()
	// Wait for one frame before opening a window. A zero frame means loading.
	var first [12]byte
	if _, err := io.ReadFull(pipe, first[:]); err != nil {
		pipe.Close()
		cmd.Wait()
		return errors.New("读取器未就绪，请检查授权和游戏版本")
	}
	var live server.Session
	if !*noProgress {
		saveRoot, err := progress.DefaultRoot()
		if err != nil {
			return err
		}
		watcher, err := progress.New(saveRoot, filepath.Join(filepath.Dir(root), "xnavi-rc", "core", "data"))
		if err != nil {
			log.Println("未能加载 xnavi-rc/core/data 的进度映射表，仅提供定位")
		} else {
			live.Progress = watcher.Snapshot
			live.ShareProgress = *shareProgress
			go watcher.Run(ctx)
			log.Println("已启用本机只读探索进度同步，使用 -no-progress 可关闭")
			if *shareProgress {
				log.Println("已允许配对设备查看探索进度")
			}
		}
	}
	var panel *overlay.Bridge
	if *withPanel {
		panel = overlay.New()
		live.Panel = panel
	}
	done := make(chan error, 3)
	go func() {
		readErr := live.Consume(io.MultiReader(bytes.NewReader(first[:]), pipe))
		err := cmd.Wait()
		if err == nil && !errors.Is(readErr, io.EOF) {
			err = readErr
		}
		done <- err
	}()

	serve := func(ln net.Listener, secret string) *http.Server {
		srv := &http.Server{
			Handler:     live.Handler(root, ln.Addr().String(), secret),
			ReadTimeout: 5 * time.Second, WriteTimeout: 20 * time.Second,
			IdleTimeout: 30 * time.Second, MaxHeaderBytes: 16 << 10,
		}
		go func() {
			if err := srv.Serve(ln); !errors.Is(err, http.ErrServerClosed) {
				done <- err
			}
		}()
		return srv
	}
	serve(local, "")
	url := "http://" + local.Addr().String() + server.MapURL
	log.Println("地图", url)
	share := &pairing.Session{IP: *lan, Serve: serve}
	if *lan != "" {
		link, err := share.Open()
		if err != nil {
			return err
		}
		log.Println("仅限可信 Wi-Fi，手机配对地址", link)
	}
	if !*noOpen {
		if err := exec.Command("/usr/bin/open", url).Run(); err != nil {
			log.Println("请在浏览器打开上面的地址", err)
		}
	}
	if panel != nil {
		go panel.Run(ctx, pid, url, share.Control)
	}
	log.Println("定位已启动，按 Ctrl+C 退出")
	select {
	case <-ctx.Done():
		return nil
	case err := <-done:
		return err
	}
}

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := run(ctx); err != nil && ctx.Err() == nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
