// Windows API 封装：进程快照、OpenProcess、VirtualQueryEx、ReadProcessMemory。
// 零第三方依赖，仅用标准库 syscall。两平台（Ryujinx/Cemu）共用。
// findPids 精确匹配 + findPid 前缀匹配（Ryujinx 进程名多变，用前缀）。

package main

import (
	"encoding/binary"
	"fmt"
	"strings"
	"sync"
	"syscall"
	"time"
	"unicode/utf16"
	"unsafe"
)

var (
	kernel32 = syscall.NewLazyDLL("kernel32.dll")

	procOpenProcess              = kernel32.NewProc("OpenProcess")
	procVirtualQueryEx           = kernel32.NewProc("VirtualQueryEx")
	procReadProcessMemory        = kernel32.NewProc("ReadProcessMemory")
	procCloseHandle              = kernel32.NewProc("CloseHandle")
	procCreateToolhelp32Snapshot = kernel32.NewProc("CreateToolhelp32Snapshot")
	procProcess32FirstW          = kernel32.NewProc("Process32FirstW")
	procProcess32NextW           = kernel32.NewProc("Process32NextW")
	procSetConsoleTitleW         = kernel32.NewProc("SetConsoleTitleW")
	procCreateMutexW             = kernel32.NewProc("CreateMutexW")
)

const (
	processQueryInformation = 0x0400
	processVMRead           = 0x0010
	th32csSnapprocess       = 0x00000002
	memCommit               = 0x1000
	memMapped               = 0x40000
	memPrivate              = 0x20000
	pageGuard               = 0x100
)

// MemoryBasicInformation 与 Windows MEMORY_BASIC_INFORMATION 布局一致（x64 = 48 字节）。
type MemoryBasicInformation struct {
	BaseAddress       uintptr
	AllocationBase    uintptr
	AllocationProtect uint32
	PartitionId       uint16
	RegionSize        uintptr
	State             uint32
	Protect           uint32
	Type              uint32
}

// ProcessEntry32W 与 Windows PROCESSENTRY32W 布局一致。
type ProcessEntry32W struct {
	Size            uint32
	Usage           uint32
	ProcessID       uint32
	DefaultHeapID   uintptr
	ModuleID        uint32
	Threads         uint32
	ParentProcessID uint32
	PriClassBase    int32
	Flags           uint32
	ExeFile         [260]uint16
}

func init() {
	if unsafe.Sizeof(MemoryBasicInformation{}) != 48 {
		panic("MemoryBasicInformation size mismatch")
	}
}

func closeHandle(h uintptr) {
	if h != 0 {
		procCloseHandle.Call(h)
	}
}

func openProcess(pid uint32) (uintptr, error) {
	r, _, e := procOpenProcess.Call(processQueryInformation|processVMRead, 0, uintptr(pid))
	if r == 0 {
		return 0, e
	}
	return r, nil
}

// findPids 按进程名精确匹配（不含 .exe，不区分大小写），返回所有匹配 pid。
// Cemu 重启可能残留多个实例，需枚举后按"有大块者优先"选择（见 platform_cemu.go）。
func findPids(name string) []uint32 {
	snap, _, _ := procCreateToolhelp32Snapshot.Call(th32csSnapprocess, 0)
	if snap == 0 || snap == uintptr(^uintptr(0)) {
		return nil
	}
	defer closeHandle(snap)

	var out []uint32
	var e ProcessEntry32W
	e.Size = uint32(unsafe.Sizeof(e))
	r, _, _ := procProcess32FirstW.Call(snap, uintptr(unsafe.Pointer(&e)))
	for r != 0 {
		exeName := utf16ToString(e.ExeFile[:])
		if strings.EqualFold(strings.TrimSuffix(exeName, ".exe"), name) {
			out = append(out, e.ProcessID)
		}
		r, _, _ = procProcess32NextW.Call(snap, uintptr(unsafe.Pointer(&e)))
	}
	return out
}

