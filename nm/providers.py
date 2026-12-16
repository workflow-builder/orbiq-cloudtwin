"""Scoped configuration inventory. Provider CLIs supply local authentication."""
import hashlib
from itertools import chain
import json
import time
import sys
if __package__:
    from . import assessment, azure_http, policies, networks as placement
else:
    import assessment, azure_http, policies, networks as placement
import re
import shutil
import subprocess
import tempfile
from contextlib import ExitStack, nullcontext
from pathlib import Path

MAX_RECORDS = 250_000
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
    rest = provider == "azure" and args[0] == "rest"
    graph = rest and "--body" in args
    stage = {
        "account":"Subscription check", "rest":"Azure Resource Graph" if graph else "Azure resource settings",
        "group":"Resource group check", "resource":"Azure resource list",
        "login":"Azure sign-in",
    }.get(args[0], "Azure CLI") if provider == "azure" else None
    with ExitStack() as stack:
        args = list(args)
        if rest:
            # az rest normally parses and reformats the whole page for the terminal.
            # Read the original response bytes instead, including on Windows and behind a proxy.
            folder = Path(stack.enter_context(tempfile.TemporaryDirectory()))
            response = folder / "response.json"
            args.extend(["--output-file", str(response)])
            if graph:
                path = folder / "query.json"
                i = args.index("--body")+1
                path.write_text(args[i], encoding="utf-8")
                args[i] = "@"+str(path)
        if provider == "azure" and not login:
            args.append("--only-show-errors")
        try:
            result = subprocess.run([tool, *args], timeout=600 if login else 120,
                                    capture_output=not login, stdin=None if login else subprocess.DEVNULL)
        except subprocess.TimeoutExpired:
            error = TransientGraphError if graph else ReadError
            raise error((stage or TOOLS[provider])+" timed out. Check the network and retry.") from None
        if rest and not result.returncode:
            # Some CLI wrappers only support stdout. Never mix streams or substitute
            # terminal text for an empty or malformed response file.
            raw = response.read_bytes() if response.is_file() else result.stdout
            return azure_response(raw, graph, "az rest")
    if result.returncode:
        message=(result.stderr or b"").decode(errors="replace")
        if stage:
            error = azure_failure(stage,message,result.returncode)
            if stage == "Azure Resource Graph" and re.search(
                    r"throttl|too ?many ?requests|\b(?:429|502|503|504)\b|serviceunavailable", message, re.I):
                raise TransientGraphError(error)
            if graph and ("Access denied." in error or "Azure rejected the query." in error):
                raise DatasetError(error)
            raise ReadError(error)
        raise ReadError(failure(message))
    if not login:
        try:
            return json.loads(result.stdout)
        except ValueError:
            raise ReadError((stage or TOOLS[provider])+" returned invalid JSON. Check the CLI version and retry.") from None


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
                              "--format=json(id,name,status,zone,networkInterfaces[].network,networkInterfaces[].subnetwork,networkInterfaces[].accessConfigs[].type,networkInterfaces[].ipv6AccessConfigs[].type)", "--quiet"])
        rows = [placement.google(policies.google(dict(id=str(x["id"]), name=x["name"], type="Compute instance",
                     region=x.get("zone",scope).split("/")[-1], state=x["status"]),x),x) for x in data]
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
            if provider == "azure" and b"az login" in result.stderr.lower():
                return {}
            raise ValueError("Unable to check CLI")
        return json.loads(result.stdout)

    try:
        if provider == "azure":
            data = local("account", "show", "--query", "{id:id,state:state}", "-o", "json")
            if not data.get("id"):
                return {"state":"signin"}
            try:
                choices = local("account","list","--query","[?state=='Enabled'].{name:name,id:id,tenant:tenantId}","-o","json")
                choices = [c for c in choices if isinstance(c,dict) and c.get("id") and c.get("name")]
            except (OSError, ValueError, TypeError, subprocess.TimeoutExpired):
                choices = []
            return dict(state="active" if data.get("state")=="Enabled" else "unknown",
                        account=data["id"],subscriptions=choices)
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


class DatasetError(ReadError):
    """A dataset can be incomplete without invalidating other authorized datasets."""


