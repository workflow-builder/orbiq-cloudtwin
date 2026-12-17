"""AWS and Google Cloud network review: documented response shapes through analysis, snapshot views and the map."""
import json
import sqlite3
import unittest
import uuid
try:
    from nm import cloudnet, views
except ModuleNotFoundError:
    from packages.cloudtwin.cli import cloudnet, views

A, B, H = "111111111111", "222222222222", "333333333333"


def rec(owner, rtype, rid, cfg, name=""):
    return dict(owner=owner, region="eu-west-1", type=rtype, id=rid, name=name, cfg=cfg, tags=None)


def aws_records():
    # Config aggregator configuration items (camelCase) mixed with Describe output (PascalCase).
    return [
        rec(H, "AWS::EC2::VPC", "vpc-hub", {"cidrBlock": "10.0.0.0/16", "tags": [{"key": "Name", "value": "hub"}]}),
        rec(A, "AWS::EC2::VPC", "vpc-a", {"cidrBlock": "10.1.0.0/16"}, "prod-app"),
        rec(B, "AWS::EC2::VPC", "vpc-b", {"CidrBlock": "10.1.0.0/16"}, "dev-app"),
        rec(A, "AWS::EC2::Subnet", "subnet-a", {"vpcId": "vpc-a", "cidrBlock": "10.1.1.0/24"}),
        rec(A, "AWS::EC2::RouteTable", "rtb-a", {"vpcId": "vpc-a", "associations": [{"subnetId": "subnet-a"}],
                                                 "routes": [{"destinationCidrBlock": "10.1.0.0/16", "gatewayId": "local"},
                                                            {"destinationCidrBlock": "0.0.0.0/0", "gatewayId": "igw-1"}]}),
        rec(A, "AWS::EC2::InternetGateway", "igw-1", {"attachments": [{"vpcId": "vpc-a", "state": "available"}]}),
        rec(A, "AWS::EC2::SecurityGroup", "sg-a", {"groupName": "web", "vpcId": "vpc-a", "ipPermissions": [
            {"ipProtocol": "tcp", "fromPort": 22, "toPort": 22, "ipv4Ranges": [{"cidrIp": "0.0.0.0/0"}]},
            {"ipProtocol": "tcp", "fromPort": 443, "toPort": 443, "ipv4Ranges": [{"cidrIp": "0.0.0.0/0"}]}],
            "ipPermissionsEgress": [{"ipProtocol": "-1", "ipv4Ranges": [{"cidrIp": "0.0.0.0/0"}]}]}),
        rec(A, "AWS::EC2::Instance", "i-web", {"state": {"name": "running"}, "subnetId": "subnet-a", "vpcId": "vpc-a",
                                              "privateIpAddress": "10.1.1.10", "publicIpAddress": "198.51.100.10",
                                              "securityGroups": [{"groupId": "sg-a"}]}, "web-1"),
        rec(A, "AWS::EC2::NetworkInterface", "eni-web", {"interfaceType": "interface", "attachment": {"instanceId": "i-web"},
                                                         "association": {"publicIp": "198.51.100.10"}, "groups": [{"groupId": "sg-a"}],
                                                         "subnetId": "subnet-a", "vpcId": "vpc-a", "privateIpAddress": "10.1.1.10"}),
        rec(A, "AWS::EC2::EIP", "eipalloc-1", {"publicIp": "198.51.100.99"}),
        rec(A, "AWS::EC2::VPCPeeringConnection", "pcx-1", {"requesterVpcInfo": {"vpcId": "vpc-a", "ownerId": A, "cidrBlock": "10.1.0.0/16"},
                                                           "accepterVpcInfo": {"vpcId": "vpc-b", "ownerId": B, "cidrBlock": "10.1.0.0/16"},
                                                           "status": {"code": "active"}}),
        rec(H, "AWS::EC2::TransitGateway", "arn:aws:ec2:eu-west-1:333333333333:transit-gateway/tgw-1",
            {"transitGatewayId": "tgw-1", "ownerId": H}, "core"),
        rec(H, "AWS::EC2::TransitGatewayAttachment", "tgw-attach-h", {"transitGatewayId": "tgw-1", "resourceType": "vpc", "vpcId": "vpc-hub",
                                                                       "state": "available", "transitGatewayOwnerId": H}),
        rec(A, "AWS::EC2::TransitGatewayAttachment", "tgw-attach-a", {"TransitGatewayId": "tgw-1", "ResourceType": "vpc", "ResourceId": "vpc-a",
                                                                       "State": "available", "TransitGatewayOwnerId": H}),
        rec(A, "AWS::ElasticLoadBalancingV2::LoadBalancer", "arn:lb/app/shop", {"loadBalancerArn": "arn:lb/app/shop", "type": "application",
            "scheme": "internet-facing", "dNSName": "shop.example.test", "vpcId": "vpc-a", "securityGroups": ["sg-a"],
            "loadBalancerName": "shop"}),
        rec(A, "AWS::ElasticLoadBalancingV2::Listener", "arn:listener/1", {"loadBalancerArn": "arn:lb/app/shop", "port": 443}),
        rec(A, "AWS::RDS::DBInstance", "arn:rds/db1", {"publiclyAccessible": True, "dBInstanceIdentifier": "db1", "engine": "postgres",
                                                       "endpoint": {"address": "db1.example.test", "port": 443},
                                                       "vpcSecurityGroups": [{"vpcSecurityGroupId": "sg-a"}]}),
    ]


