// savagewind_mem.go — Savage Wind 专用的只读 Windows 访问层。
//
// 来源：`xnavi-pc/winapi.go` 原样搬入（2026-11-30 S2b），只做了三处适配：
//   1. `processExePath` 改名 `swProcessExePath`（与主干的 processExePath 重名不同签名）；
//   2. 删掉 `acquireSingleInstance`（主干已有，单实例锁两端共用）；
//   3. 复用主干已有的常量（processVMRead / memCommit / processQueryInformation），不重复定义。
//
// 全程只读：不注入、不写游戏内存、不改游戏目录。

package main

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
	"unsafe"
)

const (
	pageReadOnly  = 0x02
	pageReadWrite = 0x04
	maxPathW      = 260
)

var (
	swK32                        = syscall.NewLazyDLL("kernel32.dll")
	pCreateToolhelp32Snapshot    = swK32.NewProc("CreateToolhelp32Snapshot")
	pProcess32FirstW             = swK32.NewProc("Process32FirstW")
	pProcess32NextW              = swK32.NewProc("Process32NextW")
	pOpenProcess                 = swK32.NewProc("OpenProcess")
	pReadProcessMemory           = swK32.NewProc("ReadProcessMemory")
	pVirtualQueryEx              = swK32.NewProc("VirtualQueryEx")
	pQueryFullProcessImageNameW  = swK32.NewProc("QueryFullProcessImageNameW")
)

// swProcessEntry32W 与 Win32 PROCESSENTRY32W 同构。
type swProcessEntry32W struct {
	Size            uint32
	CntUsage        uint32
	ProcessID       uint32
	DefaultHeapID   uintptr
	ModuleID        uint32
	CntThreads      uint32
	ParentProcessID uint32
	PriClassBase    int32
	Flags           uint32
	ExeFile         [maxPathW]uint16
}

// swMemoryBasicInformation 与 Win32 MEMORY_BASIC_INFORMATION (x64) 同构。
type swMemoryBasicInformation struct {
	BaseAddress       uintptr
	AllocationBase    uintptr
	AllocationProtect uint32
	PartitionID       uint16
	Reserved          uint16
	RegionSize        uintptr
	State             uint32
	Protect           uint32
	Type              uint32
	Pad               uint32
}

type memRegion struct {
	base    uintptr
	size    uintptr
	protect uint32
}

// 进程枚举 / 区域查询的缓冲区放包级静态区：定位循环跑在子协程里，栈可能增长搬迁，
// 若把栈上结构体地址以 uintptr 传给 Win32，API 会写回旧栈导致枚举全空。
var (
	procEnumMu  sync.Mutex
	procEnumBuf swProcessEntry32W
	memQueryMu  sync.Mutex
	memQueryBuf swMemoryBasicInformation
)

// debugProbe 由 --debug 打开，仅用于排查进程枚举异常。
var debugProbe atomic.Bool

// lastBypassQuery 兜底查询（会起 tasklist 子进程）的限频时间戳，秒级。
var lastBypassQuery atomic.Int64

// swManualPID 手动指定的目标进程（Q5 手动选进程；0 = 自动）。
var swManualPID uint32

// ---- 游戏目录（存档根、构建指纹、日志锚点都要用） ----

var (
	gamePathMu  sync.RWMutex
	gameExePath string
)

func setGameExePath(p string) {
	gamePathMu.Lock()
	gameExePath = p
	gamePathMu.Unlock()
}

func getGameExePath() string {
	gamePathMu.RLock()
	defer gamePathMu.RUnlock()
	return gameExePath
}

// workDir 核心 exe 所在目录（缓存文件、status.json 都写这里）。
func workDir() string {
	if exe, err := os.Executable(); err == nil {
		return filepath.Dir(exe)
	}
	if cwd, err := os.Getwd(); err == nil {
		return cwd
	}
	return "."
}