class TransientGraphError(DatasetError):
    """Retry just this page, keeping the same scope and continuation token."""


class IncompletePage(TransientGraphError):
    """A successful HTTP/CLI exit with an unreadable response body."""


def azure_response(raw, graph, transport):
    # Never put raw payloads, request bodies or account identifiers in diagnostics.
    stage = "Azure Resource Graph" if graph else "Azure resource settings"
    label = f"{stage} ({transport})"
    try:
        value = json.loads(raw)
    except (ValueError, RecursionError):
        prefix = raw[:512].removeprefix(b"\xef\xbb\xbf").lstrip().lower()
        if prefix.startswith(b"<"):
            raise ReadError(f"{label} returned a web page instead of JSON. Check the proxy or network sign-in for Azure Resource Manager.") from None
        kind = "an empty response" if not raw.strip() else "incomplete or malformed JSON"
        error = IncompletePage if graph else ReadError
        raise error(f"{label} returned {kind} ({len(raw):,} bytes). Check the network or proxy.") from None
    if not isinstance(value, dict):
        raise ReadError(f"{label} returned an unexpected JSON format. Check the Azure endpoint.")
    return value


def azure_failure(stage, message, exit_code):
    # Only return fixed diagnostics. Raw CLI output can contain account data.
    text=message.lower()
    if any(s in text for s in ("aadsts", "interaction_required","unauthorized","authenticationfailed","invalid_grant","expired","az login","401")):
        reason="Sign in again with az login --use-device-code and choose Check again."
    elif any(s in text for s in ("subscriptionnotfound","no subscriptions","doesn't exist in cloud","cannot find subscription","subscription not found")):
        reason="That subscription is unavailable. Check the tenant and select an enabled subscription."
    elif "resourcegroupnotfound" in text:
        reason="The resource group was not found. Check its name and subscription."
    elif any(s in text for s in ("authorizationfailed","forbidden","does not have authorization","403","permission denied")):
        reason="Access denied. Check the tenant, subscription and Reader access for this scope."
    elif any(s in text for s in ("invalidquery","parserfailure","badrequest","invalidapiversion","invalidrequest","invalid query")):
        reason="Azure rejected the query. Try Subscription · Resource list for basic inventory."
    elif any(s in text for s in ("unrecognized arguments","not a valid command","misspelled","invalid choice")):
        reason="The installed Azure CLI rejected the command. Check az version and update the CLI."
    elif "certificate" in text or "ssl" in text:
        reason="TLS verification failed. Check your network, proxy and trusted certificates."
    elif any(s in text for s in ("429","throttl","toomanyrequests")):
        reason="Azure rate limited this read. Wait a minute before retrying."
    elif any(s in text for s in ("connection", "timed out", "name resolution","proxyerror")):
        reason="Azure could not be reached. Check the network or proxy."
    elif stage=="Azure Resource Graph":
        reason="Try Subscription · Resource list for basic inventory, or sign in again."
    else:
        reason="Run az account show in this terminal and verify the subscription and scope."
    return f"{stage} failed (exit {exit_code}). {reason}"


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
    "Compute instance": ["compute", "instances", "list", "--format=json(id,name,zone,status,networkInterfaces[].network,networkInterfaces[].subnetwork,networkInterfaces[].accessConfigs[].type,networkInterfaces[].ipv6AccessConfigs[].type)"],
    "Cloud Run service": ["run", "services", "list",
                          "--format=json(metadata.name,metadata.uid,metadata.annotations.'run.googleapis.com/ingress',metadata.labels.'cloud.googleapis.com/location',status.conditions[].type,status.conditions[].status)"],
    "Cloud SQL instance": ["sql", "instances", "list", "--format=json(name,region,state,settings.ipConfiguration.ipv4Enabled)"],
    "VPC network":["compute","networks","list","--format=json(name,selfLink,peerings[].network,peerings[].state)"],
    "Subnet":["compute","networks","subnets","list","--format=json(name,selfLink,network,region)"],
    "Storage bucket": ["storage", "buckets", "list", "--format=json(name,location,public_access_prevention,iamConfiguration.publicAccessPrevention)"],
}


