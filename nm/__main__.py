#!/usr/bin/env python3
"""ORBIQ CloudTwin — local cloud inventory and snapshot console."""
import argparse
import datetime
import getpass
import hmac
import http.client
import importlib.resources
import json
import os
from pathlib import Path
import secrets
import sqlite3
import subprocess
import sys
import tempfile
import threading
import uuid
import webbrowser
from contextlib import closing
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

if __package__:
    from .library import library, edit
    from .providers import inventory, sign_in, TOOLS, check, sessions, project_inventory, ReadError
    from .reports import read_summary, read_inventory, workbook
else:
    from library import library, edit
    from providers import inventory, sign_in, TOOLS, check, sessions, project_inventory, ReadError
    from reports import read_summary, read_inventory, workbook

HOME = Path(os.environ.get("ORBIQ_CLOUD_HOME", Path.home() / ".orbiq-cloudtwin"))
SITE = os.environ.get("ORBIQ_URL", "https://orbiqcloud.com").rstrip("/")
LAB = SITE + "/lab?view=cloud&twin=1"
LIMIT = 2_000_000


def db():
    HOME.mkdir(mode=0o700, parents=True, exist_ok=True)
    conn = sqlite3.connect(HOME / "history.sqlite")
    conn.execute("CREATE TABLE IF NOT EXISTS snapshots (id TEXT PRIMARY KEY, captured TEXT, payload TEXT)")
    conn.execute("CREATE TABLE IF NOT EXISTS labels (id TEXT PRIMARY KEY, label TEXT)")
    conn.execute("CREATE TABLE IF NOT EXISTS saved_views (source TEXT PRIMARY KEY, views TEXT)")
    return conn


def save(provider, account, scope, rows, captured=None, missing=None, checks=None, connections=None):
    stamp = datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
    snap = dict(version=1, id=str(uuid.uuid4()), capturedAt=captured or stamp, provider=provider,
                account=account, scope=scope, resources=rows)
    if connections is not None:
        ids = {r["id"] for r in rows}
        if not isinstance(connections, list) or len(connections) > 5000:
            raise ValueError("Expected a list of up to 5000 connections.")
        seen = set()
        for item in connections:
            if not isinstance(item, dict) or set(item) != {"source", "target", "kind"}:
                raise ValueError("Each connection requires source, target and kind.")
            key = (item["source"], item["target"], item["kind"])
            a, b, kind = key
            if (not all(isinstance(v, str) for v in key) or a not in ids or b not in ids
                    or a == b or key in seen or kind not in ("peering", "attachment", "dependency")):
                raise ValueError("Invalid or duplicate connection. Use different resource IDs from this snapshot.")
            seen.add(key)
        snap["connections"] = connections
    if checks is not None:
        snap["checks"] = checks
    if missing is not None:
        snap["missing"] = missing
    with closing(db()) as conn, conn:
        conn.execute("INSERT INTO snapshots VALUES(?,?,?)", (snap["id"], snap["capturedAt"], json.dumps(snap)))
    return snap


def history():
    with closing(db()) as conn:
        return [json.loads(r[0]) for r in conn.execute("SELECT payload FROM snapshots ORDER BY captured DESC,rowid DESC")]


def read_scope(provider, account, scope, profile):
    if provider == "gcp" and scope == "project-wide":
        rows, checks = project_inventory(account)
        missing = [item["kind"] for item in checks if "error" in item]
        for item in checks:
            print(item["kind"], item.get("error",item.get("count")),flush=True)
        if len(missing)==len(checks):
            raise ReadError("No services could be read. " + " · ".join(
                item["kind"] + " — " + item["error"] for item in checks))
        return save(provider,account,scope,rows,missing=missing,checks=checks)
    account, rows = inventory(provider,account,scope,profile)
    kind = {"azure":"Resource group members","aws":"Stack resources","gcp":"Compute instance"}[provider]
    return save(provider,account,scope,rows,checks=[dict(kind=kind,count=len(rows))])


def payload(snap):
    return json.dumps(snap, separators=(",", ":"), ensure_ascii=False).encode()


