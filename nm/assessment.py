"""Run the offline Azure assessment and retain only normalized review metadata."""
import importlib.resources
import json
from collections import Counter
from pathlib import Path
from urllib.parse import quote

if __package__:
    from . import analyze, queries, deepscan, scoring, networks, facts
else:
    import analyze, queries, deepscan, scoring, networks, facts

NETWORK = {
    "vnets": "virtualnetworks", "subnets": "virtualnetworks",
    "routetables": "routetables", "pips": "publicipaddresses",
    "nics": "networkinterfaces", "lbs": "loadbalancers",
    "appgws": "applicationgateways", "nsgs": "networksecuritygroups",
    "pes": "privateendpoints",
}
TYPES = {k: {"microsoft.network/"+v} for k,v in NETWORK.items()}
TYPES.update(paas=set(queries.PAAS_TYPES), infra=set(queries.INFRA_TYPES))


def config(name="scoring.json"):
    if __package__ in ("nm","cli","packages.cloudtwin.cli") or (not __package__ and Path(__file__).is_file()):
        file = Path(__file__).resolve().parents[1]/"config"/name
    else:
        file = importlib.resources.files((__package__+"." if __package__ else "")+"assets")/name
    return json.loads(file.read_text(encoding="utf8"))


def evaluate(data):
    class RecordedAnalysis(analyze.Analysis):
        def expose(self, *args, **kwargs):
            super().expose(*args, **kwargs)
            base = args[8] if len(args)>8 else kwargs["base"]
            if isinstance(base, scoring.Weight):
                self.exposure[-1]["factors"] = base.keys
            else:
                self.exposure[-1]["fixedBase"] = int(base)
    result = RecordedAnalysis(data, scoring.record(config()), lambda *_: None)
    for run in (result.hierarchy, result.topology, result.egress, result.overlaps, result.nsgs,
                result.exposure_pass, result.nsg_findings, result.private_endpoints,
                result.diagnostics, result.rollup):
        run()
    return result


def clean(x):
    return " ".join(str(x or "").split())[:256]


def project(review, index, owners, exposures, findings):
    """Same projection for offline imports, demo, and live reads. No raw rule payloads."""
    def add(table, record, key, name, **fields):
        row = index.get(str(record.get(key) or "").lower())
        item = dict(table=table, name=clean(name) or "Unclassified", count=1)
        if row:
            item.update(resourceId=row["id"], resource=row["name"])
        elif record.get("name") or record.get("resource_name"):
            item["resource"] = clean(record.get("name") or record.get("resource_name"))
        sub = str(record.get("sub") or "").lower()
        owner = owners.get(sub)
        if owner:
            item["owner"] = owner
        elif sub:
            # e.g. APIM-managed load balancers in subscriptions outside the directory: show the ID like netmap.
            item["subscription"] = clean(sub)
        for k,v in fields.items():
            if clean(v):
                item[k] = clean(v)
        review.append(item)
        return row

    for e in exposures:
        protection = e.get("protection") or ""
        if protection.startswith("NSG:"):
            protection = "Network security group review"
        row = add("Public exposure", e, "id", e.get("type"), category=e.get("category"),
                  environment=e.get("env"), rating=e.get("rating"), confidence=e.get("confidence"),
                  code=e.get("code"), score=str(e.get("score")) if e.get("score") is not None else "",
                  mechanism=e.get("mechanism"), protection=protection)
        facts.exposure(review[-1], e)
        if e.get("factors"):
            review[-1]["factors"] = list(e["factors"])
        if "fixedBase" in e:
            review[-1]["fixedBase"] = e["fixedBase"]
        if row and e.get("rating") in analyze.SEV_RANK:
            if analyze.SEV_RANK[e["rating"]] > analyze.SEV_RANK.get(row.get("exposure"),-1):
                row["exposure"] = e["rating"]
            row["exposureScore"] = str(max(int(row.get("exposureScore",0)),int(e.get("score") or 0)))
    for f in findings:
        code = f.get("code")
        title,_,advice = analyze.FINDINGS.get(code, ("Recorded finding", "", ""))
        row = add("Findings", f, "resource", title, rating=f.get("severity"), confidence=f.get("confidence"),
                  code=code, environment=f.get("env"), recommendation=advice)
        facts.evidence(review[-1], f)
        facts.fields(review[-1], f, "fid first_seen new")
        if row and analyze.SEV_RANK.get(f.get("severity"),-1)>analyze.SEV_RANK.get(row.get("severity"),-1):
            row["severity"] = f["severity"]


