"""Indexed, read-only views over immutable CloudTwin snapshots."""
from collections import defaultdict, Counter
import json
import re
import uuid
import threading
if __package__:
    from . import graph, analyze, assessment
else:
    import graph, analyze, assessment

OWNERS = {"Subscription", "Account", "Project"}
NETWORKS = {"virtual network", "vnet", "vpc", "vpc network", "microsoft.network/virtualnetworks",
            "aws::ec2::vpc", "compute.googleapis.com/network"}
GRAPH = ("Owners", "Referenced hub", "Subscription risk", "Networks", "Hubs", "Peerings", "Peering links",
         "Next hops", "Gateways", "Egress", "Public exposure", "Endpoints", "Findings")
RANK = {"Critical": 4, "High": 3, "Medium": 2, "Low": 1}


def schema(conn):
    for stmt in (
        """CREATE TABLE IF NOT EXISTS view_rows (
            sid TEXT, section TEXT, n INTEGER, kind TEXT, owner TEXT, peer TEXT, rid TEXT,
            target TEXT, body TEXT, PRIMARY KEY(sid,section,n))""",
        "CREATE INDEX IF NOT EXISTS by_scope ON view_rows(sid,owner,section,n)",
        "CREATE INDEX IF NOT EXISTS by_type ON view_rows(sid,kind,n)",
        "CREATE INDEX IF NOT EXISTS by_id ON view_rows(sid,section,rid)",
        "CREATE INDEX IF NOT EXISTS by_target ON view_rows(sid,section,target)",
        "CREATE TABLE IF NOT EXISTS view_meta(sid TEXT PRIMARY KEY, account TEXT, provider TEXT, scope TEXT)",
        """CREATE TRIGGER IF NOT EXISTS forget_view AFTER DELETE ON snapshots BEGIN
        DELETE FROM view_rows WHERE sid=OLD.id; DELETE FROM view_meta WHERE sid=OLD.id; END""",
    ):
        conn.execute(stmt)


def category(row):
    if row.get("category") in OWNERS:
        return "Owners"
    if row.get("category")=="Public IP" or row["type"].lower()=="microsoft.network/publicipaddresses":
        return "Public IPs"
    if row.get("category") == "Hub":
        return "Referenced hub"
    if row["type"].lower() in NETWORKS or row.get("category") == "Virtual network":
        return "Networks"
    if row.get("endpointScope") or row.get("category") == "Private endpoint":
        return "Endpoints"
    if row.get("category") == "Subnet" or row["type"].lower().split("/")[-1] in ("subnets", "subnet", "subnetwork"):
        return "Subnets"
    if row["type"].lower() == "microsoft.operationalinsights/workspaces":
        return "Workspaces"
    if row.get("category") == "Managed service":
        return "Managed services"
    return "Inventory"


def index(conn, snap):
    sid, account = snap["id"], snap["account"]
    owners = {}
    def records():
        for i, r in enumerate(snap["resources"]):
            kind = category(r)
            sub = r.get("owner") or (r["id"] if kind == "Owners" else account)
            owners[r["id"]] = sub
            yield "Resources", i, kind, sub, "", r["id"], "", r
        for i, r in enumerate(snap.get("review", ())):
            rid = r.get("resourceId", "")
            yield r["table"], i, r["table"], owners.get(rid) or r.get("owner", account), "", rid, "", r
        for i, r in enumerate(snap.get("connections", ())):
            a, b = r["source"], r["target"]
            yield "Connections", i, "Peering links" if r["kind"] == "peering" else "Links", owners.get(a), owners.get(b), a, b, r
        for i, r in enumerate(snap.get("activity", {}).get("events", ())):
            rid = r["resourceId"]
            yield "Activity", i, "Activity", owners.get(rid, account), "", rid, "", r
    conn.executemany("INSERT INTO view_rows VALUES(?,?,?,?,?,?,?,?,?)",
                     ((sid, *rec[:-1], json.dumps(rec[-1], separators=(",", ":"), sort_keys=True))
                      for rec in records()))
    conn.execute("INSERT INTO view_meta VALUES(?,?,?,?)", (sid, account, snap["provider"], snap["scope"]))


