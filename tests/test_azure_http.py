"""Exercise the default transport without contacting Azure or reading user credentials."""
import gzip
import sys
from pathlib import Path

sys.path.append(str(Path(__file__).resolve().parents[1] / "dist" / "orbiq-cloudtwin.pyz"))
import json
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import Mock, call, patch

from nm import azure_http, providers


def response(status=200, payload=None, headers=None):
    reply = Mock(status=status)
    reply.getheader.side_effect = (headers or {}).get
    reply.read.return_value = json.dumps(payload if payload is not None else {"data":[]}).encode()
    return reply


class AzureHTTP(unittest.TestCase):
    def setUp(self):
        def start(mock):
            self.addCleanup(mock.stop)
            return mock.start()

        start(patch.dict("os.environ", {}, clear=True))
        start(patch("urllib.request.getproxies", return_value={}))
        self.wait = start(patch("time.sleep"))
        self.connect = start(patch.object(azure_http, "HTTPSConnection"))
        self.run = start(patch.object(providers, "run"))
        self.cloud = "https://management.azure.com/"
        self.token = dict(subscription="s", accessToken="fixture", expires_on="4000000000")
        self.run.side_effect = [self.cloud, self.token]

    def test_paging_and_refresh_without_restarting_query(self):
        self.run.side_effect = [self.cloud, self.token, dict(self.token, accessToken="fresh")]
        conn = self.connect.return_value
        conn.getresponse.side_effect = [
            response(payload={"data":[1], "$skipToken":"next"}),
            response(429, headers={"Retry-After":"7"}), response(401), response(503),
            response(payload={"data":[2], "totalRecords":2})]
        with providers.azure_session("s") as client:
            self.assertEqual(list(providers.graph_rows(client,"Resources",["s"])),[1,2])
        self.connect.assert_called_once_with("management.azure.com", timeout=120)
        self.assertEqual(self.run.call_count,3)
        self.assertEqual(self.run.call_args.args[1][2:6],["--subscription","s","--resource-type","arm"])
        calls = [c.args for c in conn.request.call_args_list]
        self.assertTrue(all(c[0:2] == ("POST",azure_http.GRAPH) for c in calls))
        self.assertEqual(len({c[2] for c in calls[1:]}),1)
        self.assertEqual(json.loads(calls[-1][2])["options"]["$skipToken"],"next")
        self.assertEqual(calls[-1][3]["Authorization"], "Bearer fresh")
        self.assertEqual(self.wait.call_args_list,[call(7),call(4)])
        self.assertIsNone(client.token)
        conn.close.assert_called_once()

    def test_expiry_quota_and_reconnect(self):
        self.run.side_effect = [self.cloud, dict(self.token,expires_on=1400), self.token]
        first, second = Mock(), Mock()
        self.connect.side_effect = [first,second]
        first.getresponse.side_effect = [
            response(headers={"x-ms-user-quota-remaining":"1","x-ms-user-quota-resets-after":"00:00:04"}),
            ConnectionResetError()]
        second.getresponse.return_value = response()
        with providers.azure_session("s") as client, patch("time.time",return_value=1000) as now, \
             patch("time.monotonic",side_effect=[1,1,2,6,6]):
            client.graph({})
            now.return_value = 1250
            client.graph({})
        self.assertEqual(self.wait.call_args_list,[call(3),call(2)])
        self.assertEqual(self.run.call_count,3)
        first.close.assert_called_once()
        second.close.assert_called_once()

    def test_denial_and_redirect_never_follow_or_leak(self):
        for status in (307,401,403,500):
            self.run.side_effect = [self.cloud,self.token,self.token]
            conn = self.connect.return_value
            conn.reset_mock()
            conn.getresponse.return_value = response(status, {"error":"PRIVATE"}, {"Location":"https://example.org"})
            with self.assertRaises(providers.ReadError) as error, providers.azure_session("s") as client:
                client.graph({})
            self.assertIn(str(status),str(error.exception))
            self.assertNotIn("PRIVATE",str(error.exception))
            self.assertNotIn("fixture",str(error.exception))
            self.assertEqual(conn.request.call_count, {401:2,500:6}.get(status,1))
            conn.close.assert_called_once()
            self.assertIsNone(client.token)

    def test_isolated_reads_and_scope_checks(self):
        self.run.side_effect = [self.cloud, self.token, self.cloud, self.token]
        self.connect.return_value.getresponse.return_value = response()
        with providers.azure_session("s") as client:
            for path in ("/subscriptions/other/x?api-version=1", "/subscriptions/s/../x?api-version=1",
                         "https://example.org", "//example.org", "/subscriptions/s/x?api-version=1#y"):
                with self.assertRaises(providers.ReadError):
                    client.get(path,"s")
            self.connect.assert_not_called()
            client.graph({})
        with self.assertRaises(providers.ReadError), providers.azure_session("other") as client:
            client.graph({})
        self.assertEqual(self.connect.call_count,1)

    def test_parallel_optional_settings_share_auth_only(self):
        workers = threading.Barrier(3)
        connections = [Mock() for _ in range(3)]
        for conn in connections:
            conn.getresponse.return_value = response(payload={"value":[]})
        self.connect.side_effect = connections
        with providers.azure_session("s") as client, ThreadPoolExecutor(3) as pool:
            def read(index):
                workers.wait(timeout=5)
                for _ in range(2):
                    client.get(f"/subscriptions/s/resourceGroups/g/{index}?api-version=1","s")
            list(pool.map(read,range(3)))
        self.assertEqual(self.run.call_count,2)
        for conn in connections:
            self.assertEqual(conn.request.call_count,2)
            self.assertEqual(conn.request.call_args.args[0],"GET")
            conn.close.assert_called_once()

    def test_configured_ca_and_http_connect_reuse_arm_session(self):
        messages = []
        conn = self.connect.return_value
        compressed = response(headers={"Content-Encoding":"gzip"})
        compressed.read.return_value = gzip.compress(b'{"data":[1]}')
        conn.getresponse.side_effect = [compressed, response()]
        with patch.dict("os.environ", {"REQUESTS_CA_BUNDLE":"/configured/ca.pem"}), \
             patch("ssl.create_default_context") as tls, \
             patch("urllib.request.getproxies",return_value={"https":"http://proxy.example:8080"}), \
             patch("urllib.request.proxy_bypass",return_value=False), providers.azure_session("s", messages.append) as client:
            self.assertEqual(client.graph({}), {"data":[1]})
            self.assertEqual(client.graph({}), {"data":[]})
        self.connect.assert_called_once_with("proxy.example",8080,timeout=120,context=tls.return_value)
        tls.assert_called_once_with(cafile="/configured/ca.pem")
        conn.set_tunnel.assert_called_once_with("management.azure.com",443)
        self.assertIn("persistent HTTPS via proxy",messages[0])
        self.assertNotIn("proxy.example",messages[0])
        self.assertEqual(self.run.call_count,2)

    def test_malformed_https_page_reconnects_and_uses_smaller_first_page(self):
        broken, fresh = Mock(), Mock()
        self.connect.side_effect = [broken,fresh]
        bad = response()
        bad.read.return_value = b'{"data":['
        broken.getresponse.return_value = bad
        fresh.getresponse.return_value = response(payload={"data":[1]})
        with providers.azure_session("s") as client:
            self.assertEqual(list(providers.graph_rows(client,"Resources",["s"],500)),[1])
        broken.close.assert_called_once()
        self.assertEqual(json.loads(fresh.request.call_args.args[2])["options"]["$top"],250)
        self.assertEqual(self.run.call_count,2)

    def test_secure_and_authenticated_proxies_reuse_one_tunnel_pool(self):
        import urllib3
        for proxy in ("https://proxy.example:8443","http://alpha:p%40ss@proxy.example:8080"):
            self.run.side_effect = [self.cloud,self.token]
            messages = []
            with patch("urllib.request.getproxies",return_value={"https":proxy}), \
                 patch("urllib.request.proxy_bypass",return_value=False), \
                 patch.object(urllib3,"ProxyManager") as create,providers.azure_session("s",messages.append) as client:
                pool = create.return_value
                pool.request.return_value=Mock(headers={},status=200,data=b'{"data":[]}')
                client.graph({})
                client.graph({})
                self.assertEqual(pool.request.call_count,2)
                self.assertIn("persistent HTTPS via proxy",messages[0])
                self.assertNotIn("alpha",str(messages))
                self.assertNotIn("proxy.example",str(messages))
                self.assertNotIn("alpha",create.call_args.args[0])
                self.assertNotIn("proxy-authorization",pool.request.call_args.kwargs["headers"])
                self.assertFalse(pool.request.call_args.kwargs["redirect"])
                self.assertFalse(create.call_args.kwargs["use_forwarding_for_https"])
                if "alpha" in proxy:
                    self.assertEqual(create.call_args.kwargs["proxy_headers"],urllib3.make_headers(proxy_basic_auth="alpha:p@ss"))
                pool.request.side_effect=urllib3.exceptions.ProxyError("private",OSError("secret"))
                with self.assertRaises(providers.ReadError) as exc:
                    client.graph({})
                self.assertNotIn("secret",str(exc.exception))
            pool.clear.assert_called_once()
            self.assertIn("3 requests",messages[-1])

    def test_proxy_without_scheme_and_no_proxy(self):
        for bypass in [True, False]:
            self.run.side_effect = [self.cloud,self.token]
            self.connect.return_value.getresponse.return_value = response()
            with patch("urllib.request.getproxies",return_value={"https":"proxy.example:3128"}), \
                 patch("urllib.request.proxy_bypass",return_value=bypass), providers.azure_session("s") as client:
                client.graph({})
                self.assertEqual(client.proxy, None if bypass else ("proxy.example",3128))

    def test_custom_cloud_and_proxy_keep_cli_auth(self):
        for endpoint, proxies in [("https://management.azure.com.example.org/",{}),
                                  (self.cloud,{"https":"proxy"}),
                                  (self.cloud,{"https":"socks5://proxy.example:8080"}),
                                  (self.cloud,{"https":"https://proxy.example:8080/bad"})]:
            self.run.side_effect = [endpoint, {"data":[]}]
            with patch("urllib.request.getproxies",return_value=proxies), \
                 patch("urllib.request.proxy_bypass",return_value=False), providers.azure_session("s") as client:
                self.assertEqual(client.graph({}),{"data":[]})
            self.assertEqual(self.run.call_args.args[1][0],"rest")
        self.connect.assert_not_called()
