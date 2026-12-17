# ORBIQ Lab | CloudTwin | 5faf8d1b-e4c5-42d0-9610-096a2c8a0d1c
"""Read-only ARM transport. A session belongs to one local read and one Azure account."""
from http.client import HTTPSConnection, HTTPException
import gzip
import json
import os
import re
import ssl
import threading
import time
import urllib.request
from urllib.parse import urlsplit, unquote
from types import SimpleNamespace
import zlib
from datetime import datetime
from email.utils import parsedate_to_datetime

GRAPH = "/providers/Microsoft.ResourceGraph/resources?api-version=2024-04-01"
ENDPOINTS = {f"https://{host}": host for host in (
    "management.azure.com", "management.usgovcloudapi.net", "management.chinacloudapi.cn"
)}


def retry_after(value):
    try:
        return max(0, int(value))
    except (TypeError, ValueError):
        try:
            return max(0, parsedate_to_datetime(value).timestamp() - time.time())
        except (ValueError, TypeError, OverflowError, AttributeError):
            return 0


def quota_delay(response):
    try:
        if int(response.getheader("x-ms-user-quota-remaining", "3")) >= 3:
            return 0
        hours, minutes, seconds = response.getheader("x-ms-user-quota-resets-after", "00:00:05").split(":")
        return max(0, min(60, int(hours)*3600 + int(minutes)*60 + float(seconds)))
    except ValueError:
        return 5


