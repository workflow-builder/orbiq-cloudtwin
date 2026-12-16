"""Scoped configuration inventory. Only provider CLIs handle cloud credentials."""
import json
import re
import shutil
import subprocess

TOOLS = {"azure": "az", "aws": "aws", "gcp": "gcloud"}
LOGIN = {"azure": ["login", "--use-device-code", "--output", "none"],
         "gcp": ["auth", "login"], "aws": ["sso", "login"]}


def check(value):
    if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}", value):
        raise ValueError("Use a simple account, profile, region or scope name.")
    return value


def run(provider, args, login=False):
    tool = shutil.which(TOOLS[provider])
    if not tool:
        raise ValueError(f"Install {TOOLS[provider]} and sign in first.")
    result = subprocess.run([tool, *args], timeout=600 if login else 120,
                            capture_output=not login)
    if result.returncode:
        raise ReadError(failure((result.stderr or b"").decode(errors="replace")))
    if not login:
        return json.loads(result.stdout)


def sign_in(provider, profile):
    args = LOGIN[provider] + (["--profile", check(profile)] if provider == "aws" else [])
    run(provider, args, login=True)


def inventory(provider, account, scope, profile):
    # Fetch a single operator-selected group, stack or zone, never a tenant crawl.
    check(account)
    check(scope)
    if provider == "azure":
        data = run(provider, ["group", "show", "--subscription", account, "-n", scope,
                              "--query", "id", "-o", "json"])
        account = data.split("/")[2].lower()
        check(account)
        rows = run(provider, ["resource", "list", "--subscription", account, "-g", scope,
                              "--query", "[].{id:id,name:name,type:type,region:location,state:provisioningState}",
                              "-o", "json"])
    elif provider == "aws":
        flags = ["--profile", check(profile), "--region", account, "--no-cli-pager", "--output", "json"]
        data = run(provider, ["cloudformation", "describe-stacks", "--stack-name", scope,
                              "--query", "Stacks[0].StackId", *flags])
        region = account
        account = check(data.split(":")[4]) + "." + region
        rows = run(provider, ["cloudformation", "list-stack-resources", "--stack-name", data,
                              "--query", "StackResourceSummaries[].{id:LogicalResourceId,name:LogicalResourceId,type:ResourceType,state:ResourceStatus}", *flags])
        for row in rows:
            row["region"] = region
    else:
        zones = [] if scope == "all-zones" else ["--zones",scope]
        data = run(provider, ["compute", "instances", "list", "--project", account, *zones,
                              "--format=json(id,name,status,zone)", "--quiet"])
        rows = [dict(id=str(x["id"]), name=x["name"], type="Compute instance",
                     region=x.get("zone",scope).split("/")[-1], state=x["status"]) for x in data]
    if not isinstance(rows, list) or len(rows) > 5000:
        raise ValueError("Unsupported inventory size. Choose a smaller scope.")
    for row in rows:
        for key in ("name", "id", "type", "region", "state"):
            if not row.get(key) and key in ("state", "region"):
                row[key] = "Unreported"
            if not isinstance(row.get(key), str) or not 0 < len(row[key]) <= (1024 if key == "id" else 256):
                raise ValueError("Incomplete or invalid provider record.")
    if len({x["id"] for x in rows}) != len(rows):
        raise ValueError("Duplicate resource identifiers. No snapshot written.")
    return account, sorted(rows, key=lambda row: row["id"])


def session(provider):
    """Inspect local CLI settings without requesting credentials or inventory."""
    tool = shutil.which(TOOLS[provider])
    if not tool:
        return {"state":"missing"}

    def local(*args):
        result = subprocess.run([tool, *args], capture_output=True, timeout=12,
                                stdin=subprocess.DEVNULL)
        if result.returncode:
            if provider == "azure" and b"az login" in result.stderr:
                return {}
            raise ValueError("Unable to check CLI")
        return json.loads(result.stdout)

    try:
        if provider == "azure":
            data = local("account", "show", "--query", "{id:id,state:state}", "-o", "json")
            if not data.get("id"):
                return {"state":"signin"}
            return dict(state="active" if data.get("state")=="Enabled" else "unknown",
                        account=data["id"])
        if provider == "gcp":
            auth = local("auth","list","--filter=status:ACTIVE","--format=json(status)","--quiet")
            config = local("config","list","--format=json(core.project,compute.zone)","--quiet")
            return dict(state="active" if auth else "signin",
                        account=config.get("core",{}).get("project",""),
                        scope=config.get("compute",{}).get("zone",""))
        # Profiles alone cannot prove an AWS session is valid.
        result = subprocess.run([tool,"configure","list-profiles"],capture_output=True,
                                stdin=subprocess.DEVNULL,timeout=10)
        if result.returncode:
            return {"state":"unknown"}
        profiles = [p for p in result.stdout.decode().splitlines()
                    if re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}",p)]
        return dict(state="profile" if profiles else "signin",profiles=profiles)
    except (OSError, ValueError, TypeError, AttributeError, subprocess.TimeoutExpired):
        return {"state":"unknown"}