// findPidsLoose 宽松匹配：进程名（去 .exe、小写）里包含 substr 即命中。
// 用于改名 / 带版本号 / mod 启动的场景（如 cemu-1.28.exe、Ryujinx_mod.exe、savagewind-2.exe）。
// 注意：宽松只放宽"名字"，是否真在跑游戏仍由各平台的内存判据（Blocks / guest 基址）决定。
func findPidsLoose(substr string) []uint32 {
	snap, _, _ := procCreateToolhelp32Snapshot.Call(th32csSnapprocess, 0)
	if snap == 0 || snap == uintptr(^uintptr(0)) {
		return nil
	}
	defer closeHandle(snap)
	sub := strings.ToLower(strings.TrimSuffix(substr, ".exe"))
	var out []uint32
	seen := map[uint32]bool{}
	var e ProcessEntry32W
	e.Size = uint32(unsafe.Sizeof(e))
	r, _, _ := procProcess32FirstW.Call(snap, uintptr(unsafe.Pointer(&e)))
	for r != 0 {
		name := strings.ToLower(strings.TrimSuffix(utf16ToString(e.ExeFile[:]), ".exe"))
		if strings.Contains(name, sub) && !seen[e.ProcessID] {
			seen[e.ProcessID] = true
			out = append(out, e.ProcessID)
		}
		r, _, _ = procProcess32NextW.Call(snap, uintptr(unsafe.Pointer(&e)))
	}
	return out
}

// findPid 按进程名前缀匹配（不区分大小写），返回第一个匹配 pid。
func findPid(prefix string) uint32 {
	snap, _, _ := procCreateToolhelp32Snapshot.Call(th32csSnapprocess, 0)
	if snap == 0 || snap == uintptr(^uintptr(0)) {
		return 0
	}
	defer closeHandle(snap)

	var e ProcessEntry32W
	e.Size = uint32(unsafe.Sizeof(e))
	r, _, _ := procProcess32FirstW.Call(snap, uintptr(unsafe.Pointer(&e)))
	for r != 0 {
		name := utf16ToString(e.ExeFile[:])
		if strings.HasPrefix(strings.ToLower(name), strings.ToLower(prefix)) {
			return e.ProcessID
		}
		r, _, _ = procProcess32NextW.Call(snap, uintptr(unsafe.Pointer(&e)))
	}
	return 0
}

func utf16ToString(u []uint16) string {
	n := 0
	for n < len(u) && u[n] != 0 {
		n++
	}
	return string(utf16.Decode(u[:n]))
}

func virtualQueryEx(h uintptr, addr uintptr, mbi *MemoryBasicInformation) uintptr {
	r, _, _ := procVirtualQueryEx.Call(h, addr, uintptr(unsafe.Pointer(mbi)), unsafe.Sizeof(*mbi))
	return r
}

// hLive 轻量句柄活性检查：进程已退出/句柄失效时 VirtualQueryEx 立即失败。
// 用于 ensureAttach 与平台 Attach 的句柄复用路径，防止死进程句柄导致 0 块卡死。
func hLive(h uintptr) bool {
	if h == 0 {
		return false
	}
	var mbi MemoryBasicInformation
	return virtualQueryEx(h, 0, &mbi) != 0
}

// vqRetry 查询内存区域，遇瞬态失败重试 3 次；仍失败返回 false。
// 内存枚举的容错基础：单次查询失败不再直接放弃整轮遍历
// （Ryujinx 重映射/加载瞬间会有瞬态失败，见 V2.2.0 卡死修复）。
func vqRetry(h uintptr, addr uintptr, mbi *MemoryBasicInformation) bool {
	for i := 0; i < 3; i++ {
		if virtualQueryEx(h, addr, mbi) != 0 {
			return true
		}
	}
	return false
}

// readMem 读取进程内存，成功返回实际读到的字节，失败返回 nil。
// 带 3 次重试（1ms 间隔）：模拟器传送/加载时会瞬时切换页保护（decommit/recommit），
// 单次 RPM 会瞬时失败——实测 BOTW 传送后固定偏移读数全部瞬时失败导致定位死循环。
func readMem(h uintptr, addr uintptr, size int) []byte {
	buf := make([]byte, size)
	var got uintptr
	for attempt := 0; attempt < 3; attempt++ {
		r, _, _ := procReadProcessMemory.Call(h, addr, uintptr(unsafe.Pointer(&buf[0])), uintptr(size), uintptr(unsafe.Pointer(&got)))
		if r != 0 && got != 0 {
			return buf[:got]
		}
		if attempt < 2 {
			time.Sleep(time.Millisecond)
		}
	}
	return nil
}

func setConsoleTitle(title string) {
	p, _ := syscall.UTF16PtrFromString(title)
	procSetConsoleTitleW.Call(uintptr(unsafe.Pointer(p)))
}

// acquireSingleInstance 命名互斥体单实例锁。
// 返回 false 表示已有同名实例持有锁（防多开：孤儿 core 占 8766 端口会
// 导致新 core HTTP 绑定失败 + 平台反复重新探测——2026-10-08 真机事故）。
// 锁 handle 由本进程持有（不关闭即保持，进程退出自动释放）。
func acquireSingleInstance(name string) bool {
	p, err := syscall.UTF16PtrFromString(name)
	if err != nil {
		return true // 编码失败放行，不阻塞定位
	}
	h, _, e := procCreateMutexW.Call(0, 1, uintptr(unsafe.Pointer(p)))
	if h == 0 {
		return true // 创建失败（权限等）放行
	}
	if e == syscall.Errno(183) { // ERROR_ALREADY_EXISTS
		return false
	}
	return true
}

