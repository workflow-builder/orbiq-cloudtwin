"""Attribution always uses fictional provider responses."""
from datetime import datetime, timezone, timedelta
import json
import unittest
from unittest.mock import patch
from nm import activity, assessment, policies, providers, scoring


def pair(provider, account, scope, resource):
    now = datetime.now(timezone.utc)
    return [dict(id=str(i), account=account, scope=scope, provider=provider, resources=[resource],
                 capturedAt=activity.iso(now-timedelta(hours=1-i))) for i in range(2)]


class ActivityTests(unittest.TestCase):
    @patch("nm.providers.graph_rows")
    def test_azure(self, graph):
        rid="/subscriptions/aaaa/resourceGroups/group/providers/Example/stores/one"
        old,new=pair("azure","aaaa","group",dict(id=rid))
        row=dict(t=old["capturedAt"],target=rid+"/child",who="operator",action="Update",
                 changes={"properties.access":{"newValue":"OMITTED"}},client="Console")
        graph.return_value=[row,row,dict(row,target=rid+"-other")]
        result=activity.lookup(old,new)
        self.assertEqual(len(result["events"]),1)
        self.assertEqual(result["events"][0]["fields"],["properties.access"])
        self.assertNotIn("OMITTED",json.dumps(result))
        self.assertEqual(graph.call_args.args[2],["aaaa"])
        self.assertIn("resourcechanges",graph.call_args.args[1])
        self.assertEqual(activity.utc(result["start"]),activity.utc(old["capturedAt"])-timedelta(minutes=10))
        with self.assertRaises(providers.ReadError):
            activity.lookup(old,dict(new,scope="other"))
        with self.assertRaises(providers.ReadError):
            activity.lookup(new,old)
        self.assertEqual(graph.call_count,1)

    @patch("nm.providers.run",return_value=["ffff","aaaa"])
    @patch("nm.providers.graph_rows")
    def test_imported_azure(self,graph,run):
        target="/subscriptions/aaaa/resourceGroups/group/providers/Example/stores/one"
        rid="paas-"+activity.digest(target)
        old,new=pair("azure","legacy-inventory","test",dict(id=rid))
        new["resources"].append(dict(id="subs-"+activity.digest("aaaa")))
        graph.return_value=[dict(t=old["capturedAt"],target=target,action="Create")]
        event=activity.lookup(old,new)["events"][0]
        self.assertEqual(graph.call_args.args[2],["aaaa"])
        self.assertEqual(event["resourceId"],rid)
        self.assertEqual(event["actor"],"Azure platform")

    @patch("nm.providers.run")
    def test_gcp(self,run):
        old,new=pair("gcp","sample","project-wide",dict(id="storage/one",name="one",type="Storage bucket",region="us"))
        run.return_value=[dict(timestamp=new["capturedAt"],protoPayload=dict(resourceName="projects/_/buckets/one",
             methodName="update",authenticationInfo=dict(principalEmail="example@example.org"),request="OMITTED"))]
        result=activity.lookup(old,new)
        self.assertEqual(result["events"][0]["actor"],"example@example.org")
        self.assertNotIn("OMITTED",str(result))
        self.assertIn("cloudaudit.googleapis.com/activity",run.call_args.args[1][2])

    @patch("nm.providers.run")
    def test_aws(self,run):
        old,new=pair("aws","123.us-east-1","stack",dict(id="Logical"))
        run.side_effect=["456","123",[["Example","physical","Logical"]],
            [dict(t=old["capturedAt"],action="Update",who="admin",refs=[dict(ResourceType="Example",ResourceName="physical")])]]
        with self.assertRaises(providers.ReadError):
            activity.lookup(old,new)
        self.assertEqual(activity.lookup(old,new)["events"][0]["resourceId"],"Logical")
        self.assertIn("cloudtrail",run.call_args.args[1])

    def test_provider_policies(self):
        rows=[dict(id="a",name="a",type="AWS::RDS::DBInstance"),dict(id="b",name="b",type="Cloud Run service"),
              dict(id="c",name="c",type="Storage bucket")]
        policies.aws(rows[0],dict(publiclyAccessible=True))
        policies.google(rows[1],dict(metadata=dict(annotations={"run.googleapis.com/ingress":"all"})))
        policies.google(rows[2],dict(public_access_prevention="inherited"))
        review=policies.review(rows)
        self.assertEqual([r["score"] for r in review],["20","15"])
        self.assertNotIn("exposure",rows[2])

    def test_rescore(self):
        rows=[dict(id="a",name="a"),dict(id="owner",category="Subscription")]
        snap=dict(resources=rows,review=[dict(table="Public exposure",resourceId="a",owner="owner",environment="prd",
                  score="75",factors=["paas_public_all_sensitive","storage_blob_public"]),
                  dict(table="Public exposure",fixedBase=10,score="15",environment="prd",owner="owner")])
        updated,n,total=scoring.rescore(snap,scoring.profile(assessment.config(),{"storage_blob_public":0}))
        self.assertEqual((n,total),(2,2))
        self.assertEqual(updated["resources"][0]["exposureScore"],"52")
        self.assertEqual(updated["resources"][1]["exposureScore"],"54")
        self.assertNotIn("exposureScore",rows[0])
        for invalid in (dict(prod_multiplier=-2),dict(ratings=dict(Medium=55)),dict(mgmt_ports={})):
            with self.assertRaises(ValueError):
                scoring.profile(assessment.config(),invalid)
