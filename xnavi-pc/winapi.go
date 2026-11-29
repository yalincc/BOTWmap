// winapi.go — 只读 Windows API 封装（进程发现 / 内存读取 / 区域枚举 / 共享句柄读档）。
// 全程只读：不注入、不写游戏内存、不改游戏目录。

package main

import (
	"fmt"
	"os/exec"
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
	th32csSnapProcess       = 0x00000002
	processQueryInformation = 0x0400
	processVMRead           = 0x0010
	memCommit               = 0x1000
	pageReadOnly            = 0x02
	pageReadWrite           = 0x04
	maxPathW                = 260
)

var (
	k32                        = syscall.NewLazyDLL("kernel32.dll")
	pCreateToolhelp32Snapshot  = k32.NewProc("CreateToolhelp32Snapshot")
	pProcess32FirstW           = k32.NewProc("Process32FirstW")
	pProcess32NextW            = k32.NewProc("Process32NextW")
	pOpenProcess               = k32.NewProc("OpenProcess")
	pReadProcessMemory         = k32.NewProc("ReadProcessMemory")
	pVirtualQueryEx            = k32.NewProc("VirtualQueryEx")
	pQueryFullProcessImageName = k32.NewProc("QueryFullProcessImageNameW")
	pCreateMutexW              = k32.NewProc("CreateMutexW")
)

type processEntry32W struct {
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

// memoryBasicInformation 与 Win32 MEMORY_BASIC_INFORMATION (x64) 同构。
type memoryBasicInformation struct {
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

// 进程枚举缓冲区放在包级静态区：定位循环跑在子协程里，栈可能增长/搬迁，
// 若把栈上结构体地址以 uintptr 传给 Win32，API 会写回旧栈导致枚举全空。
// 静态区地址恒定，避免这类只在子协程复现的隐性故障。
// debugProbe 由 --debug 打开，用于排查进程枚举异常（不影响正常运行）。
var debugProbe atomic.Bool

// lastBypassQuery 兜底查询（会起 tasklist 子进程）的限频时间戳，秒级。
// 正常双击运行时根本走不到兜底，这条只为受限运行环境兜住开销。
var lastBypassQuery atomic.Int64

var (
	procEnumMu  sync.Mutex
	procEnumBuf processEntry32W
	memQueryMu  sync.Mutex
	memQueryBuf memoryBasicInformation
)

// findProcessPIDs 按进程名精确匹配（大小写不敏感），返回**全部**命中的 PID。
//
// ★ 为什么是"全部"而不是"第一个"：Savage Wind 带启动参数时会自我重启一次
// （savagewind.log 里 `[flags] ... restarting with them`），于是同时存在两个同名进程——
// 先起来的那个只是等子进程的空壳（1 线程 / 10MB / 无窗口），真身在它派生的子进程里。
// 取第一个必然锁到空壳，表现为「游戏进程未就绪」永久卡住。
// 名字只负责"发现候选"，"是不是游戏主体"由能否读到游戏内存决定，见 locate.go attachGame。
func findProcessPIDs(want string) []uint32 {
	procEnumMu.Lock()
	defer procEnumMu.Unlock()
	dbg := debugProbe.Load()
	e := &procEnumBuf
	snap, _, _ := pCreateToolhelp32Snapshot.Call(th32csSnapProcess, 0)
	if snap == 0 || snap == ^uintptr(0) {
		return nil
	}
	defer syscall.CloseHandle(syscall.Handle(snap))

	var pids []uint32
	seen := make(map[uint32]bool, 4)
	e.Size = uint32(unsafe.Sizeof(procEnumBuf))
	r, _, _ := pProcess32FirstW.Call(snap, uintptr(unsafe.Pointer(e)))
	for r != 0 {
		if strings.EqualFold(syscall.UTF16ToString(e.ExeFile[:]), want) && !seen[e.ProcessID] {
			seen[e.ProcessID] = true
			pids = append(pids, e.ProcessID)
		}
		r, _, _ = pProcess32NextW.Call(snap, uintptr(unsafe.Pointer(e)))
	}
	if dbg {
		fmt.Printf("  [probe] 名字命中 %d 个: %v\n", len(pids), pids)
	}
	if len(pids) > 0 {
		return pids
	}
	// 兜底：某些受限运行环境（沙箱 / 作业对象）下 Toolhelp32Snapshot 只返回
	// 本环境可见的少量进程，看不到用户手动启动的游戏。此时改用系统自带查询，
	// 它在该环境下仍能看到完整进程表。正常双击运行时上面的枚举直接命中，
	// 不会走到这里，零额外开销。兜底要起子进程，限频 2 秒一次。
	now := time.Now().Unix()
	if now-lastBypassQuery.Load() < 2 {
		return nil
	}
	lastBypassQuery.Store(now)
	return findProcessPIDsByQuery(want)
}

// findProcessPIDsByQuery 用系统自带进程查询兜底（隐藏控制台窗口，不闪黑窗）。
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

var singleInstanceMutex syscall.Handle

func acquireSingleInstance(name string) bool {
	p, err := syscall.UTF16PtrFromString(name)
	if err != nil {
		return true
	}
	h, _, e := pCreateMutexW.Call(0, 1, uintptr(unsafe.Pointer(p)))
	if h == 0 {
		return true
	}
	if e == syscall.Errno(183) { // ERROR_ALREADY_EXISTS
		return false
	}
	singleInstanceMutex = syscall.Handle(h)
	return true
}

func openProcessRO(pid uint32) syscall.Handle {
	h, _, _ := pOpenProcess.Call(processQueryInformation|processVMRead, 0, uintptr(pid))
	if h == 0 {
		return 0
	}
	return syscall.Handle(h)
}

func readProcess(h syscall.Handle, addr uintptr, n int) ([]byte, bool) {
	if h == 0 || n <= 0 {
		return nil, false
	}
	buf := make([]byte, n)
	var read uintptr
	r, _, _ := pReadProcessMemory.Call(
		uintptr(h), addr,
		uintptr(unsafe.Pointer(&buf[0])), uintptr(n),
		uintptr(unsafe.Pointer(&read)),
	)
	runtime.KeepAlive(buf)
	return buf, r != 0 && int(read) == n
}

func processExePath(h syscall.Handle) string {
	buf := make([]uint16, 1024)
	size := uint32(len(buf))
	r, _, _ := pQueryFullProcessImageName.Call(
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
// ★ 必须用这个函数读存档：Savage Wind 与 TotK-Recomp 同源，提交存档时走
// move/rename 覆盖，需要 DELETE 共享权限。Go 的 os.ReadFile 不含 DELETE，
// 会挡住游戏写盘（error 5），导致玩家存档丢失。读完立即关闭句柄。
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
			break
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
