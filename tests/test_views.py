"""Exercise network projection, lazy upgrades, comparison and cleanup offline."""
import json
import sqlite3
import unittest
import uuid
try:
    from nm import views
except ModuleNotFoundError:
    from packages.cloudtwin.cli import views


def fixture():
    def resource(key, owner=None, kind="Subscription", **attrs):
        return dict(id=key, name=key, type=kind, category=kind, region="west", state="Enabled",
                    **({"owner": owner} if owner else {}), **attrs)
    rows = [resource("retail", management="Root / Retail"), resource("platform", management="Root / Platform"),
            resource("hub", "platform", "VNet", role="hub", hubId="hub"),
            resource("v1", "retail", "VNet", role="spoke", hubId="hub"),
            resource("v2", "platform", "VNet"), resource("gateway", "platform", "Microsoft.Network/applicationGateways"),
            resource("shop", "retail", "Microsoft.Web/sites")]
    review = [dict(table="Public exposure", name="Storage", owner="retail", mechanism="PaaS public-all",
                   count=1, resourceId="shop", rating="Critical") for _ in range(2)]
    review.extend([dict(table="Hubs", count=1, name="hub", hubId="hub", state="Readable", spokes="1", gateway="Gateway"),
                   dict(table="Subscription risk", name="retail", count=1, owner="retail", score="91", severity="High"),
                   dict(table="Peerings", name="v1", count=1, owner="retail", resourceId="v1", remoteId="v2",
                        category="spoke-spoke", targetOwner="platform", state="Disconnected", flags="cross-tenant"),
                   dict(table="Egress", name="spoke-nva", count=3, entry="192.0.2.1", owner="retail")])
    return dict(id=str(uuid.uuid4()), provider="azure", account="demo", scope="tenant", resources=rows, review=review,
                connections=[dict(kind="peering", source="v1", target="v2"),
                             dict(kind="attachment", source="gateway", target="shop")])


def drift_pair():
    """Include a duplicate exposure, identical rule names in different scopes and a peering replacement."""
    old, new = fixture(), fixture()
    old["resources"][-1]["state"] = "Paused"
    old["review"][2]["spokes"] = "2"
    new["review"][0]["rating"] = "High"
    new["review"][4].update(remoteId="hub", category="spoke-hub", state="Connected", resource="hub")
    new["review"][4].pop("flags", None)
    for item, access, code in [(old, "Allow", "A"), (new, "Deny", "B")]:
        for owner in ("retail","platform"):
            item["review"].append(dict(table="NSG rules", owner=owner, name="security", rule="same",
                direction="Inbound", access=access if owner=="retail" else "Deny", count=1))
        item["review"].append(dict(table="Findings",owner="retail",resourceId="shop",code=code,
                                   name="Settings",rating="High",count=1))
    new["review"].append(dict(table="Gateways",owner="platform",name="gw",category="vpn",count=1))
    return old, new


