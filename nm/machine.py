"""One local process sample. No command arguments, cloud storage or uploads."""
import os
import platform
import re
import subprocess
import sys
import time
from pathlib import Path

if __package__:
    from .machine_events import codex_activity
else:
    from machine_events import codex_activity


def _windows():
    # Keep ctypes optional for minimal Linux installations.
    if __package__:
        from . import machine_windows
    else:
        import machine_windows
    return machine_windows


def _run(*command):
    result = subprocess.run(command, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                            timeout=5, env={**os.environ, "LC_ALL": "C"}, check=True)
    return result.stdout.decode("utf-8", "replace")


def _clock(value):
    days, _, clock = value.rpartition("-")
    parts = clock.split(":")
    return int(days or 0)*86400 + sum(float(v)*60**i for i, v in enumerate(reversed(parts)))


def _name(value):
    if "/" in value or "\\" in value:
        return "process"
    return re.sub(r"[\x00-\x1f\x7f]", "", value).strip()[:96] or "process"


def _mac_rows(text):
    # comm names the executable. Ignore any rewritten title after a non-path name.
    for line in text.splitlines():
        fields = line.strip().split(None, 6)
        if len(fields) != 7:
            continue
        pid, parent, rss, elapsed, state, used, path = fields
        try:
            bundle = re.search(r"/([^/]+)\.app/", path)
            app = _name(bundle[1]) if bundle else ""
            name = Path(path).name if path.startswith("/") else path.split()[0]
            if name.startswith("postgres:"):
                name = "postgres"
            yield dict(pid=int(pid), parent=int(parent), name=_name(name), app=app,
                       system=path.startswith(("/System/", "/usr/libexec/", "/usr/sbin/", "/sbin/")),
                       rss=int(rss), elapsed=int(_clock(elapsed)), state=state[0],
                       time=_clock(used))
        except (ValueError, IndexError, OverflowError):
            continue


def _linux_rows():
    ticks = os.sysconf("SC_CLK_TCK")
    page = os.sysconf("SC_PAGE_SIZE") // 1024
    uptime = float(Path("/proc/uptime").read_text().split()[0])
    for folder in Path("/proc").iterdir():
        if not folder.name.isdigit():
            continue
        try:
            raw = (folder / "stat").read_text(errors="replace")
            name, _, rest = raw.partition("(")[2].rpartition(")")
            fields = rest.split()
            yield dict(pid=int(folder.name), parent=int(fields[1]), name=_name(name),
                       app="", system=int(fields[1]) in (0, 2) or name.startswith("systemd"),
                       rss=max(0, int(fields[21])*page), elapsed=max(0, int(uptime-int(fields[19])/ticks)),
                       state=fields[0], time=(int(fields[11])+int(fields[12]))/ticks)
        except (OSError, ValueError, IndexError):
            continue  # A process can exit between directory listing and read.


def _processes():
    if sys.platform == "darwin":
        source = _mac_rows(_run("/bin/ps", "-axww", "-o",
                                "pid=,ppid=,rss=,etime=,state=,time=,comm="))
    elif sys.platform == "linux":
        source = _linux_rows()
    elif sys.platform == "win32":
        rows = _windows().processes()
        if not rows:
            raise ValueError("No process data available")
        for row in rows.values():
            row["name"] = _name(row["name"])
        return rows
    else:
        raise ValueError("Machine reads currently support macOS, Windows and Linux.")
    result = {}
    for row in source:
        if row["pid"] <= 0 or (row["parent"] == os.getpid() and row["name"] == "ps"):
            continue
        result[row["pid"]] = row
        if len(result) >= 20000:
            break
    if not result:
        raise ValueError("No process data available")
    return result


def _ports(text):
    result = {}
    pid = None
    for line in text.splitlines():
        if line.startswith("p") and line[1:].isdigit():
            pid = int(line[1:])
        if pid is not None and re.fullmatch(r"n(?:127\.0\.0\.1|\[::1\]):\d{1,5}", line):
            result.setdefault(pid, set()).add(int(line.rsplit(":", 1)[1]))
    return result


