"""Terminal-to-SQLite coverage with a 500-subscription Azure CLI fixture."""
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from nm import __main__ as cli, providers, queries


@patch.dict("os.environ", {"ORBIQ_AZURE_TRANSPORT":"cli"})
class Capture(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.files = []
        self.requests = []
        self.subs = [f"s{i:03}" for i in range(500)]
        def start(target):
            self.addCleanup(target.stop)
            return target.start()

        start(patch.object(cli,"HOME",Path(temp.name)))
        start(patch("shutil.which",return_value="az"))
        start(patch("subprocess.run",side_effect=self.az))
        self.sleep = start(patch("time.sleep"))

    def az(self, args, **kwargs):
        def success(value):
            return subprocess.CompletedProcess(args,0,json.dumps(value).encode(),b"")
        if args[1:3] == ["account","show"]:
            return success({"id":"s000","tenant":"t","name":"Lab"})
        if args[1:3] == ["account","list"]:
            return success([{"id":sid,"tenant":"t"} for sid in self.subs])
        self.assertEqual(args[1:4], ["rest","--method","post"])
        self.assertIn("--only-show-errors",args)
        dest = Path(args[args.index("--output-file")+1])
        source = Path(args[args.index("--body")+1][1:])
        self.files.extend([source, dest])
        request = json.loads(source.read_bytes())
        query = request["query"]
        if "managementgroups" in query:
            raw = {"data":[]}
        elif "ResourceContainers" in query:
            raw = {"data":[dict(tenantId="t",subscriptionId=sid,name=sid,state="Disabled" if sid.startswith("inactive") else "Enabled") for sid in self.subs]}
        elif "nsubnets=array_length" in query:
            self.requests.append(request)
            raw = next(self.pages)
        else:
            raw = {"data":[]}
        dest.write_bytes(raw if isinstance(raw,bytes) else json.dumps(raw).encode())
        return subprocess.CompletedProcess(args,0,b"Wrapper message PRIVATE",b"")

    def test_collect_then_open_with_incomplete_first_and_second_pages(self):
        def vnet(n):
            return dict(name=f"network{n}",subscriptionId="s000",location="westus",resourceGroup="demo",
                        id=f"/subscriptions/s000/resourceGroups/demo/providers/Microsoft.Network/virtualNetworks/network{n}")
        self.pages = iter([b"", {"data":[vnet(1)],"$skipToken":"PRIVATE"},
                           b'{"data":[', {"data":[vnet(2)],"totalRecords":2}])
        with patch("sys.argv",["cloudtwin","collect","--tenant","--network","--open"]), \
             patch.object(cli,"console") as start, patch("builtins.print") as output:
            cli.main()
        start.assert_called_once_with(open_latest=True)
        self.assertEqual(len(cli.history()),1)
        saved = cli.history()[0]
        self.assertEqual(saved["scope"],"azure-tenant-network")
        self.assertEqual(len(saved["resources"]),502)
        self.assertTrue(all("subscriptions" not in r and "where tenantId =~ 't'" in r["query"] for r in self.requests))
        self.assertEqual([r["options"]["$top"] for r in self.requests],[500,250,250,250])
        self.assertEqual(self.requests[2],self.requests[3])
        self.assertEqual(self.requests[2]["options"]["$skipToken"],"PRIVATE")
        self.assertNotIn("PRIVATE",str(output.call_args_list)+str(saved))
        self.assertTrue(all(not path.exists() for path in self.files))
        self.assertEqual(self.sleep.call_count,2)

    def test_inactive_accounts_remain_in_tree_without_forcing_batches(self):
        self.subs.extend([f"s{i}" for i in range(500,1098)] + ["inactive"])
        self.pages = iter([{"data":[]}])
        snap = cli.read_organization("azure","s000",network=True,progress=lambda *_:None)
        self.assertNotIn("subscriptions", self.requests[0])
        self.assertIn("where subscriptionId !in~ ('inactive')", self.requests[0]["query"])
        self.assertEqual(len(snap["resources"]),1099)
        self.assertEqual(snap["missing"], [])
        self.assertTrue(any(row.get("category")=="Excluded" for row in snap["review"]))

    def test_many_exclusions_use_bounded_batches(self):
        self.subs.extend([f"inactive{i}" for i in range(51)])
        self.pages = iter([{"data":[]}])
        cli.read_organization("azure","s000",network=True,progress=lambda *_:None)
        self.assertEqual(self.requests[0]["subscriptions"],self.subs[:500])

    def test_retain_valid_data_after_stalled_page(self):
        first = dict(id="/subscriptions/s000/resourceGroups/g/providers/Microsoft.Network/virtualNetworks/one",
                     subscriptionId="s000",name="one",nsubnets=2)
        self.pages = iter([{"data":[first],"$skipToken":"PRIVATE"},
                           {"data":[dict(first,name="changed")],"$skipToken":"PRIVATE"}])
        snap=cli.read_organization("azure","s000",network=True,progress=lambda *_:None)
        self.assertEqual(snap["resources"][-1]["name"],"one")
        counts={r["name"]:r["count"] for r in snap["review"]}
        self.assertEqual(counts["Changed during read · vnets"],1)
        self.assertEqual(counts["Missing configuration records · subnets"],2)
        self.assertEqual(counts["Unfinished queries · vnets"],1)
        self.assertIn("Saved with coverage gaps",cli.saved_status(snap))
        self.assertNotIn("PRIVATE",str(cli.history()))
        self.assertEqual(cli.history(),[snap])

    def test_tenant_mode_rejects_rows_outside_directory(self):
        self.pages = iter([{"data":[dict(subscriptionId="other",id="/subscriptions/other/resourceGroups/g/providers/Microsoft.Network/virtualNetworks/unknown")]}])
        with self.assertRaisesRegex(providers.ReadError, "Unexpected subscription"):
            cli.read_organization("azure","s000",network=True,progress=lambda *_:None)
        self.assertFalse(cli.history())

    def test_broken_response_retains_previous_snapshot(self):
        baseline = cli.save("azure","s","old",[])
        for body, expected in [(b"<html>PRIVATE</html>","web page"), (b"", "empty response"),
                               (b'{"data":[{"id":"PRIVATE"', "malformed JSON"),(b"null","unexpected JSON format")]:
            self.pages = iter([body]*4)
            with self.assertRaisesRegex(providers.ReadError,expected) as err:
                cli.read_organization("azure","s000",network=True,progress=lambda *_:None)
            self.assertNotIn("PRIVATE",str(err.exception))
            self.assertEqual(cli.history(),[baseline])
            self.assertTrue(all(not path.exists() for path in self.files))