def gcp_assets():
    host, svc, other = "projects/100", "projects/200", "projects/300"
    hostnet = "//compute.googleapis.com/projects/host-p/global/networks/shared"
    def asset(owner, atype, name, data):
        return dict(name=name, assetType=atype, ancestors=[owner, "organizations/1"], resource=dict(data=data))
    c = "https://www.googleapis.com/compute/v1/projects/"
    return [
        asset(host, "cloudresourcemanager.googleapis.com/Project", "//cloudresourcemanager.googleapis.com/projects/100",
              {"projectId": "host-p", "projectNumber": "100"}),
        asset(svc, "cloudresourcemanager.googleapis.com/Project", "//cloudresourcemanager.googleapis.com/projects/200",
              {"projectId": "svc-p", "projectNumber": "200"}),
        asset(other, "cloudresourcemanager.googleapis.com/Project", "//cloudresourcemanager.googleapis.com/projects/300",
              {"projectId": "other-p", "projectNumber": "300"}),
        asset(host, "compute.googleapis.com/Project", "//compute.googleapis.com/projects/host-p", {"name": "host-p", "xpnProjectStatus": "HOST"}),
        asset(host, "compute.googleapis.com/Network", hostnet, {"name": "shared", "peerings": [
            {"name": "to-other", "network": c + "other-p/global/networks/edge", "state": "ACTIVE"}]}),
        asset(other, "compute.googleapis.com/Network", "//compute.googleapis.com/projects/other-p/global/networks/edge", {"name": "edge"}),
        asset(host, "compute.googleapis.com/Subnetwork", "//compute.googleapis.com/projects/host-p/regions/europe-west1/subnetworks/app",
              {"name": "app", "network": c + "host-p/global/networks/shared", "ipCidrRange": "10.10.0.0/20", "region": c + "host-p/regions/europe-west1"}),
        asset(host, "compute.googleapis.com/Firewall", "//compute.googleapis.com/projects/host-p/global/firewalls/allow-ssh",
              {"name": "allow-ssh", "network": c + "host-p/global/networks/shared", "direction": "INGRESS", "priority": 1000,
               "sourceRanges": ["0.0.0.0/0"], "allowed": [{"IPProtocol": "tcp", "ports": ["22"]}]}),
        asset(host, "compute.googleapis.com/Route", "//compute.googleapis.com/projects/host-p/global/routes/default",
              {"network": c + "host-p/global/networks/shared", "destRange": "0.0.0.0/0", "priority": 1000,
               "nextHopGateway": c + "host-p/global/gateways/default-internet-gateway"}),
        asset(svc, "compute.googleapis.com/Instance", "//compute.googleapis.com/projects/svc-p/zones/europe-west1-b/instances/vm1",
              {"name": "vm1", "networkInterfaces": [{"network": c + "host-p/global/networks/shared",
               "subnetwork": c + "host-p/regions/europe-west1/subnetworks/app", "networkIP": "10.10.0.5",
               "accessConfigs": [{"natIP": "203.0.113.5"}]}]}),
        asset(svc, "compute.googleapis.com/ForwardingRule", "//compute.googleapis.com/projects/svc-p/regions/europe-west1/forwardingRules/web",
              {"name": "web", "loadBalancingScheme": "EXTERNAL", "IPAddress": "203.0.113.80", "portRange": "443-443",
               "target": c + "svc-p/regions/europe-west1/targetPools/web-pool", "IPProtocol": "TCP"}),
        asset(svc, "sqladmin.googleapis.com/Instance", "//cloudsql.googleapis.com/projects/svc-p/instances/sql1",
              {"name": "sql1", "settings": {"ipConfiguration": {"ipv4Enabled": True, "authorizedNetworks": [{"value": "0.0.0.0/0"}]}},
               "ipAddresses": [{"type": "PRIMARY", "ipAddress": "203.0.113.9"}]}),
    ]