def ensure(conn, sid):
    def meta():
        return conn.execute("SELECT account,provider,scope FROM view_meta WHERE sid=?", (sid,)).fetchone()
    found = meta()
    if not found:
        with conn:
            conn.execute("BEGIN IMMEDIATE")
            if not meta():
                row = conn.execute("SELECT payload FROM snapshots WHERE id=?", (sid,)).fetchone()
                if not row:
                    raise KeyError(sid)
                index(conn, json.loads(row[0]))
        found = meta()
    return found


class Model:
    """Only the relationships and rollups used by the graph. Inventory remains in SQLite."""
    def __init__(self, conn, sid, account):
        self.meta = {}
        self.subs, self.hubs, self.vnets, self.nvas = {}, {}, {}, {}
        self.vnets_by_sub, self.exp_by_sub = defaultdict(list), defaultdict(list)
        self.peerings, self.gateways = [], []
        self.direct, self.pe_pairs, self.pe_ext = Counter(), Counter(), Counter()
        self.egress_ips = defaultdict(Counter)
        legacy, risks, endpoints, findings = [], {}, [], Counter()
        sql = "SELECT kind,owner,body FROM view_rows WHERE sid=? AND kind IN ("+",".join("?" for _ in GRAPH)+")"
        # v0.13 imports indexed referenced hubs as unowned inventory.
        sql += " UNION ALL SELECT 'Referenced hub',owner,body FROM view_rows WHERE sid=? AND owner=? AND kind='Inventory' AND json_extract(body,'$.category')='Hub'"
        for kind, sub, body in conn.execute(sql, (sid, *GRAPH, sid, account)):
            r = json.loads(body)
            if kind == "Owners":
                self.subs[sub] = self.subscription(r, sub)
            elif kind == "Subscription risk":
                risks[sub] = r
            elif kind == "Findings":
                findings[sub] += r["count"]
                findings[sub,r.get("rating","")] += r["count"]
                if RANK.get(r.get("rating"), 0) > RANK.get(findings[sub,"sev"], 0):
                    findings[sub,"sev"] = r["rating"]
            elif kind == "Referenced hub" and r["id"] not in self.hubs:
                self.hubs[r["id"]] = dict(name=r["name"], family=r.get("family",""), location=r["region"],
                                           n_spokes=0, er=False, gateways="", readable=False)
            elif kind == "Hubs":
                self.hubs[r["hubId"]] = dict(order=int(r.get("hubOrder",0)), name=r["name"], family=r.get("family", ""), location=r.get("region", ""),
                    n_spokes=int(r.get("spokes", 0)), er=(r["er"]=="Yes" if "er" in r else bool(r.get("gateway"))), gateways=r.get("gateway", ""), readable=r.get("state")=="Readable")
            elif kind == "Networks":
                v = dict(id=r["id"], name=r["name"], sub=sub, role=r.get("role", ""), hub=r.get("hubId", ""),
                         prefixes=r.get("prefixes", ""), egress=r.get("egress",""), n_subnets=r.get("subnets","?"), n_subnets_no_nsg=r.get("n_subnets_no_nsg","?"), region=r.get("region",""), env=r.get("environment",""))
                self.vnets[r["id"]] = v
                self.vnets_by_sub[sub].append(v)
                if v["role"] == "hub" and r["id"] not in self.hubs:
                    self.hubs[r["id"]] = dict(name=v["name"], family=r.get("family",""), location=r["region"],
                                               n_spokes=0, er=False, gateways="", readable=True)
            elif kind == "Peerings":
                self.peerings.append(dict(id=r["resourceId"]+"|"+r["remoteId"], vnet=r["resourceId"], vnet_name=r["name"],
                    sub=sub, remote_id=r["remoteId"], remote_sub=r.get("targetOwner"), remote_name=r.get("resource","Unreadable"),
                    remote_tenant=r.get("targetTenant"), cls=r["category"], flags=r.get("flags",""), state=r.get("state","Unknown")))
            elif kind == "Peering links":
                legacy.append(r)
            elif kind == "Gateways":
                self.gateways.append(dict(name=r["name"], kind=r.get("category"), sub=sub,
                    in_spoke=r.get("role") in ("isolated","peered-no-hub","spoke"), detail=r.get("gateway","")))
                if r.get("hubId") in self.hubs and r.get("gateway"):
                    self.hubs[r["hubId"]]["gateways"] = r["gateway"]
            elif kind == "Next hops":
                self.nvas[r["name"]] = dict(hub=r.get("hubId"), method=r.get("category",""), n_subnets=r.get("subnets",""))
            elif kind == "Egress":
                if r["name"] == "direct-internet":
                    self.direct[sub] += r["count"]
                elif r.get("entry") and r["name"] in ("other-hub-nva","spoke-nva","nva-unmapped"):
                    self.egress_ips[sub][r["entry"]] += r["count"]
            elif kind == "Endpoints" and r.get("endpointScope") == "Cross-subscription" and r.get("targetOwner"):
                endpoints.append((sub,r["targetOwner"],r.get("targetTenant","unknown"),r.get("flags")))
            elif kind == "Public exposure" and r.get("mechanism") not in ("Infrastructure public IP","PaaS public-vnet-only"):
                self.exp_by_sub[sub].append(dict(type=r["name"], name=r.get("resource",r["name"]),
                    category=r.get("category",""), mechanism=r.get("mechanism",""), rating=r["rating"] if r.get("rating") in RANK else ""))
        if not self.subs:
            self.subs[account] = self.subscription({}, account)
        # Azure snapshots captured before 0.13 have no hub, peering or risk facts, so the hub column stays empty.
        self.legacy = bool(self.vnets) and not (risks or self.peerings or self.hubs)
        for sub, target, tenant, flag in endpoints:
            if target in self.subs:
                self.pe_pairs[sub,target] += 1
            else:
                self.pe_ext[sub,target,tenant if flag else "unknown"] += 1
        for n in self.nvas.values():
            n["hub_name"] = self.hubs.get(n["hub"],{}).get("name","")
        known = {(p["vnet"], p["remote_id"]) for p in self.peerings}
        for p in self.peerings:
            if p["cls"] == "spoke-hub" and p["vnet"] in self.vnets and p["remote_id"] in self.hubs:
                v = self.vnets[p["vnet"]]
                v["hub"] = v["hub"] or p["remote_id"]
        for l in legacy:
            a, b = l["source"], l["target"]
            if (a,b) in known or (b,a) in known:
                continue
            if a in self.hubs and b not in self.hubs:
                a,b = b,a
            if a not in self.vnets or (b not in self.vnets and b not in self.hubs):
                continue
            v, w = self.vnets[a], self.vnets.get(b) or dict(self.hubs[b], sub="")
            if b in self.hubs and a not in self.hubs:
                v["hub"] = v["hub"] or b
                if "order" not in self.hubs[b]:
                    self.hubs[b]["n_spokes"] += 1
            known.add((a,b))
            self.peerings.append(dict(id=a+"|"+b, sub=v["sub"], vnet=a, vnet_name=v["name"], remote_id=b,
                remote_name=w["name"], remote_sub=w["sub"], remote_tenant="", state="Unknown", flags="State not recorded",
                cls=("hub" if a in self.hubs else "spoke")+"-"+("hub" if b in self.hubs else "spoke")))
        tokens = assessment.config()["environment_tokens"]
        for sub, s in self.subs.items():
            vs, risk = self.vnets_by_sub[sub], risks.get(sub,{})
            ids = sorted({v["hub"] for v in vs if v["role"] != "hub" and v["hub"] in self.hubs}, key=lambda h:(self.hubs[h].get("order",0),h))
            recorded = next((e for e in [risk.get("environment"),s["env"],*(v["env"] for v in vs)] if e and e!="unknown"), "")
            env, src = analyze.infer_environment(s["name"], {}, s["mg_path"], tokens)
            if risk.get("env_src"):
                env, src = risk.get("environment","unknown"), risk["env_src"]
            elif recorded and (src!="name" or risk.get("environment")==recorded):
                env, src = recorded, src if env==recorded else "recorded"
            region = Counter(v["region"] for v in vs if v["region"]).most_common(1)
            roles = {v["role"] for v in vs}
            role = next((k for k in ("hub","spoke","peered-no-hub","isolated") if k in roles),"no-vnet" if not vs else "")
            s.update(n_exp=len(self.exp_by_sub[sub]),env_src=src, n_critical=findings[sub,"Critical"], n_high=findings[sub,"High"],
                     prefixes=", ".join(v["prefixes"] for v in vs if v["prefixes"])[:300],
                     n_public=sum(e["category"]=="network" for e in self.exp_by_sub[sub]),
                     n_paas_public=sum(e["category"]=="paas" for e in self.exp_by_sub[sub]),
                     exposure_rating=s["exposure_rating"] or risk.get("rating",""),
                     hub_ids=ids, hubs=", ".join(self.hubs[h]["name"] for h in ids), n_vnets=len(vs),
                     env=env, role=risk.get("role") or s["role"] or role,
                     region=risk.get("region") or (region[0][0] if region else "" if s["region"]=="Global" else s["region"]),
                     hub_family=risk.get("family",s["hub_family"]), egress=risk.get("egress",s["egress"]),
                     n_findings=findings[sub], max_sev=risk.get("severity") or findings[sub,"sev"] or s["max_sev"],
                     score=s["score"] or int(risk.get("score","0")))
            s["app"] = graph.app_stem(s)
        self.risks = sorted(self.subs, key=lambda k: (-self.subs[k]["score"], -RANK.get(self.subs[k]["max_sev"],0), self.subs[k]["name"]))

    @staticmethod
    def subscription(r, key):
        path = r.get("management","")
        sev = r.get("severity","")
        return dict(sub=key, name=r.get("name",key), state=r.get("state",""), exposure_rating=r.get("exposure",""), mg_path=path, mg_name=path.split(" / ")[-1], env=r.get("environment","unknown"),
                    role=r.get("role",""), hub_family=r.get("family",""), region=r.get("region",""), egress=r.get("egress",""),
                    max_sev=sev if sev in RANK else "", score=int(r.get("exposureScore",0)))

    def primary_hub(self, sub):
        return (self.subs.get(sub,{}).get("hub_ids") or [""])[0]

