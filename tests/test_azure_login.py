"""Offline Azure subscription selection and tenant reconciliation."""
import json
import subprocess
import unittest
from unittest.mock import patch

try:
    from nm import organization, providers
except ModuleNotFoundError:
    from packages.cloudtwin.cli import organization, providers


def account(key, username="user-one", tenant="t", user_type="user"):
    return dict(id=key, name=key, tenant=tenant, username=username, userType=user_type, state="Enabled")


def page(*ids):
    return dict(data=[dict(subscriptionId=key, tenantId="t", name=key, state="Enabled") for key in ids])


@patch.dict("os.environ", {"ORBIQ_AZURE_TRANSPORT": "cli"})
class AzureLogin(unittest.TestCase):
    def setUp(self):
        self.cache = [account("active"), account("second", "USER-ONE"), account("foreign", "user-two"),
                      account("different-type", user_type="servicePrincipal"), account("outside", tenant="other")]

    @patch("shutil.which", return_value="az")
    def test_picker_uses_active_login_without_exposing_it(self, _):
        def result(data):
            return subprocess.CompletedProcess([], 0, json.dumps(data).encode(), b"")
        with patch("subprocess.run", side_effect=[result(account("active")), result(self.cache)]) as run:
            session = providers.session("azure")
        self.assertEqual([s["id"] for s in session["subscriptions"]], ["active", "second", "outside"])
        self.assertNotIn("username", str(session))
        self.assertNotIn("userType", str(session))
        for call in run.call_args_list:
            self.assertIn("username:user.name", str(call.args))

    def capture(self, replies, network=False):
        with patch.object(providers, "run", side_effect=replies) as run, \
             patch.object(providers, "azure_resources", return_value=("active", [], [], [])) as inventory:
            result = organization.azure("active", progress=lambda *_: None, network=network)
        for call in (run.call_args_list[0], run.call_args_list[3]):
            self.assertIn("username:user.name", str(call.args))
        batches = []
        for call in run.call_args_list[4:]:
            args = call.args[1]
            batches.append(json.loads(args[args.index("--body")+1])["subscriptions"])
        self.assertNotIn("user-one", str(result).lower())
        return result, batches, inventory.call_args

    def test_cached_subscriptions_require_both_tenant_and_login(self):
        result, batches, inventory = self.capture([
            account("active"), page(), page("active", "graph-only"), self.cache, page("second")])
        self.assertEqual(batches, [["second"]])
        self.assertEqual(set(inventory.args[1]), {"active", "graph-only", "second"})
        self.assertEqual(result["missing"], [])

    def test_no_identity_does_not_match_unknown_cache_entries(self):
        result, batches, inventory = self.capture([
            account("active", None), page(), page("active"), [account("unknown", None)]])
        self.assertEqual(batches, [])
        self.assertEqual(set(inventory.args[1]), {"active"})
        self.assertEqual(result["missing"], ["Subscription visibility"])

    def test_denied_batch_keeps_verified_pages_and_continues(self):
        cache = [account(f"s{i:03}") for i in range(501)]
        result, batches, inventory = self.capture([
            account("active"), page(), page("active"), cache,
            dict(page("s000"), **{"$skipToken":"next"}), providers.DatasetError("HTTP 403"), page("s500")
        ], network=True)
        self.assertEqual([len(b) for b in batches], [500, 500, 1])
        self.assertEqual(set(inventory.args[1]), {"active", "s000", "s500"})
        self.assertIsNone(inventory.kwargs["tenant_scope"])
        self.assertEqual(result["missing"], ["Subscription visibility"])
        self.assertEqual(result["review"], [dict(table="Coverage", name="Subscription visibility",
                                                 category="Partial", count=499)])

    def test_scope_checks_and_required_reads_remain_fatal(self):
        for replies in (
            [account("active"), page(), providers.DatasetError("HTTP 403")],
            [account("active"), page(), page("active"), self.cache, page("unexpected")],
            [account("active"), page(), page("active"), self.cache, providers.ReadError("Sign in again")],
            [account("active"), page(), page("second"), self.cache, providers.DatasetError("HTTP 403")],
        ):
            with self.subTest(replies=replies), patch.object(providers, "run", side_effect=replies), \
                 self.assertRaises(providers.ReadError):
                organization.azure("active", progress=lambda *_: None)