def project_row(kind, item):
    if kind == "Compute instance":
        name, region, state = item["name"],item["zone"].split("/")[-1],item["status"]
        uid = str(item["id"])
    elif kind in ("VPC network","Subnet"):
        name=item["name"]
        region="Global" if kind=="VPC network" else placement.leaf(item["region"])
        uid=placement.gcp_id(item["selfLink"])
        state="Listed"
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
    return placement.google(policies.google(row,item),item)


def project_inventory(account,with_links=False,progress=None):
    from concurrent.futures import ThreadPoolExecutor
    check(account)

    def read(kind):
        try:
            items=run("gcp",[*GCP_PROJECT[kind],"--project",account,"--quiet"])
            if not isinstance(items,list):
                raise ValueError("Invalid response")
            rows=[project_row(kind,item) for item in items]
            if with_links:
                for r,item in zip(rows,items):
                    if kind=="VPC network":
                        r["_links"]=[placement.gcp_id(p.get("network")) for p in item.get("peerings") or [] if p.get("state")=="ACTIVE"]
                    elif kind=="Subnet":
                        r["_links"]=[placement.gcp_id(item.get("network"))]
                    elif kind=="Compute instance":
                        r["_links"]=[placement.gcp_id(p.get("subnetwork")) for p in item.get("networkInterfaces") or []]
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
    if progress:
        progress("Reading Google Cloud services")
    with ThreadPoolExecutor(max_workers=4) as pool:
        for result,summary in pool.map(read,GCP_PROJECT):
            rows.extend(result)
            checks.append(summary)
            if progress:
                progress(f"Checked {len(checks)} of {len(GCP_PROJECT)} services · {len(rows):,} records")
    if len(rows)>5000:
        raise ReadError("Over 5,000 records. Select a smaller scope.")
    rows.sort(key=lambda r:r["id"])
    return (rows,checks,placement.google_links(rows)) if with_links else (rows,checks)


AZURE_CATEGORIES = {
    "microsoft.network/virtualnetworks": "Virtual network",
    "microsoft.network/virtualnetworkgateways": "Gateway",
    "microsoft.network/applicationgateways": "Application gateway",
    "microsoft.network/privateendpoints": "Private endpoint",
    "microsoft.network/publicipaddresses": "Public IP",
    "microsoft.network/networksecuritygroups": "Network security group",
}


def azure_basic_inventory(subscription):
    """Explicit alternative when Resource Graph is unavailable. Same subscription only."""
    account = run("azure", ["account", "show", "--subscription", check(subscription),
                            "--query", "{id:id,name:name}", "-o", "json"])
    sid = check(account["id"]).lower()
    data = run("azure", ["resource","list","--subscription",sid,"--query",
                         "[].{id:id,name:name,type:type,region:location,group:resourceGroup,state:provisioningState}",
                         "-o","json"])
    if not isinstance(data,list) or len(data)>MAX_RECORDS:
        raise ReadError("Invalid or oversized Azure inventory. Choose a resource group.")
    ids, rows = set(), []
    for item in data:
        row = {k:item.get(k) or "Unreported" for k in ("region","state","group")}
        row.update(id=item.get("id"), name=item.get("name"), type=item.get("type"), subscription=account["name"])
        if any(not isinstance(v,str) or not v or len(v)>(1024 if k=="id" else 256)
               or not v.isprintable() for k,v in row.items()):
            raise ReadError("Invalid resource list record. No partial snapshot saved.")
        rid = row["id"].lower()
        if not rid.startswith("/subscriptions/"+sid+"/") or rid in ids:
            raise ReadError("Unexpected subscription or duplicate resource. No partial snapshot saved.")
        ids.add(rid)
        category = AZURE_CATEGORIES.get(row["type"].lower())
        if category:
            row["category"]=category
        rows.append(row)
    return sid, rows


def azure_session(sid, progress=None):
    return azure_http.Session(sys.modules[__name__], sid, progress)