def apply(result, index, owners, review):
    for p in result.paas:
        row = index.get(p["id"])
        if row:
            row.update(category="Managed service", access=p["public_access"],
                       privateEndpoints=str(p["n_pe"]), ipRules=str(p["ip_rules"]))
            if p.get("default_action"):
                row["defaultAction"]=clean(p["default_action"])
    for v in result.vnets.values():
        row=index.get(v["id"])
        if row:
            row.update(role=v["role"],subnets=str(v["n_subnets"]))
            if v.get("egress"):
                row["egress"]=v["egress"]
    for p in result.pes:
        row=index.get(p["id"])
        if row and p.get("target_sub"):
            row.update(category="Private endpoint",endpointScope="Cross-subscription" if p["cross_sub"] else "Same subscription")
    for g in result.gateways:
        if g["id"] in index:
            index[g["id"]]["category"]="Gateway"
    for d in result.diag:
        if d["id"] in index:
            index[d["id"]]["settings"]=str(d["n_settings"]) if d["status"]=="ok" else "Unavailable"
    project(review, index, owners, result.exposure, result.findings)
    for family,count in Counter(n.get("family") or "Unclassified" for n in result.nva.values()).items():
        review.append(dict(table="NVA next hops",name=clean(family),count=count))
    hubs = 0
    for note in result.coverage:
        area = clean(note["area"])
        item, detail = clean(note["item"]),clean(note["detail"])
        if area=="Hub":
            hubs += 1
            continue
        if area=="Peering":
            detail = "The remote side is outside the readable inventory."
        review.append(dict(table="Coverage",name=area,category=item,detail=detail,count=note["count"] or 1))
    if hubs:
        review.append(dict(table="Coverage",name="Hub",count=hubs,category="Inferred",
                           detail="Spokes reference unreadable hub networks. Firewall and appliance rules are unknown."))


class Coverage:
    def __init__(self):
        self.failed = Counter()
        self.changed = Counter()
        self.missing = Counter()
        self.first_error = None

    def record(self, review):
        for counts, label, category in (
            (self.failed, "Unfinished queries", "Partial"),
            (self.missing, "Missing configuration records", "Partial"),
            (self.changed, "Changed during read", "Changed"),
        ):
            for ds, count in sorted(counts.items()):
                if count:
                    review.append(dict(table="Coverage", name=f"{label} · {ds}", count=count, category=category))


def _read_dataset(api, client, query, scope, top, ds, coverage, progress):
    # Only recover provider failures. Invalid identities, scope violations, TLS
    # failures and safety limits must still abort the read.
    try:
        yield from api.graph_rows(client, query, scope, top)
    except api.DatasetError as exc:
        coverage.first_error = coverage.first_error or exc
        coverage.failed[ds] += 1
        progress(f"Azure · {ds} incomplete · continuing with other datasets")


