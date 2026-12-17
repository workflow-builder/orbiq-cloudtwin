"""Network views use provider identities, never name similarity."""
import unittest
from unittest.mock import patch
from nm import providers, networks, organization


class NetworkPlacement(unittest.TestCase):
    @patch("nm.providers.run")
    def test_aws_region(self, run):
        def fixture(provider, args):
            if args[0]=="sts":
                return "1234"
            if args[1]=="describe-nat-gateways":
                raise providers.ReadError("No access")
            return {
                "describe-vpcs":[dict(VpcId="vpc-a"),dict(VpcId="vpc-b")],
                "describe-subnets":[dict(SubnetId="subnet-a",VpcId="vpc-a",AvailabilityZone="us-east-1a")],
                "describe-instances":[dict(InstanceId="i-test",VpcId="vpc-a",SubnetId="subnet-a",UserData="OMITTED")],
                "describe-vpc-peering-connections":[dict(VpcPeeringConnectionId="pcx-1",RequesterVpcInfo=dict(VpcId="vpc-a"),AccepterVpcInfo=dict(VpcId="vpc-b"),Status=dict(Code="active"))]
            }.get(args[1],[])
        run.side_effect=fixture
        result=networks.region_inventory(providers,"us-east-1","local")
        self.assertEqual(result["account"],"1234.us-east-1")
        self.assertEqual(sum(c.args[1][1]=="describe-vpcs" for c in run.call_args_list),1)
        self.assertEqual(result["missing"],["AWS::EC2::NatGateway"])
        self.assertEqual(result["rows"][2]["zone"],"us-east-1a")
        self.assertEqual(result["rows"][3]["network"],"vpc-a")
        self.assertEqual({c["kind"] for c in result["connections"]},{"attachment","peering"})
        self.assertNotIn("OMITTED",str(result))

    def test_gcp_shared_vpc(self):
        host="https://www.googleapis.com/compute/v1/projects/host/"
        network=host+"global/networks/orders"
        subnet=host+"regions/us-east1/subnetworks/private"
        vpc=providers.project_row("VPC network",dict(selfLink=network,name="orders"))
        child=providers.project_row("Subnet",dict(selfLink=subnet,region=host+"regions/us-east1",name="private",network=network))
        vm=providers.project_row("Compute instance",dict(id=1,zone="us-east1-c",name="work",status="Ready",
                        networkInterfaces=[dict(network=network,subnetwork=subnet)]))
        self.assertEqual(vpc["region"],"Global")
        self.assertEqual(vm["region"],child["region"])
        self.assertEqual(vm["zone"],"us-east1-c")
        self.assertEqual(vm["networkId"],vpc["networkId"])
        self.assertEqual(vm["subnet"],child["subnet"])

    def test_azure_subnet(self):
        root="/subscriptions/abc/resourcegroups/g/providers/microsoft.network/"
        vnet=root+"virtualnetworks/orders"
        subnet=vnet+"/subnets/app"
        vm=root+"example/vm"
        rows=[dict(id=vnet,type="Microsoft.Network/virtualNetworks",name="orders",region="east"),
              dict(id=root+"networkinterfaces/work",type="Microsoft.Network/networkInterfaces"),
              dict(id=vm,type="Example")]
        networks.azure_interface(rows[1],vm,[dict(properties=dict(subnet=dict(id=subnet)))])
        links=[]
        networks.azure(dict(subnets=[dict(vnetId=vnet,id=subnet)]),{r["id"]:r for r in rows},rows,links)
        self.assertEqual(rows[2]["network"],"orders")
        self.assertEqual(rows[2]["subnet"],"app")
        self.assertEqual(rows[-1]["category"],"Subnet")
        self.assertEqual(len(links),2)
        self.assertNotIn("_subnets",str(rows))