def owner_row(key, kind):
    return dict(id=key, name=key, type=kind, category=kind, region="global", state="Active")


def table(review, name):
    return [r for r in review if r.get("table") == name]


class NetworkReview(unittest.TestCase):
    def snapshot(self, provider, rows, review, links):
        conn = sqlite3.connect(":memory:")
        self.addCleanup(conn.close)
        conn.execute("CREATE TABLE snapshots(id TEXT PRIMARY KEY, payload TEXT)")
        views.schema(conn)
        snap = dict(id=str(uuid.uuid4()), provider=provider, account="demo", scope="organization", resources=rows,
                    review=review, connections=links)
        json.dumps(snap)  # the snapshot must stay serialisable (no sets)
        with conn:
            conn.execute("INSERT INTO snapshots VALUES(?,?)", (snap["id"], json.dumps(snap)))
        viewer = views.Views()
        return lambda op="graph", **kw: viewer.query(conn, dict(op=op, id=snap["id"], **kw))

    def test_aws(self):
        records = aws_records()
        rows = [owner_row(k, "Account") for k in (A, B, H)]
        def make_row(r, rid):
            return dict(id=rid, name=r["name"] or rid, type=r["type"], region=r["region"], state="Recorded", owner=r["owner"])
        cloudnet.aws_index(records, rows, lambda r: r["id"], make_row)
        net, review, links = cloudnet.aws_net(records), [], []
        result = cloudnet.review(net, rows, review, links)
        self.assertFalse(any("_key" in r for r in rows))
        self.assertIn("tgw-1", result.hubs)
        cats = {(p["vnet"] if "vnet" in p else p.get("resourceId"), p.get("category")) for p in table(review, "Peerings")}
        self.assertTrue(any(c == "spoke-hub" for _, c in cats), cats)
        self.assertTrue(any(c in ("spoke-spoke", "spoke-external") for _, c in cats), cats)
        codes = {f["code"] for f in table(review, "Findings")}
        self.assertTrue({"EXP-001", "EXP-003", "EXP-004", "EXP-007", "NET-004"} <= codes, codes)
        self.assertTrue({"web-1", "shop", "db1"} <= {e["resource"] for e in table(review, "Public exposure")})
        self.assertTrue(any(e["name"] == "direct-internet"
                            for e in table(review, "Egress")), table(review, "Egress"))
        self.assertTrue(table(review, "NSG rules") or table(review, "Security rules"))
        self.assertTrue(any(l["kind"] == "attachment" for l in links) and any(l["kind"] == "peering" for l in links))
        query = self.snapshot("aws", rows, review, links)
        graph = query(layers=["public", "egress", "pe", "onprem"], all=True)
        kinds = {n["data"]["kind"] for n in graph["nodes"]}
        self.assertIn("hub", kinds, kinds)
        self.assertTrue(query("table", table="Risk")["rows"])

    def test_gcp(self):
        assets = gcp_assets()
        rows = [owner_row(k, "Project") for k in ("projects/100", "projects/200", "projects/300")]
        for a in assets:
            if a["assetType"].split("/")[-1] not in ("Project",):
                owner = a["ancestors"][0]
                rows.append(dict(id=a["name"], name=a["name"].rsplit("/", 1)[-1], type=a["assetType"], region="europe-west1",
                                 state="Active", owner=owner, _key=a["name"].lower()))
        net, review, links = cloudnet.gcp_net(assets), [], []
        result = cloudnet.review(net, rows, review, links)
        hostnet = "//compute.googleapis.com/projects/host-p/global/networks/shared"
        self.assertIn(hostnet, result.hubs)
        codes = {f["code"] for f in table(review, "Findings")}
        self.assertTrue({"EXP-001", "EXP-003", "EXP-004"} <= codes, codes)
        self.assertTrue({"vm1", "web", "sql1"} <= {e["resource"] for e in table(review, "Public exposure")}, table(review, "Public exposure"))
        self.assertTrue(table(review, "Peerings"))
        self.assertTrue(table(review, "Egress"))
        query = self.snapshot("gcp", rows, review, links)
        graph = query(layers=["public", "egress", "pe", "onprem"], all=True)
        self.assertIn("hub", {n["data"]["kind"] for n in graph["nodes"]})
        self.assertTrue(query("table", table="Risk")["rows"])