def scope_filter(branches):
    if not branches:
        return "", ()
    data = json.dumps(branches)
    return (" AND (section IN ('Coverage','Hubs','Next hops','NVA next hops') "
            "OR (kind='Endpoints' AND json_extract(body,'$.targetOwner') IN (SELECT value FROM json_each(?))) "
            "OR (owner IN (SELECT value FROM json_each(?)) "
            "AND (section!='Connections' OR peer IN (SELECT value FROM json_each(?)))))", (data,data,data))


def counts(conn, sid, branches):
    clause, args = scope_filter(branches)
    out = Counter()
    for section, kind, n in conn.execute("SELECT section,kind,count(*) FROM view_rows WHERE sid=?"+clause+
                                         " GROUP BY section,kind", (sid, *args)):
        out[section] += n
        if section == "Resources" and kind not in ("Inventory","Owners","Referenced hub"):
            out[kind] += n
    return out


def drift_sql(sid, base):
    # Match the immutable IDs. Query only the requested fields, never either snapshot document.
    sql = """SELECT a.owner,a.rid,a.body,b.body AS prior,
             CASE WHEN b.rid IS NULL THEN 'Added' ELSE 'Changed' END AS change
             FROM view_rows a LEFT JOIN view_rows b ON b.sid=? AND b.section='Resources' AND b.rid=a.rid
             WHERE a.sid=? AND a.section='Resources' AND (b.rid IS NULL OR b.body!=a.body)
             UNION ALL SELECT a.owner,a.rid,a.body,NULL,'Removed' FROM view_rows a
             WHERE a.sid=? AND a.section='Resources' AND NOT EXISTS
             (SELECT 1 FROM view_rows b WHERE b.sid=? AND b.section='Resources' AND b.rid=a.rid)"""
    return sql, (base,sid,base,sid)


