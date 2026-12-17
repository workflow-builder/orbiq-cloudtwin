"""Offline compatibility and local workbook export."""
import datetime
if __package__:
    from . import assessment
else:
    import assessment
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


if __package__:
    from .export_xlsx import workbook
else:
    from export_xlsx import workbook

# Only allowlisted attributes from the selected snapshot. Never serialize raw tables.
INVENTORY = {
    "subs": ("Subscription", "sub", "state"),
    "vnets": ("Virtual network", "id", "state"),
    "gateways": ("Gateway", "id", "state"),
    "appgws": ("Application gateway", "id", "state"),
    "pes": ("Private endpoint", "id", "status"),
    "paas": ("Managed service", "id", "state"),
    "pips": ("Public IP", "id", "alloc"),
    "diag": ("Diagnostics", "id", "status"),
}


def read_profile(path):
    """Read only comparison metadata, never the original collection options."""
    with closing(sqlite3.connect(path.resolve(strict=True).as_uri()+"?mode=ro", uri=True)) as conn:
        conn.execute("PRAGMA trusted_schema=OFF")
        meta = {k: json.loads(v) for k, v in conn.execute(
            "SELECT k,v FROM meta WHERE k IN ('deep','deep_ran','query_version') AND length(v)<128 LIMIT 3")}
    profile = {}
    version = meta.get("query_version")
    if isinstance(version, str) and version.isprintable() and version:
        profile["version"] = version
    detailed = meta.get("deep_ran", meta.get("deep"))
    if isinstance(detailed, bool):
        profile["detailed"] = detailed
    return profile or None


def restore_factors(conn, tables, exposures):
    """Replay a completed database in memory, retaining only confirmed weight names."""
    if "raw_subs" not in tables:
        return
    data = {}
    try:
        for key in assessment.queries.DATASETS:
            if "raw_"+key in tables:
                records = conn.execute(f'SELECT data FROM "raw_{key}" LIMIT 250001')
                data[key] = [json.loads(row[0]) for row in records]
                if len(data[key])>250000:
                    return
        if "raw_deep" in tables:
            data["raw_deep"]=[dict(r) for r in conn.execute("SELECT * FROM raw_deep LIMIT 250001")]
        found={}
        for e in assessment.evaluate(data).exposure:
            # The reference multiplier distinguishes production from all other environments.
            identity=(e["id"],e["mechanism"],e["score"],e["env"]=="prd")
            found.setdefault(identity,set()).add((tuple(e.get("factors",())),e.get("fixedBase")))
        for e in exposures:
            key=(str(e["id"]).lower(),e["mechanism"],e.get("score"),e.get("env")=="prd")
            matches=found.get(key,set())
            if len(matches)==1:
                factors,base=next(iter(matches))
                if factors:
                    e["factors"]=factors
                elif base is not None:
                    e["fixedBase"]=base
    except (sqlite3.Error, KeyError, TypeError, AttributeError, IndexError, ValueError):
        # Earlier database formats still have usable recorded scores.
        return


