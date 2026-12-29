"""MacNativeGames 1.9.0. Only stdout is shared with the unprivileged map process."""

import ctypes as c
import os
import signal
import struct
import sys
import time
import uuid

GAME = b"/Applications/Breath of the Wild.app/Contents/Resources/totk/build/totk-native"
# Game version alone cannot identify the layout of the native launcher.
RUNTIME_UUID = uuid.UUID("B36E04F8-2185-3AE7-8492-F839E932E509").bytes
MODULES = 0xC78CC0
BASE_FIELD = 0xA8
PLAYER_INFO = 0x1E13ED0
POSITION = 0x88
TASK_DYLD_INFO = 17
LC_UUID = 0x1B

lib = c.CDLL("/usr/lib/libSystem.B.dylib", use_errno=True)
me = c.c_uint.in_dll(lib, "mach_task_self_")
task = c.c_uint()


def attach(pid):
    path = c.create_string_buffer(4096)
    if lib.proc_pidpath(pid, path, len(path)) <= 0 or path.value != GAME:
        raise SystemExit("未找到指定的 MacNativeGames 游戏进程")
    if lib.task_read_for_pid(me, pid, c.byref(task)) or not task.value:
        raise SystemExit("macOS 未授权只读访问游戏进程")
    # The Mach read right is sufficient from here on. Never request a control port.
    if os.geteuid() == 0:
        uid, gid = int(os.environ["SUDO_UID"]), int(os.environ["SUDO_GID"])
        if uid <= 0:
            raise SystemExit("请用普通用户启动 xnavi")
        os.setgroups([])
        os.setgid(gid)
        os.setuid(uid)
    if lib.proc_pidpath(pid, path, len(path)) <= 0 or path.value != GAME:
        raise SystemExit("游戏进程已变化")


def read(address, size):
    if not 0x10000 <= address < (1 << 48) or not 0 < size <= 65536:
        raise OSError("无效的游戏数据地址")
    buf = c.create_string_buffer(size)
    count = c.c_uint64()
    result = lib.mach_vm_read_overwrite(
        task, c.c_uint64(address), c.c_uint64(size), buf, c.byref(count)
    )
    if result or count.value != size:
        raise OSError("游戏数据暂时不可读")
    return buf.raw


def pointer(address):
    return struct.unpack("<Q", read(address, 8))[0]


def runtime_matches(base):
    header = read(base, 32)
    magic, cpu, _, kind, count, length = struct.unpack_from("<6I", header)
    if (magic, cpu, kind) != (0xFEEDFACF, 0x0100000C, 2):
        return False
    commands = read(base + 32, length)
    offset = 0
    for _ in range(count):
        if offset + 8 > length:
            return False
        command, size = struct.unpack_from("<II", commands, offset)
        if size < 8 or offset + size > length:
            return False
        if command == LC_UUID:
            return size == 24 and commands[offset + 8:offset + 24] == RUNTIME_UUID
        offset += size
    return False


def game_base():
    dyld = (c.c_uint64 * 3)()
    count = c.c_uint(6)
    if lib.task_info(task, TASK_DYLD_INFO, c.byref(dyld), c.byref(count)):
        raise SystemExit("无法读取运行程序信息")
    exe = pointer(pointer(dyld[0] + 8))
    if not runtime_matches(exe):
        raise SystemExit("未支持的 MacNativeGames 构建，已停止定位")
    modules = exe + MODULES
    if read(pointer(modules), 5) != b"main\0":
        raise SystemExit("游戏模块与 1.9.0 布局不匹配")
    return pointer(modules + BASE_FIELD)


def stream(pid):
    slot = game_base() + PLAYER_INFO
    out = sys.stdout.buffer
    path = c.create_string_buffer(4096)
    while lib.proc_pidpath(pid, path, len(path)) > 0 and path.value == GAME:
        frame = bytes(12)
        try:
            player = pointer(slot)
            if player:
                value = read(player + POSITION, 12)
                if pointer(slot) == player:
                    frame = value
        except OSError:
            pass
        out.write(frame)
        out.flush()
        time.sleep(0.08)


if __name__ == "__main__":
    signal.signal(signal.SIGPIPE, signal.SIG_DFL)
    pid = int(sys.argv[1])
    try:
        attach(pid)
        stream(pid)
    finally:
        if task.value:
            lib.mach_port_deallocate(me, task)