def publish(snapshot, code):
    target = urlsplit(SITE)
    if target.path or target.query or target.fragment or target.username or not target.hostname:
        raise ValueError("ORBIQ_URL must be a site origin.")
    if target.scheme == "https":
        client = http.client.HTTPSConnection
    elif target.scheme == "http" and target.hostname in ("127.0.0.1", "localhost"):
        client = http.client.HTTPConnection
    else:
        raise ValueError("Publishing requires HTTPS outside localhost.")
    if len(payload(snapshot)) > LIMIT:
        raise ValueError("Snapshot exceeds the 2 MB publishing limit. Local export is available.")
    if len(code) != 43 or not code.replace("-", "").replace("_", "").isalnum():
        raise ValueError("Invalid upload code.")
    with closing(client(target.hostname, target.port, timeout=30)) as conn:
        conn.request("POST", "/api/cloudtwin/upload", payload(snapshot),
                     {"Content-Type": "application/json", "X-CloudTwin-Code": code})
        response = conn.getresponse()
        if response.status != 201:
            raise ValueError(f"Upload rejected ({response.status}). Review the snapshot and request a fresh code.")
        if json.loads(response.read())["id"] != snapshot["id"]:
            raise ValueError("Unexpected upload receipt.")


def asset(name):
    if __package__ == "nm":
        folder = "config" if name == "demo.json" else "web"
        return Path(__file__).resolve().parents[1] / folder / name
    package = f"{__package__}.assets" if __package__ else "assets"
    return importlib.resources.files(package) / name


def demo_data():
    # Fictional relationships are explicit. Never infer connectivity from proximity.
    examples_links = {
        "azure": [("vnet-shared", "vnet-retail-prod", "peering"), ("vnet-shared", "vnet-logistics", "peering"),
                  ("vnet-shared", "vnet-analytics", "peering")],
        "aws": [("FulfillmentVpc", "WestSubnetA", "attachment"), ("FulfillmentVpc", "WestSubnetB", "attachment")],
        "gcp": [("orders-vpc", "orders-central", "attachment"), ("orders-vpc", "orders-west", "attachment")],
    }
    examples = json.loads(asset("demo.json").read_text(encoding="utf-8"))
    today = datetime.datetime.now(datetime.timezone.utc)
    for provider, (scope, region, services) in examples.items():
        for days in (7, 0):
            rows = []
            for category, kind, name, state in services[:-1] if days else services:
                if days and name in ("vm-catalog-01", "ShippingWorker", "storefront"):
                    state = "Paused"
                rows.append(dict(id=f"{scope}/{name}", name=name, type=kind, category=category,
                                 region=region, state=state, environment="Production"))
            # Group fictional workloads consistently across the two captures.
            teams = {
                "azure": ["Retail", "Platform", "Logistics", "Analytics", "Retail", "Retail", "Retail", "Retail", "Analytics", "Logistics"],
                "aws": ["Platform", "Shipping", "Warehouse", "Warehouse", "Warehouse", "Shipping", "Shipping", "Warehouse"],
                "gcp": ["Platform", "Commerce", "Processing", "Commerce", "Commerce", "Processing", "Processing", "Commerce", "Processing"],
            }
            for row, team in zip(rows, teams[provider]):
                row["management"] = f"Operations / {team}"
                if provider == "azure":
                    row["subscription"] = f"sub-{team.lower()}-prod"
            links = [dict(source=f"{scope}/{a}", target=f"{scope}/{b}", kind=k)
                     for a, b, k in examples_links[provider]]
            stamp = today - datetime.timedelta(days=days)
            save(provider, "demo", scope, rows, connections=links, captured=stamp.isoformat(timespec="milliseconds").replace("+00:00", "Z"))


