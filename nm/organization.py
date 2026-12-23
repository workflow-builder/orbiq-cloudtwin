"""Read-only organization inventory using the operator's selected CLI session."""
import hashlib
import json
from collections import Counter, deque

if __package__:
    from . import providers as api, policies, networks, cloudnet
else:
    import providers as api, policies, networks, cloudnet

Error = api.ReadError


def text(value, default="Unreported"):
    return " ".join(str(value or default).split())[:256] or default


def name(value):
    return text(value).replace(" / ", " ∕ ")


def inventory_record(uid, label, kind, state, region="Global"):
    return dict(id=uid, name=text(label), type=text(kind), region=text(region), state=text(state))


def finish(account, scope, groups, owners, resources, group_type, owner_type,
           links=None, review=None, resource_title="Resources", notices=()):
    """Resolve parents before rendering. Keep empty branches and disambiguate sibling names."""
    if len(groups)+len(owners)+len(resources)>api.MAX_RECORDS or len(links or [])>api.MAX_RECORDS:
        raise Error("Organization inventory exceeds 250,000 records or links. Choose a smaller scope.")
    duplicates = Counter((parent,label) for label,parent in groups.values())
    owner_names = Counter(label for label,_,_ in owners.values())
    paths = {}

    def path(key):
        chain, seen = [], set()
        while key and key in groups and key not in paths:
            if key in seen:
                raise Error("Inconsistent organization hierarchy. No snapshot saved.")
            seen.add(key)
            chain.append(key)
            key = groups[key][1]
        prefix = paths.get(key, "Parent unavailable · "+key if key else "")
        for current in reversed(chain):
            label,parent = groups[current]
            if duplicates[parent,label]>1:
                label += " · "+current
            prefix = " / ".join(filter(None,[prefix,label]))
            if len(prefix)>4096:
                raise Error("Organization path too long. No partial snapshot saved.")
            paths[current] = prefix
        return prefix

    rows, leaves = [], {}
    for key,(label,parent) in sorted(groups.items()):
        r=inventory_record("group:"+key,label,group_type,"Listed")
        r.update(category=group_type,management=path(key))
        rows.append(r)
    for key,(label,parent,state) in sorted(owners.items()):
        if owner_names[label]>1:
            label = label[:max(1,253-len(key))]+" · "+key
        r=inventory_record(key,label,owner_type,state)
        r.update(category=owner_type,subscription=label,management=path(parent) or "Unassigned")
        rows.append(r)
        leaves[key]=r
    for r in resources:
        parent=leaves.get(r.get("owner"))
        if parent:
            r.update(subscription=parent["subscription"],management=parent["management"])
        else:
            r["management"]="Organization resources"
        rows.append(r)
    if not rows or len({r["id"] for r in rows})!=len(rows):
        raise Error("Empty or ambiguous organization inventory. Check your scope and permissions.")
    if any(len(r["management"])>4096 or len(r["id"])>1024 for r in rows):
        raise Error("Organization path or resource ID too long. No partial snapshot saved.")
    checks=[dict(kind=group_type,count=len(groups)),dict(kind=owner_type,count=len(owners))]
    if resource_title:
        checks.append(dict(kind=resource_title,count=len(resources)))
    for kind,reason in notices:
        checks.append(dict(kind=kind,error=reason))
    return dict(account=api.check(account),scope=api.check(scope),rows=rows,checks=checks,
                connections=links,review=review,missing=[k for k,_ in notices])


def azure(context, progress=print, deep=False, preview=None, network=False):
    """One tenant per snapshot. Filter both directory queries by tenant."""
    progress("Checking the selected Azure tenant")
    current=api.run("azure",["account","show","--subscription",api.check(context),
                              "--query","{id:id,tenant:tenantId,username:user.name,userType:user.type}","-o","json"])
    sid=api.check(current["id"]).lower()
    tenant=api.check(current["tenant"]).lower()
    with api.azure_session(sid, progress) as client:
        return _tenant(client, tenant, api.azure_login(current), progress, deep, preview, network)


