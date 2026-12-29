#!/usr/bin/env python3
# ORBIQ Lab | CloudTwin | 5faf8d1b-e4c5-42d0-9610-096a2c8a0d1c
"""ORBIQ CloudTwin — local cloud inventory and snapshot console."""
import argparse
import datetime
import getpass
import gzip
import hashlib
import time
import hmac
import http.client
import importlib.resources
import json
import os
import re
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
if __package__:
    from .server import Handler as ConsoleHandler, serve
else:
    from server import Handler as ConsoleHandler, serve
from urllib.parse import urlsplit, parse_qs

if __package__:
    from . import organization, assessment, providers, activity, scoring, policies, networks, views, scope as report_scope
    from .library import library, edit
    from .providers import azure_basic_inventory, azure_inventory, inventory, sign_in, TOOLS, check, sessions, project_inventory, ReadError
    from .reports import read_summary, read_profile, read_inventory, workbook, write_diff, kpi
else:
    import organization, assessment, providers, activity, scoring, policies, networks, views, scope as report_scope
    from library import library, edit
    from providers import azure_basic_inventory, azure_inventory, inventory, sign_in, TOOLS, check, sessions, project_inventory, ReadError
    from reports import read_summary, read_profile, read_inventory, workbook, write_diff, kpi

HOME = Path(os.environ.get("ORBIQ_CLOUD_HOME", Path.home() / ".orbiq-cloudtwin"))
SITE = os.environ.get("ORBIQ_URL", "https://orbiqcloud.com").rstrip("/")
LAB = SITE + "/lab?view=cloud&twin=1"
LIMIT = 2_000_000


if __package__:
    from .store import connect
else:
    from store import connect

def db():
    return connect(HOME)

if __package__:
    from .history import finding_history
else:
    from history import finding_history

def save(provider, account, scope, rows, captured=None, missing=None, checks=None, connections=None, review=None, label="", collection=None, settings=None, activity_data=None, previous=None):
    stamp = datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
    snap = dict(version=1, id=str(uuid.uuid4()), capturedAt=captured or stamp, provider=provider,
                account=account, scope=scope, resources=rows)
    if activity_data:
        snap["activity"] = activity_data
    if any(r.get("score") is not None for r in review or []):
        snap["scoring"] = settings or scoring.profile(assessment.config())
        scoring.rollup(rows,review,snap["scoring"])
    if collection:
        snap["collection"] = collection
    if review is not None:
        snap["review"] = review
    if not isinstance(label,str) or len(label.strip())>60:
        raise ValueError("Choose a label up to 60 characters.")
    if connections is not None:
        ids = {r["id"] for r in rows}
        if not isinstance(connections, list) or len(connections) > providers.MAX_RECORDS:
            raise ValueError("Expected a list of up to 250,000 connections.")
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
        if previous:
            # A profile or default tenant can change between scheduled reads.
            old = stored(conn, previous)
            if any(old[k] != snap[k] for k in ("provider", "account", "scope")):
                raise ReadError("Cloud source changed. Check the selected account and restart live sync.")
            # Avoid filling local history with identical captures. Ignore only
            # capture identity and the metadata added by finding_history.
            def comparable(doc):
                result = {k:v for k,v in doc.items() if k not in ("id","capturedAt","activity")}
                if "review" in result:
                    result["review"] = [{k:v for k,v in row.items() if k not in ("first_seen","new")}
                                        if row.get("fid") and row["table"]=="Findings" else row
                                        for row in result["review"]]
                return result
            if comparable(old) == comparable(snap):
                return old
        finding_history(conn, snap)
        raw = payload(snap)
        conn.execute("INSERT INTO snapshots VALUES(?,?,?)", (snap["id"], snap["capturedAt"], raw.decode()))
        if needs_index(snap, len(raw)):
            cache_summary(conn, snap)
            views.index(conn, snap)
        elif any(r["table"]=="Subscription risk" for r in review or []):
            views.index(conn, snap)
        if label.strip():
            conn.execute("INSERT INTO labels VALUES(?,?)", (snap["id"], label.strip()))
    return snap


def history():
    with closing(db()) as conn:
        return [json.loads(r[0]) for r in conn.execute("SELECT payload FROM snapshots ORDER BY captured DESC,rowid DESC")]


def stored(conn, sid):
    row = conn.execute("SELECT payload FROM snapshots WHERE id=?", (sid,)).fetchone()
    if not row:
        raise KeyError("Snapshot unavailable")
    return json.loads(row[0])


SUMMARY_BYTES = 1_000_000
DIRECTORY = {"Management group", "Folder", "Organizational unit", "Subscription", "Account", "Project"}


def needs_index(snap, size):
    return size > SUMMARY_BYTES or any(len(snap.get(k, [])) >= 1000 for k in ("resources","review","connections"))


