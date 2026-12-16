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


# Narrow projections keep addresses, tags, policies, and request bodies out of the snapshot.
REGIONAL = {
 "AWS::EC2::VPC":("vpcs","Vpcs","id:VpcId,state:State"),
 "AWS::EC2::Subnet":("subnets","Subnets","id:SubnetId,vpcId:VpcId,availabilityZone:AvailabilityZone,state:State"),
 "AWS::EC2::Instance":("instances","Reservations[].Instances","id:InstanceId,vpcId:VpcId,subnetId:SubnetId,availabilityZone:Placement.AvailabilityZone,state:State.Name"),
 "AWS::EC2::VPCEndpoint":("vpc-endpoints","VpcEndpoints","id:VpcEndpointId,vpcId:VpcId,subnets:SubnetIds,state:State"),
 "AWS::EC2::NatGateway":("nat-gateways","NatGateways","id:NatGatewayId,vpcId:VpcId,subnetId:SubnetId,state:State"),
 "AWS::EC2::InternetGateway":("internet-gateways","InternetGateways","id:InternetGatewayId,vpcId:Attachments[0].VpcId,state:Attachments[0].State"),
 "AWS::EC2::VPCPeeringConnection":("vpc-peering-connections","VpcPeeringConnections","id:VpcPeeringConnectionId,a:RequesterVpcInfo.VpcId,b:AccepterVpcInfo.VpcId,state:Status.Code"),
}


def region_inventory(api,region,profile,progress=None):
    flags=["--profile",api.check(profile),"--region",api.check(region),"--output","json","--no-cli-pager"]
    owner=api.check(api.run("aws",["sts","get-caller-identity","--query","Account",*flags]))
    rows,checks=[],[]
    refs=set()
    for kind,(operation,root,fields) in REGIONAL.items():
        if progress:
            progress(f"Reading {operation.replace('-', ' ')} · {len(checks)+1} of {len(REGIONAL)} · {len(rows):,} records")
        try:
            data=api.run("aws",["ec2","describe-"+operation,"--query",root+"[].{"+fields+"}",*flags])
            if not isinstance(data,list):
                raise ValueError("Unexpected response")
        except ValueError:
            checks.append(dict(kind=kind,error="Unavailable. Check regional read access."))
            continue
        checks.append(dict(kind=kind,count=len(data)))
        for item in data:
            key=api.check(item["id"])
            row=dict(id=key,name=key,type=kind,region=region,state=item.get("state") or "Unreported")
            aws(row,item,key)
            if item.get("a") and item.get("b") and item.get("state")=="active":
                refs.add((item["a"],item["b"],"peering"))
            subnets=item.get("subnets") or []
            if len(subnets)==1:
                row["subnet"]=subnets[0]
            for subnet in subnets or [row.get("subnet")]:
                if subnet and subnet!=key:
                    refs.add((subnet,key,"attachment"))
            rows.append(row)
    ids={r["id"] for r in rows}
    if all("error" in c for c in checks):
        raise api.ReadError("No regional inventory was readable. Check the AWS profile and EC2 read permissions.")
    if len(rows)>100000 or len(ids)!=len(rows):
        raise api.ReadError("Duplicate IDs or too many records. Choose a smaller scope.")
    links=[dict(source=a,target=b,kind=k) for a,b,k in sorted(refs) if a in ids and b in ids and a!=b]
    return dict(account=owner+"."+region,scope="aws-region",rows=rows,checks=checks,connections=links,
                missing=[c["kind"] for c in checks if "error" in c])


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
