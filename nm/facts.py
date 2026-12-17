"""Typed projection of the evaluated Azure model. Never persist request/response bodies."""
import hashlib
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


def capture(result, index, owners, review):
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
        fact("Subscription risk", s["name"], s, score=s["score"], rating=s["exposure_rating"],
             environment=s["env"], env_src=s.get("env_src"), family=s["hub_family"], severity=s["max_sev"],
             region=s["region"], role=s["role"], egress=s["egress"], findings=s["n_findings"])
    # Stable primary hub order. Hub references stay pseudonymized when unreadable, but the hub is labelled
    # with its VNet name as in netmap: the name comes from the spoke's own peering, which this read returned.
    for order, (_, h) in enumerate(sorted(result.hubs.items())):
        item = fact("Hubs", h["name"] or f"Inferred hub {order+1}", h,
                    hubOrder=order, family=h["family"], region=h["location"], spokes=h["n_spokes"],
                    gateway="Gateway" if h["er"] else "", state="Readable" if h["readable"] else "Inferred")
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
                    targetOwner=owners.get(p["remote_sub"]) or p.get("remote_sub"), resource=p["remote_name"] or "Unreadable")
        item.update(resourceId=ref(p["vnet"]), remoteId=ref(p["remote_id"]))
        fields(item,p,"remote_readable sync gw_transit use_remote_gw fwd remote_prefixes")
        if clean(p.get("name")):
            item["peeringName"] = clean(p["name"])
        if ref(p["remote_id"]) in labels:
            item["resource"] = labels[ref(p["remote_id"])]
    for p in result.paas:
        r = index.get(p["id"])
        if r:
            fields(r,p,"type_label pna detail")
            if hostname(p.get("fqdn")):
                r["fqdn"] = hostname(p["fqdn"])
            if p.get("vnet_integration"):
                r["vnet_integration"] = ref(p["vnet_integration"].lower())
    for p in result.pips:
        r = index.get(p["id"])
        if r:
            r["category"] = "Public IP"
            fields(r,p,"attached_kind attached_name sku alloc ddos")
            if address(p.get("ip")):
                r["ip"] = address(p["ip"])
            if hostname(p.get("fqdn")):
                r["fqdn"] = hostname(p["fqdn"])
    for p in result.pes:
        r = index.get(p["id"])
        if r:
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
        for workspace in d["workspaces"].split(", "):
            item = fact("Log coverage", d["name"], d, category=d["type"], state=d["status"],
                 workspace=workspace, settings=d["n_settings"])
            fields(item,d,"workspace_sub_readable storage eventhub categories")
    # Preserve a usable capture when per-rule detail would exceed the review limit.
    if len(review) + len(result.nsg_rules) < 249900:
        for rule in result.nsg_rules:
            item = fact("NSG rules", rule["nsg_name"], dict(rule,id=rule["nsg"]))
            fields(item,rule,"attached rule direction access priority protocol source destination ports flag")
    else:
        for (sub,direction,access),count in Counter((r["sub"],r["direction"],r["access"]) for r in result.nsg_rules).items():
            fact("NSG rules", f"{direction} · {access}", {"sub":sub})["count"] = count
        fact("Coverage", "NSG rules grouped by subscription, direction and access", {})
