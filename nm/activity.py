"""Operator-requested, read-only change attribution for a pair of local snapshots."""
from datetime import datetime, timezone, timedelta
import hashlib
import json
import re

if __package__:
    from . import providers as api
else:
    import providers as api

LIMIT = 2000


def utc(value):
    dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
    return dt.astimezone(timezone.utc)


def iso(dt):
    return dt.isoformat(timespec="milliseconds").replace("+00:00", "Z")


def clean(value):
    return " ".join(str(value or "").split())[:256]


def digest(key):
    return hashlib.sha256(key.lower().encode()).hexdigest()[:32]


def azure(rows, start, end):
    ids = {k.lower(): k for k in rows}
    subs = sorted({k.split("/")[2] for k in ids if re.match(r"^/subscriptions/[a-f0-9-]+/", k)})
    imported = not subs and any(k.startswith("subs-") for k in rows)
    if imported:
        enabled=api.run("azure",["account","list","--query","[?state=='Enabled'].id","-o","json"])
        subs=sorted({sid.lower() for sid in enabled if re.fullmatch("[a-fA-F0-9-]+",sid) and "subs-"+digest(sid) in rows})
    if not subs:
        raise api.ReadError("No matching subscription resource IDs. Check your Azure sign-in and snapshot scope.")
    query = f"""resourcechanges
| extend t=todatetime(properties.changeAttributes.timestamp)
| where t between (datetime({start}) .. datetime({end}))
| project id,t,target=tolower(tostring(properties.targetResourceId)),
  action=tostring(properties.changeType),who=tostring(properties.changeAttributes.changedBy),
  actorType=tostring(properties.changeAttributes.changedByType),client=tostring(properties.changeAttributes.clientType),
  changes=properties.changes
| order by t asc, id asc"""
    with api.azure_session(subs[0]) as client:
        yield from azure_events(client, subs, query, ids, imported, rows)


def azure_events(client, subs, query, ids, imported, rows):
    for offset in range(0,len(subs),200):
        batch = subs[offset:offset+200]
        for event in api.graph_rows(client, query, batch):
            target = str(event.get("target") or "").lower()
            if not target.startswith("/subscriptions/") or target.split("/")[2] not in batch:
                continue
            original = target
            match=None
            while target:
                if imported:
                    suffix="-"+digest(target)
                    match=next((table+suffix for table in ("paas","vnets","subnets","pes","gateways","appgws","pips","exposure","findings","diag")
                                if table+suffix in rows),None)
                else:
                    match=ids.get(target)
                if match:
                    break
                target = target.rpartition("/")[0]
            if not match:
                continue
            who = clean(event.get("who"))
            if not who or who == "Unspecified":
                who = "Azure platform"
            elif event.get("actorType") not in (None,"","User"):
                who += " ("+clean(event["actorType"])+")"
            action = clean(event["action"])
            if target != original:
                action += " · "+original.split("/")[-1]
            yield match,event["t"],action,who,event.get("client"),sorted(event.get("changes") or {})


def google(rows, start, end, snap, project):
    organization = snap["scope"]=="gcp-organization"
    if organization:
        if not project or "projects/"+api.check(project) not in rows:
            raise api.ReadError("Choose a project number present in this organization.")
    else:
        project = api.check(snap["account"])
    names = {}
    for key,r in rows.items():
        name,region = r["name"],r["region"]
        if organization:
            if r.get("owner") != "projects/"+project:
                continue
            names[key] = key
            names[key.split("/",3)[-1]] = key
        elif r["type"] in ("VPC network","Subnet"):
            names[key.split("/",1)[1]]=key
        elif r["type"]=="Storage bucket":
            names["projects/_/buckets/"+name] = key
        elif r["type"]=="Cloud Run service":
            names[f"projects/{project}/locations/{region}/services/{name}"] = key
            names[f"namespaces/{project}/services/{name}"] = key
        elif r["type"]=="Compute instance":
            names[f"projects/{project}/zones/{region}/instances/{name}"] = key
        elif r["type"]=="Cloud SQL instance":
            names[f"projects/{project}/instances/{name}"] = key
    query = f'log_id("cloudaudit.googleapis.com/activity") AND timestamp >= "{start}" AND timestamp <= "{end}" AND (NOT protoPayload.status.code:* OR protoPayload.status.code=0)'
    data = api.run("gcp",["logging","read",query,"--project",project,"--limit=2001","--quiet",
        "--format=json(timestamp,protoPayload.resourceName,protoPayload.methodName,protoPayload.serviceName,protoPayload.authenticationInfo.principalEmail)"])
    for e in data:
        p = e.get("protoPayload",{})
        rid = names.get(p.get("resourceName"))
        if rid:
            yield rid,e["timestamp"],p.get("methodName"),(p.get("authenticationInfo") or {}).get("principalEmail"),p.get("serviceName"),[]
    if len(data)>LIMIT:
        yield None