def graph_rows(client, query, subscriptions=None, top=1000):
    options = {"resultFormat":"objectArray","$top":top}
    tokens = set()
    count = 0
    while True:
        request = {"query":query, "options":options}
        if subscriptions is not None:
            request["subscriptions"] = subscriptions
        # Keep retries inside the current page. Never rewind the directory or lose the cursor.
        for delay in (2, 5, 15, None):
            try:
                page = client.graph(request)
                break
            except TransientGraphError as exc:
                if delay is None:
                    raise type(exc)(f"Page {len(tokens)+1} failed after 4 attempts. {exc}") from None
                if isinstance(exc, IncompletePage) and not tokens:
                    options["$top"] = max(1, options["$top"] // 2)
                if getattr(client, "progress", None):
                    client.progress(f"Resource Graph · retrying page {len(tokens)+1} in {delay}s · up to {options['$top']} rows · {exc}")
                time.sleep(delay)
        if not isinstance(page, dict) or not isinstance(page.get("data"), list) or page.get("error"):
            raise DatasetError("Resource Graph did not return inventory.")
        count += len(page["data"])
        # Bound raw work separately. Overlapping pages do not consume the unique inventory budget.
        if count > 2 * MAX_RECORDS:
            raise ReadError("Resource Graph returned over 500,000 raw rows in one query. Choose a smaller scope.")
        yield from page["data"]
        token = page.get("$skipToken")
        if not token:
            if str(page.get("resultTruncated")).lower()=="true" or page.get("totalRecords",count)>count:
                raise DatasetError("Incomplete Resource Graph result.")
            return
        if not isinstance(token,str) or token in tokens or not page["data"]:
            raise DatasetError("Resource Graph paging stalled.")
        tokens.add(token)
        options["$skipToken"] = token


def azure_inventory(subscription, deep=False, progress=print, preview=None, network=False):
    """Read inventory for the single subscription selected by the operator."""
    account = run("azure", ["account", "show", "--subscription", check(subscription),
                            "--query", "{id:id,name:name}", "-o", "json"])
    sid = check(account["id"])
    return azure_resources(sid, {sid.lower():account["name"]}, deep=deep, progress=progress, preview=preview, network=network)


def azure_resources(sid, subscriptions, hierarchy=False, progress=None, deep=False, directory=None, preview=None, client=None, network=False, tenant_scope=None):
    with nullcontext(client) if client else azure_session(sid, progress) as session:
        return _resources(session, subscriptions, hierarchy, progress, deep, directory, preview, network, tenant_scope)


def _resources(client, subscriptions, hierarchy, progress, deep, directory, preview, network, tenant_scope):
    rows, fingerprints = [], {}
    duplicates = conflicts = streamed = 0
    networks, peers, policies = {}, set(), {}
    datasets = {}
    coverage = assessment.Coverage()
    combined = not network and bool(tenant_scope)
    normalized = 0
    api = sys.modules[__name__]
    query = ("Resources | project id, name, type, region=location, resourceGroup, "
             "publicPolicy=tostring(properties.publicNetworkAccess), "
             "state=tostring(properties.provisioningState), "
             "vm=tostring(properties.virtualMachine.id), ipcs=properties.ipConfigurations, "
             "skuName=tostring(sku.name), peers=properties.virtualNetworkPeerings | order by id asc")
    subscription_ids = sorted(subscriptions)
    batch_size = len(subscription_ids) if tenant_scope and subscription_ids else 500
    for start in range(0,len(subscription_ids),batch_size):
        batch = subscription_ids[start:start+batch_size]
        if progress:
            scope = "1 subscription" if len(subscription_ids)==1 else f"subscriptions {start+1}–{start+len(batch)} of {len(subscription_ids)}"
            progress(f"Resource Graph · {scope} · {len(rows):,} records")
        allowed = set(batch)
        if network or combined:
            source = assessment.network_rows(api, client, batch, datasets, progress or print, coverage, tenant_scope, combined)
            if combined:
                source = chain(source, assessment.remaining_inventory(api, client, batch, coverage, progress or print))
        else:
            source = graph_rows(client, query, batch)
        for item in source:
            row = {k: item.get(k) or "Unreported" for k in ("id", "name", "type", "region", "state")}
            parts = str(row["id"]).lower().split("/")
            if len(parts)<4 or parts[:2]!=["","subscriptions"] or parts[2] not in allowed:
                raise ReadError("Unexpected Resource Graph subscription. No partial snapshot saved.")
            owner = parts[2]
            row.update(subscription=subscriptions[owner], group=item.get("resourceGroup") or "Unreported")
            if hierarchy:
                row["owner"] = owner
            if item.get("skuName"):
                row["sku"]=item["skuName"]
            for key, value in row.items():
                if not isinstance(value, str) or not value:
                    raise ReadError("Invalid Resource Graph record.")
                limit = 1024 if key == "id" else 256
                if (len(value) > limit or re.search(r"[\x00-\x1f\x7f]", value)
                        or (not value.isascii() and len(value.encode("utf-16-le")) > 2*limit)):
                    if key not in ("name", "group", "region", "state", "sku"):
                        raise ReadError("Invalid Resource Graph identifier or type.")
                    value = re.sub(r"[\x00-\x1f\x7f]", " ", value).strip()
                    row[key] = value.encode("utf-16-le")[:2*limit].decode("utf-16-le", "ignore") or "Unreported"
                    normalized += 1
            rid = row["id"].lower()
            # Pages can overlap on a changing tenant. Deduplicate before any counts,
            # relationships or assessments. Do not retain raw configuration in the index.
            digest = hashlib.blake2b(json.dumps({**item, "id":rid}, sort_keys=True,
                                      separators=(",", ":")).encode(),digest_size=16).digest()
            if rid in fingerprints:
                duplicates += 1
                if fingerprints[rid] != digest:
                    conflicts += 1
                continue
            fingerprints[rid] = digest
            resource_type = row["type"].lower()
            # Keep policy totals separate from the resource-specific configuration review.
            policy = str(item.get("publicPolicy") or "").strip().lower()
            if policy:
                label = {"enabled":"Enabled", "disabled":"Disabled",
                         "securedbyperimeter":"Secured by perimeter"}.get(policy, "Other")
                key = (owner,resource_type, label)
                policies[key] = policies.get(key, 0) + 1
            category = AZURE_CATEGORIES.get(resource_type)
            if category:
                row["category"] = category
            if resource_type=="microsoft.network/networkinterfaces":
                placement.azure_interface(row,item.get("vm"),item.get("ipcs"))
            if resource_type=="microsoft.network/virtualnetworks":
                networks[rid]=row["id"]
                for item_peer in item.get("peers") or []:
                    remote = (item_peer.get("properties") or {}).get("remoteVirtualNetwork") or {}
                    other = str(remote.get("id") or "").lower()
                    if other and other!=rid:
                        peers.add(tuple(sorted((rid,other))))
            rows.append(row)
            if preview and (len(rows)-streamed >= 1000 or (network and not streamed)):
                preview(rows[streamed:])
                streamed = len(rows)
            if progress and len(rows)%1000==0:
                progress(f"Resource Graph · {scope} · {len(rows):,} records")
            if len(rows)>MAX_RECORDS:
                raise ReadError("More than 250,000 unique resources. Select a smaller scope.")
    if not rows and coverage.first_error:
        raise coverage.first_error
    if preview and streamed<len(rows):
        preview(rows[streamed:])
    del fingerprints
    if progress:
        progress(f"Resource Graph · {len(rows):,} unique records · {duplicates:,} repeats removed")
    links = [dict(source=networks[a],target=networks[b],kind="peering")
             for a,b in sorted(peers) if a in networks and b in networks]
    review = [dict(table="Access policies", name=kind, policy=label, count=count,
                   **({"owner":owner} if hierarchy else {}))
              for (owner,kind,label),count in sorted(policies.items())]
    if normalized:
        review.append(dict(table="Coverage", name="Display fields shortened or cleaned", count=normalized))
    if network or combined:
        assessment.review_network(api, client, subscriptions, rows, review, hierarchy,
                                  progress or print, deep, directory or {}, links, datasets, coverage, combined)
    else:
        assessment.collect(api,client,subscriptions,rows,review,hierarchy,progress or print,deep,directory or {},links)
    if duplicates:
        review.append(dict(table="Coverage",name="Repeated Resource Graph rows removed",count=duplicates))
    if conflicts:
        review.append(dict(table="Coverage",name="Changed during paging · first version retained",
                           count=conflicts,category="Changed"))
    return client.sid.lower(), rows, links, review
