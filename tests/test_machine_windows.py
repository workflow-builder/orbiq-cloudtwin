"""Exercise the Win32 ABI with local fixtures and a native Windows smoke test."""
import ctypes as ct
import json
import os
import socket
import struct
import subprocess
import sys
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

try:
    from nm import machine, machine_windows as win
except ModuleNotFoundError:
    from packages.cloudtwin.cli import machine, machine_windows as win


class WindowsMachine(unittest.TestCase):
    def test_snapshot_and_counters(self):
        self.assertEqual(ct.sizeof(win.ProcessEntry), 568 if ct.sizeof(win.HANDLE) == 8 else 556)
        self.assertEqual(ct.sizeof(win.MemoryCounters), 72 if ct.sizeof(win.HANDLE) == 8 else 40)
        self.assertEqual(ct.sizeof(win.MemoryStatus), 64)
        lib = Mock()
        # Include a protected process, a parent PID now owned by a newer
        # process, a Unicode name and an idle entry.
        entries = iter([(0, 0, "Idle"), (4, 0, "System"), (60, 4, "msedge.exe"),
                        (70, 60, "文書.exe"), (80, 70, "app.exe")])
        def advance(snapshot, entry):
            self.assertEqual(snapshot, 123)
            self.assertEqual(entry.size, ct.sizeof(win.ProcessEntry))
            item = next(entries, None)
            if item is None:
                return False
            entry.pid, entry.parent, name = item
            entry.threads = 5
            raw = (name + "\0").encode("utf-16-le")
            ct.memmove(entry.exe, raw, len(raw))
            return True
        lib.CreateToolhelp32Snapshot.return_value = 123
        lib.Process32FirstW.side_effect = advance
        lib.Process32NextW.side_effect = advance
        def handle(access, inherit, pid):
            self.assertEqual(access, 0x1000)
            self.assertFalse(inherit)
            return None if pid == 4 else pid
        lib.OpenProcess.side_effect = handle
        def times(pid, born, exited, kernel, user):
            start = {60: 60, 70: 70, 80: 40}[pid]
            born.value = (win.WINDOWS_EPOCH + start) * 10_000_000
            kernel.value, user.value = 15_000_000, 20_000_000
            return True
        lib.GetProcessTimes.side_effect = times
        def memory(pid, counters, size):
            self.assertEqual(counters.size, size)
            counters.working_set = 120 * 1024
            return pid != 70
        lib.K32GetProcessMemoryInfo.side_effect = memory
        with patch.object(win, "_kernel", return_value=lib), \
                patch.object(win.ct, "get_last_error", return_value=18, create=True), \
                patch.object(win.time, "time", return_value=100):
            rows = win.processes()
        self.assertEqual(list(rows), [4, 60, 70, 80])
        self.assertEqual([c.args[0] for c in lib.CloseHandle.call_args_list], [60, 70, 80, 123])
        self.assertIsNone(rows[4]["elapsed"])
        self.assertIsNone(rows[4]["time"])
        self.assertTrue(rows[4]["system"])
        self.assertEqual((rows[60]["time"], rows[60]["rss"], rows[60]["elapsed"]), (3.5, 120, 40))
        self.assertEqual((rows[70]["name"], rows[70]["parent"], rows[70]["threads"]), ("文書.exe", 60, 5))
        self.assertIsNone(rows[70]["rss"])
        self.assertEqual(rows[80]["parent"], 0)

    def test_sample_identity_and_privacy(self):
        p = dict(pid=1, name="Code.exe", app="", threads=7, parent=0, started=44, time=3, elapsed=39)
        other = dict(p, pid=2)
        inaccessible = dict(p, pid=3, time=None, elapsed=None, rss=None)
        before = {1: p, 2: other, 3: inaccessible}
        after = {1: dict(p, time=6, elapsed=41), 2: dict(other, time=5, started=99),
                 3: inaccessible, 4: dict(p, pid=4, name=r"C:\private\app.exe")}
        with patch.object(sys, "platform", "win32"), \
                patch.object(win, "processes", side_effect=[before, after]), \
                patch.object(win, "listeners", return_value={1: {5000}}), \
                patch.object(win, "hardware", return_value={"os": "Windows Server", "ram": 2**34}), \
                patch.object(win, "containers", return_value=3), \
                patch.object(machine, "codex_activity", return_value={"threads": []}) as events, \
                patch.object(machine.time, "sleep"), \
                patch.object(machine.time, "monotonic", side_effect=[100, 102]):
            result = machine.capture(agents=True)
        events.assert_called_once()
        self.assertEqual(result["hardware"]["os"], "Windows Server")
        self.assertEqual(result["containers"], 3)
        self.assertEqual(result["agents"], {"threads": []})
        self.assertEqual([p["cpu"] for p in result["processes"]], [150.0, None, None, None])
        self.assertEqual(result["processes"][0]["ports"], [5000])
        self.assertNotIn("started", json.dumps(result))
        self.assertNotIn("private", json.dumps(result))

    def test_only_loopback_listeners(self):
        ipv4 = struct.pack("<I", 2) + b"".join(
            struct.pack("<I4sH2xIII", 2, addr, socket.htons(5432), 0, 0, pid)
            for addr, pid in [(b"\x7f\0\0\1", 60), (b"\0"*4, 80)])
        ipv6 = struct.pack("<I", 2) + b"".join(
            struct.pack("<16sII16sIIII", b"\0"*15+b"\1", 0, socket.htons(port),
                        b"\0"*16, 0, 0, 2, 60) for port in [5432, 8080])
        def read(buffer, size, sort, family, kind, reserved):
            self.assertEqual(kind, win.TCP_TABLE_OWNER_PID_LISTENER)
            table = ipv4 if family == socket.AF_INET else ipv6
            if buffer is None:
                size.value = len(table)
                return 122
            buffer.raw = table
            return 0
        lib = Mock()
        lib.GetExtendedTcpTable.side_effect = read
        with patch.object(ct, "WinDLL", return_value=lib, create=True):
            self.assertEqual(win.listeners(), {60: {5432, 8080}})
            lib.GetExtendedTcpTable.side_effect = lambda *args: 5
            self.assertIsNone(win.listeners())
        with self.assertRaises(ValueError):
            win._ports(ipv6[:-1], socket.AF_INET6, {})

    def test_hardware(self):
        lib, registry = Mock(), Mock()
        def memory(status):
            status.total = 32 * 2**30
            return True
        lib.GlobalMemoryStatusEx.side_effect = memory
        registry.OpenKey.side_effect = PermissionError()
        version = Mock(product_type=3, build=26100)
        with patch.object(win, "_kernel", return_value=lib), \
                patch.dict(sys.modules, {"winreg": registry}), \
                patch.object(sys, "getwindowsversion", return_value=version, create=True):
            self.assertEqual(win.hardware(), {"ram": 32 * 2**30, "os": "Windows Server (build 26100)"})
            version.product_type = 1
            self.assertEqual(win.hardware()["os"], "Windows (build 26100)")

    def test_docker_uses_local_pipe_only(self):
        env = {"ProgramW6432": str(Path.cwd()), "DOCKER_HOST": "tcp://example.invalid",
               "DOCKER_CONTEXT": "remote"}
        with patch.dict(os.environ, env), patch.object(Path, "is_file", return_value=True), \
                patch.object(subprocess, "run") as run:
            run.return_value.stdout = b"one\r\ntwo\r\n"
            self.assertEqual(win.containers(), 2)
            self.assertIn("npipe:////./pipe/docker_engine", run.call_args.args[0])
            self.assertNotIn("DOCKER_CONTEXT", run.call_args.kwargs["env"])
            self.assertNotIn("DOCKER_HOST", run.call_args.kwargs["env"])
            run.side_effect = subprocess.TimeoutExpired("docker", 2)
            self.assertIsNone(win.containers())

    @unittest.skipUnless(sys.platform == "win32", "requires native Windows APIs")
    def test_native_windows(self):
        # Real Win32 calls on a Windows test runner. No cloud, Docker or agent reads.
        pid = os.getpid()
        row = machine._processes()[pid]
        self.assertGreater(row["threads"], 0)
        self.assertIsNotNone(row["time"])
        self.assertGreater(row["rss"], 0)
        self.assertGreater(machine._hardware()["ram"], 0)
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            listener.listen()
            self.assertIn(listener.getsockname()[1], machine._listeners()[pid])