def read_inventory(path, *, with_review=False):
    """Project normalized tables from one completed, operator-selected database."""
    import hashlib
    stamp, _ = read_summary(path)
    rows, subscriptions, missing = [], {}, []
    networks, links, review, index = {}, [], [], {}
    def digest(table, key):
        return table+"-"+hashlib.sha256(key.lower().encode()).hexdigest()[:32]

    def clean(value):
        return " ".join(str(value or "").split())[:256]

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
                       "type_label","rg",identity,status,"max_sev","hub_family","egress",
                       "n_settings","n_pe","n_vnets","n_subnets","sku","tier","public_access","blob_public","type","default_action","ip_rules")
            allowed += {"pes": ("cross_sub",), "gateways": ("kind",)}.get(table, ())
            fields = ", ".join(f'"{k}"' for k in dict.fromkeys(allowed) if k in columns)
            for raw in conn.execute(f'SELECT {fields} FROM "{table}" LIMIT 250001'):
                if len(rows) >= 250000:
                    raise ValueError("More than 250000 inventory rows. No partial snapshot was saved.")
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
                rid = digest(table, key)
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
                for field, value in {
                    "severity":parent.get("max_sev"), "family":parent.get("hub_family"),
                    "egress":r.get("egress"), "sku":r.get("sku") or r.get("tier"),
                    "access":r.get("public_access"), "settings":r.get("n_settings"),
                    "privateEndpoints":r.get("n_pe"), "subnets":r.get("n_subnets"),
                    "networks":r.get("n_vnets")
                }.items():
                    if value:
                        row[field] = value
                if table == "paas":
                    if r.get("type","").lower()=="microsoft.storage/storageaccounts" and "blob_public" in r:
                        row["blobAccess"]="Allowed" if r["blob_public"].lower() in ("true","1") else "Not flagged"
                    for source,field in [("default_action","defaultAction"),("ip_rules","ipRules")]:
                        if source in r:
                            row[field]=r[source]
                if table != "diag" and r.get("id"):
                    index[r["id"].lower()] = row
                if table == "pes" and r.get("cross_sub","").lower() in ("0","1","true","false"):
                    row["endpointScope"] = ("Cross-subscription" if r["cross_sub"].lower() in ("1","true")
                                            else "Same subscription")
                if table == "gateways" and r.get("kind"):
                    row["type"] = r["kind"]
                if parent and table != "subs":
                    row["owner"] = digest("subs",sub)
                if table == "vnets" and r.get("id"):
                    networks[r["id"].lower()] = row
                rows.append(row)
        if with_review:
            def fields_for(table):
                return {r[1] for r in conn.execute(f'PRAGMA table_info("{table}")')} if table in tables else set()

            # Older databases sometimes have a shorter path in mgs than in subs.
            # Prefer the subscription's full ancestor chain when it is available.
            if {"id","name","path"} <= fields_for("mgs"):
                ancestry = {}
                if {"mg_chain","mg_path"} <= fields_for("subs"):
                    for chain, full in conn.execute("SELECT mg_chain,mg_path FROM subs"):
                        parts = str(full or "").split(" / ")
                        keys = json.loads(chain or "[]")
                        if isinstance(keys,list) and len(keys)==len(parts):
                            for idx,key in enumerate(reversed(keys),1):
                                ancestry[str(key).lower()]=" / ".join(parts[:idx])
                for key, label, full in conn.execute("SELECT id,name,path FROM mgs LIMIT 250001"):
                    if not key or not label:
                        continue
                    rows.append(dict(id=digest("mgs",str(key)),name=clean(label),type="Management group",
                        category="Management group",region="Global",state="Listed",
                        management=ancestry.get(str(key).lower()) or clean(full) or clean(label)))
            # Use only recorded peerings. Do not infer remote inventory from names or IP ranges.
            if {"id","name","family"} <= fields_for("hubs"):
                for nid, name, family in conn.execute("SELECT id,name,family FROM hubs"):
                    row = networks.get(str(nid).lower())
                    if not row and nid and name:
                        # A referenced hub is an explicit record in the input, not a readable VNet.
                        row = dict(id=digest("vnets",str(nid)), name=clean(name),type="Hub",
                                   state="Referenced only", region="Unreported", category="Hub")
                        rows.append(row)
                        # A reference and its analysis row must resolve to the same hub.
                        networks[str(nid).lower()] = row
                        index[str(nid).lower()] = row
                    if row:
                        row["role"] = "hub"
                        if family:
                            row["family"] = clean(family)
            unseen = 0
            if {"vnet","remote_id"} <= fields_for("peerings"):
                seen = set()
                for local, remote in conn.execute("SELECT vnet,remote_id FROM peerings"):
                    left, right = networks.get(str(local).lower()), networks.get(str(remote).lower())
                    if not left or not right:
                        unseen += 1
                        continue
                    if left is right:
                        continue
                    a,b = sorted((left,right), key=lambda r: (r.get("role","").lower()!="hub", r["id"]))
                    pair = (a["id"],b["id"])
                    if pair not in seen:
                        links.append(dict(source=pair[0],target=pair[1],kind="peering"))
                        seen.add(pair)
            elif "_empty" not in fields_for("peerings"):
                missing.append("Peering")
            if unseen:
                review.append(dict(table="Coverage",name="Peerings with unavailable endpoints",count=unseen))
            # Completed reviews have resource identity. Retain grouped fallback only for older files.
            detailed=set()
            def select_fields(table, keys):
                cols=fields_for(table)
                sql=", ".join('"'+k+'"' for k in keys if k in cols)
                return [dict(r) for r in conn.execute(f'SELECT {sql} FROM "{table}" LIMIT 250001')]
            owners={key:digest("subs",key) for key in subscriptions}
            def related(table, keys):
                return select_fields(table,keys) if "id" in fields_for(table) else []
            # Use canonical hub order and declared VNet → hub associations in completed files.
            # Keep identifiers pseudonymous for references, just as for inventory records.
            if {"id","n_spokes","readable","location","er"} <= fields_for("hubs"):
                for order,h in enumerate(sorted(select_fields("hubs",("id","n_spokes","readable","location","er")),key=lambda h:h["id"])):
                    r=networks.get(h["id"].lower())
                    if r:
                        review.append(dict(table="Hubs",name=r["name"],count=1,hubId=r["id"],
                            family=r.get("family") or "Unclassified",hubOrder=str(order),
                            region=clean(h.get("location")) or "Unreported",spokes=str(int(h["n_spokes"])),
                            er="Yes" if h["er"] else "No",state="Readable" if h["readable"] else "Inferred"))
            if {"id","hub"} <= fields_for("vnets"):
                for v in select_fields("vnets",("id","hub","n_peerings","n_workload_subnets","n_subnets_no_nsg","use_remote_gw","egress_detail")):
                    r=networks.get(v["id"].lower())
                    hub=networks.get(str(v.get("hub") or "").lower())
                    if r:
                        if hub:
                            r.update(hubId=hub["id"],hub_name=hub["name"])
                        for k in ("n_peerings","n_workload_subnets","n_subnets_no_nsg","use_remote_gw","egress_detail"):
                            if v.get(k) is not None and clean(v[k]):
                                r[k]=clean(v[k])
            if {"sub","env_src","score","exposure_rating"} <= fields_for("subs"):
                for r in select_fields("subs",("sub","name","env_src","env","score","exposure_rating","max_sev","role","region","hub_family","egress")):
                    item=dict(table="Subscription risk",name=clean(r["name"]),count=1,owner=owners[str(r["sub"]).lower()],score=str(int(r["score"] or 0)))
                    for key,value in (("env_src","env_src"),("environment","env"),("severity","max_sev"),("role","role"),("region","region"),("rating","exposure_rating"),("family","hub_family"),("egress","egress")):
                        if r.get(value) and clean(r[value]):
                            item[key]=clean(r[value])
                    review.append(item)
            if {"vnet","remote_id","state","cls"} <= fields_for("peerings"):
                for p in select_fields("peerings",("vnet","remote_id","cls","state","flags","sync","remote_readable","gw_transit","use_remote_gw","fwd")):
                    left=networks.get(str(p["vnet"]).lower())
                    right=networks.get(str(p["remote_id"]).lower())
                    if not left or not p["remote_id"]:
                        continue
                    item=dict(table="Peerings",count=1,resourceId=left["id"],name=left["name"],
                              remoteId=digest("vnets",p["remote_id"]),resource=right["name"] if right else "Unreadable",
                              state=clean(p["state"] or "Unknown"),category=clean(p["cls"] or "Unknown"))
                    if left.get("owner"):
                        item["owner"]=left["owner"]
                    if right and right.get("owner"):
                        item["targetOwner"]=right["owner"]
                    for k in ("flags","sync","remote_readable","gw_transit","use_remote_gw","fwd"):
                        if p.get(k) is not None and clean(p[k]):
                            item[k]=clean(p[k])
                    review.append(item)
            # Imported identities stay hashed, including network references.
            for rid,row in index.items():
                if row.get("category")=="Virtual network":
                    row.update(network=row["name"],networkId=row["id"])
            if "raw_subnets" in tables and "data" in fields_for("raw_subnets"):
                for record, in conn.execute("SELECT data FROM raw_subnets LIMIT 250001"):
                    subnet=json.loads(record)
                    parent=index.get(str(subnet.get("vnetId") or "").lower())
                    sid=str(subnet.get("id") or "").lower()
                    if not parent or not sid or sid in index or not subnet.get("name"):
                        continue
                    item={k:parent[k] for k in ("owner","subscription","group","region","management","environment") if k in parent}
                    item.update(id=digest("subnets",sid),name=clean(subnet["name"]),type="Subnet",category="Subnet",
                                network=parent["name"],networkId=parent["id"],subnet=clean(subnet["name"]),state="Recorded")
                    rows.append(item)
                    index[sid]=item
            if "raw_pes" in tables and "data" in fields_for("raw_pes"):
                for record, in conn.execute("SELECT data FROM raw_pes LIMIT 250001"):
                    pe=json.loads(record)
                    item=index.get(str(pe.get("id") or "").lower())
                    subnet=index.get(str(pe.get("subnet") or "").lower())
                    if item and subnet and subnet.get("subnet"):
                        item.update(network=subnet["network"],networkId=subnet["networkId"],subnet=subnet["subnet"])
            assessment.relationships(index,related("paas",("id","type","hostnames","fqdn")),
                related("appgws",("id","hosts","backends")),related("pes",("id","target")),links)
            if {"id","name","type","sub","mechanism"} <= fields_for("exposure"):
                exposures=select_fields("exposure",("id","key","name","type","sub","category","env","rating","score","confidence","code","mechanism","protection","entry","ports","detail"))
                for e in exposures:
                    rid=str(e["id"]).lower()
                    if not rid or rid in index:
                        continue
                    sub=str(e["sub"]).lower()
                    parent=subscriptions.get(sub,{})
                    row=dict(id=digest("exposure",rid),name=clean(e["name"]) or "Unreported",
                             type=clean(e["type"]) or "Unclassified",region=parent.get("region","Unreported"),
                             state="Recorded in review",category="Network service")
                    if sub in owners:
                        row.update(owner=owners[sub],subscription=parent["name"])
                    for k,v in (("management",parent.get("mg_path")),("environment",parent.get("env"))):
                        if v:
                            row[k]=v
                    rows.append(row)
                    index[rid]=row
                restore_factors(conn,tables,exposures)
                assessment.project(review,index,owners,exposures,[])
                detailed.add("exposure")
                review.append(dict(table="Coverage",name="Azure configuration review",category="Imported review",count=1))
            if {"resource","resource_name","code","sub"} <= fields_for("findings"):
                findings=select_fields("findings",("resource","resource_name","code","severity","confidence","env","sub","fid","first_seen","new","evidence"))
                # NSGs can have a finding without being in a standalone inventory table.
                for f in findings:
                    rid=str(f["resource"] or "").lower()
                    if not rid or rid in index:
                        continue
                    sub=str(f["sub"]).lower()
                    parent=subscriptions.get(sub,{})
                    kind="Network security group" if f["code"] in ("EXP-001","EXP-002") else "Reviewed resource"
                    row=dict(id=digest("finding",rid),name=clean(f["resource_name"]) or kind,
                             type=kind,region=parent.get("region","Unreported"),state="Recorded in review",category=kind)
                    if sub in owners:
                        row.update(owner=owners[sub],subscription=parent["name"])
                    for k,v in (("management",parent.get("mg_path")),("environment",parent.get("env"))):
                        if v:
                            row[k]=v
                    rows.append(row)
                    index[rid]=row
                assessment.project(review,index,owners,[],findings)
                detailed.add("findings")
            if len(review)>250000:
                raise ValueError("Too many review records.")
            prior=set(index)
            detailed.update(assessment.facts.enrich_import(conn,index,owners,review,fields_for,select_fields))
            rows.extend(item for key,item in index.items() if key not in prior)
            # Grouped fallback for older schemas.
            for table, title, dims in [
                ("findings","Findings",("sub","severity","code")),
                ("exposure","Public exposure",("sub","type","category","env","rating","confidence","code")),
                ("nsg_rules","NSG rules",("sub","direction","access")),
                ("nvas","NVA next hops",("family","region")),
                ("coverage","Coverage",("area",)),
            ]:
                if table in detailed:
                    continue
                cols = fields_for(table)
                if not cols:
                    missing.append(title)
                    continue
                if "_empty" in cols:
                    continue
                groups = [k for k in dims if k in cols]
                clause = ", ".join('"'+k+'"' for k in groups)
                count = 'SUM("count")' if table=="coverage" and "count" in cols else 'COUNT(*)'
                count += " AS total"
                if table=="exposure" and "score" in cols:
                    numeric = "CASE WHEN typeof(score) IN ('real','integer') THEN score END"
                    count += f", MIN({numeric}) AS low_score, MAX({numeric}) AS high_score"
                sql = f'SELECT {count}' + (', '+clause if clause else '') + f' FROM "{table}"'
                if clause:
                    sql += ' GROUP BY '+clause
                for raw in conn.execute(sql):
                    record = dict(raw)
                    n = int(record.pop("total") or 0)
                    if n<=0:
                        continue
                    sub = str(record.pop("sub","")).lower()
                    title_text = " · ".join(clean(v) for v in record.values() if v)
                    item = dict(table=title, name=clean(title_text) or title, count=n)
                    if table == "exposure":
                        item["name"] = clean(record.get("type")) or "Unclassified"
                        for key in ("category","env","rating","confidence","code"):
                            if clean(record.get(key)):
                                item["environment" if key=="env" else key] = clean(record[key])
                        low, high = record.get("low_score"), record.get("high_score")
                        if low is not None:
                            item["score"] = str(low) if low == high else f"{low}–{high}"
                    if sub:
                        item["owner"] = digest("subs", sub)
                    review.append(item)
                    if len(review)>250000:
                        raise ValueError("Too many audit groups. No partial snapshot was saved.")
    if len(rows) > 250000:
        raise ValueError("Too many inventory records.")
    if not rows or len({r["id"] for r in rows}) != len(rows):
        raise ValueError("Empty or ambiguous inventory. No snapshot was saved.")
    if with_review:
        return stamp, rows, missing, (None if "Peering" in missing else links), review
    return stamp, rows, missing