# The hosted query uses the same identity and comparison fields.
REVIEW_DRIFT = assessment.config("review-drift.json")


def review_drift(conn, sid, base):
    """Compare review records, retaining duplicates and isolating subscription owners."""
    def load(snap):
        out = {}
        occurrences = Counter()
        for section, owner, body in conn.execute(
                "SELECT section,owner,body FROM view_rows WHERE sid=? AND section IN (%s) ORDER BY section,n"
                % ",".join("?"*len(REVIEW_DRIFT)), (snap,*REVIEW_DRIFT)):
            r = json.loads(body)
            key = (section, owner, *(str(r.get(k, "")) for k in REVIEW_DRIFT[section]["keys"]))
            occurrences[key] += 1
            out[key, occurrences[key]] = (section, owner, r)
        return out
    old, new = load(base), load(sid)
    rows, removed, added = [], [], set()
    def emit(change, section, owner, r, fields="", before="", after=""):
        spec = REVIEW_DRIFT[section]
        label = spec["label"]
        if section == "Peerings":
            name = f"{r.get('name','')} -> {r.get('resource','')}"
        elif section == "Findings":
            name = f"{r.get('code','')} {r.get('name','')}: {r.get('resource','')}".strip()
        elif section == "NSG rules" and r.get("rule"):
            name = f"{r['name']} / {r['rule']}"
        else:
            name = r.get("resource") or r.get("name", "")
        shown = {"Added":"Opened", "Removed":"Closed"}.get(change, change) if section=="Findings" else change
        row = dict(change=shown, type=label, name=name, owner=owner, fields=fields, before=before, after=after,
                   id=r.get("resourceId") or r.get("hubId") or "", rating=r.get("rating", ""),
                   meaning=spec.get(change.lower(), "Recorded configuration changed."))
        if r.get("subscription"):
            row["subscription"] = r["subscription"]
        rows.append(row)

    for key, item in new.items():
        section, owner, r = item
        if key not in old:
            emit("Added", *item)
            if section == "Peerings" and r.get("resourceId") and r.get("remoteId"):
                added.add(r["resourceId"]+"|"+r["remoteId"])
            continue
        o = old[key][2]
        diff = [f for f in REVIEW_DRIFT[section]["fields"] if str(o.get(f, "")) != str(r.get(f, ""))]
        if diff:
            emit("Changed", section, owner, r, ", ".join(diff),
                 " · ".join(f"{f} = {o.get(f, '—')}" for f in diff), " · ".join(f"{f} = {r.get(f, '—')}" for f in diff))
    for key, item in old.items():
        if key in new:
            continue
        section, owner, r = item
        emit("Removed", *item)
        if section == "Peerings" and r.get("resourceId") and r.get("remoteId"):
            removed.append(dict(sub=owner, vnet=r["resourceId"], vnet_name=r["name"],
                                remote_id=r["remoteId"], remote_name=r.get("resource","")))
    order = {"Added":0,"Opened":0,"Changed":1,"Removed":2,"Closed":2}
    rows.sort(key=lambda r: (order[r["change"]], r["type"], r["name"]))
    return rows, removed, added