// scanProcesses 一次枚举：返回可见进程总数，以及名字里包含 substr 的进程名（最多 5 条）。
// 启动自检用：区分"进程枚举看不到游戏"到底是快照空、还是名字不匹配。
func scanProcesses(substr string) (int, []string) {
	procEnumMu.Lock()
	defer procEnumMu.Unlock()
	e := &procEnumBuf
	snap, _, _ := pCreateToolhelp32Snapshot.Call(th32csSnapprocess, 0)
	if snap == 0 || snap == ^uintptr(0) {
		return -1, nil
	}
	defer syscall.CloseHandle(syscall.Handle(snap))
	total := 0
	var hits []string
	e.Size = uint32(unsafe.Sizeof(procEnumBuf))
	r, _, _ := pProcess32FirstW.Call(snap, uintptr(unsafe.Pointer(e)))
	for r != 0 {
		total++
		name := syscall.UTF16ToString(e.ExeFile[:])
		if substr == "" || strings.Contains(strings.ToLower(name), strings.ToLower(substr)) {
			if len(hits) < 5 {
				hits = append(hits, name)
			}
		}
		r, _, _ = pProcess32NextW.Call(snap, uintptr(unsafe.Pointer(e)))
	}
	return total, hits
}

// findProcessPIDs 按进程名精确匹配（大小写不敏感），返回**全部**命中的 PID。
//
// ★ 必须是"全部"：Savage Wind 带启动参数时会自我重启一次，同时存在两个同名进程——
// 先起来的是等子进程的空壳（1 线程 / 10MB / 无窗口），真身在它派生的子进程里。
// 取第一个必然锁到空壳，表现为「游戏进程未就绪」永久卡住（v3.3.4 修的就是这个）。
// 名字只负责"发现候选"，"是不是游戏主体"由能否读到游戏内存决定。
func findProcessPIDs(want string) []uint32 {
	procEnumMu.Lock()
	defer procEnumMu.Unlock()
	dbg := debugProbe.Load()
	e := &procEnumBuf
	snap, _, _ := pCreateToolhelp32Snapshot.Call(th32csSnapprocess, 0)
	if snap == 0 || snap == ^uintptr(0) {
		return nil
	}
	defer syscall.CloseHandle(syscall.Handle(snap))

	var pids []uint32
	seen := make(map[uint32]bool, 4)
	total := 0
	e.Size = uint32(unsafe.Sizeof(procEnumBuf))
	r, _, _ := pProcess32FirstW.Call(snap, uintptr(unsafe.Pointer(e)))
	for r != 0 {
		total++
		if strings.EqualFold(syscall.UTF16ToString(e.ExeFile[:]), want) && !seen[e.ProcessID] {
			seen[e.ProcessID] = true
			pids = append(pids, e.ProcessID)
		}
		r, _, _ = pProcess32NextW.Call(snap, uintptr(unsafe.Pointer(e)))
	}
	if dbg {
		fmt.Printf("  [probe] 名字命中 %d 个 (可见进程总数=%d): %v\n", len(pids), total, pids)
	}
	if len(pids) > 0 {
		return pids
	}
	// 正常环境 Toolhelp 已完整枚举系统进程（>=10）且未命中，说明目标游戏确实没开，
	// 直接返回空，避免每 2 秒后台拉起 tasklist.exe 子进程。
	// 仅在受限运行环境（沙箱/作业对象）下可见进程异常少（<10）时走 tasklist 兜底。
	if total >= 10 {
		return nil
	}
	now := time.Now().Unix()
	if now-lastBypassQuery.Load() < 2 {
		return nil
	}
	lastBypassQuery.Store(now)
	return findProcessPIDsByQuery(want)
}

// findProcessPIDsByQuery 用 tasklist 兜底（隐藏控制台窗口，不闪黑窗）。
func findProcessPIDsByQuery(want string) []uint32 {
	cmd := exec.Command("tasklist", "/FI", "IMAGENAME eq "+want, "/FO", "CSV", "/NH")
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: 0x08000000}
	out, err := cmd.Output()
	if err != nil {
		return nil
	}
	var pids []uint32
	for _, line := range strings.Split(string(out), "\n") {
		parts := strings.Split(line, "\",\"")
		if len(parts) < 2 {
			continue
		}
		name := strings.Trim(parts[0], "\" \r\n")
		if !strings.EqualFold(name, want) {
			continue
		}
		pid, e := strconv.Atoi(strings.Trim(parts[1], "\" \r\n"))
		if e == nil && pid > 0 {
			pids = append(pids, uint32(pid))
		}
	}
	if debugProbe.Load() {
		fmt.Printf("  [probe] 兜底查询命中 %d 个: %v\n", len(pids), pids)
	}
	return pids
}