def _tenant(client, tenant, login, progress, deep, preview, network):
    sid = client.sid
    groups, owners, notices, environments = {}, {}, [], {}
    if __package__:
        from . import assessment
    else:
        import assessment
    tokens=assessment.config()["environment_tokens"]
    progress("Reading management groups and subscription ancestry")
    base=f"ResourceContainers | where tenantId =~ '{tenant}' "
    query=base+("| where type =~ 'microsoft.management/managementgroups' "
                "| project id, name, displayName=tostring(properties.displayName), "
                "parent=tostring(properties.details.parent.name) | order by id asc")
    try:
        for g in api.graph_rows(client,query):
            key=g["name"].lower()
            groups[key]=(name(g.get("displayName") or key),(g.get("parent") or "").lower())
    except Error:
        groups.clear()
        notices.append(("Group directory","Only groups in subscription ancestry are available."))
    query=base+("| where type =~ 'microsoft.resources/subscriptions' "
                "| project id, subscriptionId, name, tenantId, state=tostring(properties.state), "
                "environment=coalesce(tostring(tags.Environment),tostring(tags.environment),tostring(tags.env),tostring(tags.Env),tostring(tags.ENV),tostring(tags.ENVIRONMENT),tostring(tags.environnement),tostring(tags.Environnement),tostring(tags.stage),tostring(tags.Stage)), "
                "chain=properties.managementGroupAncestorsChain | order by id asc")
    directory={}
    displayed = set()
    pending = {}

    def preview_directory():
        if not preview or (not pending and len(displayed) >= len(groups) + len(owners)):
            return
        rows = finish(tenant,"azure-tenant",groups,pending,[],"Management group","Subscription")["rows"]
        fresh = [r for r in rows if r["id"] not in displayed]
        if fresh:
            preview(fresh)
            displayed.update(r["id"] for r in fresh)
        pending.clear()

    # Show the first verified branch before waiting for every subscription and reconciliation.
    preview_directory()
    progress("Reading Azure subscriptions")
    def add_subscription(sub):
        if sub["tenantId"].lower()!=tenant:
            raise Error("Resource Graph returned another tenant. No data saved.")
        key=api.check(sub["subscriptionId"]).lower()
        # Keep only a recognized environment classification, never the tag collection.
        tags={k:v for k,v in (sub.get("tags") or {}).items()
              if k.lower() in ("environment","env","environnement","stage")}
        if sub.get("environment"):
            tags["environment"]=sub["environment"]
        chain=sub.get("chain") or []
        if isinstance(chain,str):
            chain=json.loads(chain)
        mg_path=" / ".join(c.get("displayName") or c.get("name") or "" for c in reversed(chain))
        env,_=assessment.analyze.infer_environment(sub.get("name") or "",tags,mg_path,tokens)
        environments[key]=env
        directory[key]=dict(subscriptionId=key, name=sub.get("name"), tenantId=tenant, state=sub.get("state"),
                            tags=tags,chain=chain)
        parent=""
        for item in reversed(chain):
            group=item["name"].lower()
            if group in groups:
                display,prior=groups[group]
                if prior and parent and parent!=prior:
                    raise Error("Management groups changed during capture. Retry the read.")
                groups[group]=(display,prior or parent)
            else:
                groups[group]=(name(item.get("displayName") or group),parent)
            parent=group
        owners[key]=(name(sub.get("name") or key),parent,text(sub.get("state")))
        if preview:
            pending[key] = owners[key]
            if len(pending) >= 1000:
                preview_directory()
    # Compare the tenant query with the selected tenant's enabled CLI accounts.
    # A broad Resource Graph query may omit subscriptions in large estates.
    for sub in api.graph_rows(client,query):
        add_subscription(sub)
    preview_directory()
    cached=api.run("azure",["account","list","--query",
        "[?state=='Enabled'].{id:id,tenant:tenantId,username:user.name,userType:user.type}","-o","json"])
    # Resolve external references from the existing CLI directory only. Never
    # request resources in another tenant or add its subscriptions to the map.
    client.known_tenants = {str(item["id"]).lower():str(item["tenant"]).lower()
                            for item in cached if item.get("id") and item.get("tenant")}
    # Resource Graph is authoritative for visible subscriptions. CLI cache
    # entries can only extend that set for the selected subscription's login.
    expected, unverified = set(), set()
    for item in cached:
        if str(item.get("tenant","")).lower()!=tenant:
            continue
        key=api.check(item["id"]).lower()
        if key in owners:
            continue
        identity=api.azure_login(item)
        if key == sid or (login and identity == login):
            expected.add(key)
        elif not login or not identity:
            unverified.add(key)
    missing=sorted(expected)
    for offset in range(0,len(missing),500):
        batch=missing[offset:offset+500]
        try:
            for sub in api.graph_rows(client,query,batch):
                if sub["subscriptionId"].lower() not in batch:
                    raise Error("Unexpected subscription in tenant reconciliation.")
                add_subscription(sub)
        except api.DatasetError:
            # A stale CLI entry can cause Azure to reject the entire batch.
            # Retain verified pages and continue with independent batches.
            continue
    unavailable=(expected | unverified) - set(owners)
    if unavailable:
        notices.append(("Subscription visibility",f"{len(unavailable)} cached subscriptions could not be verified and were omitted."))
    if not owners or sid not in owners:
        raise Error("The selected subscription was absent from tenant inventory. Check your tenant and access.")
    enabled={key:label for key,(label,_,state) in owners.items()
             if state.lower() not in ("disabled","deleted","expired")}
    preview_directory()
    # Keep inactive accounts in the tree but exclude them in the query as well
    # as in our local allowlist. Bound query size and retain explicit batching
    # for incomplete or capped directories.
    client.excluded_subscriptions = tuple(sorted(set(owners) - set(enabled)))
    tenant_scope = (tenant if (network or len(enabled) > 500)
                    and 1 < len(enabled) <= len(owners) < 10000 and not missing and not unavailable
                    and len(client.excluded_subscriptions) <= 50 and not client.tenant_limit_hit else None)
    _,resources,links,review=api.azure_resources(sid,enabled,hierarchy=True,progress=progress,deep=deep,
                                                directory=directory,preview=preview,client=client,network=network,
                                                tenant_scope=tenant_scope)
    if unavailable:
        review.append(dict(table="Coverage", name="Subscription visibility", count=len(unavailable),
                           category="Partial"))
    if len(enabled)!=len(owners):
        review.append(dict(table="Coverage", name="Inactive subscriptions · listed without inventory",
                           count=len(owners)-len(enabled), category="Excluded"))
    result=finish(tenant,"azure-tenant-network" if network else "azure-tenant",groups,owners,resources,"Management group","Subscription",
                  links,review,notices=notices)
    for row in result["rows"]:
        env=environments.get(row.get("owner",row["id"]))
        if env and env!="unknown":
            row["environment"]=env
    return result