def sessions():
    from concurrent.futures import ThreadPoolExecutor
    with ThreadPoolExecutor(max_workers=3) as pool:
        results = dict(zip(TOOLS, pool.map(session, TOOLS)))
    messages = {"active":"Local sign-in found", "signin":"Sign in required",
                "missing":"CLI not installed", "unknown":"Could not check sign-in",
                "profile":"Profile available · session unverified"}
    for provider, status in results.items():
        print(f"  {TOOLS[provider]:8} {messages[status['state']]}", flush=True)
    return results


class ReadError(ValueError):
    """Safe user feedback. Provider stderr can include account details."""


def failure(message):
    message = message.lower()
    for patterns, reason in [
        (("service_disabled", "not been used", "api has not", "api is disabled", "enable it"), "API disabled"),
        (("reauth", "invalid_grant", "expired", "login", "not logged in", "no active account"), "Sign in again"),
        (("permission", "forbidden", "accessdenied", "403", "not authorized"), "Permission denied"),
        (("not found", "notfound", "does not exist", "404"), "Scope not found"),
        (("timed out", "connection", "network", "name resolution"), "Connection failed"),
        (("quota", "rate limit", "429"), "Rate limited"),
    ]:
        if any(pattern in message for pattern in patterns):
            return reason
    return "CLI request failed"


# Only these projections leave the provider CLI. No environment variables,
# connection strings, object listings, IAM data or service endpoints.
GCP_PROJECT = {
    "Compute instance": ["compute", "instances", "list", "--format=json(id,name,zone,status)"],
    "Cloud Run service": ["run", "services", "list",
                          "--format=json(metadata.name,metadata.uid,metadata.labels.'cloud.googleapis.com/location',status.conditions[].type,status.conditions[].status)"],
    "Cloud SQL instance": ["sql", "instances", "list", "--format=json(name,region,state)"],
    "Storage bucket": ["storage", "buckets", "list", "--format=json(name,location)"],
}


def project_row(kind, item):
    if kind == "Compute instance":
        name, region, state = item["name"],item["zone"].split("/")[-1],item["status"]
        uid = str(item["id"])
    elif kind == "Cloud Run service":
        meta = item["metadata"]
        name = meta["name"]
        region = meta.get("labels",{}).get("cloud.googleapis.com/location") or meta.get("location") or "Unreported"
        uid = meta.get("uid") or region + "/" + name
        ready = next((str(c.get("status")) for c in item.get("status",{}).get("conditions",[])
                      if c.get("type")=="Ready"),None)
        state = {"True":"Ready","False":"Not ready"}.get(ready, "Unreported")
    elif kind == "Cloud SQL instance":
        name = uid = item["name"]
        region, state = item["region"],item["state"]
    else:
        name = uid = item["name"]
        region, state = item["location"].lower(), "Listed"
    row=dict(name=name,id=kind+"/"+uid,type=kind,region=region,state=state)
    if not all(isinstance(v,str) and 0<len(v)<=256 and v.isprintable() for v in row.values()):
        raise ValueError("Invalid metadata")
    return row


