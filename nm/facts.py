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


def exposure(item, record):
    ips = [address(ip) for ip in re.split(r"[,;\s]+", str(record.get("entry") or ""))]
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
             environment=s["env"], family=s["hub_family"], severity=s["max_sev"],
             region=s["region"], role=s["role"], egress=s["egress"], findings=s["n_findings"])
    # Stable primary hub order, including references whose IDs are pseudonymized.
    for order, (_, h) in enumerate(sorted(result.hubs.items())):
        item = fact("Hubs", h["name"] if h["readable"] else "Unresolved hub", h,
                    hubOrder=order, family=h["family"], region=h["location"], spokes=h["n_spokes"],
                    gateway="Gateway" if h["er"] else "", state="Readable" if h["readable"] else "Inferred")
        item["hubId"] = ref(h["id"])
    for v in result.vnets.values():
        r = index.get(v["id"])
        if r and v["hub"]:
            r["hubId"] = ref(v["hub"])
        if r and v.get("prefixes"):
            r["prefixes"] = clean(", ".join(v["prefixes"]))
    for p in result.peerings:
        if p["vnet"] not in index or not p["remote_id"]:
            continue
        item = fact("Peerings", p["vnet_name"], p, category=p["cls"], state=p["state"],
                    flags=p["flags"], targetTenant=tenant(p["remote_tenant"]),
                    targetOwner=owners.get(p["remote_sub"]), resource=p["remote_name"] if p["remote_readable"] else "Unreadable")
        item.update(resourceId=ref(p["vnet"]), remoteId=ref(p["remote_id"]))
    for p in result.pes:
        r = index.get(p["id"])
        if r and p["cross_sub"]:
            r.update(endpointScope="Cross-subscription", targetTenant=tenant(p["target_tenant"]), targetOwner=owners.get(p["target_sub"]) or alias(p["target_sub"]))
            if p.get("cross_tenant"):
                r["flags"] = "cross-tenant"
    for g in result.gateways:
        item = fact("Gateways", g["name"], g, category=g["kind"], role=g["vnet_role"], gateway=g["detail"])
        if g["vnet"] in result.hubs:
            item["hubId"] = ref(g["vnet"])
    for n in result.nva.values():
        if address(n["ip"]):
            item = fact("Next hops", n["ip"], {}, category=n["method"], family=n["family"], subnets=n["n_subnets"])
            if n["hub"]:
                item["hubId"] = ref(n["hub"])
    egress = Counter((s["sub"], s["egress"], address(s.get("egress_ip")))
                     for s in result.subnets.values() if s.get("workload") and s.get("egress"))
    for (sub, route, ip), count in egress.items():
        fact("Egress", route, {"sub": sub}, entry=ip)["count"] = count
    for a in result.agw_info.values():
        fact("Listeners", a["name"], a, protection=a["waf_mode"], listeners=a["listeners"],
             publicListeners=a["public_listeners"], hosts=a["hosts"])
    for d in result.diag:
        for workspace in d["workspaces"].split(", "):
            fact("Log coverage", d["name"], d, category=d["type"], state=d["status"],
                 workspace=workspace, settings=d["n_settings"])