def compare_rows(old, new):
    """Compare only the same inventory series. Absence is not proof of deletion."""
    if any(old[k] != new[k] for k in ("account", "provider", "scope")):
        raise ValueError("Select two snapshots from the same source.")
    a, b = old.get("collection",{}), new.get("collection",{})
    def differs(key):
        return key in a and key in b and a[key] != b[key]
    def services(snapshot):
        return {r["type"] for r in snapshot["resources"] if r.get("category") == "Managed service"}
    excluded = services(old) ^ services(new) if differs("version") else set()
    def comparable(snapshot):
        for r in snapshot["resources"]:
            if r.get("category") == "Diagnostics" and differs("detailed"):
                continue
            if r.get("category") == "Managed service" and r["type"] in excluded:
                continue
            yield r
    prior = {r["id"]: r for r in comparable(old)}
    def parents(snapshot):
        return {r["id"]: r for r in snapshot["resources"] if r.get("category") in ("Subscription","Account","Project")}
    earlier, later = parents(old), parents(new)
    inherited = {"subscription","management","environment","severity","family","role"}
    for row in comparable(new):
        previous = prior.pop(row["id"], None)
        if previous is None:
            if row.get("category",row["type"]) not in old.get("missing", []):
                yield row["name"], "Newly visible", "", row["type"], row["id"]
        else:
            for k in sorted(set(row) | set(previous)):
                # An inherited field change belongs on the subscription once.
                owner = row.get("owner")
                if k in ("owner","basis") or (k in inherited and owner and owner == previous.get("owner")
                        and owner in earlier and owner in later
                        and earlier[owner].get(k) == previous.get(k)
                        and later[owner].get(k) == row.get(k)):
                    continue
                if row.get(k) != previous.get(k):
                    yield row["name"], k, previous.get(k,""), row.get(k,""), row["id"]
    for row in prior.values():
        if row.get("category",row["type"]) not in new.get("missing", []):
            yield row["name"], "No longer visible", row["type"], "", row["id"]
    if "connections" in old and "connections" in new:
        def edges(snapshot):
            return {(c["source"],c["target"],c["kind"]) for c in snapshot["connections"]}
        before, after = edges(old), edges(new)
        names = {r["id"]:r["name"] for snap in (old,new) for r in snap["resources"]}
        for a,b,kind in sorted(before ^ after):
            added = (a,b,kind) in after
            yield names[a], "Declared "+kind, "" if added else names[b], names[b] if added else "", a