def collected_snapshots():
    """Exercise each collector with offline CLI responses, including the signed upload format."""
    import tempfile
    from pathlib import Path
    from unittest.mock import patch
    from contextlib import closing
    try:
        from nm import __main__ as cli, organization, providers, networks
    except ModuleNotFoundError:
        from packages.cloudtwin.cli import __main__ as cli, organization, providers, networks

    def fixture(provider,args):
        if provider=="gcp":
            if args[:2]==["asset","list"]:
                return gcp_assets()
            assert args[:2]==["asset","search-all-resources"]
            return [dict(name=a["name"],assetType=a["assetType"],displayName=a["name"].split("/")[-1],
                         project=a["ancestors"][0],organization="organizations/1") for a in gcp_assets()]
        assert provider=="aws"
        if args[0]=="organizations":
            return {"describe-organization":"o-cloud","list-roots":[dict(id="r-1",name="Root")],
                    "list-organizational-units-for-parent":[],
                    "list-accounts-for-parent":[dict(id=k,name=k,state="ACTIVE") for k in (A,B,H)]}[args[1]]
        if args[0]=="configservice":
            expr=args[args.index("--expression")+1]
            return [json.dumps(dict(accountId=r["owner"],awsRegion=r["region"],resourceType=r["type"],
                                    resourceId=r["id"],resourceName=r["name"],configuration=r["cfg"]))
                    for r in aws_records() if "WHERE" not in expr or f"'{r['type']}'" in expr]
        if args[0]=="sts":
            return A
        if args[1]=="describe-vpn-connections":
            raise providers.ReadError("Unavailable")
        if args[1]=="describe-vpcs":
            return [dict(VpcId="vpc-a",CidrBlock="10.0.0.0/16",State="available")]
        if args[1]=="describe-security-groups":
            return [dict(GroupId="sg-a",VpcId="vpc-a",GroupName="example",IpPermissions=[])]
        return []

    with tempfile.TemporaryDirectory() as d, patch.object(cli,"HOME",Path(d)), patch.object(providers,"run",side_effect=fixture):
        quiet=lambda *_:None
        result=[cli.save("aws",**organization.aws("eu-west-1","demo","central",quiet)),
                cli.save("gcp",**organization.gcp("1",quiet)),
                cli.save("aws",**networks.region_inventory(providers,"eu-west-1","demo",quiet))]
        with closing(cli.db()) as db:
            for snap in result:
                snap["expected"]=views.Views().query(db,dict(op="directory",id=snap["id"]))
        return result


class CollectorCoverage(unittest.TestCase):
    def test_same_named_hubs_in_distinct_projects(self):
        assets=gcp_assets()
        prefix="//networkconnectivity.googleapis.com/"
        for project in ("a","b"):
            assets.append(dict(name=prefix+"projects/"+project+"/locations/global/hubs/core",
                          assetType="networkconnectivity.googleapis.com/Hub",resource=dict(data={})))
        assets.append(dict(name=prefix+"projects/b/locations/global/spokes/shop",
                      assetType="networkconnectivity.googleapis.com/Spoke",
                      resource=dict(data=dict(hub="projects/b/locations/global/hubs/core",
                                    linkedVpcNetwork=dict(uri="https://www.googleapis.com/compute/v1/projects/other-p/global/networks/edge")))))
        net=cloudnet.gcp_net(assets)
        self.assertIn(prefix+"projects/b/locations/global/hubs/core",[a["hub"] for a in net.attachments])

    def test_signed_snapshot_projection(self):
        aws,gcp,region=collected_snapshots()
        for snapshot in (aws,gcp,region):
            self.assertEqual(sum(r.get("count",0) for r in snapshot["checks"]),len(snapshot["resources"]))
            self.assertNotIn("_key",str(snapshot["resources"]))
            self.assertTrue(table(snapshot["review"],"Subscription risk"))
        service=next(r for r in gcp["expected"]["subscriptions"] if r["sub"]=="projects/200")
        self.assertEqual(service["n_resources"],3)
        self.assertEqual(service["n_vnets"],0)
        self.assertEqual(len(service["hub_ids"]),1)
        self.assertTrue(any(r.get("category")=="Partial" for r in table(region["review"],"Coverage")))


if __name__ == "__main__":
    unittest.main()
