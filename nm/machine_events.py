"""Aggregate recent Codex lifecycle metadata in memory. Never return event bodies or IDs."""
from datetime import datetime
from itertools import islice
import json
import re
import time

WINDOW = 300
FILE_LIMIT = 8 * 1024 * 1024
BUDGET = 48 * 1024 * 1024
START = {"turn_started", "task_started"}
STOP = {"turn_complete", "task_complete", "turn_aborted"}
CALL = {"function_call", "custom_tool_call", "web_search_call"}
OUTPUT = {"function_call_output", "custom_tool_call_output"}
TYPES = re.compile(rb'"type"\s*:\s*"(?:event_msg|response_item|session_meta)"')


def _read_stream(stream, size, available, stamp, until, seen):
    # Read the header for the subagent classification and a bounded tail for activity.
    subagent = None
    partial = size > available
    if partial:
        header = stream.readline(128*1024)
        try:
            source = json.loads(header)["payload"]["source"]
            subagent = isinstance(source, dict) and "subagent" in source
        except (ValueError, TypeError, KeyError, RecursionError):
            pass
        stream.seek(size-available)
        stream.readline(available)
    start = stamp-WINDOW
    calls, turns, pending = {}, [], {}
    recent = False
    while stream.tell() < size:
        if time.monotonic() > until:
            partial = True
            break
        line = stream.readline(min(1024*1024, size-stream.tell()))
        if not line.endswith(b"\n") and stream.tell() < size:
            partial = True
            while not line.endswith(b"\n") and stream.tell() < size:
                line = stream.readline(min(1024*1024, size-stream.tell()))
            continue
        if not TYPES.search(line[:300]):
            continue
        try:
            record = json.loads(line)
            kind = record["type"]
            meta = record["payload"]
            if kind == "session_meta":
                source = meta.get("source")
                subagent = isinstance(source, dict) and "subagent" in source
                continue
            t = datetime.fromisoformat(record["timestamp"].replace("Z", "+00:00")).timestamp()
            if t > stamp:
                continue
            event = meta["type"]
            if kind == "event_msg" and event in START | STOP:
                key = meta.get("turn_id")
                if not isinstance(key, str):
                    partial = True
                    continue
                if t >= start:
                    recent = True
                if event in START:
                    pending[key] = t
                else:
                    first = pending.pop(key, None)
                    if t >= start and first is not None:
                        turns.append([max(0, round(first-start, 3)), round(t-start, 3)])
                    elif t >= start:
                        partial = True
            elif kind == "response_item" and t >= start and event in CALL | OUTPUT:
                key = meta.get("call_id")
                if not isinstance(key, str):
                    partial = True
                    continue
                if event in CALL and key not in seen:
                    recent = True
                    seen.add(key)
                    calls[key] = [round(t-start, 3), None]
                elif event in OUTPUT and key in calls:
                    calls[key][1] = round(t-start, 3)
        except (ValueError, TypeError, KeyError, AttributeError, OverflowError, RecursionError):
            partial = True
    if recent:
        turns.extend([max(0, round(t-start, 3)), None] for t in pending.values())
    if not turns and not calls:
        return None, partial
    return dict(subagent=subagent, turns=turns, calls=list(calls.values())), partial


def codex_activity(folder, stamp):
    if not folder.is_dir():
        return None
    until = time.monotonic() + 3
    files = []
    partial = False
    for i, path in enumerate(islice(folder.rglob("rollout-*.jsonl"), 10001)):
        if i == 10000 or time.monotonic() > until:
            partial = True
            break
        try:
            if path.is_symlink() or not path.is_file():
                continue
            stat = path.stat()
            if stat.st_mtime >= stamp-WINDOW:
                files.append((stat.st_mtime, path, stat.st_size))
        except OSError:
            partial = True
    rows, seen, budget = [], set(), BUDGET
    for i, (_, path, size) in enumerate(sorted(files, reverse=True)):
        if i >= 48 or budget <= 0 or time.monotonic() > until:
            partial = True
            break
        allowed = min(budget, size, FILE_LIMIT)
        budget -= allowed
        try:
            with path.open("rb") as stream:
                row, incomplete = _read_stream(stream, size, allowed, stamp, until, seen)
            partial |= incomplete
            if row:
                rows.append(row)
        except OSError:
            partial = True
    rows.sort(key=lambda x: (bool(x["subagent"]), -len(x["calls"])))
    return dict(window=WINDOW, partial=partial, threads=rows)