def _listeners():
    if sys.platform == "win32":
        return _windows().listeners()
    for cmd in ("/usr/sbin/lsof", "/usr/bin/lsof"):
        if Path(cmd).is_file():
            try:
                return _ports(_run(cmd, "-nP", "-iTCP", "-sTCP:LISTEN", "-Fpn"))
            except (OSError, subprocess.SubprocessError):
                break
    return None


def _hardware():
    machine = dict(os=platform.system(), chip=platform.machine(), cores=os.cpu_count(), ram=None)
    try:
        if sys.platform == "darwin":
            machine["os"] = "macOS " + platform.mac_ver()[0]
            machine["ram"] = int(_run("/usr/sbin/sysctl", "-n", "hw.memsize"))
            machine["chip"] = _name(_run("/usr/sbin/sysctl", "-n", "machdep.cpu.brand_string"))
        elif sys.platform == "linux":
            machine["ram"] = os.sysconf("SC_PAGE_SIZE") * os.sysconf("SC_PHYS_PAGES")
        elif sys.platform == "win32":
            machine.update(_windows().hardware())
            machine["chip"] = _name(machine["chip"])
    except (OSError, ValueError, subprocess.SubprocessError):
        pass
    return machine


def _containers():
    if sys.platform == "win32":
        return _windows().containers()
    # Use only a local socket. Never resolve a configured remote context.
    sock = next((p for p in (Path.home()/".docker/run/docker.sock", Path("/var/run/docker.sock"))
                 if p.is_socket()), None)
    if sock:
        import http.client
        import socket
        client = http.client.HTTPConnection("localhost", timeout=1)
        try:
            with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as stream:
                stream.settimeout(1)
                stream.connect(str(sock))
                client.sock = stream
                client.request("GET", "/containers/json?all=0", headers={"Connection": "close"})
                response = client.getresponse()
                if response.status == 200:
                    import json
                    payload = json.loads(response.read(2_000_000))
                    if isinstance(payload, list):
                        return len(payload)
        except (OSError, ValueError, http.client.HTTPException):
            pass
        finally:
            client.close()
    return None


def _merge(before, after, elapsed, listeners):
    rows = []
    for pid, row in after.items():
        prev = before.get(pid)
        cpu = None
        if (prev and (prev["name"], prev["app"]) == (row["name"], row["app"])
                and prev.get("started") == row.get("started")
                and prev["time"] is not None and row["time"] is not None
                and prev["elapsed"] is not None and row["elapsed"] is not None
                and prev["elapsed"] <= row["elapsed"] and prev["time"] <= row["time"]):
            cpu = round((row["time"]-prev["time"])*100/elapsed, 1)
        rows.append({k: v for k, v in row.items() if k not in ("time", "started")} |
                    dict(cpu=cpu, ports=sorted((listeners or {}).get(pid, ()))))
    return rows


def capture(agents=False):
    before = _processes()
    started = time.monotonic()
    time.sleep(1)
    after = _processes()
    duration = time.monotonic()-started
    stamp = time.time()
    listeners = _listeners()
    rows = _merge(before, after, duration, listeners)
    warnings = []
    if len(rows) >= 20000:
        warnings.append("Process read capped at 20,000 rows.")
    if listeners is None:
        warnings.append("Local listener data unavailable.")
    result = dict(hardware=_hardware(), captured=int(stamp*1000), seconds=round(duration, 2),
                  processes=rows, containers=_containers(), warnings=warnings)
    if agents:
        try:
            result["agents"] = codex_activity(Path(os.environ.get("CODEX_HOME") or Path.home()/".codex")/"sessions", stamp)
        except (OSError, ValueError, RecursionError):
            warnings.append("Codex event metadata was unavailable.")
    return result
