"""Typed projection of the evaluated Azure model. Never persist request/response bodies."""
import hashlib
import json
import ipaddress
import re
from collections import Counter


def clean(value):
    return " ".join(str(value).split())[:256] if value is not None else ""


def address(value):
    try:
        return str(ipaddress.ip_address(value))
    except ValueError:
        return ""


def alias(value):
    return "ref-" + hashlib.sha256(value.lower().encode()).hexdigest()[:16]


def tenant(value):
    # Only canonical tenant identifiers. Ignore free-form names from the CLI cache.
    return value if re.fullmatch(r"[\da-fA-F]{8}-(?:[\da-fA-F]{4}-){3}[\da-fA-F]{12}", value or "") else "unknown"


def hostname(value):
    if not isinstance(value, str):
        return ""
    # PaaS endpoints are reported as URLs (https://name.blob.core.windows.net/); keep only the host, as netmap shows it.
    m = re.fullmatch(r"(?:[a-zA-Z][a-zA-Z0-9+.-]*://)?([^/:?#\s]+)(?::\d+)?(?:[/?#]\S*)?", value.strip())
    host = m.group(1) if m else ""
    return host if re.fullmatch(r"(?:[a-zA-Z0-9_-]+\.)+[a-zA-Z0-9-]+", host) else ""


def fields(item, record, keys):
    """Only explicitly named scalar columns from the evaluated model."""
    for key in keys.split():
        v = record.get(key)
        if isinstance(v, (int, str)) and clean(v):
            item[key] = ("yes" if v else "no") if isinstance(v,bool) else clean(v)


def exposure(item, record):
    fields(item,record,"detail")
    ips = [address(ip) or hostname(ip) for ip in re.split(r"[,;\s]+", str(record.get("entry") or ""))]
    for k, value in (("entry", ", ".join(filter(None, ips))), ("ports", record.get("ports"))):
        if value:
            item[k] = clean(value)


def evidence(item, record):
    # Narrative from the rules engine, never an unfiltered provider property.
    text = clean(record.get("evidence"))
    if record.get("code") == "EXP-008":
        text = text.split(", target tenant")[0]
    if text:
        item["evidence"] = text


def basis(item, table, record):
    """Keep the rule inputs for one network object, never a raw provider record."""
    if __package__:
        from .diff import NETWORK_RULES
    else:
        from diff import NETWORK_RULES
    rule=NETWORK_RULES[table]
    identity="|".join(str(record.get(k) or "") for k in rule["keys"])
    if not identity:
        return
    def value(k):
        v=record.get(k)
        if k in ("attached_id","target","vnet","remote_id","hub","mg") and v:
            return alias(str(v))
        if k in ("gateways","prefixes") and isinstance(v,list):
            v=", ".join(str(x).split("/")[-1] if k=="gateways" else str(x) for x in v)
        if isinstance(v,bool):
            return str(int(v))
        if v is None:
            return ""
        text=" ".join(str(v).split())
        return text if len(text)<=512 else text[:480]+" … "+alias(text)
    item["basis"]=[table,alias(identity),*(value(k) for k in rule["fields"])]


