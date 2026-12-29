"""Read-only Windows process counters for the local machine view.

Bind Win32 lazily so the same portable archive works on macOS and Linux.
The only process access requested is PROCESS_QUERY_LIMITED_INFORMATION.
"""
import ctypes as ct
from functools import cache
import os
from pathlib import Path
import socket
import struct
import subprocess
import sys
import time

DWORD, HANDLE, SIZE_T = ct.c_uint32, ct.c_void_p, ct.c_size_t
TH32CS_SNAPPROCESS = 0x00000002
PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
ERROR_NO_MORE_FILES = 18
ERROR_INSUFFICIENT_BUFFER = 122
TCP_TABLE_OWNER_PID_LISTENER = 3
TICKS_PER_SECOND = 10_000_000
WINDOWS_EPOCH = 11_644_473_600  # Seconds from 1601 to the Unix epoch.


class ProcessEntry(ct.Structure):
    # PROCESSENTRY32W. The heap ID is pointer-sized, even on ARM64.
    _fields_ = [
        ("size", DWORD), ("usage", DWORD), ("pid", DWORD), ("heap", SIZE_T),
        ("module", DWORD), ("threads", DWORD), ("parent", DWORD),
        ("priority", ct.c_int32), ("flags", DWORD), ("exe", ct.c_uint16 * 260),
    ]


class MemoryCounters(ct.Structure):
    _fields_ = [
        ("size", DWORD), ("faults", DWORD), ("peak", SIZE_T),
        ("working_set", SIZE_T), ("remaining", SIZE_T * 6),
    ]


class MemoryStatus(ct.Structure):
    _fields_ = [
        ("size", DWORD), ("load", DWORD), ("total", ct.c_uint64),
        ("remaining", ct.c_uint64 * 6),
    ]


@cache
def _kernel():
    lib = ct.WinDLL("kernel32.dll", use_last_error=True)
    lib.CreateToolhelp32Snapshot.argtypes = [DWORD, DWORD]
    lib.CreateToolhelp32Snapshot.restype = HANDLE
    for read in (lib.Process32FirstW, lib.Process32NextW):
        read.argtypes = [HANDLE, ct.POINTER(ProcessEntry)]
    lib.OpenProcess.argtypes = [DWORD, ct.c_int, DWORD]
    lib.OpenProcess.restype = HANDLE
    lib.CloseHandle.argtypes = [HANDLE]
    lib.GetProcessTimes.argtypes = [HANDLE] + [ct.POINTER(ct.c_uint64)] * 4
    lib.K32GetProcessMemoryInfo.argtypes = [HANDLE, ct.POINTER(MemoryCounters), DWORD]
    lib.GlobalMemoryStatusEx.argtypes = [ct.POINTER(MemoryStatus)]
    return lib


def _counters(lib, pid, now):
    # A protected process can still appear in the tree with missing metrics.
    values = dict(started=None, elapsed=None, time=None, rss=None)
    handle = lib.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
    if not handle:
        return values
    try:
        created, exited, kernel, user = (ct.c_uint64() for _ in range(4))
        if lib.GetProcessTimes(handle, created, exited, kernel, user):
            values["time"] = (kernel.value + user.value) / TICKS_PER_SECOND
            if created.value:
                values["started"] = created.value
                values["elapsed"] = max(0, int(now + WINDOWS_EPOCH - created.value / TICKS_PER_SECOND))
        memory = MemoryCounters(ct.sizeof(MemoryCounters))
        if lib.K32GetProcessMemoryInfo(handle, memory, memory.size):
            values["rss"] = memory.working_set // 1024
    finally:
        lib.CloseHandle(handle)
    return values