def write_diff(old, new, network=None):
    import csv
    def safe(value):
        value = str(value)
        return "'"+value if value.lstrip().startswith(("=", "+", "-", "@")) else value
    output = Path("exports")
    output.mkdir(exist_ok=True,mode=0o700)
    path = output / ("CloudTwin_"+old["id"]+"_"+new["id"]+".csv")
    if network is None:
        header = ["Resource","Field","Before","After","ID"]
        changes = list(compare_rows(old,new))
    else:
        header = ["Resource","Type","Change","Field","Before","After","Meaning","ID"]
        keys = ("name","type","change","fields","before","after","meaning","id")
        changes = [[row.get(key,"") for key in keys] for row in network]
    with path.open("x",encoding="utf-8",newline="") as f:
        writer = csv.writer(f)
        writer.writerow(header)
        writer.writerows([safe(value) for value in row] for row in changes)
    return len(changes),path


NETWORK_METRICS = (
    'Critical findings',
    'High findings',
    'Exposure items rated Critical/High',
    'PaaS open to all networks (EXP-004)',
    'NSGs with management ports open to Internet (EXP-001)',
    'VMs with a public IP (EXP-003)',
    'VNets with workload subnets egressing directly (NET-006)',
    'Hub-bypass peerings (NET-001)',
    'Cross-tenant links (NET-003 + high EXP-008)',
    'Gateways in spokes (NET-005)',
    'Orphaned public IPs (EXP-007)',
    'VNets with workload subnets lacking an NSG (NET-008)',
    'Public App Gateways not in WAF Prevention (EXP-006)',
)

