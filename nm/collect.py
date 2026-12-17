"""Project Azure network inventory and analysis from one Resource Graph pass."""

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
    if __package__:
        from .assessment import queries, TYPES, NETWORK
    else:
        from assessment import queries, TYPES, NETWORK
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