def cache_summary(conn, snap):
    # Derived metadata only. Existing snapshots are indexed on first open.
    header = dict(snap)
    header["summary"] = {k:len(snap.get(k, [])) for k in ("resources","connections","review")}
    header["resources"] = [r for r in snap["resources"] if r.get("category") in DIRECTORY]
    if "review" in snap:
        header["review"] = [r for r in snap["review"] if r["table"] == "Coverage"]
    if "connections" in snap:
        header["connections"] = []
    if "activity" in snap:
        header["activity"] = dict(snap["activity"], events=[])
    raw = payload(header)
    conn.execute("INSERT OR REPLACE INTO catalog VALUES(?,?)", (snap["id"], raw))
    return raw


def history_doc(conn, sid):
    cached = conn.execute("SELECT summary FROM catalog WHERE id=?", (sid,)).fetchone()
    if cached:
        return cached[0]
    row = conn.execute("SELECT CAST(payload AS blob) FROM snapshots WHERE id=?", (sid,)).fetchone()
    if row:
        if len(row[0]) < 40_000:
            return row[0]
        snap = json.loads(row[0])
        return cache_summary(conn, snap) if needs_index(snap,len(row[0])) else row[0]


def history_page(conn, offset, selected, budget=2_000_000):
    entries = conn.execute("""SELECT id FROM snapshots
                              ORDER BY captured DESC,rowid DESC LIMIT 51 OFFSET ?""", (offset,)).fetchall()
    ids, docs, used = [], [], 0
    for (sid,) in entries[:50]:
        if used >= budget:
            break
        raw = history_doc(conn, sid)
        if raw is None:
            continue
        if ids and used + len(raw) > budget:
            break
        ids.append(sid)
        docs.append(raw)
        used += len(raw)
    next_offset = offset + len(ids) if len(entries)>len(ids) else None
    if selected and selected not in ids:
        raw = history_doc(conn, selected)
        if raw:
            docs.append(raw)
    return docs, next_offset


def read_organization(provider,account,profile="default",aggregator="",label="",progress=print,deep=False,preview=None,network=False,previous=None):
    if provider=="azure":
        result=organization.azure(account,progress,deep,preview,network)
    elif provider=="aws":
        result=organization.aws(account,profile,aggregator,progress,deep,preview)
    elif provider=="gcp":
        result=organization.gcp(account,progress,deep,preview)
    else:
        raise ReadError("Unsupported organization provider.")
    if provider=="azure":
        result["collection"]=dict(version="2026-12-16.1",detailed=bool(deep))
    progress("Saving the organization snapshot to SQLite")
    return save(provider,label=label,previous=previous,**result)


def read_scope(provider, account, scope, profile, label="", subscription_wide=False, basic=False,deep=False,progress=print,preview=None,network=False,previous=None):
    if not isinstance(label,str) or len(label)>60:
        raise ValueError("Invalid snapshot label.")
    progress("Reading cloud inventory")
    if provider == "azure" and basic:
        sid, rows = azure_basic_inventory(account)
        return save("azure", sid, "azure-resource-list", rows, label=label,previous=previous,
                    checks=[dict(kind="Subscription resources",count=len(rows))])
    if provider == "azure" and subscription_wide:
        sid, rows, links, review = azure_inventory(account,deep,progress,preview,network)
        return save("azure", sid, "azure-subscription-network" if network else "azure-subscription", rows, label=label,previous=previous, connections=links, review=review,
                    checks=[dict(kind="Subscription resources", count=len(rows))],collection=dict(version="2026-12-16.1",detailed=bool(deep)))
    if provider == "gcp" and scope == "project-wide":
        rows, checks, links = project_inventory(account,with_links=True,progress=progress)
        missing = [item["kind"] for item in checks if "error" in item]
        for item in checks:
            print(item["kind"], item.get("error",item.get("count")),flush=True)
        if len(missing)==len(checks):
            raise ReadError("No services could be read. " + " · ".join(
                item["kind"] + " — " + item["error"] for item in checks))
        return save(provider,account,scope,rows,missing=missing,checks=checks,label=label,previous=previous,connections=links,review=policies.review(rows))
    account, rows = inventory(provider,account,scope,profile)
    kind = {"azure":"Resource group members","aws":"Stack resources","gcp":"Compute instance"}[provider]
    if provider=="azure":
        review,links=[],[]
        with providers.azure_session(account, progress) as client:
            assessment.collect(providers,client,{account:account},rows,review,False,progress,deep,{},links,group=scope)
        return save(provider,account,scope,rows,checks=[dict(kind=kind,count=len(rows))],label=label,previous=previous,
                    connections=links,review=review,collection=dict(version="2026-12-16.1",detailed=bool(deep)))
    review = policies.review(rows) if provider=="gcp" else policies.stack(providers,account,scope,profile,rows) if deep else None
    return save(provider,account,scope,rows,checks=[dict(kind=kind,count=len(rows))],label=label,previous=previous, review=review)


def payload(snap):
    return json.dumps(snap, separators=(",", ":"), ensure_ascii=False).encode()


