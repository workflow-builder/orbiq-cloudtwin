"""Review reported configuration only. Public endpoints do not establish data access."""
import json
import re

if __package__:
    from . import scoring, assessment, networks
else:
    import scoring, assessment, networks


def google(row, item):
    kind = row["type"]
    if kind=="Storage bucket":
        policy = str(item.get("public_access_prevention") or
                     (item.get("iamConfiguration") or {}).get("publicAccessPrevention") or "").lower()
        row["access"] = {"enforced":"Public access prevention enforced",
                         "inherited":"Inherited · effective policy unknown"}.get(policy,"Unreported")
    elif kind=="Cloud Run service":
        ingress = ((item.get("metadata") or {}).get("annotations") or {}).get("run.googleapis.com/ingress")
        row["access"] = {"all":"External ingress configured","internal":"Internal ingress",
            "internal-and-cloud-load-balancing":"Internal or load balancer"}.get(ingress,"Unreported")
    elif kind=="Cloud SQL instance":
        ip = (item.get("settings") or {}).get("ipConfiguration") or {}
        row["access"] = {True:"Public IPv4 configured",False:"Public IPv4 disabled"}.get(ip.get("ipv4Enabled"),"Unreported")
    elif kind=="Compute instance":
        if any(n.get("accessConfigs") or n.get("ipv6AccessConfigs") for n in item.get("networkInterfaces") or []):
            row["access"] = "External interface configured"
        else:
            row["access"] = "Unreported"
    return row


def aws(row, cfg):
    kind = row["type"]
    if kind=="AWS::EC2::Instance" and cfg.get("publicIpAddress"):
        row["access"]="External interface configured"
    if kind=="AWS::RDS::DBInstance":
        row["access"]={True:"Public endpoint configured",False:"Public endpoint disabled"}.get(cfg.get("publiclyAccessible"),"Unreported")
    if kind in ("AWS::ElasticLoadBalancing::LoadBalancer","AWS::ElasticLoadBalancingV2::LoadBalancer"):
        row["access"]={"internet-facing":"Internet-facing load balancer","internal":"Internal load balancer"}.get(cfg.get("scheme"),"Unreported")
    if kind=="AWS::S3::Bucket":
        # The Config item may omit the block or only report account-level inheritance.
        block = cfg.get("publicAccessBlockConfiguration") or {}
        row["access"]="Unreported"
        keys=("blockPublicAcls","ignorePublicAcls","blockPublicPolicy","restrictPublicBuckets")
        if isinstance(block,dict) and all(type(block.get(k)) is bool for k in keys):
            row["access"]="Bucket public access block enabled" if all(block[k] for k in keys) else "Incomplete bucket block · effective policy unknown"


COLUMNS = "configuration.vpcId, configuration.subnetId, configuration.availabilityZone, configuration.publicIpAddress, configuration.publiclyAccessible, configuration.scheme, configuration.publicAccessBlockConfiguration"


def stack(api, account, scope, profile, rows):
    owner,region=account.split(".",1)
    flags=["--profile",api.check(profile),"--region",api.check(region),"--output","json","--no-cli-pager"]
    try:
        mapping=api.run("aws",["cloudformation","list-stack-resources","--stack-name",api.check(scope),
             "--query","StackResourceSummaries[].[ResourceType,PhysicalResourceId,LogicalResourceId]",*flags])
        targets={(t,i):k for t,i,k in mapping if i and re.fullmatch(r"[a-zA-Z0-9.:/_-]{1,256}",i)}
        index={r["id"]:r for r in rows}
        ids=sorted({i for t,i in targets})
        for offset in range(0,len(ids),10):
            values=",".join("'"+v+"'" for v in ids[offset:offset+10])
            expression=f"SELECT accountId, resourceType, resourceId, resourceName, {COLUMNS} WHERE resourceId IN ({values}) OR resourceName IN ({values})"
            for raw in api.run("aws",["configservice","select-resource-config","--expression",expression,"--query","Results",*flags]):
                item=json.loads(raw)
                if item.get("accountId")!=owner:
                    continue
                for field in ("resourceId","resourceName"):
                    key=targets.get((item["resourceType"],item.get(field)))
                    if key in index:
                        aws(index[key],item.get("configuration") or {})
                        networks.aws(index[key],item.get("configuration") or {},item["resourceId"])
    except (ValueError, KeyError, TypeError, AttributeError):
        return [dict(table="Coverage",name="AWS Config settings unavailable",count=1)]
    return review(rows)


def review(rows):
    exposures=[]
    weights={"External interface configured":"vm_public_ip","Public IPv4 configured":"paas_public_rules_unknown",
             "External ingress configured":"web_public","Public endpoint configured":"paas_public_rules_unknown",
             "Internet-facing load balancer":"lb_public"}
    for r in rows:
        factor=weights.get(r.get("access"))
        if factor:
            record=dict(name=r["type"],table="Public exposure",resource=r["name"],resourceId=r["id"],
                mechanism=r["access"],protection="Effective access unknown",confidence="Configuration only",
                category="network" if factor in ("vm_public_ip","lb_public") else "paas",
                count=1,score="0",factors=[factor])
            if r.get("owner"):
                record["owner"]=r["owner"]
            if r.get("environment"):
                record["environment"]=r["environment"]
            exposures.append(record)
    if exposures:
        sample,_n,_m=scoring.rescore(dict(resources=rows,review=exposures),scoring.profile(assessment.config()))
        rows[:]=sample["resources"]
        exposures=sample["review"]
    unavailable=sum(r.get("access","Unreported")=="Unreported" for r in rows)
    if unavailable:
        exposures.append(dict(table="Coverage",name="Access configuration unavailable or unsupported",count=unavailable))
    return exposures
