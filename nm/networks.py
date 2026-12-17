"""Network placement from provider references. Never infer membership from a name or address."""
from collections import defaultdict


def leaf(value):
    return str(value or "").rstrip("/").rsplit("/",1)[-1]


def gcp_id(value):
    return "projects/"+value.split("projects/",1)[1] if value and "projects/" in value else value


def place(row, network, subnet=None, zone=None, label=None):
    if network and len(network)<=1024 and network.isprintable():
        row.update(networkId=network,network=(label or leaf(network))[:256])
    if subnet and leaf(subnet):
        row["subnet"]=leaf(subnet)[:256]
    if zone and leaf(zone):
        row["zone"]=leaf(zone)[:256]


def google_links(rows):
    """Join full project paths, including the host project for Shared VPC."""
    by_path={r["id"].split("/",1)[-1]:r["id"] for r in rows if r["type"] in ("VPC network","Subnet")}
    links=set()
    for r in rows:
        for ref in r.pop("_links",[]):
            if ref not in by_path or by_path[ref]==r["id"]:
                continue
            if r["type"]=="VPC network":
                a,b=sorted((by_path[ref],r["id"]))
                links.add((a,b,"peering"))
            else:
                links.add((by_path[ref],r["id"],"attachment"))
    return [dict(source=a,target=b,kind=k) for a,b,k in sorted(links)]


def google(row, item):
    kind=row["type"]
    if kind in ("VPC network","compute.googleapis.com/Network"):
        place(row,gcp_id(item.get("selfLink") or row["id"]),label=row["name"])
    elif kind in ("Subnet","compute.googleapis.com/Subnetwork"):
        place(row,gcp_id(item.get("network")),row["name"])
    else:
        interfaces=item.get("networkInterfaces") or []
        zones=item.get("zone")
        if zones:
            row["zone"]=leaf(zones)
            if row["region"]==row["zone"] and "-" in row["zone"]:
                row["region"]=row["zone"].rsplit("-",1)[0]
        pairs={(gcp_id(i.get("network")),i.get("subnetwork")) for i in interfaces if i.get("network")}
        if len(pairs)==1:
            place(row,*next(iter(pairs)))
        elif len(pairs)>1:
            row["network"]="Multiple interfaces"
    return row


def azure(data,index,rows,links):
    """Project the subnet objects already returned by Resource Graph."""
    parents={}
    for subnet in data.get("subnets",[]):
        rid=str(subnet.get("id") or "")
        parent=index.get(str(subnet.get("vnetId") or "").lower())
        if not parent or not rid.lower().startswith(parent["id"].lower()+"/subnets/") or len(rid)>1024:
            continue
        parents[rid.lower()]=parent
        if rid.lower() not in index:
            item={k:parent[k] for k in ("owner","subscription","group","region","management","environment") if k in parent}
            item.update(id=rid,name=leaf(rid),type="Microsoft.Network/virtualNetworks/subnets",
                        state="Recorded",category="Subnet")
            rows.append(item)
            index[rid.lower()]=item
        place(index[rid.lower()],parent["id"].lower(),rid,label=parent["name"])
    refs=defaultdict(set)
    for rid,row in index.items():
        if row["type"].lower()=="microsoft.network/virtualnetworks":
            place(row,rid,label=row["name"])
        for sid in row.pop("_subnets",[]):
            refs[rid].add(sid)
            if row.get("_vm"):
                refs[row["_vm"]].add(sid)
        row.pop("_vm",None)
    for endpoint in data.get("pes",[]):
        if endpoint.get("subnet"):
            refs[endpoint["id"].lower()].add(endpoint["subnet"].lower())
    for key,subnets in refs.items():
        if key not in index:
            continue
        row=index[key]
        if len(subnets)==1:
            sid=next(iter(subnets))
            parent=parents.get(sid)
            if parent:
                place(row,parent["id"].lower(),index[sid]["name"],label=parent["name"])
        elif len(subnets)>1:
            row["network"]="Multiple interfaces"
        for sid in subnets:
            if sid in parents and key!=sid:
                links.append(dict(kind="attachment",source=index[sid]["id"],target=row["id"]))


def aws(row, cfg, key):
    kind=row["type"]
    vpc=key if kind=="AWS::EC2::VPC" else cfg.get("vpcId")
    subnet=key if kind=="AWS::EC2::Subnet" else cfg.get("subnetId")
    zone=cfg.get("availabilityZone")
    if isinstance(vpc,str) and vpc:
        place(row,vpc,subnet,zone)