def capture(result, index, owners, review, *, imported=False):
    def ref(key):
        return index[key]["id"] if key in index else alias(key) if key else ""

    def fact(table, name, row, **attrs):
        item = dict(table=table, name=clean(name) or "Unknown", count=1)
        sub = row.get("sub")
        if sub in owners:
            item["owner"] = owners[sub]
        if row.get("id") in index:
            item["resourceId"] = ref(row["id"])
        item.update({k: clean(v) for k, v in attrs.items() if clean(v)})
        review.append(item)
        return item

    for s in result.subs.values():
        item = fact("Subscription risk", s["name"], s, score=s["score"], rating=s["exposure_rating"],
             environment=s["env"], env_src=s.get("env_src"), family=s["hub_family"], severity=s["max_sev"],
             region=s["region"], role=s["role"], egress=s["egress"], findings=s["n_findings"])
        basis(item, "subs", s)
        if s.get("attached_hubs"):  # Shared VPC service projects: attached to the host network without owning one
            item["hubIds"] = ", ".join(ref(h) for h in s["attached_hubs"])
    # Stable primary hub order. Hub references stay pseudonymized when unreadable, but the hub is labelled
    # with its VNet name as in netmap: the name comes from the spoke's own peering, which this read returned.
    for order, (_, h) in enumerate(sorted(result.hubs.items())):
        item = fact("Hubs", h["name"] or f"Inferred hub {order+1}", h,
                    hubOrder=order, family=h["family"], region=h["location"], spokes=h["n_spokes"],
                    gateway="Gateway" if h["er"] else "", state="Readable" if h["readable"] else "Inferred")
        basis(item,"hubs",h)
        item["hubId"] = ref(h["id"])
        item["er"] = "Yes" if h["er"] else "No"
        if h.get("gateways"):
            item["gateway"] = clean(", ".join(g.split("/")[-1] for g in h["gateways"]))
        if h.get("prefixes"):
            item["prefixes"] = clean(", ".join(h["prefixes"]))
        if tenant(h.get("tenant")) != "unknown":
            item["tenant"] = tenant(h.get("tenant"))
    labels = {i["hubId"]:i["name"] for i in review if i["table"]=="Hubs"}
    for v in result.vnets.values():
        r = index.get(v["id"])
        if r:
            basis(r,"vnets",v)
            fields(r,v,"n_peerings use_remote_gw n_workload_subnets n_subnets_no_nsg egress_detail")
            if v.get("dns"):
                dns = ", ".join(filter(None, map(address,v["dns"])))
                if dns:
                    r["dns"] = clean(dns)
        if r and v["hub"]:
            r["hub_name"] = labels[ref(v["hub"])]
            r["hubId"] = ref(v["hub"])
        if r and v.get("prefixes"):
            r["prefixes"] = clean(", ".join(v["prefixes"]))
    for subnet in result.subnets.values():
        row = index.get(subnet["id"])
        if row:
            fields(row,subnet,"prefix delegation workload egress nip npe")
            if address(subnet.get("egress_ip")):
                row["egress_ip"] = address(subnet["egress_ip"])
            for k in ("nsg","rt","nat"):
                if subnet.get(k):
                    row[k] = clean(subnet[k].split("/")[-1])
    for p in result.peerings:
        if p["vnet"] not in index or not p["remote_id"]:
            continue
        item = fact("Peerings", p["vnet_name"], p, category=p["cls"], state=p["state"],
                    flags=p["flags"], targetTenant=tenant(p["remote_tenant"]),
                    targetOwner=owners.get(p["remote_sub"]) or (alias(p["remote_sub"]) if imported and p.get("remote_sub") else p.get("remote_sub")), resource=p["remote_name"] or "Unreadable")
        basis(item,"peerings",p)
        item.update(resourceId=ref(p["vnet"]), remoteId=ref(p["remote_id"]))
        fields(item,p,"remote_readable sync gw_transit use_remote_gw fwd remote_prefixes")
        if clean(p.get("name")):
            item["peeringName"] = clean(p["name"])
        if ref(p["remote_id"]) in labels:
            item["resource"] = labels[ref(p["remote_id"])]
    for p in result.paas:
        r = index.get(p["id"])
        if r:
            basis(r,"paas",p)
            r["serviceType"]=clean(p["type"])
            hosts=", ".join(filter(None,(hostname(h.strip()) for h in str(p.get("hostnames") or "").split(","))))
            if hosts:
                r["hostnames"]=hosts[:4096]
            fields(r,p,"type_label pna detail")
            if hostname(p.get("fqdn")):
                r["fqdn"] = hostname(p["fqdn"])
            if p.get("vnet_integration"):
                r["vnet_integration"] = ref(p["vnet_integration"].lower())
    for p in result.pips:
        r = index.get(p["id"])
        if r:
            basis(r,"pips",p)
            r["category"] = "Public IP"
            fields(r,p,"attached_kind attached_name sku alloc ddos")
            if address(p.get("ip")):
                r["ip"] = address(p["ip"])
            if hostname(p.get("fqdn")):
                r["fqdn"] = hostname(p["fqdn"])
    for p in result.pes:
        r = index.get(p["id"])
        if r:
            basis(r,"pes",p)
            if p.get("target"):
                r["targetId"]=ref(p["target"].lower())
            if p.get("vnet") in index:
                r.update(networkId=ref(p["vnet"]), network=index[p["vnet"]]["name"])
            fields(r,p,"target_type target_visible status manual cross_tenant cross_sub")
            if p.get("group"):
                r["endpointGroup"] = clean(p["group"])
            if address(p.get("ip")):
                r["ip"] = address(p["ip"])
            if p.get("target_visible"):
                fields(r,p,"target_name target_sub_name")
                if p["target_sub"] in owners:
                    r["targetOwner"] = owners[p["target_sub"]]
            r["targetTenant"] = tenant(p.get("target_tenant"))
        if r and p["cross_sub"]:
            r.update(endpointScope="Cross-subscription", targetTenant=tenant(p["target_tenant"]), targetOwner=owners.get(p["target_sub"]) or alias(p["target_sub"]))
            if p.get("cross_tenant"):
                r["flags"] = "cross-tenant"
    for g in result.gateways:
        item = fact("Gateways", g["name"], g, category=g["kind"], role=g["vnet_role"], gateway=g["detail"])
        basis(item,"gateways",g)
        fields(item,g,"location vnet_name sku in_spoke")
        if g["vnet"] in result.hubs:
            item["hubId"] = ref(g["vnet"])
    for n in result.nva.values():
        if address(n["ip"]):
            item = fact("Next hops", n["ip"], {}, category=n["method"], family=n["family"], subnets=n["n_subnets"])
            fields(item,n,"region confidence n_route_tables")
            if n["hub"]:
                if ref(n["hub"]) in labels:
                    item["hub_name"] = labels[ref(n["hub"])]
                item["hubId"] = ref(n["hub"])
    egress = Counter((s["sub"], s["egress"], address(s.get("egress_ip")))
                     for s in result.subnets.values() if s.get("workload") and s.get("egress"))
    for (sub, route, ip), count in egress.items():
        fact("Egress", route, {"sub": sub}, entry=ip)["count"] = count
    for a in result.agw_info.values():
        item = fact("Listeners", a["name"], a, protection=a["waf_mode"], listeners=a["listeners"],
             publicListeners=a["public_listeners"], hosts=a["hosts"])
        fields(item,a,"tier public state")
        backends = ", ".join(filter(None, (address(x) or hostname(x) for x in (a.get("backends") or "").split(", "))))
        if backends:
            item["backends"] = clean(backends)
    for d in result.diag:
        workspaces=(d.get("workspace_ids") or "").split(", ")
        for i,workspace in enumerate((d["workspaces"] or "").split(", ")):
            item = fact("Log coverage", d["name"], d, category=d["type"], state=d["status"],
                 workspace=workspace, settings=d["n_settings"])
            if i<len(workspaces) and workspaces[i]:
                item["workspaceKey"]=alias(workspaces[i])
                parts=workspaces[i].split("/")
                if len(parts)>2 and tenant(parts[2])!="unknown":
                    item["workspaceSub"]=owners.get(parts[2].lower()) or (alias(parts[2]) if imported else parts[2])
            fields(item,d,"workspace_sub_readable storage eventhub categories")
    # Preserve a usable capture when per-rule detail would exceed the review limit.
    if len(review) + len(result.nsg_rules) < 249900:
        for rule in result.nsg_rules:
            item = fact("NSG rules", rule["nsg_name"], dict(rule,id=rule["nsg"]))
            basis(item,"nsg_rules",rule)
            fields(item,rule,"attached rule direction access priority protocol source destination ports flag")
    else:
        for (sub,direction,access),count in Counter((r["sub"],r["direction"],r["access"]) for r in result.nsg_rules).items():
            fact("NSG rules", f"{direction} · {access}", {"sub":sub})["count"] = count
        fact("Coverage", "NSG rules grouped by subscription, direction and access", {})