def aws(region,profile,aggregator,progress=print,deep=False,preview=None):
    flags=["--profile",api.check(profile),"--region",api.check(region),"--no-cli-pager","--output","json"]
    def org(action,query,*args):
        return api.run("aws",["organizations",action,*args,"--query",query,*flags])
    try:
        account=api.check(org("describe-organization","Organization.Id"))
        roots=org("list-roots","Roots[].{id:Id,name:Name}")
        groups={r["id"]:(name(r["name"]), "") for r in roots}
        owners={}
        queue=deque(groups)
        while queue:
            parent=queue.popleft()
            progress(f"Reading AWS Organizations · {len(groups)} groups · {len(owners)} accounts")
            for unit in org("list-organizational-units-for-parent",
                            "OrganizationalUnits[].{id:Id,name:Name}","--parent-id",parent):
                key=unit["id"]
                if key in groups:
                    raise Error("Duplicate organizational unit.")
                groups[key]=(name(unit["name"]),parent)
                queue.append(key)
            for a in org("list-accounts-for-parent","Accounts[].{id:Id,name:Name,state:State}",
                         "--parent-id",parent):
                if a["id"] in owners:
                    raise Error("Duplicate account.")
                owners[a["id"]]=(name(a["name"]),parent,text(a.get("state")))
    except Error as exc:
        raise Error("AWS Organizations could not read the directory. Check your profile and Organizations list permissions. "+str(exc)) from None
    resources=[]
    scope="aws-organization"
    if aggregator:
        if preview:
            preview(finish(account,scope,groups,owners,[],"Organizational unit","Account")["rows"])
        progress("Reading AWS Config aggregator inventory")
        scope="aws-config-"+hashlib.sha256((region+"/"+aggregator).encode()).hexdigest()[:16]
        data=api.run("aws",["configservice","select-aggregate-resource-config",
            "--configuration-aggregator-name",api.check(aggregator),
            "--expression","SELECT accountId, awsRegion, resourceType, resourceId, resourceName, "+(policies.COLUMNS if deep else "configuration.vpcId, configuration.subnetId, configuration.availabilityZone"),
            "--query","Results","--max-items","100001",*flags])
        if len(data)>100000:
            raise Error("AWS Config returned more than 100000 resources.")
        for raw in data:
            item=json.loads(raw)
            owner=item["accountId"]
            if owner not in owners:
                continue
            uid=json.dumps([owner,item.get("awsRegion"),item["resourceType"],item["resourceId"]])
            r=inventory_record("config:"+hashlib.sha256(uid.encode()).hexdigest(),
                item.get("resourceName") or item["resourceId"],item["resourceType"],"Recorded",item.get("awsRegion"))
            networks.aws(r,item.get("configuration") or {},item["resourceId"])
            if deep:
                policies.aws(r,item.get("configuration") or {})
            r["owner"]=owner
            resources.append(r)
    records,checks=[],[]
    if aggregator:
        # Network review (hubs, peerings, egress, exposure, findings) like the Azure read, from the same aggregator.
        records,checks=cloudnet.aws_config(api,flags,aggregator,owners,progress)
        def make_row(rec,rid):
            r=inventory_record(rid,rec["name"] or rec["id"],rec["type"],"Recorded",rec["region"] or "Global")
            networks.aws(r,{k:cloudnet.g(rec["cfg"],k) for k in ("vpcId","subnetId","availabilityZone")},rec["id"])
            r["owner"]=rec["owner"]
            return r
        cloudnet.aws_index(records,resources,lambda rec:cloudnet.config_row_id(rec["owner"],rec.get("region_raw"),rec["type"],rec["id"]),make_row)
    review=policies.review(resources) if deep else []
    result=finish(account,scope,groups,owners,resources,"Organizational unit","Account",
                  review=review if (deep or aggregator) else None, resource_title="AWS Config records" if aggregator else None)
    if records:
        progress("Reviewing AWS network configuration locally")
        result["connections"]=result.get("connections") or []
        cloudnet.review(cloudnet.aws_net(records),result["rows"],result["review"],result["connections"])
    if checks:
        cloudnet.record_coverage(result["review"],checks)
    return result