def metrics(snapshot):
    rows = snapshot["resources"]
    totals = {"Records":len(rows), "Resource types":len({r["type"] for r in rows}),
              "Reported regions":len({r["region"] for r in rows if r["region"]!="Unreported"}),
              "Unreported state":sum(r["state"]=="Unreported" for r in rows)}
    review = snapshot.get("review",[])
    if not any(r["table"] in ("Public exposure","Subscription risk","Findings","Log coverage") for r in review):
        return totals
    codes = ("EXP-004","EXP-001","EXP-003","NET-006","NET-001","NET-003","NET-005","EXP-007","NET-008","EXP-006")
    counts = [0]*len(NETWORK_METRICS)
    checked = {}
    for i,r in enumerate(review):
        rating, count = r.get("rating"), r.get("count",1)
        if r["table"]=="Log coverage" and r.get("state")=="ok":
            checked[r.get("resourceId") or i] = int(r.get("settings") or 0)>0
        if r["table"]=="Public exposure" and rating in ("Critical","High"):
            counts[2]+=count
        if r["table"]!="Findings":
            continue
        if rating in ("Critical","High"):
            counts[0 if rating=="Critical" else 1]+=count
        code = r.get("code")
        if code=="EXP-008" and rating=="High":
            code="NET-003"
        if code in codes:
            counts[3+codes.index(code)]+=count
    totals.update(zip(NETWORK_METRICS,counts))
    if checked:
        totals["Checked resources with diagnostic settings (%)"]=round(100*sum(checked.values())/len(checked),1)
    return totals


def kpi_rows(snapshot, baseline=None):
    if baseline and any(baseline[k]!=snapshot[k] for k in ("account","provider","scope")):
        raise ValueError("Choose a baseline from the same source.")
    previous = metrics(baseline) if baseline else {}
    for title,now in metrics(snapshot).items():
        then = previous.get(title)
        yield title,now,then if then is not None else "—",round(now-then,1) if then is not None else "—"


def kpi(snapshot, baseline=None):
    print("| Metric | Current | Baseline | Change |\n| --- | ---: | ---: | ---: |")
    for title,now,then,delta in kpi_rows(snapshot,baseline):
        print("|",title,"|",now,"|",then,"|",delta,"|")