def console(port=0, browser=True, demo=False):
    operation = threading.Lock()
    detected = {} if demo else sessions()

    token = secrets.token_urlsafe(32)
    if not all(asset(name).is_file() for name in ("app.js", "app.css", "index.html")):
        raise ValueError("Build the console first with npm ci && npm run build.")

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def send(self, data, mime="application/json", status=200):
            self.send_response(status)
            self.send_header("Content-Type", mime)
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Referrer-Policy", "no-referrer")
            self.send_header("Content-Security-Policy", "default-src 'self'; img-src 'self' blob: data:; frame-ancestors 'none'; base-uri 'none'; object-src 'none'")
            self.end_headers()
            self.wfile.write(data)

        def authorized(self):
            return self.headers.get("Host") == host and hmac.compare_digest(
                self.headers.get("X-CloudTwin", "").encode(), token.encode())

        def do_GET(self):
            if self.headers.get("Host") != host:
                return self.send_error(403)
            files = {"/": ("index.html", "text/html; charset=utf-8"),
                     "/app.js": ("app.js", "text/javascript"), "/app.css": ("app.css", "text/css")}
            if self.path in files:
                name, mime = files[self.path]
                return self.send(asset(name).read_bytes(), mime)
            if not self.authorized():
                return self.send_error(403)
            if self.path == "/alive":
                return self.send(b'{"ok":true}')
            if self.path != "/history":
                return self.send_error(403)
            with closing(db()) as conn:
                self.send(payload(dict(history=history(), lab=LAB, demo=demo, providers=detected, library=library(conn))))

        def do_POST(self):
            if self.path not in ("/publish","/edit","/session","/signin","/read") or not self.authorized() or self.headers.get("Origin") != origin:
                return self.send_error(403)
            try:
                size = int(self.headers.get("Content-Length", "0"))
                if not 0 < size <= 65536:
                    return self.send_error(400)
                req = json.loads(self.rfile.read(size))
                if self.path in ("/session","/signin","/read"):
                    if demo or not isinstance(req,dict):
                        return self.send_error(403)
                    if not operation.acquire(blocking=False):
                        return self.send(b'{"error":"Another request is running."}',status=409)
                    try:
                        if self.path == "/session":
                            detected.update(sessions())
                            return self.send(payload(detected))
                        provider = req["provider"]
                        if provider not in TOOLS or req.get("consent") is not True:
                            return self.send_error(403)
                        profile = check(req.get("profile","default"))
                        if self.path == "/signin":
                            print("Complete sign-in using your provider CLI.", flush=True)
                            sign_in(provider,profile)
                            detected.update(sessions())
                            return self.send(payload(detected))
                        print("Reading approved metadata via", TOOLS[provider], flush=True)
                        snap = read_scope(provider,req["account"].strip(),req["scope"].strip(),profile)
                        print("Saved",len(snap["resources"]),"records locally. Nothing uploaded.",flush=True)
                        return self.send(payload({"id":snap["id"]}))
                    except ReadError as exc:
                        return self.send(payload({"error":str(exc)}),status=400)
                    except (ValueError, KeyError, AttributeError, TypeError, IndexError, OSError, subprocess.TimeoutExpired, sqlite3.Error):
                        return self.send(b'{"error":"Check CLI sign-in, scope and read permissions. No data was published."}',status=400)
                    finally:
                        operation.release()
                if self.path == "/edit":
                    with closing(db()) as conn, conn:
                        edit(conn, req)
                    return self.send(b'{"ok":true}')
                snap = next(s for s in history() if s["id"] == req["id"])
                publish(snap, req["code"])
                self.send(b'{"ok":true}')
            except (ValueError, KeyError, TypeError, StopIteration, sqlite3.Error, OSError, http.client.HTTPException):
                self.send(b'{"error":"Upload failed. Check connection, size and code."}', status=400)

    with ThreadingHTTPServer(("127.0.0.1", port), Handler) as server:
        host = f"127.0.0.1:{server.server_port}"
        origin = "http://" + host
        url = origin + "/#" + token
        print("Private console URL (do not share):",url,flush=True)
        print("ORBIQ CloudTwin is running locally. Keep this terminal open. Ctrl+C stops the console.",flush=True)
        if browser:
            if not webbrowser.open(url):
                print("Open the private address above in your browser.",flush=True)
        try:
            server.serve_forever()
        finally:
            print("CloudTwin stopped. Localhost is offline.",flush=True)


