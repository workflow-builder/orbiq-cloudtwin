"""Optional deep scan: per-resource read-only ARM GETs for settings that Resource Graph doesn't hold.

  * SQL server firewall rules
  * App Service access restrictions (config/web)
  * Service Bus / Event Hubs network rule sets
  * Diagnostic settings on front-door / gateway / secret-holding resources (log coverage)
Nothing here sends traffic to workloads; Application Gateway backend health is deliberately excluded (it probes).
"""
import json
import re
import time
from concurrent.futures import ThreadPoolExecutor

if __package__:
    from .analyze import store
else:
    from analyze import store

DIAG_TYPES = {
    "microsoft.network/applicationgateways", "microsoft.network/azurefirewalls", "microsoft.network/frontdoors",
    "microsoft.cdn/profiles", "microsoft.apimanagement/service", "microsoft.keyvault/vaults",
    "microsoft.sql/servers", "microsoft.web/sites", "microsoft.containerservice/managedclusters",
    "microsoft.network/bastionhosts", "microsoft.network/virtualnetworkgateways",
}
DIAG_API = "2021-05-01-preview"


def _trim(kind, body):
    if body is None:
        return None
    if kind == "sqlfw":
        return [{"name": r.get("name"), "start": (r.get("properties") or {}).get("startIpAddress"),
                 "end": (r.get("properties") or {}).get("endIpAddress")} for r in body.get("value") or []]
    if kind == "webcfg":
        p = body.get("properties") or {}
        keep = ("ipSecurityRestrictions", "scmIpSecurityRestrictions", "ipSecurityRestrictionsDefaultAction",
                "scmIpSecurityRestrictionsDefaultAction", "scmIpSecurityRestrictionsUseMain", "publicNetworkAccess",
                "ftpsState", "minTlsVersion", "http20Enabled")
        return {k: p.get(k) for k in keep}
    if kind == "netrules":
        p = body.get("properties") or {}
        return {"defaultAction": p.get("defaultAction"), "ipRules": p.get("ipRules"),
                "publicNetworkAccess": p.get("publicNetworkAccess"), "trustedServiceAccessEnabled": p.get("trustedServiceAccessEnabled"),
                "vnetRules": len(p.get("virtualNetworkRules") or [])}
    if kind == "diag":
        out = []
        for s in body.get("value") or []:
            p = s.get("properties") or {}
            out.append({"name": s.get("name"), "workspace": p.get("workspaceId"), "storage": p.get("storageAccountId"),
                        "eventhub": p.get("eventHubAuthorizationRuleId"),
                        "logs": [l.get("category") or l.get("categoryGroup") for l in p.get("logs") or [] if l.get("enabled")]})
        return out
    return body


def run(az, con, flt=None, workers=3, log=print):
    subs = {}
    for s in store.raw(con, "subs"):
        mgs = " ".join((c.get("displayName") or "") + " " + (c.get("name") or "") for c in s.get("chain") or [])
        subs[s["subscriptionId"].lower()] = (s.get("name") or "") + " " + mgs
    rx = re.compile(flt, re.I) if flt else None

    def in_scope(sub):
        return rx is None or bool(rx.search(subs.get(sub, "")))

    tasks = []
    for r in store.raw(con, "paas"):
        sub = r["subscriptionId"].lower()
        if not in_scope(sub):
            continue
        rid, t = r["id"], r["type"]
        pna = ((r.get("net") or {}).get("pna") or "").lower()
        if t == "microsoft.sql/servers" and pna != "disabled":
            tasks.append(("sqlfw", rid, f"{rid}/firewallRules?api-version=2021-11-01"))
        if t == "microsoft.web/sites" and pna != "disabled":
            tasks.append(("webcfg", rid, f"{rid}/config/web?api-version=2023-12-01"))
        if t in ("microsoft.servicebus/namespaces", "microsoft.eventhub/namespaces") and pna != "disabled":
            tasks.append(("netrules", rid, f"{rid}/networkRuleSets/default?api-version=2022-10-01-preview"))
        if t in DIAG_TYPES:
            tasks.append(("diag", rid, f"{rid}/providers/microsoft.insights/diagnosticSettings?api-version={DIAG_API}"))
    for ds in ("appgws", "infra"):
        for r in store.raw(con, ds):
            t = (r.get("type") or "microsoft.network/applicationgateways").lower()
            if t in DIAG_TYPES and in_scope(r["subscriptionId"].lower()):
                tasks.append(("diag", r["id"], f"{r['id']}/providers/microsoft.insights/diagnosticSettings?api-version={DIAG_API}"))

    log(f"  deep scan    {len(tasks):>7} ARM GETs queued" + (f" (filter /{flt}/)" if flt else ""))
    t0 = time.time()
    done = [0]

    def one(t):
        kind, rid, path = t
        try:
            status, body = az.get(path)
        except Exception:  # network error: record, continue
            return {"id": rid.lower(), "sub": rid.split("/")[2].lower(), "kind": kind, "status": "unavailable", "data": None}
        done[0] += 1
        if done[0] % 500 == 0:
            log(f"               {done[0]}/{len(tasks)}  {time.time() - t0:5.0f}s")
        st = "ok" if status == 200 else ("denied" if status in (401, 403) else ("absent" if status == 404 else f"http{status}"))
        return {"id": rid.lower(), "sub": rid.split("/")[2].lower(), "kind": kind, "status": st,
                "data": json.dumps(_trim(kind, body) if status == 200 else None)}

    with ThreadPoolExecutor(workers) as ex:
        rows = list(ex.map(one, tasks))
    con["raw_deep"] = rows
    stats = {}
    for r in rows:
        stats.setdefault(r["kind"], {}).setdefault(r["status"], 0)
        stats[r["kind"]][r["status"]] += 1
    log(f"  deep scan    done in {time.time() - t0:.0f}s  {json.dumps(stats)}")
    return stats