def gcp(org,progress=print,deep=False,preview=None):
    if not org.isascii() or not org.isdigit() or len(org)>32:
        raise Error("Enter the numeric Google Cloud organization ID.")
    progress("Reading folders, projects and resources from Cloud Asset Inventory")
    root="organizations/"+org
    fields="name,assetType,displayName,project,organization,parentFullResourceName,location,state"
    try:
        data=api.run("gcp",["asset","search-all-resources","--scope="+root,"--read-mask="+fields,
                            "--format=json("+fields+")","--limit=100001","--quiet"])
    except Error as exc:
        raise Error("Check the organization ID and Cloud Asset Inventory search access. "+str(exc)) from None
    if len(data)>100000:
        raise Error("Google Cloud returned more than 100000 records. Select a project.")
    groups={root:("Organization "+org,"")}
    owners,resources={},[]
    prefix="//cloudresourcemanager.googleapis.com/"
    for item in data:
        if item.get("organization") and item["organization"]!=root:
            raise Error("Cloud Asset Inventory returned another organization.")
        key=item["name"].removeprefix(prefix)
        parent=(item.get("parentFullResourceName") or "").removeprefix(prefix)
        label=name(item.get("displayName") or key.rsplit("/",1)[-1])
        kind=item["assetType"]
        if kind=="cloudresourcemanager.googleapis.com/Organization":
            if key!=root:
                raise Error("Unexpected organization.")
            groups[root]=(label,"")
        elif kind=="cloudresourcemanager.googleapis.com/Folder":
            groups[key]=(label,parent or root)
        elif kind=="cloudresourcemanager.googleapis.com/Project":
            owners[key]=(label,parent or root,text(item.get("state")))
        else:
            r=inventory_record(item["name"],label,kind,item.get("state"),item.get("location"))
            if kind=="compute.googleapis.com/Network":
                networks.google(r,{})
            if item.get("project"):
                r["owner"]=item["project"]
            resources.append(r)
    for r in resources:
        if "owner" in r and r["owner"] not in owners:
            owners[r["owner"]]=(name(r["owner"]),"","Referenced only")
    if not data:
        raise Error("No organization records returned. Verify Cloud Asset Inventory access.")
    notices=[]
    if deep:
        if preview and (owners or groups):
            preview(finish(org,"gcp-organization",groups,owners,[],"Folder","Project")["rows"])
            preview(resources)
    assets,net_checks=cloudnet.gcp_assets(api,org,progress)
    placement={r["name"]:r.get("resource") or {} for r in assets} if deep else {}
    for r in resources:
        if str(r["id"]).startswith("//"):
            r["_key"]=r["id"].lower()
        if r["id"] in placement:
            networks.google(r,placement[r["id"]].get("data") or {})
        if r["type"]=="compute.googleapis.com/Subnetwork":
            r["category"]="Subnet"
    result=finish(org,"gcp-organization",groups,owners,resources,"Folder","Project",
                  resource_title="Cloud Asset Inventory records",notices=notices,review=[])
    if assets:
        progress("Reviewing Google Cloud network configuration locally")
        result["connections"]=result.get("connections") or []
        cloudnet.review(cloudnet.gcp_net(assets),result["rows"],result["review"],result["connections"])
    else:
        for r in result["rows"]:
            r.pop("_key",None)
    cloudnet.record_coverage(result["review"],net_checks)
    return result