def region_inventory(api,region,profile,progress=None):
    """Use one set of Describe responses for both inventory and the local review."""
    if __package__:
        from . import cloudnet
    else:
        import cloudnet
    flags=["--profile",api.check(profile),"--region",api.check(region),"--output","json","--no-cli-pager"]
    owner=api.check(api.run("aws",["sts","get-caller-identity","--query","Account",*flags]))
    account=owner+"."+region
    records,net_checks=cloudnet.aws_describe(api,flags,account,region,progress or (lambda *_: None))
    checks=[c for c in net_checks if c["kind"] in cloudnet.ROW_TYPES_AWS]
    if not any(c.get("count") for c in checks):
        raise api.ReadError("No regional inventory was readable. Check the AWS profile, region and EC2 read permissions.")

    rows,review,refs=[],[],set()
    def make_row(rec,rid):
        cfg=rec["cfg"]
        state=cfg.get("state") or cfg.get("status") or "Listed"
        if isinstance(state,dict):
            state=state.get("name") or state.get("code") or "Listed"
        name=" ".join(str(rec["name"] or rid).split())[:256] or rid[:256]
        row=dict(id=rid,name=name,type=rec["type"],region=region,state=str(state)[:256])
        placement=dict(cfg)
        if cfg.get("placement"):
            placement["availabilityZone"]=cfg["placement"].get("availabilityZone")
        if rec["type"]=="AWS::EC2::InternetGateway" and cfg.get("attachments"):
            placement.update(cfg["attachments"][0])
            row["state"]=placement.get("state") or row["state"]
        aws(row,placement,rid)
        subnets=cfg.get("subnetIds") or [cfg.get("subnetId")]
        if len(subnets)==1 and subnets[0]:
            row["subnet"]=subnets[0]
        for subnet in subnets:
            if subnet and subnet!=rid:
                refs.add((subnet,rid))
        return row
    cloudnet.aws_index(records,rows,lambda rec:rec["id"],make_row)
    ids={r["id"] for r in rows}
    if len(rows)>100000 or len(ids)!=len(rows) or len(rows)!=sum(c.get("count",0) for c in checks):
        raise api.ReadError("Duplicate IDs or too many records. Choose a smaller scope.")
    links=[dict(source=a,target=b,kind="attachment") for a,b in sorted(refs) if a in ids and b in ids]
    net=cloudnet.aws_net(records)
    cloudnet.local_owner(net,owner,account)
    if progress:
        progress("Reviewing AWS network configuration locally")
    cloudnet.review(net,rows,review,links,{account:dict(name=account,mg_path="",state="")})
    cloudnet.record_coverage(review,net_checks)
    missing=[c["kind"] for c in checks if "error" in c]
    return dict(account=account,scope="aws-region",rows=rows,checks=checks,connections=links,review=review,
                missing=missing)


def azure_interface(row, vm, configurations):
    row["_subnets"]=[p["properties"]["subnet"]["id"].lower() for p in configurations or []
                     if ((p.get("properties") or {}).get("subnet") or {}).get("id")]
    row["_vm"]=(vm or "").lower()


def demo(provider, rows):
    # Only fixture data gets explicit fictional placements.
    for r in rows:
        name=r["name"]
        if provider=="azure":
            if r["type"]=="Virtual network":
                place(r,name)
            elif name.startswith("vm-") or name=="lb-retail":
                place(r,"vnet-retail-prod","catalog" if name.startswith("vm-") else "frontend")
            elif name=="gw-retail":
                place(r,"vnet-shared","GatewaySubnet")
            elif name=="pe-analytics":
                place(r,"vnet-analytics","services")
        elif provider=="aws":
            if name=="FulfillmentVpc":
                place(r,name)
            elif name in ("WestSubnetA","PackOrder","WestSubnetB","ShippingWorker"):
                a=name in ("WestSubnetA","PackOrder")
                place(r,"FulfillmentVpc","WestSubnetA" if a else "WestSubnetB",r["region"]+("a" if a else "b"))
        elif name=="orders-vpc":
            place(r,name)
            r["region"]="Global"
        elif name in ("orders-central","orders-west","worker-01","worker-02"):
            west=name in ("orders-west","worker-02")
            r["region"]="us-west1" if west else "us-central1"
            place(r,"orders-vpc","orders-west" if west else "orders-central",
                  r["region"]+"-a" if name.startswith("worker") else None)
