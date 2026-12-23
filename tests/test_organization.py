import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from nm import __main__ as cli, providers, organization


@patch.dict("os.environ", {"ORBIQ_AZURE_TRANSPORT": "cli"})
class Organization(unittest.TestCase):
    def setUp(self):
        folder=tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        home=patch.object(cli,"HOME",Path(folder.name))
        home.start()
        self.addCleanup(home.stop)

    @patch("nm.providers.run")
    def test_tenant(self,run):
        def subscription(key,group):
            return dict(tenantId="T",subscriptionId=key,name="Shared",state="Enabled",environment="Production",
                        chain=[dict(name=group,displayName="Production"),dict(name="root",displayName="Root")])
        def network(key,peer):
            return dict(id="/subscriptions/"+key+"/a",type="Microsoft.Network/virtualNetworks",
                        name="vnet",publicPolicy="Disabled",
                        peers=[dict(properties=dict(remoteVirtualNetwork=dict(id="/subscriptions/"+peer+"/a")))])
        run.side_effect=[dict(tenant="T",id="a",username="user-one"),dict(data=[dict(name="empty",parent="root",displayName="Empty")]),
                         dict(data=[subscription("a","north")],**{"$skipToken":"page2"}),
                         dict(data=[subscription("b","south")],totalRecords=2),
                         [dict(id="a",tenant="T"),dict(id="c",tenant="T",username="USER-ONE"),dict(id="x",tenant="Other")],
                         dict(data=[subscription("c","east")]),
                         dict(data=[network("a","b"),network("b","a")])]
        preview = []
        s=cli.read_organization("azure","a",preview=lambda rows: preview.append((run.call_count, rows)))
        self.assertEqual(preview[0][0],2)
        self.assertEqual(preview[0][1][0]["id"],"group:empty")
        self.assertEqual(preview[1][0],4)
        self.assertCountEqual([r["id"] for _,batch in preview for r in batch], [r["id"] for r in s["resources"]])
        self.assertEqual(s["account"],"t")
        self.assertEqual(s["resources"][-1]["environment"],"prd")
        self.assertEqual(s["scope"],"azure-tenant")
        self.assertEqual(len(s["connections"]),1)
        self.assertEqual(len(s["resources"]),10)
        self.assertEqual({r["owner"] for r in s["review"]},{"a","b"})
        self.assertEqual(s["resources"][-2]["management"],"Root / Production · north")
        self.assertNotEqual(s["resources"][-1]["subscription"],s["resources"][-2]["subscription"])
        self.assertEqual(cli.history(),[s])
        args=run.call_args.args[1]
        self.assertEqual(json.loads(args[args.index("--body")+1])["subscriptions"],["a","b","c"])

    @patch("nm.providers.run")
    def test_tenant_boundary(self,run):
        run.side_effect=[dict(tenant="T",id="a"),dict(data=[]),
                         dict(data=[dict(tenantId="Other",subscriptionId="a")])]
        with self.assertRaises(providers.ReadError):
            cli.read_organization("azure","a")
        self.assertEqual(cli.history(),[])

    @patch("nm.providers.run")
    def test_batch_sizes(self,run):
        run.return_value=dict(data=[])
        providers.azure_resources("1",{str(i):"example" for i in range(1001)},True)
        pages=[json.loads(c.args[1][c.args[1].index("--body")+1])["subscriptions"] for c in run.call_args_list]
        self.assertEqual(list(map(len,pages)),[500,500,1])
        self.assertEqual(len(set(sum(pages,[]))),1001)

    @patch("nm.providers.run")
    def test_organization(self,run):
        tree=["o-demo",[dict(id="root",name="Root")],[dict(id="ou-123",name="Operations")],
              [],[],[dict(id="123",name="Core",state="ACTIVE")]]
        run.side_effect=tree
        directory=cli.read_organization("aws","us-west-2","demo")
        self.assertEqual(len(directory["resources"]),3)
        self.assertEqual(directory["resources"][-1]["management"],"Root / Operations")
        run.side_effect=tree+[[json.dumps(dict(accountId=key,resourceType="Queue",resourceId="jobs",awsRegion="west"))
                               for key in ["123","outside"]]]+[[] for _ in organization.cloudnet.AWS_TYPES]
        s=cli.read_organization("aws","us-west-2","demo","central")
        self.assertEqual(s["resources"][-1]["subscription"],"Core")
        self.assertEqual(len(s["resources"]),4)
        self.assertNotEqual(s["scope"],directory["scope"])

    @patch("nm.providers.run")
    def test_folders(self,run):
        def container(kind,key,label,parent):
            return dict(assetType="cloudresourcemanager.googleapis.com/"+kind,
                        name="//cloudresourcemanager.googleapis.com/"+key,displayName=label,
                        parentFullResourceName="//cloudresourcemanager.googleapis.com/"+parent)
        run.return_value=[dict(assetType="Example",name="//example/service",project="projects/7",secret="PRIVATE"),
                          container("Project","projects/7","Project A","folders/5"),
                          container("Folder","folders/5","Shopping","folders/4"),
                          container("Folder","folders/4","Retail","organizations/1")]
        s=cli.read_organization("gcp","1")
        r=s["resources"][-1]
        self.assertEqual(r["management"],"Organization 1 / Retail / Shopping")
        self.assertEqual(r["subscription"],"Project A")
        self.assertNotIn("PRIVATE",str(s))
        self.assertTrue(any("--scope=organizations/1" in c.args[1] for c in run.call_args_list))

    def test_nested_groups(self):
        groups={str(i):("Operations",str(i+1) if i<60 else "") for i in range(61)}
        data=organization.finish("a","b",groups,{"p":("Store","0","Listed")},[],"Folder","Project")
        self.assertEqual(data["rows"][-1]["management"].split(" / "),["Operations"]*61)

    def test_cycles_rejected(self):
        with self.assertRaises(providers.ReadError):
            organization.finish("a","b",{"n":("N","n")},{},[],"Folder","Project")
