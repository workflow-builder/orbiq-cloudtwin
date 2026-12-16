"""Resource Graph paging regressions. No cloud credentials or network calls."""
from contextlib import closing
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from nm import __main__ as cli, providers


def resource(n):
    return dict(id=f"/subscriptions/s/resourceGroups/g/resources/{n}",name=f"resource-{n}",
                type="Example/service",publicPolicy="Enabled")


@patch.dict("os.environ", {"ORBIQ_AZURE_TRANSPORT": "cli"})
class GraphPaging(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        home = patch.object(cli, "HOME", Path(folder.name))
        home.start()
        self.addCleanup(home.stop)

    def read(self, *pages):
        with patch.object(providers,"run",side_effect=[dict(id="s", name="Retail"),*pages]):
            return cli.read_scope("azure","s","","default",subscription_wide=True,progress=lambda msg: None)

    def test_overlap_before_policy_totals_and_save(self):
        first, second = resource(1), resource(2)
        duplicate = dict(reversed(list(first.items())))
        duplicate["id"]=duplicate["id"].upper()
        s = self.read({"data":[first],"$skipToken":"next"},
                      {"data":[duplicate,second],"totalRecords":2})
        self.assertEqual([x["name"] for x in s["resources"]],["resource-1","resource-2"])
        counts = {x["name"]:x["count"] for x in s["review"]}
        self.assertEqual(counts["Repeated Resource Graph rows removed"],1)
        self.assertEqual(counts["example/service"],2)
        self.assertEqual(cli.history(),[s])

    def test_normalize_only_display_fields(self):
        snapshot = self.read({"data":[dict(resource(1),name="a\x00"+"🌎"*240)]})
        row=snapshot["resources"][0]
        self.assertNotIn("\x00",row["name"])
        self.assertLessEqual(len(row["name"].encode("utf-16-le")),512)
        with self.assertRaises(providers.ReadError):
            self.read({"data":[dict(resource(1),id=resource(1)["id"]+"\x00")]})

    def test_conflicting_versions_marked(self):
        s=self.read({"data":[resource(1),dict(resource(1),publicPolicy="Disabled")]})
        self.assertEqual(len(s["resources"]),1)
        self.assertTrue(any(x.get("category")=="Changed" for x in s["review"]))
        self.assertEqual([r["policy"] for r in s["review"] if r["table"]=="Access policies"],["Enabled"])

    def test_graph_safety_checks(self):
        for pages in [
            [{"data":[resource(1)],"totalRecords":3}],
            [{"data":[resource(1)],"resultTruncated":True}],
            [{"data":[resource(1)],"$skipToken":"loop"}]*2,
            [{"data":[dict(resource(1),id="/subscriptions/other/wrong")]}],
        ]:
            with self.assertRaises(providers.ReadError):
                self.read(*pages)
            self.assertEqual(cli.history(),[])

    @patch("nm.providers.time.sleep")
    def test_transient_errors_only_retry_current_page(self, wait):
        error = providers.TransientGraphError("Rate limited")
        s=self.read({"data":[resource(1)],"$skipToken":"next"},error,{"data":[resource(2)],"totalRecords":2})
        self.assertEqual(len(s["resources"]),2)
        wait.assert_called_once_with(2)
        with self.assertRaises(providers.TransientGraphError):
            self.read(*[error]*4)
        self.assertEqual(len(cli.history()),1)

    def test_history_budget_pins_active_snapshot(self):
        older=self.read({"data":[resource(1)]})
        newer=self.read({"data":[resource(2)]})
        with closing(cli.db()) as conn:
            docs,cursor=cli.history_page(conn,0,older["id"],budget=1)
            self.assertEqual(cursor,1)
            self.assertEqual([json.loads(doc) for doc in docs],[newer,older])
        with closing(cli.db()) as conn:
            docs,cursor=cli.history_page(conn,1,"",budget=1)
            self.assertIsNone(cursor)
            self.assertEqual([json.loads(doc) for doc in docs],[older])

    def test_large_tenant_overlapping_pages(self):
        def run(provider,args):
            if args[:2]==["account","show"]:
                return dict(id="s",tenant="retail")
            if args[:2]==["account","list"]:
                return [dict(id="s",tenant="retail")]
            req=json.loads(args[args.index("--body")+1])
            if "managementgroups" in req["query"]:
                return dict(data=[])
            if "ResourceContainers" in req["query"]:
                return dict(data=[dict(subscriptionId="s",name="Retail",tenantId="retail",state="Enabled")])
            start=int(req["options"].get("$skipToken",0))
            page={"data":[resource(n) for n in range(start,start+1000)],"totalRecords":100900}
            if start<99900:
                page["$skipToken"]=str(start+999)
            return page
        progress=[]
        with patch.object(providers,"run",side_effect=run):
            s=cli.read_organization("azure","s",progress=progress.append)
        self.assertEqual(len(s["resources"]),100901)
        self.assertEqual(s["resources"][-1]["name"],"resource-100899")
        self.assertTrue(any("100,900 unique" in message for message in progress))
        self.assertTrue(any(r["count"]==100 and "Repeated" in r["name"] for r in s["review"]))
        with closing(cli.db()) as conn:
            self.assertEqual(conn.execute("select count(*) from snapshots").fetchone()[0],1)