func openProcessROErr(pid uint32) (syscall.Handle, uint32) {
	h, _, err := pOpenProcess.Call(processQueryInformation|processVMRead, 0, uintptr(pid))
	if h == 0 {
		if en, ok := err.(syscall.Errno); ok {
			return 0, uint32(en)
		}
		return 0, 0
	}
	return syscall.Handle(h), 0
}

func openProcessRO(pid uint32) syscall.Handle {
	h, _ := openProcessROErr(pid)
	return h
}

func readProcessErr(h syscall.Handle, addr uintptr, n int) ([]byte, bool, uint32) {
	if h == 0 || n <= 0 {
		return nil, false, 0
	}
	buf := make([]byte, n)
	var read uintptr
	r, _, err := pReadProcessMemory.Call(
		uintptr(h), addr,
		uintptr(unsafe.Pointer(&buf[0])), uintptr(n),
		uintptr(unsafe.Pointer(&read)),
	)
	runtime.KeepAlive(buf)
	if r != 0 && int(read) == n {
		return buf, true, 0
	}
	if en, ok := err.(syscall.Errno); ok {
		return buf, false, uint32(en)
	}
	return buf, false, 0
}

func readProcess(h syscall.Handle, addr uintptr, n int) ([]byte, bool) {
	buf, ok, _ := readProcessErr(h, addr, n)
	return buf, ok
}

// swProcessExePath 取进程 exe 全路径（改名避免与主干的 processExePath 冲突）。
func swProcessExePath(h syscall.Handle) string {
	buf := make([]uint16, 1024)
	size := uint32(len(buf))
	r, _, _ := pQueryFullProcessImageNameW.Call(
		uintptr(h), 0,
		uintptr(unsafe.Pointer(&buf[0])), uintptr(unsafe.Pointer(&size)),
	)
	if r == 0 || size == 0 {
		return ""
	}
	return syscall.UTF16ToString(buf[:size])
}

// enumRegions 枚举 [lo,hi) 内已提交且可读的内存区域。
func enumRegions(h syscall.Handle, lo, hi uintptr) []memRegion {
	memQueryMu.Lock()
	defer memQueryMu.Unlock()
	var out []memRegion
	mi := &memQueryBuf
	cur := lo
	for cur < hi {
		r, _, _ := pVirtualQueryEx.Call(
			uintptr(h), cur,
			uintptr(unsafe.Pointer(mi)), uintptr(unsafe.Sizeof(memQueryBuf)),
		)
		if r == 0 {
			break
		}
		if mi.State == memCommit && (mi.Protect == pageReadWrite || mi.Protect == pageReadOnly) {
			out = append(out, memRegion{base: mi.BaseAddress, size: mi.RegionSize, protect: mi.Protect})
		}
		if mi.RegionSize == 0 {
			break
		}
		cur = mi.BaseAddress + mi.RegionSize
	}
	return out
}

// readFileShared 以 FILE_SHARE_READ|WRITE|DELETE 打开并读取整个文件。
//
// ★ 读 Savage Wind 存档必须用这个：游戏提交存档时走 move/rename 覆盖，
// 需要 DELETE 共享权限。Go 的 os.ReadFile 不含 DELETE，会挡住游戏写盘（error 5），
// 导致玩家存档丢失。读完立即关闭句柄。
func readFileShared(path string) ([]byte, error) {
	p, err := syscall.UTF16PtrFromString(path)
	if err != nil {
		return nil, err
	}
	h, err := syscall.CreateFile(
		p,
		syscall.GENERIC_READ,
		syscall.FILE_SHARE_READ|syscall.FILE_SHARE_WRITE|syscall.FILE_SHARE_DELETE,
		nil,
		syscall.OPEN_EXISTING,
		syscall.FILE_ATTRIBUTE_NORMAL,
		0,
	)
	if err != nil {
		return nil, err
	}
	defer syscall.CloseHandle(h)

	var out []byte
	buf := make([]byte, 256*1024)
	for {
		var n uint32
		if err := syscall.ReadFile(h, buf, &n, nil); err != nil {
			return nil, err
		}
		if n == 0 {
			break
		}
		out = append(out, buf[:n]...)
	}
	if len(out) == 0 {
		return nil, syscall.ERROR_FILE_NOT_FOUND
	}
	return out, nil
}