def network_rows(api, client, batch, datasets, progress, coverage, tenant_scope=None, full=False):
    """Project inventory and analysis from the same Resource Graph rows."""
    allowed = set(batch)
    for ds, (query, top) in queries.DATASETS.items():
        if ds in ("mgs", "subs") or (full and ds == "dnslinks"):
            continue
        if tenant_scope:
            if not query.startswith("resources |"):
                raise api.ReadError("Unexpected Azure dataset query.")
            where = f"where tenantId =~ '{api.check(tenant_scope)}' |"
            if client.excluded_subscriptions:
                excluded = ", ".join(f"'{api.check(s)}'" for s in client.excluded_subscriptions)
                where += f" where subscriptionId !in~ ({excluded}) |"
            query = query.replace("resources |", "resources | " + where, 1)
        if full and ds != "subnets":
            if ds == "nics":
                query = query.replace("| where tobool(properties.enableIPForwarding) or tostring(properties.ipConfigurations) contains 'publicIPAddresses'", "")
            query = query.replace("| project id,", "| project id, invState=tostring(properties.provisioningState), "
                                  "invPolicy=tostring(properties.publicNetworkAccess), invSku=tostring(sku.name),", 1)
        scope = "tenant" if tenant_scope else "batch"
        progress(f"Reading Azure configuration · {ds} · {scope} · {len(batch)} subscriptions")
        records = datasets.setdefault(ds, {})
        source = _read_dataset(api, client, query, None if tenant_scope else batch, top, ds, coverage, progress)
        for item in source:
            rid = str(item.get("id") or "").lower()
            sub = str(item.get("subscriptionId") or "").lower()
            if sub not in allowed or not rid.startswith("/subscriptions/"+sub+"/") or "/providers/" not in rid or len(rid.split("/")) < 8:
                raise api.ReadError("Unexpected subscription in Azure configuration. No snapshot saved.")
            if ds == "subnets":
                parent = str(item.get("vnetId") or "").lower()
                if not parent or not rid.startswith(parent+"/subnets/") or "/providers/microsoft.network/virtualnetworks/" not in parent:
                    raise api.ReadError("Unexpected subnet parent. Retry the read.")
                if parent not in datasets["vnets"]:
                    coverage.missing["subnet parents"] += 1
                    continue
            elif ds == "dnslinks":
                kind = "microsoft.network/privatednszones/virtualnetworklinks"
            elif ds in NETWORK:
                kind = "microsoft.network/" + NETWORK[ds]
            else:
                kind = str(item.get("type") or "").lower()
                if kind not in TYPES[ds]:
                    raise api.ReadError("Unexpected service in Azure configuration. Retry the read.")
            if rid in records:
                if records[rid] != item:
                    coverage.changed[ds] += 1
                continue
            records[rid] = item
            if ds == "subnets":
                if len(records) > api.MAX_RECORDS:
                    raise api.ReadError("Too many subnets. Choose a smaller scope.")
                continue
            sku = item.get("sku")
            parts = item["id"].split("/")
            yield dict(id=item["id"], name=item.get("name") or parts[-1], type=kind,
                       region=item.get("location"), resourceGroup=item.get("resourceGroup") or parts[4],
                       state=item.get("invState") if full else item.get("state"),
                       skuName=item.get("invSku") if full else sku.get("name") if isinstance(sku,dict) else sku,
                       publicPolicy=item.get("invPolicy") if full else (item.get("net") or {}).get("pna"),
                       peers=item.get("peerings"), vm=item.get("vm"), ipcs=item.get("ipcs"))
        if tenant_scope and client.tenant_limit_hit:
            raise api.ReadError("Azure capped the tenant query. Choose a smaller scope.")


def remaining_inventory(api, client, batch, coverage, progress):
    # A large tenant's full read covers the same types as the network read.
    # Only request other types, plus the basic inventory for failed datasets.
    covered = sorted({t for ds, types in TYPES.items() if ds != "subnets" and ds not in coverage.failed for t in types})
    exclude = "where type !in~ " + queries._types(covered) + " | " if covered else ""
    query = ("Resources | " + exclude + "project id, name, type, region=location, resourceGroup, "
             "publicPolicy=tostring(properties.publicNetworkAccess), state=tostring(properties.provisioningState), "
             "vm=tostring(properties.virtualMachine.id), ipcs=properties.ipConfigurations, "
             "skuName=tostring(sku.name), peers=properties.virtualNetworkPeerings | order by id asc")
    for start in range(0, len(batch), 500):
        subset = batch[start:start+500]
        allowed = set(subset)
        progress(f"Reading remaining Azure inventory · subscriptions {start+1}–{start+len(subset)} of {len(batch)}")
        for row in api.graph_rows(client, query, subset):
            parts = str(row.get("id") or "").lower().split("/", 3)
            if len(parts) != 4 or parts[2] not in allowed:
                raise api.ReadError("Unexpected subscription in remaining Azure inventory.")
            yield row


def review_network(api, client, subscriptions, rows, review, hierarchy, progress, deep, directory, links, datasets, coverage, full=False):
    index = {r["id"].lower():r for r in rows}
    data = {name:list(items.values()) for name,items in datasets.items()}
    data["subs"] = [directory.get(k) or dict(name=v,subscriptionId=k) for k,v in subscriptions.items()]
    actual = Counter(r["vnetId"].lower() for r in data.get("subnets", []))
    for vnet in data.get("vnets", []):
        delta = int(vnet.get("nsubnets") or 0) - actual[vnet["id"].lower()]
        if delta > 0:
            coverage.missing["subnets"] += delta
        elif delta < 0:
            coverage.changed["subnets"] -= delta
    coverage.record(review)
    issue = set(coverage.failed) | set(coverage.missing)
    for link in data.get("dnslinks", []):
        target = index.get(str(link.get("vnet") or "").lower())
        if target and target["type"] == "microsoft.network/virtualnetworks":
            links.append(dict(source=link["id"], target=target["id"], kind="attachment"))
    if not full and rows:
        review.append(dict(table="Coverage", name="Network and exposure scope", count=len(rows)))
    owners = {k:k for k in subscriptions} if hierarchy else {}
    _review(api, client, subscriptions, rows, review, owners, progress, deep, links, index, data, issue)