def batches(snapshot):
    # Each part contains complete records. Keep the uncompressed response small too.
    for kind in ("resources", "review", "connections", "events"):
        rows = snapshot.get("activity", {}).get("events", []) if kind == "events" else snapshot.get(kind, [])
        prefix = b'{"kind":"' + kind.encode() + b'","rows":['
        chunk, size = [], 0
        for row in rows:
            raw = payload(row)
            if len(raw) > 2_900_000:
                raise ValueError("One record exceeds the batch size.")
            if chunk and (size + len(raw) > 2_900_000 or len(chunk) >= 15000):
                yield prefix + b",".join(chunk) + b"]}"
                chunk, size = [], 0
            chunk.append(raw)
            size += len(raw)+1
        if chunk:
            yield prefix + b",".join(chunk) + b"]}"


def publish_batches(snapshot, code, client, target):
    header = dict(snapshot)
    for key in ("resources", "review", "connections"):
        if key in header:
            header[key] = []
    if "activity" in header:
        header["activity"] = dict(header["activity"], events=[])
    headers = {"Content-Type":"application/json", "X-CloudTwin-Code":code}

    def send(path, body, compressed=False):
        if compressed:
            body = gzip.compress(body, compresslevel=3)
        for attempt in range(4 if compressed else 1):
            try:
                with closing(client(target.hostname, target.port, timeout=120)) as conn:
                    conn.request("POST", "/api/cloudtwin/"+path, body,
                                 {**headers,"Content-Encoding":"gzip"} if compressed else headers)
                    response = conn.getresponse()
                    if response.status in (200, 201):
                        return json.loads(response.read())
                    if response.status not in (429,502,503,504) or attempt==3:
                        raise ValueError(f"Batch upload rejected ({response.status}). Request a fresh code.")
            except (http.client.HTTPException, OSError):
                if not compressed or attempt==3:
                    raise
            if compressed:
                time.sleep(2**attempt)
        raise ValueError("Publication not confirmed. Refresh hosted history.")

    hashes = []
    for i, part in enumerate(batches(snapshot)):
        if i>=256:
            raise ValueError("Snapshot exceeds 256 batches. Choose a smaller scope.")
        digest = hashlib.sha256(part).hexdigest()
        receipt = send(f"upload/{snapshot['id']}/{i}", part, True)
        if receipt.get("hash") != digest:
            raise ValueError("Invalid batch receipt.")
        hashes.append(digest)
        print(f"Uploaded batch {i+1}", flush=True)
    result = send("upload/finish", payload(dict(header=header, hashes=hashes)))
    if result.get("id") != snapshot["id"]:
        raise ValueError("Unexpected upload receipt.")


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
    if len(code) != 43 or not code.replace("-", "").replace("_", "").isalnum():
        raise ValueError("Invalid upload code.")
    if sum(len(snapshot.get(k, [])) for k in ("resources","review","connections")) > 30000 and snapshot.get("provider"):
        return publish_batches(snapshot, code, client, target)
    data = payload(snapshot)
    if len(data)>12_000_000 or (len(data)>SUMMARY_BYTES and snapshot.get("provider")):
        return publish_batches(snapshot, code, client, target)
    headers = {"Content-Type":"application/json", "X-CloudTwin-Code":code}
    if len(data)>LIMIT:
        data = gzip.compress(data, compresslevel=6)
        headers["Content-Encoding"] = "gzip"
        if len(data)>3900000:
            return publish_batches(snapshot, code, client, target)
    with closing(client(target.hostname, target.port, timeout=30)) as conn:
        conn.request("POST", "/api/cloudtwin/upload", data, headers)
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
                  ("vnet-shared", "vnet-analytics", "peering"),
                  ("app-checkout", "sqldb-orders", "dependency"),
                  ("lb-retail", "app-checkout", "attachment")],
        "aws": [("FulfillmentVpc", "WestSubnetA", "attachment"), ("FulfillmentVpc", "WestSubnetB", "attachment"),
                ("PackOrder","Shipments","dependency")],
        "gcp": [("orders-vpc", "orders-central", "attachment"), ("orders-vpc", "orders-west", "attachment"),
                ("worker-01","orders-api","dependency")],
    }
    examples = json.loads(asset("demo.json").read_text(encoding="utf-8"))
    today = datetime.datetime.now(datetime.timezone.utc)
    for provider, (scope, region, services) in examples.items():
        previous=None
        for days in (7, 0):
            rows = []
            for category, kind, name, state in services[:-1] if days and provider!="azure" else services:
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
            review = None
            if provider == "azure":
                rows[0]["egress"] = "hub-nva"
                rows[2]["egress"] = "direct-internet"
                rows[3]["egress"] = "hub-nva"
                for category, kind, name, state, fields in [
                    ("Gateway", "virtualNetworkGateways", "gw-retail", "Ready", {}),
                    ("Private endpoint", "Private endpoint", "pe-analytics", "Approved",
                     {"endpointScope":"Cross-subscription"}),
                    ("Diagnostics", "Log settings", "checkout-logs", "Configured", {"settings":"2"}),
                ]:
                    rows.append(dict(id=f"{scope}/{name}", name=name, type=kind, category=category,
                                     region=region, state=state, environment="Production",
                                     management="Operations / Retail", subscription="sub-retail-prod", **fields))
                links.append(dict(source=f"{scope}/app-checkout",target=f"{scope}/checkout-logs",kind="attachment"))
                # Exercise the same review engine as a real configuration snapshot.
                index={r["id"]:r for r in rows}
                raw={"subs":[dict(subscriptionId="demo",name="Retail-prod")],"paas":[]}
                for name,kind,net in [
                    ("stretailarchive","microsoft.storage/storageaccounts",dict(pna="Enabled",acl={"defaultAction":"Allow"},blobPublic=bool(days))),
                    ("app-checkout","microsoft.web/sites",dict(pna="Enabled")),
                ]:
                    raw["paas"].append(dict(id=f"{scope}/{name}",name=name,type=kind,subscriptionId="demo",net=net))
                index[f"{scope}/stretailarchive"]["blobAccess"]="Allowed" if days else "Disabled"
                review=[]
                assessment.apply(assessment.evaluate(raw),index,{},review)
                review.append(dict(table="Coverage",name="Azure configuration review",category="Fictional configuration",count=2))
            else:
                row=next(r for r in rows if r["name"]==("ShippingWorker" if provider=="aws" else "worker-01"))
                row["access"]="External interface configured"
                review=policies.review(rows)
            networks.demo(provider,rows)
            stamp = today - datetime.timedelta(days=days)
            info=None
            if previous:
                target={"azure":"stretailarchive","aws":"ShippingWorker","gcp":"storefront"}[provider]
                info=dict(baseline=previous["id"],start=previous["capturedAt"],end=activity.iso(stamp),partial=False,
                    events=[dict(resourceId=scope+"/"+target,at=activity.iso(stamp-datetime.timedelta(hours=2)),
                    actor="demo-operator",action="Update",client="Demo console",fields=["blobAccess" if provider=="azure" else "state"])])
            previous=save(provider, "demo", scope, rows, activity_data=info, connections=links, review=review, captured=stamp.isoformat(timespec="milliseconds").replace("+00:00", "Z"))


