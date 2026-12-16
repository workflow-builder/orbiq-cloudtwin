import contextlib
import gzip
import io
import json
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from nm import __main__ as cli
from nm import providers, reports


@patch.dict("os.environ", {"ORBIQ_AZURE_TRANSPORT": "cli"})
class Review(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        home = patch.object(cli, "HOME", self.root)
        home.start()
        self.addCleanup(home.stop)

    def test_finding_dates_are_scoped_to_the_previous_capture(self):
        def snap(account,day,*codes):
            review=[dict(table="Subscription risk",name="Test",count=1)]
            review.extend(dict(table="Findings",name="Finding",fid=k,count=1) for k in codes)
            return cli.save("azure",account,"tenant",[],captured=f"2026-01-0{day}T00:00:00Z",review=review)
        first=snap("demo",1,"x")
        other=snap("other",2,"y")
        now=snap("demo",3,"x","y")
        self.assertEqual(now["review"][1]["first_seen"],first["capturedAt"])
        self.assertEqual(now["review"][2]["first_seen"],now["capturedAt"])
        self.assertEqual([item["new"] for item in now["review"][1:]],["No","Yes"])

    def test_azure_errors_are_actionable_and_redacted(self):
        for raw, message in [("AADSTS700082","Sign in again"),("AuthorizationFailed","Reader access"),
                             ("ResourceGroupNotFound","group was not found"),("InvalidQuery","Resource list"),
                             ("SubscriptionNotFound","tenant"),("SSLError","TLS")]:
            error=providers.azure_failure("Azure Resource Graph", raw+" PRIVATE",1)
            self.assertIn(message,error)
            self.assertNotIn("PRIVATE",error)

    @patch("nm.providers.run")
    def test_azure_fallback_stays_in_scope(self,run):
        run.side_effect=[dict(id="s",name="Retail"),[dict(id="/subscriptions/outside/r",type="App",name="private")]]
        with self.assertRaises(providers.ReadError):
            cli.read_scope("azure","s","","default",basic=True)
        self.assertEqual(cli.history(),[])

    def test_collection_depth_and_versions(self):
        old = dict(account="a", provider="azure", scope="prod", resources=[],
                   collection=dict(version="1", detailed=False))
        new = dict(old, collection=dict(version="2", detailed=True), resources=[
            dict(id="d", name="d", category="Diagnostics", type="Diagnostics"),
            dict(id="p", name="p", category="Managed service", type="Queue"),
            dict(id="v", name="v", category="Virtual network", type="Virtual network"),
        ])
        for a,b in ((old,new), (new,old)):
            self.assertEqual([d[0] for d in reports.compare_rows(a,b)], ["v"])
        new["collection"] = old["collection"]
        self.assertEqual(len(list(reports.compare_rows(old,new))), 3)

    def test_parent_change_reported_once(self):
        def snapshot(env,state):
            return dict(provider="azure",account="a",scope="g",resources=[
                dict(id="sub",category="Subscription",environment=env,name="sub",type="Subscription"),
                dict(id="child",owner="sub",environment=env,name="app",type="App",state=state)])
        changes = list(reports.compare_rows(snapshot("Test","Ready"),snapshot("Prod","Paused")))
        self.assertEqual([(d[0],d[1]) for d in changes],[("sub","environment"),("app","state")])

    def test_snapshot_tables(self):
        path = self.root / "fixture.sqlite"
        with contextlib.closing(sqlite3.connect(path)) as db:
            db.executescript("""
                CREATE TABLE meta(k,v);
                INSERT INTO meta VALUES('analyzed','true'),('collected_at','"2026-01-01T00:00:00Z"'),('counts','{"subscriptions":1}');
                CREATE TABLE subs(sub,name,max_sev,hub_family);
                INSERT INTO subs VALUES('s','Retail','High','Shared');
                CREATE TABLE vnets(id,sub,name);
                INSERT INTO vnets VALUES('v','s','Spoke');
                CREATE TABLE pes(id,sub,name,cross_sub,target_sub);
                INSERT INTO pes VALUES('one','s','Shared PE',1,'PRIVATE'),('two','s','Local PE',0,'PRIVATE'),('three','s','Unknown PE',NULL,'PRIVATE');
                CREATE TABLE gateways(id,sub,name,kind);
                INSERT INTO gateways VALUES('four','s','Retail GW','virtualnetworkgateways');
                CREATE TABLE hubs(id,name,family);
                INSERT INTO hubs VALUES('hub','Core','Shared');
                CREATE TABLE peerings(vnet,remote_id);
                INSERT INTO peerings VALUES('v','HUB'),('hub','V'),('v','missing');
                CREATE TABLE findings(sub,code,severity,evidence);
                INSERT INTO findings VALUES('s','Example','High','PRIVATE');
                CREATE TABLE exposure(sub,type,category,env,rating,confidence,code,score,entry,detail);
                INSERT INTO exposure VALUES('s','Service','Data','Test','Medium','High','Example',4,'PRIVATE','PRIVATE'),
                  ('s','Service','Data','Test','Medium','High','Example',6,'PRIVATE','PRIVATE'),
                  ('s','Service','Data','Test','Medium','Low','Example',0,'PRIVATE','PRIVATE');
                CREATE TABLE nsg_rules(sub,direction,access,source);
                INSERT INTO nsg_rules VALUES('s','In','Deny','PRIVATE'),('s','In','Deny','PRIVATE');
            """)
        before = path.read_bytes()
        data = reports.read_inventory(path,with_review=True)
        stamp,rows,_,links,review = data
        self.assertEqual(before,path.read_bytes())
        self.assertNotIn("PRIVATE",str(data))
        self.assertEqual(len(links),1)
        self.assertEqual(links[0]["source"],rows[-1]["id"])
        self.assertEqual(rows[1]["family"],"Shared")
        self.assertEqual(rows[-1]["state"],"Referenced only")
        self.assertEqual([r.get("endpointScope") for r in rows if r["category"]=="Private endpoint"],
                         ["Cross-subscription","Same subscription",None])
        self.assertEqual(next(r["type"] for r in rows if r["category"]=="Gateway"),"virtualnetworkgateways")
        self.assertEqual({i["table"]:i["count"] for i in review if i["table"]!="Public exposure"},
                         {"Coverage":1,"Findings":1,"NSG rules":2})
        groups = {i["confidence"]:i for i in review if i["table"]=="Public exposure"}
        self.assertEqual(groups["High"],dict(table="Public exposure",owner=rows[0]["id"],
            category="Data",environment="Test",name="Service",rating="Medium",
            code="Example",confidence="High",count=2,score="4–6"))
        self.assertEqual(groups["Low"]["score"],"0")

    @patch("nm.providers.run")
    def test_subscription_pages(self,run):
        def record(i):
            return dict(id=f"/subscriptions/s/resourceGroups/g/{i}",name=str(i),type="App",secret="PRIVATE",publicPolicy="Enabled")
        run.side_effect = [{"id":"s","name":"Retail"},{"data":[record(1)],"$skipToken":"page2"},
                           {"data":[record(2)],"totalRecords":2}]
        result = cli.read_scope("azure","s","","default","Quarterly",True)
        self.assertEqual(len(result["resources"]),2)
        self.assertNotIn("PRIVATE",str(result))
        self.assertEqual(result["review"],[dict(table="Access policies",name="app",policy="Enabled",count=2)])
        self.assertNotIn("publicPolicy",str(result["resources"]))
        args=run.call_args.args[1]
        body=json.loads(args[args.index("--body")+1])
        self.assertEqual(body["options"]["$skipToken"],"page2")
        self.assertEqual(body["subscriptions"],["s"])
        with contextlib.closing(cli.db()) as conn:
            self.assertEqual(cli.library(conn)["labels"][result["id"]],"Quarterly")

    @patch("nm.providers.run")
    def test_in_scope_ids_only(self,run):
        def network(name,other):
            return dict(name=name,id="/subscriptions/s/"+name,type="Microsoft.Network/virtualNetworks",
                        peers=[{"properties":{"remoteVirtualNetwork":{"id":"/subscriptions/s/"+other}}},
                               {"properties":{"remoteVirtualNetwork":{"id":"/subscriptions/PRIVATE/vnet"}}}])
        run.side_effect=[{"id":"s","name":"Retail"},{"data":[network("a","B"),network("b","a")]}]
        result=cli.read_scope("azure","s","","default","",True)
        self.assertEqual(result["connections"],[dict(source="/subscriptions/s/a",target="/subscriptions/s/b",kind="peering")])
        self.assertNotIn("PRIVATE",str(result))
        self.assertEqual(result["review"],[])

    @patch("nm.providers.run")
    def test_incomplete_page_not_saved(self,run):
        run.side_effect = [{"id":"s","name":"Retail"},{"data":[],"resultTruncated":True}]
        with self.assertRaises(providers.ReadError):
            cli.read_scope("azure","s","","default","",True)
        self.assertEqual(cli.history(),[])

    def test_prune_and_compare(self):
        ids=[]
        for day in [1,2,3]:
            row=dict(id="1",name="app",type="Compute",region="West",state=str(day))
            ids.append(cli.save("azure","s","g",[row],f"2020-01-0{day}T00:00:00.000Z",
                                label="protected" if day==1 else "")["id"])
        with contextlib.redirect_stdout(io.StringIO()):
            cli.prune(90,False)
            self.assertEqual(len(cli.history()),3)
            cli.prune(90,True)
        now,old = cli.history()
        self.assertEqual([now["id"],old["id"]],[ids[2],ids[0]])
        self.assertEqual(list(reports.compare_rows(old,now)),[("app","state","1","3","1")])

    @patch("nm.__main__.http.client.HTTPSConnection")
    def test_large_publish(self,https):
        record = dict(id="sample",resources=[{"name":"test"}]*150000)
        client = https.return_value
        client.getresponse.return_value.status=201
        client.getresponse.return_value.read.return_value=b'{"id":"sample"}'
        with patch.object(cli,"SITE","https://example.invalid"):
            cli.publish(record,"a"*43)
        _,_,body,headers=client.request.call_args.args
        self.assertEqual(headers["Content-Encoding"],"gzip")
        self.assertEqual(gzip.decompress(body),cli.payload(record))