def collect(api, client, subscriptions, rows, review, hierarchy, progress, deep, directory, links, group=None):
    sid = client.sid
    index={r["id"].lower():r for r in rows}
    if group and any(not key.startswith(f"/subscriptions/{sid.lower()}/resourcegroups/{group.lower()}/") for key in index if "/providers/" in key):
        raise api.ReadError("Unexpected resource group in inventory.")
    # A service may exist in just a few subscriptions of a large tenant.
    # Index its scope once instead of issuing empty queries against every batch.
    by_type = {}
    for rid, row in index.items():
        if "/providers/" in rid:
            sub = rid.split("/", 3)[2]
            if sub in subscriptions:
                by_type.setdefault(row["type"].lower(), set()).add(sub)
    if not any(by_type.keys() & t for t in TYPES.values()):
        return
    owners={k:k for k in subscriptions} if hierarchy else {}
    data={"subs":[directory.get(k) or dict(name=v,subscriptionId=k) for k,v in subscriptions.items()]}
    coverage = Coverage()
    # Only collect datasets represented in the already authorized inventory.
    for ds,types in TYPES.items():
        selected = sorted(set().union(*(by_type.get(t, set()) for t in types)))
        if not selected:
            continue
        query,top=queries.DATASETS[ds]
        if group and ds=="nics":
            query=query.replace("| where tobool(properties.enableIPForwarding) or tostring(properties.ipConfigurations) contains 'publicIPAddresses'","")
        if group:
            api.check(group)
            query=query.replace("resources |",f"resources | where resourceGroup =~ '{group}' |",1)
        progress("Reading Azure configuration · "+ds)
        records={}
        for offset in range(0,len(selected),500):
            batch=selected[offset:offset+500]
            try:
                for r in api.graph_rows(client,query,batch,top):
                    rid=str(r["id"]).lower()
                    sub=r["subscriptionId"].lower()
                    if sub not in batch or not rid.startswith("/subscriptions/"+sub+"/"):
                        raise ValueError("Configuration outside authorized scope.")
                    if group and not rid.startswith(f"/subscriptions/{sub}/resourcegroups/{group.lower()}/"):
                        raise ValueError("Configuration outside approved resource group.")
                    parent=str(r.get("vnetId") if ds=="subnets" else rid).lower()
                    if ds=="subnets" and not rid.startswith(parent+"/subnets/"):
                        raise ValueError("Unexpected subnet parent.")
                    if parent not in index:
                        coverage.changed[ds] += 1
                        continue
                    if index[parent]["type"].lower() not in types:
                        raise ValueError("Unexpected service in Azure configuration.")
                    if rid in records and records[rid]!=r:
                        coverage.changed[ds] += 1
                    records.setdefault(rid,r)
            except api.ReadError:
                coverage.failed[ds] += 1
        data[ds]=list(records.values())
        if group and ds=="nics":
            for rid,item in records.items():
                networks.azure_interface(index[rid],item.get("vm"),item.get("ipcs"))
        if ds == "subnets":
            actual = Counter(r["vnetId"].lower() for r in records.values())
            absent = sum(max(0, int(v.get("nsubnets") or 0) - actual[v["id"].lower()]) for v in data.get("vnets", []))
        elif ds != "nics" or group:
            absent = sum(r["type"].lower() in types and key not in records for key,r in index.items())
        else:
            absent = 0  # The network NIC query intentionally filters non-forwarding, private NICs.
        if absent:
            coverage.missing[ds] = absent
    coverage.record(review)
    issue = set(coverage.failed) | set(coverage.missing)
    _review(api, client, subscriptions, rows, review, owners, progress, deep, links, index, data, issue)


def _tenant_lookup(client, subscriptions, data, progress):
    """Use the CLI's cached account metadata for referenced subscriptions only."""
    lookup = getattr(client, "linked_tenants", None)
    if not lookup:
        return
    visible = {str(s).lower() for s in subscriptions}
    def sub_of(rid):
        parts = str(rid or "").lower().split("/")
        return parts[2] if len(parts) > 2 and parts[1] == "subscriptions" else ""
    unknown = set()
    for v in data.get("vnets", []):
        for p in v.get("peerings") or []:
            if not isinstance(p, dict):
                continue
            props = p.get("properties") or p
            remote = props.get("remoteVirtualNetwork") if isinstance(props, dict) else None
            if isinstance(remote, dict):
                unknown.add(sub_of(remote.get("id")))
    for pe in data.get("pes", []):
        unknown.add(sub_of(pe.get("target")))
    unknown.difference_update(visible, client.known_tenants, {""})
    if unknown:
        progress(f"Checking cached tenant metadata for {len(unknown):,} linked subscriptions")
        client.known_tenants.update(lookup(unknown))


