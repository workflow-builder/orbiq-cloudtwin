"""Offline compatibility and local workbook export."""
import datetime
import json
import sqlite3
from contextlib import closing
from pathlib import Path


def read_summary(path):
    """Read only aggregate numbers from a user-selected legacy snapshot."""
    with closing(sqlite3.connect(path.resolve(strict=True).as_uri()+"?mode=ro", uri=True)) as conn:
        conn.execute("PRAGMA trusted_schema=OFF")
        kind = conn.execute("SELECT type FROM sqlite_master WHERE name='meta'").fetchone()
        if kind != ("table",):
            raise ValueError("Missing snapshot metadata.")
        meta = {k: json.loads(v) for k, v in conn.execute(
            "SELECT k,v FROM meta WHERE k IN ('collected_at','counts','analyzed') AND length(v)<65536 LIMIT 3")}
    if meta.get("analyzed") is not True or not isinstance(meta.get("counts"),dict):
        raise ValueError("Choose a completed snapshot.")
    stamp = datetime.datetime.fromisoformat(meta["collected_at"].replace("Z","+00:00"))
    rows = []
    for key in ("subscriptions","management_groups","vnets","hubs","peerings","public_ips",
                "private_endpoints","nsgs","paas","findings","critical","high"):
        value = meta["counts"].get(key)
        if type(value) is int and 0 <= value <= 10**12:
            rows.append(dict(id=key, name=key.replace("_"," ").title(), type="Inventory totals",
                             region="All", state=str(value)))
    if not rows:
        raise ValueError("No supported counts in this snapshot.")
    return stamp.astimezone(datetime.timezone.utc).isoformat(timespec="milliseconds").replace("+00:00","Z"), rows


def workbook(snapshot):
    try:
        from openpyxl import Workbook
        from openpyxl.styles import Font, PatternFill
    except ImportError:
        raise ValueError("Excel export requires openpyxl in the connector's Python environment.") from None
    doc = Workbook()
    sheet = doc.active
    sheet.title = "CloudTwin"
    sheet.freeze_panes = "A2"
    fields = ("name","type","region","state","id")
    sheet.append([key.title() for key in fields])
    for cell in sheet[1]:
        cell.fill = PatternFill("solid",fgColor="5846DF")
        cell.font = Font(color="FFFFFF",bold=True)
        sheet.column_dimensions[cell.column_letter].width = 34
    for row in snapshot["resources"]:
        sheet.append([row[key] for key in fields])
        for cell in sheet[sheet.max_row]:
            cell.data_type = "s"
    sheet.auto_filter.ref = sheet.dimensions
    summary = doc.create_sheet("Snapshot")
    for key in ("provider","account","scope","capturedAt","id"):
        summary.append([key,snapshot[key]])
    summary.column_dimensions["B"].width = 48
    path = Path("cloudtwin-"+snapshot["id"]+".xlsx")
    with path.open("xb") as output:
        doc.save(output)
    return path


# Project selected inventory columns only. Never serialize raw tables, addresses,
# rule bodies, findings evidence, endpoints, tags or provider credentials.
INVENTORY = {
    "subs": ("Subscription", "sub", "state"),
    "vnets": ("Virtual network", "id", "state"),
    "gateways": ("Gateway", "id", "state"),
    "appgws": ("Application gateway", "id", "state"),
    "pes": ("Private endpoint", "id", "status"),
    "paas": ("Managed service", "id", "state"),
    "diag": ("Diagnostics", "id", "status"),
}


def read_inventory(path):
    """Project normalized tables from one completed, operator-selected database."""
    import hashlib
    stamp, _ = read_summary(path)
    rows, subscriptions, missing = [], {}, []
    with closing(sqlite3.connect(path.resolve(strict=True).as_uri()+"?mode=ro", uri=True)) as conn:
        conn.execute("PRAGMA trusted_schema=OFF")
        conn.row_factory = sqlite3.Row
        tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        for table, (kind, identity, status) in INVENTORY.items():
            if table not in tables:
                missing.append(kind)
                continue
            columns = {r[1] for r in conn.execute(f'PRAGMA table_info("{table}")')}
            if "_empty" in columns:
                continue
            if "name" not in columns:
                raise ValueError(f"Unsupported {table} schema.")
            allowed = ("name","sub","sub_name","mg_path","env","location","region","role",
                       "type_label","rg",identity,status)
            fields = ", ".join(f'"{k}"' for k in dict.fromkeys(allowed) if k in columns)
            for raw in conn.execute(f'SELECT {fields} FROM "{table}" LIMIT 5001'):
                if len(rows) >= 5000:
                    raise ValueError("More than 5000 inventory rows. No partial snapshot was saved.")
                r = {k:str(v).strip() for k,v in dict(raw).items() if v is not None and str(v).strip()}
                if any(len(v)>256 or any(ord(c)<32 or ord(c)==127 for c in v)
                       for k,v in r.items() if k!="id"):
                    raise ValueError("Unsupported inventory field. No snapshot saved.")
                if not r.get("name"):
                    raise ValueError("Inventory record missing name.")
                sub = r.get("sub","").lower()
                if table == "subs":
                    subscriptions[sub] = r
                parent = subscriptions.get(sub,{})
                key = r.get(identity) or json.dumps([sub,r.get("sub_name"),r.get("rg"),r["name"]])
                rid = table+"-"+hashlib.sha256(key.lower().encode()).hexdigest()[:32]
                row = dict(id=rid, name=r["name"], type=r.get("type_label",kind),
                           region=r.get("location") or r.get("region") or parent.get("region","Unreported"),
                           state=r.get(status,"Unreported"), category=kind)
                for k,v in {"subscription":parent.get("name") or r.get("sub_name"),
                            "management":parent.get("mg_path") or r.get("mg_path"),
                            "environment":r.get("env") or parent.get("env"),
                            "role":r.get("role") or parent.get("role"),
                            "group":r.get("rg")}.items():
                    if v:
                        row[k] = v
                rows.append(row)
    if not rows or len({r["id"] for r in rows}) != len(rows):
        raise ValueError("Empty or ambiguous inventory. No snapshot was saved.")
    return stamp, rows, missing