def metric_rows(conn, sid, branches):
    clause,args = scope_filter(list(branches))
    sql = """SELECT section, json_extract(body,'$.rating'),json_extract(body,'$.code'),
                    json_extract(body,'$.state'),json_extract(body,'$.settings'),
                    CASE WHEN section='Log coverage' THEN count(DISTINCT rid)
                         ELSE sum(json_extract(body,'$.count')) END
             FROM view_rows WHERE sid=? AND section IN ('Findings','Public exposure','Log coverage')"""
    return dict(groups=[dict(table=t,rating=r,code=c,state=s,settings=n,count=v)
                        for t,r,c,s,n,v in conn.execute(sql+clause+" GROUP BY 1,2,3,4,5",(sid,*args))])


def table(conn, sid, base, branches, req, model, review="[]"):
    name = req["table"]
    offset = req.get("offset", 0)
    term = req.get("search","").strip().lower()
    if not isinstance(name,str) or len(term)>512 or type(offset) is not int or not 0<=offset<=1000000:
        raise ValueError("Bad page")
    take = req.get("take",100)
    filters = req.get("where",{})
    sort = req.get("sort","")
    if (type(take) is not int or not 1<=take<=500 or not isinstance(filters,dict) or len(filters)>64
            or any(not isinstance(v,str) or len(v)>512 for v in filters.values())
            or any(not re.fullmatch("[a-zA-Z][a-zA-Z0-9_]{0,60}",k) for k in [*filters,*([sort] if sort else [])])):
        raise ValueError("Invalid column")
    if name == "Risk":
        ids = [k for k in model.risks if (not branches or k in branches) and
               (not term or term in (model.subs[k]["name"]+" "+k).lower())]
        return dict(rows=[{k:v for k,v in model.subs[key].items() if k!="hub_ids"} for key in ids[offset:offset+take]], total=len(ids))
    if name == "Drift" and base:
        sql, args = drift_sql(sid,base)
        # Sort, filter and page inventory and review changes together. The compact
        # review delta is cached per viewer, never the full pair of snapshots.
        sql = ("SELECT body,change,prior FROM (SELECT *, 0 AS part FROM (" + sql + ") "
               "UNION ALL SELECT json_extract(value,'$.owner'),key,value,NULL,"
               "json_extract(value,'$.change'),1 FROM json_each(?)) WHERE 1=1")
        args += (review,)
        if branches:
            sql += " AND owner IN (SELECT value FROM json_each(?))"
            args += (json.dumps(list(branches)),)
    else:
        column = "kind" if name in ("Networks","Endpoints","Subnets","Workspaces","Managed services","Public IPs") else "section"
        clause, scope = scope_filter(list(branches))
        if name == "Review rows":
            sql = "SELECT body,NULL,NULL FROM view_rows WHERE sid=? AND section NOT IN ('Resources','Connections','Activity')"+clause
            args = (sid,*scope)
        else:
            sql = f"SELECT body,NULL,NULL FROM view_rows WHERE sid=? AND {column}=?"+clause
            args = (sid,name,*scope)
    if term:
        sql += " AND instr(lower(body),?)>0"
        args += (term,)
    def col(key):
        if name=="Drift" and base and key=="change":
            return "change"
        field = "json_extract(body,'$."+key+"')"
        if key in ("subscription","management") and name!="Drift":
            label="name" if key=="subscription" else "management"
            return ("coalesce("+field+",(SELECT json_extract(o.body,'$."+label+"') FROM view_rows o "
                "WHERE o.sid=view_rows.sid AND o.section='Resources' AND o.rid=view_rows.owner AND o.kind='Owners' LIMIT 1))")
        return field
    if req.get("important") and name=="Findings":
        sql += " AND json_extract(body,'$.rating') IN ('Critical','High')"
    if req.get("configured") and name=="Public exposure":
        sql += " AND coalesce(json_extract(body,'$.mechanism'),'') NOT IN ('Infrastructure public IP','PaaS public-vnet-only')"
    for key,value in filters.items():
        if key in ("rating","severity","id","resourceId","networkId","hubId","owner","remoteId","egress_ip","entry") and not (key=="entry" and name=="Public exposure"):
            if key=="networkId":
                sql += " AND lower("+col(key)+")=lower(?)"
                args += (value,)
                continue
            sql += " AND "+col(key)+"=?"
            args += (value,)
        else:
            sql += " AND instr(lower("+col(key)+"),lower(?))>0"
            args += (value,)
    total = conn.execute("SELECT count(*) FROM ("+sql+")", args).fetchone()[0]
    order = "part,rid" if name == "Drift" and base else "n"
    if sort:
        key = col(sort)
        if sort in ("score","exposureScore","priority","count","settings","spokes","subnets","listeners","publicListeners","ipRules","privateEndpoints") or sort.startswith("n_"):
            key = "CAST("+key+" AS REAL)"
        elif sort in ("rating","severity"):
            key = "CASE "+key+" WHEN 'Critical' THEN 4 WHEN 'High' THEN 3 WHEN 'Medium' THEN 2 WHEN 'Low' THEN 1 ELSE 0 END"
        else:
            key = "lower("+key+")"
        order = key+(" DESC" if req.get("desc") else " ASC")+" NULLS LAST, "+order
    rows = []
    for body, change, prior in conn.execute(sql+" ORDER BY "+order+" LIMIT ? OFFSET ?", (*args,take,offset)):
        row = json.loads(body)
        if change and "change" not in row:
            old = json.loads(prior) if prior else {}
            fields = ", ".join(k for k in sorted(row.keys() | old.keys()) if row.get(k)!=old.get(k)) if old else ""
            row = dict(change=change, fields=fields, **row)
            if old:
                row["before"] = " · ".join(f"{k} = {old.get(k,'—')}" for k in fields.split(", "))
                row["after"] = " · ".join(f"{k} = {row.get(k,'—')}" for k in fields.split(", "))
            row["meaning"] = {"Added":"Newly present in inventory", "Removed":"No longer in inventory",
                              "Changed":"Recorded configuration or metadata changed"}[change]
        rows.append(row)
    return dict(rows=rows,total=total)