def _review(api, client, subscriptions, rows, review, owners, progress, deep, links, index, data, issue):
    if deep:
        # Browser input is escaped before it reaches this point.
        flt = deep if isinstance(deep,str) else None
        if flt:
            issue.add("filtered additional settings")
        class Reader:
            def get(self,path):
                base,query=path.split("?",1)
                parts=base.split("/")
                if not base.lower().startswith("/subscriptions/") or parts[2].lower() not in subscriptions or any(
                    x in (".","..","") or "\\" in x for x in parts[1:]):
                    raise ValueError("Unexpected resource path")
                url=quote(base,safe="/-._~")+"?"+query
                body=client.get(url,parts[2])
                if body.get("nextLink"):
                    raise ValueError("Incomplete policy data")
                return 200,body
        deepscan.run(Reader(),data,flt=flt,log=progress)
        if any(r["status"]!="ok" for r in data["raw_deep"]):
            issue.add("optional settings")
    _tenant_lookup(client, subscriptions, data, progress)
    data["tenants"] = [dict(sub=sub, tenant=tenant) for sub,tenant in client.known_tenants.items()
                       if sub not in subscriptions]
    progress("Reviewing Azure configurations locally")
    result=evaluate(data)
    for r in data.get("paas",[]):
        if r["type"]=="microsoft.storage/storageaccounts":
            flag=(r.get("net") or {}).get("blobPublic")
            index[r["id"].lower()]["blobAccess"]={True:"Allowed",False:"Disabled"}.get(flag,"Unreported")
    for key,row in index.items():
        env=result.subs.get(analyze.sub_of(key),{}).get("env")
        if env and env!="unknown":
            row["environment"]=env
    unresolved = sum(1 for p in result.peerings if p["remote_sub"] and p["remote_tenant"] == "unknown")
    if unresolved:
        review.append(dict(table="Coverage",name="Peerings with unknown remote tenant",count=unresolved))
    unknown = sum(1 for p in result.pes if p["target_sub"] and p["target_tenant"] == "unknown")
    if unknown:
        review.append(dict(table="Coverage",name="Private endpoints with unknown target tenant",count=unknown))
    apply(result,index,owners,review)
    relationships(index,result.paas,result.agw_info.values(),result.pes,links)
    networks.azure(data,index,rows,links)
    facts.capture(result, index, owners, review)
    if len(rows)>api.MAX_RECORDS:
        raise api.ReadError("The expanded subnet inventory exceeds 250,000 records.")
    for ds in sorted(issue - set(queries.DATASETS) - {"subnet parents"}):
        review.append(dict(table="Coverage",name="Incomplete configuration · "+ds,count=1))
    if rows:
        review.append(dict(table="Coverage",name="Azure configuration review",count=len(rows),
                           category="Partial" if issue else "Resource Graph + settings" if deep else "Resource Graph"))
    if len(review)>api.MAX_RECORDS:
        raise api.ReadError("More than 250,000 review records. Choose a smaller scope.")


def relationships(index, services, gateways, endpoints, links):
    """Resolve declared resource IDs and exact app/gateway names before dropping raw data."""
    seen={(link["source"],link["target"]) for link in links}
    def attach(a,b):
        src=index.get(str(a).lower())
        dst=index.get(str(b).lower())
        if src and dst and src is not dst:
            pair=src["id"],dst["id"]
            if pair not in seen:
                seen.add(pair)
                links.append(dict(source=pair[0],target=pair[1],kind="attachment"))
                if len(links)>250_000:
                    raise ValueError("More than 250,000 relationships. Choose a smaller scope.")

    def names(values):
        return {h.strip().lower().rstrip(".") for v in values if v for h in str(v).split(",") if h.strip()}
    hosts={}
    for app in services:
        if str(app.get("type")).lower()=="microsoft.web/sites":
            for host in names((app.get("hostnames"),app.get("fqdn"))):
                hosts.setdefault(host,set()).add(app["id"])
    for gw in gateways:
        for host in sorted(names((gw.get("hosts"),gw.get("backends")))):
            for app in sorted(hosts.get(host,())):
                attach(gw["id"],app)
    for pe in endpoints:
        if pe.get("target"):
            attach(pe["id"],pe["target"])