class Session:
    def __init__(self, api, sid, progress=None):
        self.api = api
        self.sid = api.check(sid)
        self.progress = progress
        self.lock = threading.Lock()
        self.connections = {}
        self.known_tenants = {}
        self.tenant_limit_hit = False
        self.token = self.host = None
        self.proxy = self.context = self.pool = None
        self.excluded_subscriptions = ()
        self.calls = 0
        self.elapsed = 0
        self.mode = "CLI compatibility mode"
        self.refresh_at = self.resume = 0
        self.generation = 0
        self.started = False

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        self.token = self.host = None
        for connection in self.connections.values():
            connection.close()
        self.connections.clear()
        self.known_tenants.clear()
        if self.pool:
            self.pool.clear()
            self.pool = None
        if self.progress and self.calls:
            self.progress(f"Azure · {self.mode} · {self.calls:,} requests · {self.elapsed/self.calls:.2f}s average")

    def _start(self):
        # Honor system proxy selection, bypass rules and configured trust roots.
        if os.getenv("ORBIQ_AZURE_TRANSPORT") == "cli":
            self.mode += " (requested)"
            return
        try:
            endpoint = self.api.run("azure", ["cloud", "show", "--query",
                                               "endpoints.resourceManager", "-o", "json"])
        except self.api.ReadError:
            self.mode += " (cloud detection unavailable)"
            return
        host = ENDPOINTS.get(endpoint.lower().rstrip("/")) if isinstance(endpoint, str) else None
        if not host:
            self.mode += " (custom or unknown cloud)"
            return
        proxies = urllib.request.getproxies()
        proxy = proxies.get("https") or proxies.get("all")
        bundle = os.getenv("REQUESTS_CA_BUNDLE") or os.getenv("CURL_CA_BUNDLE")
        if bundle:
            try:
                self.context = (ssl.create_default_context(capath=bundle) if os.path.isdir(bundle)
                                else ssl.create_default_context(cafile=bundle))
            except (OSError, ValueError):
                self.mode += " (CLI-managed certificate bundle)"
                return
        if proxy and not urllib.request.proxy_bypass(host):
            try:
                if re.fullmatch(r"[^/@?#\s]+:\d+", proxy):
                    proxy = "http://" + proxy
                parsed = urlsplit(proxy)
                if (parsed.scheme not in ("http", "https") or not parsed.hostname
                        or parsed.path not in ("", "/") or parsed.query or parsed.fragment
                        or parsed.port == 0):
                    raise ValueError()
                if parsed.scheme == "http" and parsed.username is None:
                    self.proxy = (parsed.hostname, parsed.port or 80)
                else:
                    self._proxy_pool(parsed)
            except (ValueError, ImportError, OSError):
                self.mode += " (CLI-managed proxy)"
                return
        self.host = host
        self.mode = "persistent HTTPS"
        if self.proxy or self.pool:
            self.mode += " via proxy"
        if self.context:
            self.mode += " with configured certificates"

    def _proxy_pool(self, parsed):
        import urllib3
        # Proxy credentials belong only on CONNECT, never on the ARM request.
        headers = {}
        if parsed.username is not None:
            user = unquote(parsed.username)
            password = unquote(parsed.password or "")
            headers = urllib3.make_headers(proxy_basic_auth=user + ":" + password)
        address = parsed.scheme + "://" + parsed.netloc.rsplit("@", 1)[-1]
        context = self.context or ssl.create_default_context()
        self.pool = urllib3.ProxyManager(address, proxy_headers=headers,
            ssl_context=context, proxy_ssl_context=context, use_forwarding_for_https=False,
            maxsize=8, block=True)

    def _via_pool(self, method, path, body, headers):
        from urllib3.exceptions import HTTPError, ProxyError, SSLError
        try:
            reply = self.pool.request(method, "https://" + self.host + path, body=body,
                headers=headers, retries=False, redirect=False, decode_content=False, timeout=120)
            return SimpleNamespace(getheader=reply.headers.get), reply.data, reply.status
        except (SSLError, ProxyError):
            raise self.api.ReadError("Azure proxy or TLS negotiation failed. Check proxy access and trusted certificates or use ORBIQ_AZURE_TRANSPORT=cli.") from None
        except HTTPError:
            raise OSError("Azure connection failed.") from None

    def _timed(self, operation, *args):
        start = time.perf_counter()
        try:
            return operation(*args)
        finally:
            with self.lock:
                self.calls += 1
                self.elapsed += time.perf_counter() - start

    def _exchange(self, method, path, body, headers):
        if self.pool:
            return self._via_pool(method, path, body, headers)
        worker = threading.get_ident()
        connection = self.connections.get(worker)
        if connection is None:
            connection = self._connect()
            self.connections[worker] = connection
        connection.request(method, path, body, headers)
        response = connection.getresponse()
        return response, response.read(), response.status

    def _disconnect(self):
        connection = self.connections.pop(threading.get_ident(), None)
        if connection:
            connection.close()

    def _connect(self):
        kwargs = {"timeout": 120}
        if self.context:
            kwargs["context"] = self.context
        if self.proxy:
            conn = HTTPSConnection(*self.proxy, **kwargs)
            conn.set_tunnel(self.host, 443)
            return conn
        return HTTPSConnection(self.host, **kwargs)

    def _auth(self, rejected=None):
        with self.lock:
            if not self.started:
                self._start()
                self.started = True
                if self.progress:
                    self.progress("Azure · " + self.mode)
            if not self.host:
                return None, None
            if not self.token or time.time() >= self.refresh_at or rejected == self.generation:
                result = self.api.run("azure", ["account", "get-access-token", "--subscription",
                                                 self.sid, "--resource-type", "arm", "-o", "json"])
                token = result.get("accessToken") if isinstance(result, dict) else None
                if not isinstance(token, str) or not token or not token.isascii() or not token.isprintable():
                    raise self.api.ReadError("Azure did not return an access token. Sign in again.")
                if str(result.get("subscription") or self.sid).lower() != self.sid.lower():
                    raise self.api.ReadError("Azure returned a different subscription. Check your sign-in.")
                try:
                    expires = (int(result["expires_on"]) if result.get("expires_on") else
                               datetime.fromisoformat(result["expiresOn"]).timestamp())
                except (KeyError, TypeError, ValueError, OverflowError, OSError):
                    expires = time.time() + 1800
                # A CLI may still return its cached token near expiry. Avoid a refresh per page.
                now = time.time()
                if expires <= now:
                    raise self.api.ReadError("Azure returned an expired token. Sign in again.")
                self.refresh_at = max(expires - 300, now + (expires - now) / 2)
                self.token = token
                self.generation += 1
            return self.token, self.generation

    def graph(self, request):
        return self._request(GRAPH, self.sid, json.dumps(request))

    def linked_tenants(self, subscriptions):
        """One local account-list read. Never contact a linked subscription outside the scope."""
        try:
            cached = self.api.run("azure", ["account", "list", "--all", "--query",
                "[].{id:id,tenant:tenantId}", "-o", "json"])
        except self.api.ReadError:
            return {}
        guid = re.compile(r"[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}")
        result = {}
        for item in cached if isinstance(cached, list) else ():
            if isinstance(item, dict):
                key, tenant = str(item.get("id")).lower(), str(item.get("tenant")).lower()
                if key in subscriptions and guid.fullmatch(key) and guid.fullmatch(tenant):
                    result[key] = tenant
        return result

    def get(self, path, subscription):
        # The assessment reader has already checked membership in the selected scope.
        if not re.fullmatch(r"/subscriptions/[^/?]+/[^?#]+\?api-version=[\w.-]+", path, re.I) or (
            path.split("/")[2].lower() != subscription.lower()
            or any(piece in ("", ".", "..") for piece in path.split("/")[1:])
            or "\\" in path
        ):
            raise self.api.ReadError("Unexpected Azure configuration path.")
        return self._request(path, subscription, None)

    def _request(self, path, subscription, body):
        method = "POST" if body is not None else "GET"
        if method == "POST" and path != GRAPH:
            raise self.api.ReadError("Unexpected Azure query endpoint.")
        rejected = None
        retries = 0
        while True:
            if method == "POST":
                wait = self.resume - time.monotonic()
                if wait > 0:
                    if self.progress and wait > 1:
                        self.progress(f"Resource Graph · waiting {wait:.0f}s for Azure quota")
                    time.sleep(wait)
            token, generation = self._auth(rejected)
            if not token:
                args = ["rest", "--method", method.lower(), "--url", path, "--subscription", subscription]
                if body is not None:
                    args.extend(["--headers", "Content-Type=application/json", "--body", body])
                return self._timed(self.api.run, "azure", [*args, "-o", "json"])

            delay = 0
            try:
                response, payload, status = self._timed(self._exchange, method, path, body,
                    {"Authorization": "Bearer " + token, "Content-Type": "application/json",
                     "Accept": "application/json", "Accept-Encoding": "gzip, deflate"})
            except ssl.SSLCertVerificationError:
                raise self.api.ReadError("Azure TLS verification failed. Check trusted certificates or use ORBIQ_AZURE_TRANSPORT=cli.") from None
            except (OSError, HTTPException):
                self._disconnect()
                status = 0
            if status == 200:
                if method == "POST":
                    self.resume = time.monotonic() + quota_delay(response)
                    if str(response.getheader("x-ms-tenant-subscription-limit-hit")).lower() == "true":
                        self.tenant_limit_hit = True
                try:
                    encoding = (response.getheader("Content-Encoding") or "").lower()
                    if encoding == "gzip":
                        payload = gzip.decompress(payload)
                    elif encoding == "deflate":
                        payload = zlib.decompress(payload)
                    elif encoding not in ("", "identity"):
                        raise self.api.ReadError("Azure returned an unsupported response encoding.")
                    return self.api.azure_response(payload, method == "POST", "HTTPS")
                except (OSError, EOFError, zlib.error, self.api.IncompletePage) as exc:
                    self._disconnect()
                    if isinstance(exc, self.api.IncompletePage):
                        raise
                    error = self.api.IncompletePage if method == "POST" else self.api.ReadError
                    raise error("Azure returned an incomplete compressed response.") from None
            if status == 401 and rejected is None:
                rejected = generation
                continue
            if status in (0, 408, 429, 500, 502, 503, 504) and retries < 5:
                if status:
                    delay = retry_after(response.getheader("Retry-After"))
                if delay <= 120:
                    pause = delay or 2 ** (retries + 1)
                    if self.progress and method == "POST":
                        self.progress(f"Resource Graph · retrying this page in {pause:.0f}s")
                    time.sleep(pause)
                    retries += 1
                    continue
            # Never forward credentials to redirects or surface Azure's raw error body.
            reason = {0: "Check your connection or proxy.", 400: "Check the query and scope.",
                      401: "Sign in again with az login --use-device-code.",
                      403: "Check Reader access for this scope.", 429: "Azure rate limited the read."}
            code = f" (HTTP {status})" if status else ""
            error = self.api.DatasetError if method == "POST" and status in (400, 403, 408, 429, 500, 502, 503, 504) else self.api.ReadError
            raise error(f"Azure {method} failed{code}. " + reason.get(status, "Retry the read."))