def project_inventory(account):
    from concurrent.futures import ThreadPoolExecutor
    check(account)

    def read(kind):
        try:
            items=run("gcp",[*GCP_PROJECT[kind],"--project",account,"--quiet"])
            if not isinstance(items,list):
                raise ValueError("Invalid response")
            rows=[project_row(kind,item) for item in items]
            if len({r["id"] for r in rows}) != len(rows):
                raise ValueError("Duplicate IDs")
            return rows,dict(kind=kind,count=len(rows))
        except ReadError as error:
            reason=str(error)
        except subprocess.TimeoutExpired:
            reason="Request timed out"
        except (TypeError, KeyError, ValueError, AttributeError, OSError):
            reason="Unexpected CLI response"
        return [],dict(kind=kind,error=reason)

    rows, checks=[],[]
    with ThreadPoolExecutor(max_workers=4) as pool:
        for result,summary in pool.map(read,GCP_PROJECT):
            rows.extend(result)
            checks.append(summary)
    if len(rows)>5000:
        raise ReadError("Over 5,000 records. Select a smaller scope.")
    return sorted(rows,key=lambda r:r["id"]),checks


AZURE_CATEGORIES = {
    "microsoft.network/virtualnetworks": "Virtual network",
    "microsoft.network/virtualnetworkgateways": "Gateway",
    "microsoft.network/applicationgateways": "Application gateway",
    "microsoft.network/privateendpoints": "Private endpoint",
    "microsoft.network/publicipaddresses": "Public IP",
    "microsoft.network/networksecuritygroups": "Network security group",
}


def azure_inventory(subscription):
    """Read inventory for the single subscription selected by the operator."""
    account = run("azure", ["account", "show", "--subscription", check(subscription),
                            "--query", "{id:id,name:name}", "-o", "json"])
    sid = check(account["id"])
    rows, ids, tokens = [], set(), set()
    networks, peers = {}, set()
    options = {"resultFormat": "objectArray", "$top": 1000}
    query = ("Resources | project id, name, type, region=location, "
             "resourceGroup, state=tostring(properties.provisioningState), "
             "sku=tostring(sku.name), peers=properties.virtualNetworkPeerings | order by id asc")
    while True:
        request = {"subscriptions": [sid], "query": query, "options": options}
        # az rest resolves the relative path against the CLI's configured cloud.
        page = run("azure", ["rest", "--method", "post", "--url",
                             "/providers/Microsoft.ResourceGraph/resources?api-version=2022-10-01",
                             "--subscription", sid, "--body", json.dumps(request), "-o", "json"])
        if not isinstance(page.get("data"), list) or page.get("error"):
            raise ReadError("Resource Graph did not return inventory.")
        for item in page["data"]:
            row = {k: item.get(k) or "Unreported" for k in ("id", "name", "type", "region", "state")}
            row.update(subscription=account["name"], group=item.get("resourceGroup") or "Unreported")
            if item.get("sku"):
                row["sku"]=item["sku"]
            if any(not isinstance(v, str) or not v or len(v) > (1024 if k=="id" else 256)
                   or any(ord(c)<32 or ord(c)==127 for c in v) for k,v in row.items()):
                raise ReadError("Invalid Resource Graph record.")
            rid = row["id"].lower()
            if not rid.startswith("/subscriptions/"+sid.lower()+"/") or rid in ids:
                raise ReadError("Inconsistent Resource Graph result. Retry the read.")
            ids.add(rid)
            resource_type = row["type"].lower()
            category = AZURE_CATEGORIES.get(resource_type)
            if category:
                row["category"] = category
            if resource_type=="microsoft.network/virtualnetworks":
                networks[rid]=row["id"]
                for item_peer in item.get("peers") or []:
                    remote = (item_peer.get("properties") or {}).get("remoteVirtualNetwork") or {}
                    other = str(remote.get("id") or "").lower()
                    if other.startswith("/subscriptions/"+sid.lower()+"/") and other!=rid:
                        peers.add(tuple(sorted((rid,other))))
            rows.append(row)
            if len(rows)>100000:
                raise ReadError("Choose a smaller scope. No partial result was saved.")
        token = page.get("$skipToken")
        if not token:
            if str(page.get("resultTruncated")).lower()=="true" or page.get("totalRecords",len(rows))!=len(rows):
                raise ReadError("Incomplete Resource Graph result. No partial result was saved.")
            links = [dict(source=networks[a],target=networks[b],kind="peering")
                     for a,b in sorted(peers) if a in networks and b in networks]
            return sid.lower(), rows, links
        if not isinstance(token,str) or token in tokens or not page["data"]:
            raise ReadError("Resource Graph paging stalled.")
        tokens.add(token)
        options["$skipToken"] = token