def investigation(conn, sid, rid, op):
    if not isinstance(rid,str) or len(rid)>1024:
        raise ValueError("Bad resource")
    def one(key):
        row = conn.execute("SELECT body,owner FROM view_rows WHERE sid=? AND section='Resources' AND rid=?", (sid,key)).fetchone()
        return (json.loads(row[0]), row[1]) if row else (None,None)
    start, sub = one(rid)
    if not start:
        return dict(rows=[], total=0)
    # Follow declared relationships only. Peerings describe a potential path, not effective access.
    seen, frontier = {rid}, [rid]
    out = []
    if op=="blast":
        # Scope membership is context. Only traverse actual connections from those networks.
        if start.get("category") in OWNERS:
            frontier=[]
            for body, in conn.execute("SELECT body FROM view_rows WHERE sid=? AND owner=? AND kind='Networks' ORDER BY n LIMIT 301", (sid,sub)):
                network=json.loads(body)
                seen.add(network["id"])
                frontier.append(network["id"])
                out.append(dict(hop=0,via="Network in scope",name=network["name"],type=network["type"],
                                owner=sub,id=network["id"],role=network.get("role",""),egress=network.get("egress","")))
                if len(out)>=300:
                    return dict(rows=out,total=len(out),limited=True)
        else:
            out.append(dict(hop=0,name=start["name"],type=start["type"],access=start.get("access",""),exposure=start.get("exposure","")))
    if op == "chain":
        out.append(dict(hop=0,name=start["name"],type=start["type"],settings=start.get("settings","Unknown")))
    for depth in range(1,5):
        if not frontier:
            break
        nxt = []
        for key in frontier:
            sql = """SELECT body FROM view_rows WHERE sid=? AND section='Connections'
                     AND rid=? UNION ALL SELECT body FROM view_rows WHERE sid=? AND section='Connections' AND target=?"""
            for body, in conn.execute(sql,(sid,key,sid,key)):
                link = json.loads(body)
                if op=="chain" and (link["kind"] not in ("dependency","attachment") or link["target"]!=key):
                    continue
                other = link["target"] if link["source"]==key else link["source"]
                if other in seen:
                    continue
                resource, owner = one(other)
                if op=="chain" and link["kind"]=="attachment" and resource and resource["type"].lower() not in ("microsoft.network/applicationgateways","microsoft.apimanagement/service","microsoft.network/frontdoors","microsoft.cdn/profiles"):
                    continue
                if resource:
                    seen.add(other)
                    out.append(dict(hop=depth,via=link["kind"],name=resource["name"],type=resource["type"],
                                    owner=owner,id=other,settings=resource.get("settings","Unknown")))
                    if len(out)>=300:
                        return dict(rows=out,total=len(out),limited=True)
                    nxt.append(other)
        frontier = nxt
    if op == "chain":
        for body, in conn.execute("""SELECT body FROM view_rows WHERE sid=? AND owner=? AND section='Resources'
              AND lower(json_extract(body,'$.type'))='microsoft.apimanagement/service' LIMIT 30""", (sid,sub)):
            r=json.loads(body)
            if r["id"] not in seen:
                out.append(dict(hop="Candidate",name=r["name"],type=r["type"],via="Same subscription only",settings=r.get("settings","Unknown")))
    return dict(rows=out,total=len(out))