def amazon(rows, start, end, snap, profile, region):
    aggregate = snap["scope"].startswith("aws-config-")
    if not aggregate:
        account,_,region = snap["account"].partition(".")
    if not region:
        raise api.ReadError("Enter the AWS region to review.")
    flags = ["--profile",api.check(profile),"--region",api.check(region),"--output","json","--no-cli-pager"]
    caller = api.run("aws",["sts","get-caller-identity","--query","Account",*flags])
    names = {}
    if aggregate:
        if caller not in rows:
            raise api.ReadError("The profile account is absent from this organization.")
        for k,r in rows.items():
            if r.get("owner")==caller and r["region"]==region:
                names[(r["type"],r["name"])] = k
    elif snap["scope"]=="aws-region":
        if caller!=account:
            raise api.ReadError("The AWS profile account differs from the snapshot.")
        for key,r in rows.items():
            names[(r["type"],key)]=key
    else:
        if caller!=account:
            raise api.ReadError("The AWS profile account differs from the snapshot.")
        for r in api.run("aws",["cloudformation","list-stack-resources","--stack-name",api.check(snap["scope"]),
                "--query","StackResourceSummaries[].[ResourceType,PhysicalResourceId,LogicalResourceId]",*flags]):
            if r[2] in rows and r[1]:
                names[(r[0],r[1])] = r[2]
    events = api.run("aws",["cloudtrail","lookup-events","--start-time",start,"--end-time",end,
        "--lookup-attributes","AttributeKey=ReadOnly,AttributeValue=false","--max-items","2001",
        "--query","Events[].{t:EventTime,who:Username,action:EventName,client:EventSource,refs:Resources}",*flags])
    for event in events:
        for ref in event.get("refs") or []:
            kind, name = ref.get("ResourceType"),ref.get("ResourceName")
            key = names.get((kind,name))
            if aggregate:
                uid=json.dumps([caller,region,kind,name])
                exact="config:"+hashlib.sha256(uid.encode()).hexdigest()
                if exact in rows:
                    key=exact
            if key:
                yield key,event["t"],event["action"],event.get("who"),event.get("client"),[]
    if len(events)>LIMIT:
        yield None


def lookup(old, new, profile="default", region="", project=""):
    if old["id"]==new["id"] or any(old[k]!=new[k] for k in ("account","scope","provider")):
        raise api.ReadError("Select two snapshots of the same source.")
    before,after = utc(old["capturedAt"]),utc(new["capturedAt"])
    if before>after:
        raise api.ReadError("Select an earlier baseline.")
    pad = timedelta(minutes=10)
    start,end = iso(before-pad),iso(after+pad)
    rows = {r["id"]:r for s in (old,new) for r in s["resources"]}
    provider = new["provider"]
    if provider=="azure":
        if after<datetime.now(timezone.utc)-timedelta(days=14):
            raise api.ReadError("Comparison is older than Azure’s 14-day change history.")
        stream = azure(rows,start,end)
    elif provider=="gcp":
        stream = google(rows,start,end,new,project)
    else:
        stream = amazon(rows,start,end,new,profile,region)
    events = []
    partial = provider=="azure" and before<datetime.now(timezone.utc)-timedelta(days=14)
    seen = set()
    for item in stream:
        if not item or len(events)>=LIMIT:
            partial = True
            break
        key,stamp,action,actor,client,fields = item
        at = iso(utc(stamp))
        identity = (key,at,clean(action),clean(actor))
        if not start<=at<=end or identity in seen:
            continue
        seen.add(identity)
        events.append(dict(resourceId=key,at=at,action=clean(action) or "Change",
            actor=clean(actor) or "Unreported",client=clean(client) or "Unreported",
            fields=[clean(f) for f in fields[:32] if clean(f)]))
    return dict(baseline=old["id"],start=start,end=end,events=sorted(events,key=lambda x:x["at"]),partial=partial)