def processes():
    lib = _kernel()
    snapshot = lib.CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0)
    if snapshot == HANDLE(-1).value:
        raise ct.WinError(ct.get_last_error())
    result = {}
    try:
        entry = ProcessEntry(ct.sizeof(ProcessEntry))
        now = time.time()
        read = lib.Process32FirstW
        while read(snapshot, entry):
            read = lib.Process32NextW
            if not entry.pid:  # Idle time is not work by a process.
                continue
            name = bytes(entry.exe).decode("utf-16-le", "replace").split("\0", 1)[0]
            system = entry.pid == 4 or name.lower() in {
                "wininit.exe", "winlogon.exe", "services.exe", "svchost.exe",
                "smss.exe", "csrss.exe", "dwm.exe", "conhost.exe", "registry",
            }
            result[entry.pid] = dict(
                pid=entry.pid, parent=entry.parent, name=name, app="", system=system,
                state="", threads=entry.threads, **_counters(lib, entry.pid, now),
            )
            if len(result) >= 20_000:
                break
        else:
            error = ct.get_last_error()
            if error != ERROR_NO_MORE_FILES:
                raise ct.WinError(error)
    finally:
        lib.CloseHandle(snapshot)
    # A Windows creator PID can be reassigned after the parent exits.
    for row in result.values():
        parent = result.get(row["parent"])
        if parent and parent["started"] and row["started"] and parent["started"] > row["started"]:
            row["parent"] = 0
    return result


def _ports(data, family, ports):
    # MIB_TCP[6]ROW_OWNER_PID stores addresses and ports in network byte order.
    if family == socket.AF_INET:
        layout, loopback = struct.Struct("<4x4s2s10xI"), socket.inet_pton(family, "127.0.0.1")
    else:
        layout, loopback = struct.Struct("<16s4x2s30xI"), socket.inet_pton(family, "::1")
    if len(data) < 4:
        raise ValueError("Missing TCP table size")
    count, = struct.unpack_from("<I", data)
    if count * layout.size > len(data) - 4:
        raise ValueError("Incomplete TCP table")
    for i in range(count):
        address, port, pid = layout.unpack_from(data, 4 + i * layout.size)
        if address == loopback:
            ports.setdefault(pid, set()).add(int.from_bytes(port, "big"))


def listeners():
    ports = {}
    try:
        read = ct.WinDLL("iphlpapi.dll").GetExtendedTcpTable
        read.argtypes = [ct.c_void_p, ct.POINTER(DWORD), ct.c_int, DWORD, DWORD, DWORD]
        read.restype = DWORD
        for family in (socket.AF_INET, socket.AF_INET6):
            size, data = DWORD(), None
            for _ in range(4):  # A listener can appear between sizing and reading.
                status = read(data, size, False, family, TCP_TABLE_OWNER_PID_LISTENER, 0)
                if status == 0 and data is not None:
                    _ports(data, family, ports)
                    break
                if status != ERROR_INSUFFICIENT_BUFFER or not 4 <= size.value <= 16_000_000:
                    return None
                data = ct.create_string_buffer(size.value)
            else:
                return None
        return ports
    except (OSError, ValueError, AttributeError):
        return None


def hardware():
    import winreg
    version = sys.getwindowsversion()
    product = "Windows" if version.product_type == 1 else "Windows Server"
    info = {"os": f"{product} (build {version.build})"}
    status = MemoryStatus(ct.sizeof(MemoryStatus))
    if _kernel().GlobalMemoryStatusEx(status):
        info["ram"] = status.total
    try:
        with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE,
                            r"HARDWARE\DESCRIPTION\System\CentralProcessor\0") as key:
            brand, _ = winreg.QueryValueEx(key, "ProcessorNameString")
            if isinstance(brand, str) and brand.strip():
                info["chip"] = " ".join(brand.split())
    except OSError:
        pass
    return info


def containers():
    # Only use a local Docker installation and the local engine pipe. Do not
    # fall back to a CLI in the working directory or the user's remote context.
    root = os.environ.get("ProgramW6432") or os.environ.get("ProgramFiles")
    if not root or not Path(root).is_absolute():
        return None
    for relative in ("Docker/Docker/resources/bin/docker.exe", "Docker/docker.exe"):
        cli = Path(root) / relative
        if not cli.is_file():
            continue
        try:
            result = subprocess.run(
                [str(cli), "--host", "npipe:////./pipe/docker_engine", "container", "ls", "--quiet"],
                env={k: v for k, v in os.environ.items() if not k.upper().startswith("DOCKER_")},
                stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                check=True, timeout=2,
            )
            return len(result.stdout.splitlines())
        except (OSError, subprocess.SubprocessError):
            return None
    return None