// ---- 模拟器 exe 版本号（诊断用）----

var (
	versionDll                     = syscall.NewLazyDLL("version.dll")
	procGetFileVersionInfoSizeW    = versionDll.NewProc("GetFileVersionInfoSizeW")
	procGetFileVersionInfoW        = versionDll.NewProc("GetFileVersionInfoW")
	procVerQueryValueW             = versionDll.NewProc("VerQueryValueW")
	procQueryFullProcessImageNameW = kernel32.NewProc("QueryFullProcessImageNameW")
)

// processExePath 返回句柄 h 对应进程的完整 exe 路径。
func processExePath(h uintptr) string {
	if h == 0 {
		return ""
	}
	buf := make([]uint16, 32768)
	n := uint32(len(buf))
	r, _, _ := procQueryFullProcessImageNameW.Call(h, 0, uintptr(unsafe.Pointer(&buf[0])), uintptr(unsafe.Pointer(&n)))
	if r == 0 {
		return ""
	}
	return utf16ToString(buf[:n])
}

// processExePathByPID 返回 pid 对应进程的完整 exe 路径。
func processExePathByPID(pid uint32) string {
	h, err := openProcessLimited(pid)
	if err != nil || h == 0 {
		return ""
	}
	defer closeHandle(h)
	return processExePath(h)
}

func openProcessLimited(pid uint32) (uintptr, error) {
	// PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
	r, _, e := procOpenProcess.Call(0x1000, 0, uintptr(pid))
	if r == 0 {
		return 0, e
	}
	return r, nil
}

// fileVersion 返回 exe 的文件版本号（如 "1.2.3.4"），失败返回空。
// 用 VS_FIXEDFILEINFO 固定结构，不依赖字符串表语言码，兼容性最好。
func fileVersion(path string) string {
	if path == "" {
		return ""
	}
	pathW, _ := syscall.UTF16PtrFromString(path)
	size, _, _ := procGetFileVersionInfoSizeW.Call(uintptr(unsafe.Pointer(pathW)), 0)
	if size == 0 {
		return ""
	}
	buf := make([]byte, size)
	r, _, _ := procGetFileVersionInfoW.Call(uintptr(unsafe.Pointer(pathW)), 0, size, uintptr(unsafe.Pointer(&buf[0])))
	if r == 0 {
		return ""
	}
	var pp uintptr
	var pu uintptr
	backslash := []uint16{'\\', 0}
	r, _, _ = procVerQueryValueW.Call(uintptr(unsafe.Pointer(&buf[0])), uintptr(unsafe.Pointer(&backslash[0])),
		uintptr(unsafe.Pointer(&pp)), uintptr(unsafe.Pointer(&pu)))
	if r == 0 || pp == 0 {
		return ""
	}
	// VS_FIXEDFILEINFO 位于 buf 内部：dwFileVersionMS (offset 8), dwFileVersionLS (offset 12)
	base := uintptr(unsafe.Pointer(&buf[0]))
	if pp < base || pp-base+16 > uintptr(len(buf)) {
		return ""
	}
	off := pp - base
	ms := binary.LittleEndian.Uint32(buf[off+8 : off+12])
	ls := binary.LittleEndian.Uint32(buf[off+12 : off+16])
	return fmt.Sprintf("%d.%d.%d.%d", uint16(ms>>16), uint16(ms), uint16(ls>>16), uint16(ls))
}

var (
	emuVerMu    sync.Mutex
	emuVerPID   uint32
	emuVerCache string
)

// emulatorExeVersion 返回当前附加模拟器的版本号字符串（诊断用，失败返回空）。
// 按 PID 缓存，避免高频 GET /pos 每次都 OpenProcess 并从磁盘读取 exe 文件版本。
func emulatorExeVersion() string {
	pid := procPID
	if pid == 0 {
		return ""
	}
	emuVerMu.Lock()
	if pid == emuVerPID {
		v := emuVerCache
		emuVerMu.Unlock()
		return v
	}
	emuVerMu.Unlock()

	ver := fileVersion(processExePathByPID(pid))
	emuVerMu.Lock()
	emuVerPID = pid
	emuVerCache = ver
	emuVerMu.Unlock()
	return ver
}