def strings(req, key):
    values = req.get(key,[])
    if not isinstance(values,list) or len(values)>20000 or not all(isinstance(s,str) and len(s)<=4096 for s in values):
        raise ValueError("Invalid selection")
    return values


class Views:
    def __init__(self):
        self.lock = threading.Lock()
        self.sid = self.delta_key = None

    def changes(self, conn, sid, base, branches):
        if self.delta_key != (sid,base):
            sql,args=drift_sql(sid,base)
            delta=Counter(dict(conn.execute("SELECT owner,count(*) FROM ("+sql+") GROUP BY owner",args)))
            rows, self.peer_removed, self.peer_added = review_drift(conn, sid, base)
            delta.update(r["owner"] for r in rows)
            self.review = json.dumps(rows,ensure_ascii=False,separators=(",",":"))
            self.delta=dict(delta)
            self.delta_key=(sid,base)
        return sum(n for k,n in self.delta.items() if not branches or k in branches)

    def query(self, conn, req):
        sid = str(uuid.UUID(req["id"]))
        base = str(uuid.UUID(req["base"])) if req.get("base") else None
        branches = set(strings(req,"branches"))
        op = req["op"]
        # The lock only guards indexing and the shared caches (model, counts, drift). Every request has its own
        # SQLite connection, so page, count and investigation queries run in parallel instead of queueing behind
        # one another (rapid expand clicks and table paging used to wait for each other).
        with self.lock:
            meta = ensure(conn, sid)
            if base and (base==sid or ensure(conn,base)!=meta):
                raise ValueError("Different source")
        if op=="metrics":
            return metric_rows(conn,sid,branches)
        if op=="counts" and not base:
            return dict(tabs=dict(counts(conn,sid,list(branches))))
        if op in ("chain","blast"):
            return investigation(conn,sid,req["resource"],op)
        if op=="table" and req["table"]!="Risk":
            review = "[]"
            if base and req["table"]=="Drift":
                with self.lock:
                    self.changes(conn,sid,base,branches)
                    review = self.review
            return table(conn,sid,base,branches,req,None,review)
        with self.lock:
            if op=="counts":
                tabs=dict(counts(conn,sid,list(branches)))
                tabs["Drift"]=self.changes(conn,sid,base,branches)
                return dict(tabs=tabs)
            if self.sid!=sid:
                self.model=Model(conn,sid,meta[0])
                self.sid=sid
                self.count_key=None
            m=self.model
            if op=="directory":
                return dict(subscriptions=[dict(s, vnames=[v["name"] for v in m.vnets_by_sub[k]]) for k,s in m.subs.items()],
                            inferred=sum(not h["readable"] for h in m.hubs.values()),
                            unresolved=sum(v["role"]=="spoke" and v["hub"] not in m.hubs for v in m.vnets.values()))
            if op=="table":
                return table(conn,sid,base,branches,req,m)
            if op!="graph" or req.get("group","mg") not in ("mg","family","env","region"):
                raise ValueError("Invalid view")
            scope=branches.intersection(m.subs) if branches else set(m.subs)
            if self.count_key!=(sid,branches):
                self.counts=counts(conn,sid,list(branches))
                self.count_key=(sid,branches)
            tabs=dict(self.counts, Risk=len(scope))
            delta=None
            changed=[]
            if base:
                tabs["Drift"]=self.changes(conn,sid,base,branches)
                delta=dict(subs=self.delta,base=base,peer_added=self.peer_added,peer_removed=self.peer_removed)
                changed=list(self.delta)
        # graph.build only reads the model, so it runs outside the lock.
        focus=req.get("focus")
        if focus and (not isinstance(focus,str) or len(focus)>4096):
            raise ValueError("Invalid focus")
        result=graph.build(m,scope,req.get("group","mg"),strings(req,"expand"),req.get("all"),
            strings(req,"open"),strings(req,"layers"),focus,min(3,max(1,int(req.get("hops",1)))),delta,
            strings(req,"collapse"),strings(req,"hide"),req.get("changesOnly"))
        types=Counter(e["type"] for k in scope for e in m.exp_by_sub[k])
        if m.legacy and meta[1]=="azure":
            result["notes"].insert(0, "This snapshot has no recorded hub or peering details. "
                                      "Hubs, hub links, risk scores, egress and on-prem layers need a new read.")
        return dict(**result,tabs=tabs,types=types,changed=changed)