def saved_status(snap):
    if snap.get("missing") or any(r["table"]=="Coverage" and r.get("category")=="Partial"
                                  for r in snap.get("review", [])):
        return "Saved with coverage gaps. See Coverage for details."
    return ""


def console(port=0, browser=True, demo=False):
    operation = threading.Lock()
    machine_read = threading.Lock()
    viewer = views.Views()
    pending = {}
    # A read belongs to the terminal, not the browser connection that started it.
    state_lock = threading.Lock()
    current = None
    live = []

    def read_status():
        with state_lock:
            return dict(current) if current else None

    def read_worker(job, req, profile):
        started = time.monotonic()
        def progress(message):
            if message.startswith(("Azure ·", "Reading Azure configuration", "Reading remaining Azure", "Reviewing Azure", "Saving the", "Resource Graph · waiting", "Resource Graph · retrying")):
                print(f"{time.monotonic()-started:6.1f}s  {message}", flush=True)
            with state_lock:
                job["progress"] = message

        owner_rows = {}
        def preview(rows):
            # A projection detached from mutable analysis data, never a saved snapshot.
            keys = ("id","name","type","state","region","owner","subscription","management","category","group")
            batch = [{k:row[k] for k in keys if k in row} for row in rows]
            for row in batch:
                if row.get("category") in DIRECTORY:
                    owner_rows[row["id"]] = row
                parent = owner_rows.get(row.get("owner"))
                if parent:
                    row["subscription"] = parent["name"]
                    row["management"] = parent.get("management")
            with state_lock:
                live.extend(batch)
                job["available"] = len(live)

        provider = job["provider"]
        failure = "Check CLI sign-in, scope and read permissions. No data was published."
        result = dict(state="failed", error=failure)
        try:
            previous = req.get("previous")
            if previous:
                previous = str(uuid.UUID(previous))
            account = req["account"].strip()
            inventory = req.get("inventory")
            label = req.get("label", "")
            deep = req.get("deep") == "on"
            if deep and provider == "azure" and req.get("deepFilter", "").strip():
                deep = re.escape(req["deepFilter"].strip()[:128])
            network = provider == "azure" and req.get("coverage") == "network"
            print("Reading approved metadata via", TOOLS[provider], flush=True)
            if inventory == "regional" and provider == "aws":
                snap = save("aws", label=label, previous=previous, **networks.region_inventory(providers, account, profile, progress))
            elif inventory == "organization":
                snap = read_organization(provider, account, profile, req.get("aggregator", "").strip(),
                                         label, progress, deep, preview, network, previous)
            else:
                snap = read_scope(provider, account, req["scope"].strip(), profile, label,
                                  inventory == "subscription", inventory == "basic", deep, progress, preview, network, previous)
            result = dict(state="ready", snapshot=snap["id"], count=len(snap["resources"]), note=saved_status(snap))
        except ReadError as exc:
            result["error"] = str(exc)
        except (sqlite3.Error, PermissionError):
            result["error"] = "Local storage unavailable. Check free space and write access to history.sqlite."
        except Exception:
            # Never send raw provider responses or command arguments to the browser.
            pass
        finally:
            with state_lock:
                live.clear()
                job.update(result, progress="", available=0)
                operation.release()
        if result["state"] == "ready":
            print(f"{time.monotonic()-started:6.1f}s  Saved", result["count"], "records to", HOME / "history.sqlite", "·", result["snapshot"], result["note"], flush=True)
        else:
            print(result["error"], flush=True)

    def start_read(req, profile):
        nonlocal current
        job = dict(id=str(uuid.uuid4()), provider=req["provider"], state="running",
                   progress="Checking cloud access")
        with state_lock:
            first = dict(job)
            threading.Thread(target=read_worker, args=(job, req, profile), daemon=True).start()
            current = job
        return first

    # Saved maps open offline. Detect CLIs only when the browser needs connection setup.
    detected = {}
    launch = {}
    if demo:
        # Only display known commands. The demo has no access to the user's CLI or history.
        name = Path(sys.argv[0]).name
        if name in ("orbiq-cloudtwin.pyz", "orbiq-cloud.pyz", "cloudtwin.py"):
            launch["connectorCommand"] = ("py -3 " if os.name == "nt" else "python3 ") + name
        elif name in ("orbiq-cloudtwin", "orbiq-cloudtwin.exe"):
            launch["connectorCommand"] = "orbiq-cloudtwin"

    token = secrets.token_urlsafe(32)
    if not all(asset(name).is_file() for name in ("app.js", "app.css", "index.html")):
        raise ValueError("Build the console first with npm ci && npm run build.")

    class Handler(ConsoleHandler):
        def authorized(self):
            return self.headers.get("Host") == host and hmac.compare_digest(
                self.headers.get("X-CloudTwin", "").encode(), token.encode())

        def do_GET(self):
            if self.headers.get("Host") != host:
                return self.send_error(403)
            files = {"/favicon.svg": ("favicon.svg","image/svg+xml"), "/": ("index.html", "text/html; charset=utf-8"),
                     "/app.js": ("app.js", "text/javascript"), "/app.css": ("app.css", "text/css")}
            if self.path in files:
                name, mime = files[self.path]
                return self.send(asset(name).read_bytes(), mime)
            if not self.authorized():
                return self.send_error(403)
            if self.path.startswith("/preview?"):
                params = parse_qs(urlsplit(self.path).query)
                try:
                    offset = int(params.get("offset",["0"])[0])
                    if offset < 0:
                        return self.send_error(400)
                except ValueError:
                    return self.send_error(400)
                with state_lock:
                    match = current and current["state"]=="running" and params.get("job")==[current["id"]]
                    rows = live[offset:offset+10000] if match else []
                return self.send(payload(rows))
            if self.path == "/alive":
                return self.send(payload(dict(ok=True, read=read_status())))
            if self.path == "/history" or self.path.startswith("/history?"):
                try:
                    params = parse_qs(urlsplit(self.path).query)
                    offset = int(params.get("offset",["0"])[0])
                    if not 0 <= offset <= 2**31:
                        raise ValueError()
                    selected = params.get("selected",[""])[0]
                    if selected:
                        selected = str(uuid.UUID(selected))
                except ValueError:
                    return self.send_error(400)
                read = read_status()
                with closing(db()) as conn, conn:
                    docs, cursor = history_page(conn, offset, selected)
                    meta = payload(dict(read=read, lab=LAB, demo=demo, providers=detected, **launch,
                                        storage=str(HOME / "history.sqlite"), library=library(conn), cursor=cursor))
                return self.send(meta[:-1] + b',"history":[' + b",".join(docs) + b"]}")
            return self.send_error(403)

        def do_POST(self):
            if self.path not in ("/publish","/edit","/activity","/session","/signin","/read","/view","/export","/preview","/machine") or not self.authorized() or self.headers.get("Origin") != origin:
                return self.send_error(403)
            try:
                size = int(self.headers.get("Content-Length", "0"))
                if not 0 < size <= (2_000_000 if self.path == "/view" else 65536):
                    return self.send_error(400)
                req = json.loads(self.rfile.read(size))
                if self.path == "/machine":
                    if demo or not isinstance(req, dict) or req.get("consent") is not True:
                        return self.send_error(403)
                    if set(req) - {"consent", "agents"} or not isinstance(req.get("agents", False), bool):
                        return self.send_error(400)
                    if not machine_read.acquire(blocking=False):
                        return self.send(b'{"error":"A machine read is already running."}', status=409)
                    try:
                        if __package__:
                            from .machine import capture
                        else:
                            from machine import capture
                        return self.send(payload(capture(req.get("agents", False))))
                    except (ValueError, OSError, subprocess.SubprocessError):
                        return self.send(b'{"error":"Could not read local processes. Check permissions on macOS, Windows or Linux."}', status=400)
                    finally:
                        machine_read.release()
                if self.path == "/preview":
                    if not isinstance(req,dict) or not isinstance(req.get("search"),str) or len(req["search"])>1024:
                        return self.send_error(400)
                    term = req["search"].strip().lower()
                    with state_lock:
                        active = current and current["state"]=="running" and req.get("job")==current["id"]
                        count = len(live) if active else 0
                        changed = count != req.get("count")
                        rows = live[:] if changed and active else []
                    # Return a bounded map while retaining search across the entire read.
                    matches, seen = [], 0
                    for r in rows:
                        if term and not any(term in str(v).lower() for v in r.values()):
                            continue
                        if r.get("category") in DIRECTORY or seen < 1000:
                            matches.append(r)
                        if r.get("category") not in DIRECTORY:
                            seen += 1
                    return self.send(payload(dict(rows=matches if changed else None,count=count,limited=seen>1000)))
                if self.path in ("/view","/export"):
                    try:
                        with closing(db()) as conn:
                            if self.path == "/export":
                                snap = stored(conn, str(uuid.UUID(req["id"])))
                                if req.get("ticket"):
                                    key, report = pending[req["ticket"]]
                                    if key != snap["id"]:
                                        return self.send_error(400)
                                    snap["activity"] = report
                                return self.send(payload(snap))
                            return self.send(payload(viewer.query(conn, req)))
                    except (ValueError, KeyError, TypeError, AttributeError, sqlite3.Error):
                        return self.send(b'{"error":"Scope unavailable. Refresh snapshot history."}',status=400)
                if self.path in ("/activity","/session","/signin","/read"):
                    if demo or not isinstance(req,dict):
                        return self.send_error(403)
                    if not operation.acquire(blocking=False):
                        return self.send(b'{"error":"Another request is running."}',status=409)
                    worker_started = False
                    try:
                        if self.path == "/session":
                            detected.update(sessions())
                            return self.send(payload(detected))
                        if self.path == "/activity":
                            if req.get("consent") is not True:
                                return self.send_error(403)
                            with closing(db()) as conn:
                                before, after = stored(conn, req["baseline"]), stored(conn, req["id"])
                            report=activity.lookup(before,after,req.get("profile") or "default",
                                                   req.get("region",""),req.get("project",""))
                            ticket=secrets.token_urlsafe(24)
                            pending.clear()
                            pending[ticket]=(req["id"],report)
                            return self.send(payload(dict(ticket=ticket,report=report)))
                        provider = req["provider"]
                        if provider not in TOOLS or req.get("consent") is not True:
                            return self.send_error(403)
                        profile = check(req.get("profile","default"))
                        if self.path == "/signin":
                            print("Complete sign-in using your provider CLI.", flush=True)
                            sign_in(provider,profile)
                            detected.update(sessions())
                            return self.send(payload(detected))
                        job = start_read(req, profile)
                        worker_started = True
                        return self.send(payload(job), status=202)
                    except ReadError as exc:
                        print(str(exc),flush=True)
                        return self.send(payload({"error":str(exc)}),status=400)
                    except (sqlite3.Error, PermissionError):
                        return self.send(b'{"error":"Local storage unavailable. Check free space and write access to history.sqlite."}',status=500)
                    except (ValueError, KeyError, AttributeError, TypeError, IndexError, OSError, subprocess.TimeoutExpired):
                        return self.send(b'{"error":"Check CLI sign-in, scope and read permissions. No data was published."}',status=400)
                    finally:
                        if not worker_started:
                            operation.release()
                if self.path == "/edit":
                    with closing(db()) as conn, conn:
                        edit(conn, req)
                    return self.send(b'{"ok":true}')
                with closing(db()) as conn:
                    snap = stored(conn, req["id"])
                if req.get("ticket"):
                    key,report=pending[req["ticket"]]
                    if key!=snap["id"]:
                        return self.send_error(400)
                    snap["activity"]=report
                publish(snap, req["code"])
                self.send(b'{"ok":true}')
            except (ValueError, KeyError, TypeError, StopIteration, sqlite3.Error, OSError, http.client.HTTPException):
                self.send(b'{"error":"Upload failed. Check connection, size and code."}', status=400)

    host = origin = ""
    def bound(address, url):
        nonlocal host, origin
        host, origin = address, url
    serve(Handler, port, browser, token, bound)


