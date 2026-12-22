"""Indexed, read-only views over immutable CloudTwin snapshots."""
from collections import defaultdict, Counter
import json
import re
import uuid
import threading
if __package__:
    from . import graph, analyze, assessment, details
else:
    import graph, analyze, assessment, details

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
                v = dict(id=r["id"], networkId=r.get("networkId") or r["id"], name=r["name"], sub=sub, role=r.get("role", ""), hub=r.get("hubId", ""),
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
        # Every resource each subscription holds (the Resources tab lists them), not only networks.
        held = dict(conn.execute("SELECT owner,count(*) FROM view_rows WHERE sid=? AND section='Resources' "
                                 "AND kind NOT IN ('Owners','Referenced hub') GROUP BY owner", (sid,)))
        for sub, s in self.subs.items():
            vs, risk = self.vnets_by_sub[sub], risks.get(sub,{})
            extra = {h.strip() for h in str(risk.get("hubIds") or "").split(",") if h.strip() in self.hubs}
            ids = sorted({v["hub"] for v in vs if v["role"] != "hub" and v["hub"] in self.hubs} | extra, key=lambda h:(self.hubs[h].get("order",0),h))
            recorded = next((e for e in [risk.get("environment"),s["env"],*(v["env"] for v in vs)] if e and e!="unknown"), "")
            env, src = analyze.infer_environment(s["name"], {}, s["mg_path"], tokens)
            if risk.get("env_src"):
                env, src = risk.get("environment","unknown"), risk["env_src"]
            elif recorded and (src!="name" or risk.get("environment")==recorded):
                env, src = recorded, src if env==recorded else "recorded"
            region = Counter(v["region"] for v in vs if v["region"]).most_common(1)
            roles = {v["role"] for v in vs}
            role = next((k for k in ("hub","spoke","peered-no-hub","isolated") if k in roles),"no-vnet" if not vs else "")
            s.update(n_resources=held.get(sub,0), n_exp=len(self.exp_by_sub[sub]),env_src=src, n_critical=findings[sub,"Critical"], n_high=findings[sub,"High"],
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

if __package__:
    from .scope import scope_filter, counts
else:
    from scope import scope_filter, counts

if __package__:
    from .diff import drift_sql, review_drift, REVIEW_DRIFT, network_changes
else:
    from diff import drift_sql, review_drift, REVIEW_DRIFT, network_changes

if __package__:
    from .tables import metric_rows, table
else:
    from tables import metric_rows, table

if __package__:
    from .presets import investigation, preset
else:
    from presets import investigation, preset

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
            full=network_changes(conn,sid,base)
            self.network=full is not None
            delta=Counter()
            if not full:
                sql,args=drift_sql(sid,base)
                delta.update(dict(conn.execute("SELECT owner,count(*) FROM ("+sql+") GROUP BY owner",args)))
            rows, self.peer_removed, self.peer_added = full or review_drift(conn, sid, base)
            delta.update(r["owner"] for r in rows)
            self.review = json.dumps(rows,ensure_ascii=False,separators=(",",":"))
            self.delta=dict(delta)
            self.delta_key=(sid,base)
        return sum(n for k,n in self.delta.items() if not k or not branches or k in branches)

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
        if op=="preset":
            return preset(conn,sid,req,branches)
        if op=="metrics":
            return metric_rows(conn,sid,branches)
        if op=="counts" and req.get("selection"):
            tabs = self.query(conn,{**req,"selection":None})["tabs"]
            for tab in details.rule_map(req["selection"]):
                if tab=="Drift" and not base:
                    continue
                tabs[tab] = self.query(conn,dict(req,op="table",table=tab,take=1))["total"]
            return dict(tabs=tabs)
        if op=="counts" and not base:
            return dict(tabs=dict(counts(conn,sid,list(branches))))
        if op in ("chain","blast"):
            return investigation(conn,sid,req["resource"],op)
        if op=="table" and req["table"]!="Risk":
            review = "[]"
            if base and req["table"]=="Drift":
                with self.lock:
                    self.changes(conn,sid,base,branches)
                    review = (self.review,self.network)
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
                changed=[k for k in self.delta if k]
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
