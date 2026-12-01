package main

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/wailsapp/wails/v2/pkg/runtime"
)

// appVersion 只在发布那一刻改（项目铁律：没 push 前不另起版本号）。
const appVersion = "v4.0.0-rc1"

// App Wails 外壳：只做三件事——拉起/停止 core、把 core 日志转给界面、报版本。
// 定位与存档的开关全部走 core 的 /control，外壳不掺和业务。
type App struct {
	mu      sync.Mutex
	ctx     context.Context
	workDir string
	cmd     *exec.Cmd
	logPath string
	logOff  int64
}

func NewApp() *App {
	dir := "."
	if wd := argValue("--workdir="); wd != "" {
		dir = wd // 助手进程（.update/upd.exe）从父目录运行，必须显式指定
	} else if exe, err := os.Executable(); err == nil {
		dir = filepath.Dir(exe)
		if filepath.Base(dir) == ".update" { // 没传参数也不能把 .update 当工作目录
			dir = filepath.Dir(dir)
		}
	}
	return &App{
		workDir: dir,
		logPath: filepath.Join(dir, "xnavi-core-out.log"),
	}
}

func (a *App) startup(ctx context.Context) {
	a.ctx = ctx
	applyPendingExe(a) // 上次更新把 xnavi.exe 换掉了，这里清残留
}

func (a *App) onShutdown(ctx context.Context) { a.StopCore() }

// Version 供界面显示（也写进 /pos 之外的地方）。
func (a *App) Version() string { return appVersion }

func (a *App) corePath() string { return filepath.Join(a.workDir, "xnavi-core.exe") }

// StartCore 拉起核心。**不带 --autostart**：定位由界面经 /control 开启（Q3）。
func (a *App) StartCore() string {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.cmd != nil && a.cmd.Process != nil {
		return "already running"
	}
	exe := a.corePath()
	if _, err := os.Stat(exe); err != nil {
		return "找不到核心程序 xnavi-core.exe（应与本程序同目录）"
	}
	f, err := os.OpenFile(a.logPath, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0644)
	if err != nil {
		return "无法写日志: " + err.Error()
	}
	cmd := exec.Command(exe, "--no-open")
	cmd.Dir = a.workDir
	// 隐藏控制台窗口，避免弹黑框；输出走上面的日志文件。
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: 0x08000000}
	cmd.Stdout = f
	cmd.Stderr = f
	if err := cmd.Start(); err != nil {
		f.Close()
		return "启动失败: " + err.Error()
	}
	a.cmd = cmd
	go func() {
		cmd.Wait()
		f.Close()
		a.mu.Lock()
		if a.cmd == cmd {
			a.cmd = nil
		}
		a.mu.Unlock()
	}()
	return "started"
}

// StopCore 仅用于退出程序时收尾；日常"停止导航"必须走 /control，不能杀进程。
func (a *App) StopCore() string {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.cmd != nil && a.cmd.Process != nil {
		_ = a.cmd.Process.Kill()
		a.cmd = nil
	}
	return "stopped"
}

func (a *App) CoreRunning() bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.cmd != nil && a.cmd.Process != nil
}

// PollLogs 增量读取核心日志（界面日志面板用）。
func (a *App) PollLogs() []string {
	a.mu.Lock()
	defer a.mu.Unlock()
	fi, err := os.Stat(a.logPath)
	if err != nil {
		return nil
	}
	if fi.Size() < a.logOff {
		a.logOff = 0 // 文件被重建
	}
	if fi.Size() == a.logOff {
		return nil
	}
	f, err := os.Open(a.logPath)
	if err != nil {
		return nil
	}
	defer f.Close()
	if _, err := f.Seek(a.logOff, 0); err != nil {
		return nil
	}
	buf := make([]byte, fi.Size()-a.logOff)
	n, _ := f.Read(buf)
	a.logOff += int64(n)
	if n == 0 {
		return nil
	}
	var out []string
	start := 0
	for i := 0; i < n; i++ {
		if buf[i] == '\n' {
			line := string(buf[start:i])
			if line != "" {
				out = append(out, line)
			}
			start = i + 1
		}
	}
	a.logOff -= int64(n - start) // 不完整的尾行留到下次
	return out
}

// argValue 取 --key=value 形式的参数值。
func argValue(prefix string) string {
	for _, a := range os.Args[1:] {
		if strings.HasPrefix(a, prefix) {
			return strings.TrimPrefix(a, prefix)
		}
	}
	return ""
}

// RestartApp 用当前 exe 重新拉起自己并退出（更新程序本体后生效用）。
// 先停 core：core 的 exe 可能刚被换过，让新进程重新拉起新的 core。
func (a *App) RestartApp() string {
	a.StopCore()
	if hasPending(a) {
		// 有更新待应用：交给助手（退出→替换→再启动），xnavi.exe 本身不被占用
		bumpAttempts(a)
		if err := spawnHelper(a, true); err != nil {
			return "重启失败：" + err.Error()
		}
	} else {
		exe, err := os.Executable()
		if err != nil {
			return "无法定位程序路径：" + err.Error()
		}
		cmd := exec.Command(exe)
		cmd.Dir = a.workDir
		// DETACHED_PROCESS：脱离当前控制台，关掉旧窗口不会带走新进程
		cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: 0x00000008}
		if err := cmd.Start(); err != nil {
			return "重启失败：" + err.Error()
		}
	}
	if a.ctx != nil {
		runtime.Quit(a.ctx)
	}
	time.Sleep(500 * time.Millisecond)
	os.Exit(0)
	return "restarting"
}

// WorkDir 程序所在目录（连接页显示离线地图路径用）。
func (a *App) WorkDir() string { return a.workDir }

// OpenLogDir 打开程序目录（日志与状态都在这里）。
func (a *App) OpenLogDir() string {
	_ = exec.Command("explorer", a.workDir).Start()
	return a.workDir
}

// PickDir 让用户选一个目录（模拟器存档目录用）。
func (a *App) PickDir(title string) string {
	if title == "" {
		title = "选择目录"
	}
	dir, err := runtime.OpenDirectoryDialog(a.ctx, runtime.OpenDialogOptions{Title: title})
	if err != nil {
		return ""
	}
	return dir
}

// ExportDiagnostics 导出诊断：日志尾段 + 当前状态，写成一个 txt 并选中它。
// 只带日志与状态，不碰存档、不碰内存。
func (a *App) ExportDiagnostics() string {
	a.mu.Lock()
	defer a.mu.Unlock()
	ts := time.Now().Format("20060102-150405")
	out := filepath.Join(a.workDir, "xnavi-diag-"+ts+".txt")
	var b strings.Builder
	fmt.Fprintf(&b, "xnavi %s\nexported %s\n\n=== core log (tail) ===\n", appVersion, time.Now().Format(time.RFC3339))
	if data, err := os.ReadFile(a.logPath); err == nil {
		if len(data) > 512*1024 {
			data = data[len(data)-512*1024:]
		}
		b.Write(data)
	}
	if st, err := os.ReadFile(filepath.Join(a.workDir, "status.json")); err == nil {
		b.WriteString("\n=== status.json ===\n")
		b.Write(st)
	}
	if err := os.WriteFile(out, []byte(b.String()), 0644); err != nil {
		return "导出失败: " + err.Error()
	}
	_ = exec.Command("explorer", "/select,", out).Start()
	return out
}