def prune(days, confirmed):
    if not 1<=days<=36500:
        raise ValueError("Choose 1 to 36500 days.")
    cutoff = datetime.datetime.now(datetime.timezone.utc)-datetime.timedelta(days=days)
    latest=set()
    with closing(db()) as conn, conn:
        conn.execute("BEGIN IMMEDIATE")
        rows=conn.execute("""SELECT s.id,s.captured,l.label,
            json_extract(s.payload,'$.provider'),json_extract(s.payload,'$.account'),json_extract(s.payload,'$.scope')
            FROM snapshots s LEFT JOIN labels l ON s.id=l.id ORDER BY s.captured DESC,s.rowid DESC""")
        expired=[]
        for sid,stamp,label,*source in rows:
            key=tuple(source)
            if key in latest and not label and datetime.datetime.fromisoformat(stamp.replace("Z","+00:00"))<cutoff:
                expired.append((sid,))
                print(sid,stamp)
            latest.add(key)
        if confirmed:
            conn.executemany("DELETE FROM snapshots WHERE id=?",expired)
        print(len(expired), "deleted." if confirmed else "eligible. Preview only. Add --yes to delete.")


def main():
    global HOME
    parser = argparse.ArgumentParser(prog="orbiq-cloudtwin", description=__doc__)
    commands = parser.add_subparsers(dest="cmd")
    for action in ("connect", "capture"):
        sub = commands.add_parser(action)
        sub.add_argument("provider", choices=TOOLS)
        sub.add_argument("--profile", default="default")
        if action == "capture":
            sub.add_argument("--label", default="")
            sub.add_argument("--deep",action="store_true",help="Include Azure settings or AWS Config metadata")
            sub.add_argument("account", help="Azure subscription ID / AWS region / GCP project")
            sub.add_argument("scope", help="Resource group / CloudFormation stack / Compute zone")
    parser.add_argument("--no-browser",action="store_true")
    parser.add_argument("--port",type=int,default=0)
    serve = commands.add_parser("console", aliases=["serve"], help="Open the latest saved map offline, or the connector if history is empty")
    serve.add_argument("--port", type=int, default=0)
    serve.add_argument("--no-browser", action="store_true")
    demo = commands.add_parser("demo",help="Open a temporary console with fictional data")
    demo.add_argument("--port",type=int,default=0)
    demo.add_argument("--no-browser",action="store_true")
    analyze=commands.add_parser("analyze", help="Rescore a local snapshot offline and save a labelled copy")
    analyze.add_argument("id",nargs="?")
    analyze.add_argument("--scoring",type=Path,help="Path to scoring.json or a numeric override object")
    events=commands.add_parser("activity", help="Look up provider changes between two snapshots without saving them")
    events.add_argument("old")
    events.add_argument("new")
    events.add_argument("--profile",default="default")
    events.add_argument("--region",default="")
    events.add_argument("--project",default="")
    diff=commands.add_parser("diff",help="Compare two snapshots and write a CSV")
    diff.add_argument("old")
    diff.add_argument("new")
    stats=commands.add_parser("kpi",help="Print a Markdown KPI table")
    excel=commands.add_parser("excel",help="Write a scoped Excel workbook")
    for report in (stats,excel):
        report.add_argument("id",nargs="?",help="Saved snapshot ID (default latest)")
        report.add_argument("--compare",help="Earlier snapshot ID")
        report.add_argument("--mg",action="append",help="Management group display name, including descendants")
        report.add_argument("--match",help="Regular expression on subscription or network name")
        report.add_argument("--region",action="append")
        report.add_argument("--env",action="append",help="Recorded environment")
    cleanup=commands.add_parser("prune",help="Preview removal of old unlabelled snapshots")
    cleanup.add_argument("--days",type=int,default=90)
    cleanup.add_argument("--yes",action="store_true")
    for cmd in ("list", "login", "status"):
        commands.add_parser(cmd)
    regional=commands.add_parser("aws-region",help="Collect regional VPCs, subnets, gateways, endpoints, peering and compute")
    regional.add_argument("region")
    regional.add_argument("--profile",default="default")
    regional.add_argument("--label",default="")
    org=commands.add_parser("organization",help="Read an Azure tenant, AWS organization or Google Cloud organization")
    org.add_argument("provider",choices=TOOLS)
    org.add_argument("account",help="Azure context subscription ID, AWS region or Google organization number")
    org.add_argument("--profile",default="default")
    org.add_argument("--aggregator",default="",help="Optional AWS Config aggregator name")
    org.add_argument("--label",default="")
    org.add_argument("--deep",action="store_true", help="Include additional Azure or AWS Config settings")
    collect = commands.add_parser("collect",help="Save Azure metadata locally without opening the connector")
    collect.add_argument("--tenant",action="store_true",help="Read all accessible subscriptions in the selected Azure tenant")
    collect.add_argument("--open",action="store_true",help="Open the saved map after a successful collection")
    collect.add_argument("--deep",action="store_true",help="Include optional settings via read-only ARM requests")
    for command in (collect,org):
        command.add_argument("--network",action="store_true",help="Azure network and exposure datasets only")
        command.add_argument("--deep-filter",help="Limit extra Azure reads to matching subscription or management group names (regular expression)")
    collect.add_argument("subscription", nargs="?", help="Context subscription ID (defaults to the active Azure CLI subscription)")
    collect.add_argument("--label",default="")
    inventory_import = commands.add_parser("import-inventory", help="Import selected inventory columns from a completed NetMap snapshot")
    inventory_import.add_argument("file", type=Path)
    inventory_import.add_argument("series", help="Use a distinct series per tenant and scope")
    legacy = commands.add_parser("import-summary", help="Import only counts from an existing NetMap SQLite file")
    legacy.add_argument("file", type=Path)
    legacy.add_argument("series", help="Local name for comparable summaries")
    link = commands.add_parser("connections", help="Copy a snapshot with your declared resource links")
    link.add_argument("id")
    link.add_argument("file", type=Path)
    for cmd in ("publish", "export"):
        commands.add_parser(cmd).add_argument("id")
    args = parser.parse_args()
    if getattr(args, "network", False) and getattr(args, "provider", "azure") != "azure":
        parser.error("--network is only available for Azure")
    if getattr(args,"deep_filter",None):
        import re
        try:
            re.compile(args.deep_filter)
        except re.error:
            parser.error("Invalid --deep-filter expression")
    if args.cmd in (None,"console","serve","status"):
        if args.cmd == "status":
            print("Checking local CLI settings…", flush=True)
            sessions()
        else:
            print("ORBIQ CloudTwin 0.22.0 · Local console", flush=True)
            console(args.port, not args.no_browser)
        return
    if args.cmd == "prune":
        prune(args.days,args.yes)
    elif args.cmd=="analyze":
        original=next(s for s in history() if not args.id or s["id"]==args.id)
        settings=scoring.profile(assessment.config(),json.loads(args.scoring.read_text()) if args.scoring else None)
        s,n,total=scoring.rescore(original,settings)
        result=save(s["provider"],s["account"],s["scope"],s["resources"],s["capturedAt"],s.get("missing"),
                    s.get("checks"),s.get("connections"),s["review"],"Rescored",s.get("collection"),settings)
        print(f"Rescored {n} of {total} exposures. {total-n} ratings only. Saved copy:",result["id"])
    elif args.cmd=="activity":
        snaps={s["id"]:s for s in history()}
        print(json.dumps(activity.lookup(snaps[args.old],snaps[args.new],args.profile,args.region,args.project),indent=2))
    elif args.cmd in ("diff","kpi","excel"):
        with closing(db()) as conn:
            if args.cmd=="diff":
                if args.old==args.new or views.ensure(conn,args.old)!=views.ensure(conn,args.new):
                    raise ValueError("Select two snapshots from the same source.")
                network=views.network_changes(conn,args.new,args.old)
                if network is not None:
                    n,path=write_diff({"id":args.old},{"id":args.new},network[0])
                else:
                    n,path=write_diff(stored(conn,args.old),stored(conn,args.new))
                print(n,"changes.",path)
            else:
                sid=args.id or next(conn.execute("SELECT id FROM snapshots ORDER BY captured DESC,rowid DESC LIMIT 1"))[0]
                snap=stored(conn,sid)
                selected=report_scope.resolve(snap,args.mg,args.match,args.region,args.env)
                current=report_scope.subset(snap,selected)
                prior=report_scope.subset(stored(conn,args.compare),selected) if args.compare else None
                if args.cmd=="kpi":
                    kpi(current,prior)
                else:
                    drift=None
                    if prior:
                        if sid==args.compare or views.ensure(conn,sid)!=views.ensure(conn,args.compare):
                            raise ValueError("Select two snapshots from the same source.")
                        network=views.network_changes(conn,sid,args.compare)
                        if network is not None:
                            drift=[r for r in network[0] if not selected or not r.get("owner") or r["owner"] in selected]
                    print(workbook(current,prior,drift))
    elif args.cmd == "connect":
        sign_in(args.provider, args.profile)
    elif args.cmd=="aws-region":
        snap=save("aws",label=args.label,**networks.region_inventory(providers,args.region,args.profile))
        print("Saved locally:",snap["id"],len(snap["resources"]),"records")
    elif args.cmd == "organization":
        snap=read_organization(args.provider,args.account,args.profile,args.aggregator,args.label,deep=args.deep_filter or args.deep,network=args.network)
        print("Saved locally:",snap["id"],len(snap["resources"]),"records")
    elif args.cmd == "collect":
        context = args.subscription
        if not context:
            current = providers.run("azure", ["account", "show", "--query", "{id:id}", "-o", "json"])
            if not isinstance(current, dict) or not current.get("id"):
                raise ReadError("No active Azure subscription. Choose one with az account set or pass its ID.")
            context = check(current["id"])
        if args.tenant:
            snap = read_organization("azure", context, label=args.label, deep=args.deep_filter or args.deep, network=args.network)
        else:
            snap = read_scope("azure",context,"","default",args.label,True,deep=args.deep_filter or args.deep,network=args.network)
        print("Saved locally:",snap["id"],len(snap["resources"]),"records in",HOME / "history.sqlite",saved_status(snap),flush=True)
        if args.open:
            del snap
            console()
    elif args.cmd == "capture":
        snap = read_scope(args.provider,args.account,args.scope,args.profile,args.label,deep=args.deep)
        print("Saved locally:",snap["id"],len(snap["resources"]),"resources")
    elif args.cmd == "import-inventory":
        stamp, rows, missing, links, review = read_inventory(args.file, with_review=True)
        print("Imported inventory:", save("azure", "legacy-inventory", check(args.series), rows, stamp, missing, connections=links, review=review, collection=read_profile(args.file))["id"])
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
        with closing(db()) as conn:
            snap = stored(conn, args.id)
        if args.cmd == "connections":
            if args.file.stat().st_size > LIMIT:
                raise ValueError("File exceeds 2 MB.")
            links = json.loads(args.file.read_text(encoding="utf-8"))
            if not isinstance(links, list):
                raise ValueError("Expected an array of connections.")
            copy = save(snap["provider"], snap["account"], snap["scope"], snap["resources"],
                        snap["capturedAt"], snap.get("missing"), snap.get("checks"), links, snap.get("review"), collection=snap.get("collection"),settings=snap.get("scoring"))
            print("Saved linked snapshot:", copy["id"])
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