def profile(review,version,depth,types,flt=None):
    if isinstance(depth,str) and depth:
        flt=depth
    fields=["profile",clean(version),"deep" if depth else "standard",alias(flt) if flt else ""]
    fields.extend(sorted({clean(t).lower() for t in types if isinstance(t,str) and t.lower().startswith("microsoft.")})[:76])
    review.append(dict(table="Coverage",name="Network comparison",category=fields[2],count=1,basis=fields))


def enrich_import(conn, index, owners, review, fields_for, select_fields):
    """Reuse the collector's allowlisted projection for complete NetMap databases."""
    from types import SimpleNamespace
    if not all(k in fields_for(t) for t,k in (("subs","env_src"),("vnets","n_peerings"),
            ("peerings","cls"),("hubs","n_spokes"),("paas","public_access"),("pes","target"))):
        return set()

    def load(table,names):
        keys=names.split()
        if not set(keys)&fields_for(table):
            return []
        rows=select_fields(table,keys)
        for r in rows:
            for k in keys:
                r.setdefault(k,"")
            for k in ("prefixes","gateways","dns"):
                if k in r and isinstance(r[k],str):
                    raw=r[k]
                    r[k]=json.loads(raw) if raw.startswith("[") else list(filter(None,raw.split(", ")))
            for k in ("remote_readable","gw_transit","use_remote_gw","fwd","cross_sub","cross_tenant",
                      "manual","target_visible","workload","public","in_spoke","workspace_sub_readable"):
                if k in r and r[k] in (0,1):
                    r[k]=bool(r[k])
        return rows
    def keyed(table,names,key="id"):
        return {r[key]:r for r in load(table,names)}
    model=SimpleNamespace(
        subs=keyed("subs","sub name score exposure_rating env env_src hub_family max_sev region role egress n_findings mg state","sub"),
        hubs=keyed("hubs","id name sub family location n_spokes er gateways readable prefixes tenant"),
        vnets=keyed("vnets","id name hub prefixes dns role n_peerings use_remote_gw n_workload_subnets n_subnets_no_nsg egress_detail egress n_subnets"),
        subnets=keyed("subnets","id vnet name sub prefix nsg rt nat nip npe delegation workload egress egress_ip"),
        peerings=load("peerings","id name sub vnet vnet_name cls state flags remote_tenant remote_id remote_sub remote_name remote_readable sync gw_transit use_remote_gw fwd remote_prefixes"),
        paas=load("paas","id type type_label public_access pna default_action ip_rules blob_public fqdn detail hostnames vnet_integration"),
        pips=load("pips","id ip attached_id attached_kind attached_name sku alloc ddos fqdn"),
        pes=load("pes","id vnet target target_type target_visible status manual cross_tenant cross_sub group ip target_name target_sub target_sub_name target_tenant"),
        gateways=load("gateways","id sub name kind vnet vnet_role detail location vnet_name sku in_spoke"),
        nva=keyed("nvas","ip method family n_subnets region confidence n_route_tables hub","ip"),
        agw_info=keyed("appgws","id name sub waf_mode listeners public_listeners hosts tier public state backends"),
        diag=load("diag","id sub name type status n_settings workspaces workspace_ids workspace_sub_readable storage eventhub categories"),
        nsg_rules=load("nsg_rules","nsg nsg_name sub attached rule direction access priority protocol source destination ports flag")
    )
    if "data" in fields_for("raw_vnets"):
        for raw, in conn.execute("SELECT data FROM raw_vnets LIMIT 250001"):
            v=json.loads(raw)
            rid=str(v.get("id","")).lower()
            if rid in index and str(v.get("nsubnets","")).isdigit():
                gap=int(v["nsubnets"])-int(model.vnets.get(rid,{}).get("n_subnets") or 0)
                if gap>0:
                    index[rid]["missingSubnets"]=str(gap)
    for data in model.subnets.values():
        parent=index.get(data["vnet"])
        if parent and data["id"] not in index:
            # Older files can have normalized subnets without a raw subnet table.
            s={k:parent[k] for k in ("owner","region","subscription","management","environment") if k in parent}
            s.update(id=alias(data["id"]),category="Subnet",name=clean(data["name"]),type="Subnet",
                     networkId=parent["id"],network=parent["name"],state="Recorded")
            index[data["id"]]=s
    review[:]=[r for r in review if r["table"] not in ("Subscription risk","Hubs","Peerings")]
    capture(model,index,owners,review,imported=True)
    meta={k:json.loads(v) for k,v in conn.execute(
        "SELECT k,v FROM meta WHERE k IN ('query_version','deep_ran','deep_filter','paas_types') AND length(v)<16384")}
    profile(review,meta.get("query_version"),meta.get("deep_ran"),
            meta.get("paas_types") or [p["type"] for p in model.paas],meta.get("deep_filter"))
    return {"nsg_rules"}