def main():
    global HOME
    parser = argparse.ArgumentParser(prog="orbiq-cloudtwin", description=__doc__)
    commands = parser.add_subparsers(dest="cmd")
    for action in ("connect", "capture"):
        sub = commands.add_parser(action)
        sub.add_argument("provider", choices=TOOLS)
        sub.add_argument("--profile", default="default")
        if action == "capture":
            sub.add_argument("account", help="Azure subscription ID / AWS region / GCP project")
            sub.add_argument("scope", help="Resource group / CloudFormation stack / Compute zone")
    parser.add_argument("--no-browser",action="store_true")
    parser.add_argument("--port",type=int,default=0)
    serve = commands.add_parser("console")
    serve.add_argument("--port", type=int, default=0)
    serve.add_argument("--no-browser", action="store_true")
    demo = commands.add_parser("demo",help="Open a temporary console with fictional data")
    demo.add_argument("--port",type=int,default=0)
    demo.add_argument("--no-browser",action="store_true")
    for cmd in ("list", "login", "status"):
        commands.add_parser(cmd)
    inventory_import = commands.add_parser("import-inventory", help="Import selected inventory columns from a completed NetMap snapshot")
    inventory_import.add_argument("file", type=Path)
    inventory_import.add_argument("series", help="Use a distinct series per tenant and scope")
    legacy = commands.add_parser("import-summary", help="Import only counts from an existing NetMap SQLite file")
    legacy.add_argument("file", type=Path)
    legacy.add_argument("series", help="Local name for comparable summaries")
    link = commands.add_parser("connections", help="Copy a snapshot with your declared resource links")
    link.add_argument("id")
    link.add_argument("file", type=Path)
    for cmd in ("publish", "export", "excel"):
        commands.add_parser(cmd).add_argument("id")
    args = parser.parse_args()
    if args.cmd in (None,"console","status"):
        print("ORBIQ CloudTwin · Checking local CLI settings only…",flush=True)
        if args.cmd == "status":
            sessions()
        else:
            console(args.port,not args.no_browser)
        return
    if args.cmd == "connect":
        sign_in(args.provider, args.profile)
    elif args.cmd == "capture":
        snap = read_scope(args.provider,args.account,args.scope,args.profile)
        print("Saved locally:",snap["id"],len(snap["resources"]),"resources")
    elif args.cmd == "import-inventory":
        stamp, rows, missing = read_inventory(args.file)
        print("Imported inventory:", save("azure", "legacy-inventory", check(args.series), rows, stamp, missing)["id"])
        if missing:
            print("Unavailable categories:", ", ".join(missing))
    elif args.cmd == "import-summary":
        stamp, rows = read_summary(args.file)
        print("Imported totals:", save("azure", "legacy-summary", check(args.series), rows, stamp)["id"])
    elif args.cmd == "demo":
        with tempfile.TemporaryDirectory(prefix="cloudtwin-demo-") as tmp:
            HOME = Path(tmp)
            demo_data()
            console(args.port,not args.no_browser,demo=True)
    elif args.cmd == "list":
        for s in history():
            print(*(s[k] for k in ("id", "capturedAt", "provider", "account", "scope")), len(s["resources"]))
    elif args.cmd == "login":
        print("Sign in and generate a single-use upload code:", LAB)
        webbrowser.open(LAB)
    else:
        snap = next(s for s in history() if s["id"] == args.id)
        if args.cmd == "connections":
            if args.file.stat().st_size > LIMIT:
                raise ValueError("File exceeds 2 MB.")
            links = json.loads(args.file.read_text(encoding="utf-8"))
            if not isinstance(links, list):
                raise ValueError("Expected an array of connections.")
            copy = save(snap["provider"], snap["account"], snap["scope"], snap["resources"],
                        snap["capturedAt"], snap.get("missing"), snap.get("checks"), links)
            print("Saved linked snapshot:", copy["id"])
        elif args.cmd == "excel":
            print(workbook(snap))
        elif args.cmd == "export":
            path = Path("cloudtwin-" + snap["id"] + ".json")
            with path.open("xb") as f:
                f.write(payload(snap))
            print(path)
        else:
            print(json.dumps(snap, indent=2))
            print("Destination:", LAB)
            if input("Publish this snapshot? [y/N] ").lower() == "y":
                webbrowser.open(LAB)
                publish(snap, getpass.getpass("Personal single-use upload code: ").strip())
                print("Published", snap["id"])


def entry():
    os.umask(0o077)
    try:
        main()
    except KeyboardInterrupt:
        pass
    except (StopIteration, KeyError, IndexError, TypeError):
        sys.exit("Invalid choice, snapshot ID or provider response.")
    except (OSError, sqlite3.Error, ValueError, subprocess.TimeoutExpired, http.client.HTTPException) as exc:
        sys.exit(str(exc))


if __name__ == "__main__":
    entry()