class ServerViews(unittest.TestCase):
    def setUp(self):
        self.conn = sqlite3.connect(":memory:")
        self.addCleanup(self.conn.close)
        self.conn.execute("CREATE TABLE snapshots(id TEXT PRIMARY KEY, payload TEXT)")
        views.schema(self.conn)
        self.snap, self.viewer = fixture(), views.Views()
        self.insert(self.snap)

    def insert(self, snap):
        with self.conn:
            self.conn.execute("INSERT INTO snapshots VALUES(?,?)", (snap["id"], json.dumps(snap)))

    def query(self, op="graph", **kwargs):
        return self.viewer.query(self.conn, dict(op=op, id=self.snap["id"], **kwargs))

    def test_visible_projection(self):
        layers = ["public", "egress", "pe", "onprem"]
        result = self.query(layers=layers, all=False)
        self.assertEqual({n["data"]["kind"] for n in result["nodes"]}, {"hub","cluster","internet","onprem","nva"})
        self.assertEqual(result["types"], {"Storage": 2})
        self.assertTrue(any("xt" in e["classes"] and "bad" in e["classes"] for e in result["edges"]))
        self.assertEqual({e["data"]["kind"] for e in result["edges"]}, {"peering","bypass","public","egress","onprem"})
        opened = self.query(layers=layers, open=["retail"])
        self.assertEqual([n["data"]["label"] for n in opened["nodes"] if n["data"]["kind"]=="entry"], ["Storage ×2"])
        self.assertFalse(any(n["data"]["kind"]=="entry" for n in self.query(layers=layers,open=["retail"],hide=["Storage"])["nodes"]))
        self.assertEqual(self.query(focus="sub:retail")["stats"]["subs_in_scope"], 2)
        self.assertEqual(self.query("table",table="Risk")["rows"][0]["sub"], "retail")
        self.assertEqual(self.query("blast",resource="retail")["rows"][-1]["via"], "peering")
        self.assertEqual(self.query("chain",resource="shop")["rows"][-1]["name"], "gateway")

    def test_index_once_scope_diff_and_delete(self):
        before = fixture()
        before["resources"][-1]["state"]="Paused"
        self.insert(before)
        self.assertEqual(self.query(base=before["id"])["tabs"]["Drift"], 1)
        def deny_blob(action, name, column, *_):
            if action==sqlite3.SQLITE_READ and name=="snapshots" and column=="payload":
                return sqlite3.SQLITE_DENY
            return sqlite3.SQLITE_OK
        self.conn.set_authorizer(deny_blob)
        rows=self.query("table",table="Drift",base=before["id"],branches=["retail"])["rows"]
        self.assertEqual((rows[0]["change"],rows[0]["fields"]),("Changed","state"))
        self.assertEqual(self.query("table",table="Resources",branches=["retail"])["total"],3)
        self.assertEqual(self.query("table",table="Connections",branches=["retail"])["total"],0)
        self.assertEqual(self.query(branches=["retail"])["tabs"]["Resources"],3)
        self.conn.set_authorizer(None)
        with self.conn:
            self.conn.execute("DELETE FROM snapshots WHERE id=?", (self.snap["id"],))
        self.assertEqual(self.conn.execute("SELECT count(*) FROM view_rows WHERE sid=?", (self.snap["id"],)).fetchone()[0],0)
        with self.assertRaises(KeyError):
            self.query()

    def test_legacy_import_hub_first_and_environment_precedence(self):
        s=fixture()
        s["resources"][0].update(name="Billing-preprod",environment="dev")
        s["resources"][1].update(name="PLATFORM",management="Root / Sandbox")
        s["resources"][2].update(category="Hub",type="Hub",state="Referenced only")
        s["resources"][2].pop("owner")
        s["resources"][3].pop("hubId")
        s["review"]=[]
        s["connections"]=[dict(kind="peering",source="hub",target="v1")]
        self.insert(s)
        directory=self.viewer.query(self.conn,dict(id=s["id"],op="directory"))
        self.assertEqual(directory["inferred"],1)
        subs={i["sub"]:i for i in directory["subscriptions"]}
        self.assertEqual(subs["retail"]["hub_ids"],["hub"])
        self.assertEqual(subs["retail"]["env"],"pprd")
        self.assertEqual(subs["platform"]["env"],"sbx")
        g=self.viewer.query(self.conn,dict(id=s["id"],op="graph",all=False))
        self.assertEqual([i["data"]["count"] for i in g["nodes"] if i["data"]["kind"]=="hub"],[1])

    def test_map_filters_and_exports(self):
        r=self.query("table",table="Public exposure",where={"subscription":"retail","rating":"Critical"},sort="score",take=1)
        self.assertEqual((r["total"],len(r["rows"])),(2,1))
        self.assertEqual(self.query("table",table="Review rows")["total"],6)
        self.assertEqual(self.query("metrics",branches=["retail"])["groups"][0]["count"],2)
        self.assertEqual(self.query("counts",branches=["retail"])["tabs"]["Networks"],1)
        with self.assertRaises(ValueError):
            self.query("table",table="Resources",sort="bad sort")
        with self.assertRaises(ValueError):
            self.query("table",table="Resources",take=99999)

    def test_review_drift_scope_and_edges(self):
        old, self.snap = drift_pair()
        self.insert(old)
        self.insert(self.snap)
        def changes(**kw):
            return self.query("table", base=old["id"],table="Drift",**kw)
        full = changes()
        self.assertEqual(full["total"],9)
        self.assertEqual(full["rows"],[changes(offset=n,take=1)["rows"][0] for n in range(9)])
        self.assertEqual(changes(offset=9)["rows"],[])
        self.assertEqual(changes(where={"type":"NSG rule"})["rows"][0]["before"],"access = Allow")
        self.assertEqual(changes(where={"type":"internet exposure"})["rows"][0]["after"],"rating = High")
        self.assertEqual(changes(search="gateway")["total"],1)
        self.assertEqual({r["change"] for r in changes(where={"type":"finding"})["rows"]},{"Opened","Closed"})
        self.assertEqual(changes(branches=["retail"])["total"],7)
        self.assertEqual(self.query("counts",branches=["retail"],base=old["id"])["tabs"]["Drift"],7)
        result=self.query(base=old["id"],all=True)
        self.assertEqual(result["tabs"]["Drift"],9)
        self.assertTrue({"added","removed"} <= {e["data"]["kind"] for e in result["edges"]})

    def test_compare_requires_same_source(self):
        other = fixture()
        other["account"]="unrelated"
        self.insert(other)
        with self.assertRaises(ValueError):
            self.query(base=other["id"])
