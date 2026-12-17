"""Synthetic Azure configuration fixtures. Never read a provider account."""
import json
import unittest
from unittest.mock import patch

from nm import assessment, providers, queries

PREFIX = "/subscriptions/s/resourceGroups/g/providers/"
STORAGE = "microsoft.storage/storageaccounts"


def service(kind, name, **net):
    return dict(id=PREFIX+kind+"/"+name, subscriptionId="s", name=name,
                type=kind, location="test", net=net)


@patch.dict("os.environ", {"ORBIQ_AZURE_TRANSPORT": "cli"})
class AssessmentTests(unittest.TestCase):
    def test_sparse_tenant_only_queries_subscriptions_with_matching_resources(self):
        storage = service(STORAGE,"one",pna="Disabled")
        def page(client,query,batch,top=1000):
            if "net=pack" in query:
                self.assertEqual(batch, ["s"])
                return [storage]
            return [storage] if "s" in batch else []
        subscriptions = {str(i):"Empty" for i in range(1094)}
        subscriptions["s"]="Lab"
        with patch.object(providers,"graph_rows",side_effect=page) as graph:
            _,rows,_,_ = providers.azure_resources("s",subscriptions,hierarchy=True)
        self.assertEqual(graph.call_count, 4)
        self.assertEqual(rows[0]["access"],"private")

    def test_direct_network_scope_uses_only_original_datasets(self):
        store = service(STORAGE,"open",pna="Enabled",blobPublic=True)
        endpoint = dict(id=PREFIX+"microsoft.network/privateEndpoints/link",name="link",subscriptionId="s",
                        target="/subscriptions/other/resourceGroups/g/providers/"+STORAGE+"/remote",status="Approved")
        queries_seen = []
        def page(client,query,batch,top):
            self.assertEqual(batch, ["s"])
            key = next(k for k,v in queries.DATASETS.items() if v==(query,top))
            queries_seen.append(key)
            return {"paas":[store], "pes":[endpoint]}.get(key,[])
        with providers.azure_session("s") as client, patch.object(providers,"graph_rows",side_effect=page):
            client.known_tenants = {"other":"external"}
            _,rows,_,review = providers.azure_resources("s", {"s":"Local"}, hierarchy=True,
                directory={"s":dict(name="Local",subscriptionId="s",tenantId="local")},
                client=client,network=True,progress=lambda _:None)
        self.assertCountEqual(queries_seen, set(queries.DATASETS)-{"mgs","subs"})
        self.assertEqual(len(rows),2)
        self.assertIn("EXP-008",{r.get("code") for r in review})
        self.assertIn("EXP-009",{r.get("code") for r in review})
        self.assertNotIn("/subscriptions/other",json.dumps([rows,review]))
        self.assertNotIn("external",json.dumps([rows,review]))

    def test_linked_subscriptions_use_only_cached_account_metadata(self):
        from nm import facts
        from uuid import UUID
        sub, remote, target = (str(UUID(int=i)) for i in (1,2,3))
        path = "/subscriptions/"+remote+"/resourceGroups/g"
        data = {"vnets":[dict(peerings=[dict(properties=dict(remoteVirtualNetwork=dict(id=path)))])],
                "pes":[dict(target=path+"/store")]}
        with providers.azure_session(sub) as client, patch.object(providers, "run") as call:
            call.return_value = [dict(id=remote,tenant=target),dict(id=sub,tenant=target)]
            assessment._tenant_lookup(client, [sub], data, lambda _:None)
            assessment._tenant_lookup(client, [sub], data, lambda _:None)
            self.assertEqual(call.call_count,1)
            self.assertEqual(call.call_args.args[1][:3],["account","list","--all"])
            self.assertEqual(client.known_tenants,{remote:target})
        self.assertEqual(facts.hostname("https://shop.blob.example.org:443/path?private=omit"),"shop.blob.example.org")
        self.assertEqual(facts.hostname("https://user:password@shop.example.org/"),"")
        item={}
        facts.exposure(item,{"entry":"https://shop.example.org/a?sig=omit"})
        self.assertEqual(item,{"entry":"shop.example.org"})

    def test_network_scope_fails_closed(self):
        with patch.object(providers,"graph_rows",return_value=[dict(id="/subscriptions/other/bad",
                                                                 subscriptionId="other")]):
            with self.assertRaises(providers.ReadError):
                providers.azure_resources("s",{"s":"Local"},network=True,progress=lambda _:None)

    def test_catalog(self):
        self.assertEqual(len(queries.PAAS_TYPES), 39)
        data = [service(t, str(i), pna="Enabled") for i,t in enumerate(queries.PAAS_TYPES)]
        result = assessment.evaluate(dict(paas=data,subs=[dict(subscriptionId="s",name="Lab")]))
        self.assertEqual({r["type"] for r in result.paas},set(queries.PAAS_TYPES))
        self.assertEqual({r["id"] for r in result.exposure},
                         {r["id"] for r in result.paas if r["public_access"] not in ("private","n/a")})
        self.assertEqual(len(result.exposure),35)

    def test_cloud_review(self):
        fixtures = [
            service(STORAGE,"restricted",pna="Enabled",acl={"defaultAction":"Deny","ipRules":[{"value":"PRIVATE"}]}),
            service(STORAGE,"open",pna="Enabled",blobPublic=True,fqdn="PRIVATE"),
            service(STORAGE,"closed",pna="Disabled",blobPublic=False),
            service("microsoft.sql/servers","db",pna="Enabled"),
            service("microsoft.web/sites","app",pna="Enabled"),
        ]
        def page(context,query,batch,top=1000):
            self.assertEqual(batch,["s"])
            if "net=pack" in query:
                return fixtures
            return [{**r,"publicPolicy":r["net"]["pna"]} for r in fixtures]
        with patch.object(providers,"graph_rows",side_effect=page),patch.object(providers,"run") as run:
            _,rows,_,review=providers.azure_resources("s",{"s":"example-prod"},hierarchy=True)
            run.assert_not_called()
        by_name={r["name"]:r for r in rows}
        self.assertEqual(by_name["closed"]["access"],"private")
        self.assertNotIn("exposure",by_name["closed"])
        self.assertEqual(by_name["open"]["exposureScore"],"75")
        self.assertEqual(by_name["open"]["exposure"],"Critical")
        self.assertEqual(by_name["restricted"]["access"],"public-restricted")
        self.assertEqual(by_name["db"]["access"],"public-rules-unknown")
        self.assertEqual({r.get("code") for r in review if r.get("resource")=="open"},{"EXP-004","EXP-009"})
        self.assertNotIn("PRIVATE",json.dumps([rows,review]))
        self.assertTrue(all(r.get("owner")=="s" and r["resourceId"]==by_name[r["resource"]]["id"]
                            for r in review if r["table"]=="Public exposure"))
        with patch.object(providers,"graph_rows",side_effect=page),patch.object(providers,"run",return_value={"value":[]}) as run:
            _,rows,_,review=providers.azure_resources("s",{"s":"example-prod"},hierarchy=True,deep=True)
            self.assertEqual(next(r for r in rows if r["name"]=="db")["access"],"public-vnet-only")
            self.assertTrue(all(args[1][:3]==["rest","--method","get"] for args,_ in run.call_args_list))

    def test_full_tenant_reads_disjoint_inventory_and_retries_basics_for_failed_types(self):
        storage = service(STORAGE,"closed",pna="Disabled")
        vm = service("microsoft.compute/virtualmachines","app")
        pip = service("microsoft.network/publicipaddresses","ip")
        subs = {"s":"Lab", **{f"a{n}":"Other" for n in range(501)}}
        queries_seen=[]
        def page(client,query,batch,top=1000):
            queries_seen.append(query)
            if batch is None:
                self.assertIn("where tenantId =~ 'tenant'",query)
                if "net=pack" in query:
                    return [dict(storage,invState="Succeeded",invSku="Standard",invPolicy="Disabled")]
                if "type =~ 'microsoft.network/publicipaddresses'" in query:
                    raise providers.DatasetError("failure")
                return []
            self.assertLessEqual(len(batch),500)
            self.assertIn("type !in~",query)
            self.assertIn("'microsoft.storage/storageaccounts'",query)
            self.assertNotIn("'microsoft.network/publicipaddresses'",query)
            return [vm,pip] if "s" in batch else []
        with patch.object(providers,"graph_rows",side_effect=page):
            _,rows,_,review=providers.azure_resources("s",subs,hierarchy=True,tenant_scope="tenant",progress=lambda _:None)
        self.assertEqual(sum("net=pack" in q for q in queries_seen),1)
        self.assertEqual(len(rows),3)
        self.assertEqual(rows[0]["state"],"Succeeded")
        self.assertEqual(rows[0]["sku"],"Standard")
        self.assertEqual(rows[0]["access"],"private")
        self.assertEqual(review[-1]["category"],"Partial")
        self.assertTrue(any(r["name"]=="Unfinished queries · pips" for r in review))

    def test_network(self):
        pip=service("microsoft.network/publicipaddresses","unused")
        front=service("microsoft.network/frontdoors","front")
        raw=dict(subs=[dict(subscriptionId="s",name="Lab")],pips=[pip],infra=[front])
        result=assessment.evaluate(raw)
        self.assertEqual({e["type"] for e in result.exposure},{"Front Door","Public IP"})
        self.assertIn("EXP-007",{r["code"] for r in result.findings})

    def test_partial_and_scope(self):
        data=[service(STORAGE,"example",pna="Enabled")]
        with patch.object(providers,"graph_rows",side_effect=[data,providers.ReadError("PRIVATE")]):
            _,rows,_,review=providers.azure_resources("s",{"s":"example"})
            self.assertEqual(review[-1]["category"],"Partial")
            self.assertNotIn("exposure",rows[0])
            self.assertNotIn("PRIVATE",str(review))
        with patch.object(providers,"graph_rows",side_effect=[data,[dict(data[0],subscriptionId="other")]]):
            with self.assertRaises(ValueError):
                providers.azure_resources("s",{"s":"example"})
