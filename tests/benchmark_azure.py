"""Compare both transports on identical local TLS fixtures. No Azure login or network access needed."""
import base64
import hashlib
import http.client
import json
import os
import socket
import ssl
import subprocess
import sys
import tempfile
import threading
import time
from collections import Counter
from contextlib import closing
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch

PACED = "--paced" in sys.argv
if PACED:
    sys.argv.remove("--paced")
if len(sys.argv) == 2:
    import runpy
    archive = Path(sys.argv[1]).resolve()
    sys.path.insert(0, str(archive))
    capture = runpy.run_path(str(archive))["read_organization"]
else:
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    sys.path.append(str(Path("dist/orbiq-cloudtwin.pyz").resolve()))
    from nm.__main__ import read_organization as capture

SUBS = [f"s{i:04}" for i in range(620)]
PER_SUB = 400
CLI = '''
import json, sys, time, http.client, ssl
from pathlib import Path
p = Path(__file__).parent
args = sys.argv[1:]
with (p/"calls").open("a") as log:
    print(args[0] if args[0]=="rest" else args[1], file=log)
if args[:2] == ["cloud","show"]:
    data = "https://management.azure.com/"
elif args[:2] == ["account","get-access-token"]:
    assert args[args.index("--subscription")+1] == "s0000"
    data = dict(accessToken="local-fixture",expires_on=time.time()+3600)
elif args[:2] == ["account","list"]:
    data = json.loads((p/"subs").read_text())
elif args[:2] == ["account","show"]:
    data = dict(id="s0000",tenant="local")
elif args[0] == "rest":
    conn = http.client.HTTPSConnection("127.0.0.1",int((p/"port").read_text()),
        context=ssl.create_default_context(cafile=str(p/"cert.pem")),timeout=10)
    body = Path(args[args.index("--body")+1][1:]).read_bytes()
    conn.request("POST",args[args.index("--url")+1],body,{"Authorization":"Bearer local-fixture"})
    Path(args[args.index("--output-file")+1]).write_bytes(conn.getresponse().read())
    conn.close()
    sys.exit()
else:
    sys.exit(1)
print(json.dumps(data))
'''


def resource(sub, i):
    kind = "microsoft.storage/storageaccounts" if i == 0 else "Example/services"
    name = f"resource-{sub}-{i}"
    return dict(id=f"/subscriptions/{sub}/resourceGroups/shop/providers/{kind}/{name}",
                type=kind, name=name, subscriptionId=sub, resourceGroup="shop", region="westus")


class Tunnel(BaseHTTPRequestHandler):
    """Loopback-only CONNECT proxy. Forward to the fixture regardless of request."""
    def log_message(self,*args):
        pass

    def do_CONNECT(self):
        assert self.path == "management.azure.com:443"
        assert self.headers["Proxy-Authorization"] == "Basic " + base64.b64encode(b"test:p@ss").decode()
        assert not self.headers.get("Authorization")
        with socket.create_connection(("127.0.0.1",self.server.graph_port)) as peer:
            self.send_response(200)
            self.end_headers()
            def copy(src,dst):
                try:
                    while data:=src.recv(65536):
                        dst.sendall(data)
                except OSError:
                    pass
                finally:
                    try:
                        dst.shutdown(socket.SHUT_WR)
                    except OSError:
                        pass
            threading.Thread(target=copy,args=(peer,self.connection),daemon=True).start()
            copy(self.connection,peer)
            self.close_connection=True


class Graph(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def setup(self):
        super().setup()
        self.connection.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        self.server.connections += 1

    def log_message(self, *args):
        pass

    def do_POST(self):
        assert self.headers["Authorization"] == "Bearer local-fixture"
        assert not self.headers.get("Proxy-Authorization")
        assert self.path.startswith("/providers/Microsoft.ResourceGraph/resources?")
        if PACED:
            now = time.monotonic()
            if now >= self.server.reset:
                self.server.reset, self.server.remaining = now+5, 15
            self.server.remaining -= 1
            assert self.server.remaining >= 0, "Quota exceeded"
        self.server.pages += 1
        req = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        query, opts = req["query"], req["options"]
        offset = int(opts.get("$skipToken", 0))
        subs = req.get("subscriptions", [])
        assert len(subs) <= 500
        if "managementgroups" in query:
            rows = [dict(name="root", displayName="Root")]
        elif "ResourceContainers" in query:
            rows = [dict(name=s, subscriptionId=s, state="Enabled", tenantId="local",
                         chain=[dict(name="root")]) for s in SUBS]
            rows.append(dict(name="inactive", subscriptionId="inactive", state="Disabled", tenantId="local"))
        elif "net=pack" in query:
            if "subscriptions" not in req:
                assert "where tenantId =~ 'local'" in query
                assert "where subscriptionId !in~ ('inactive')" in query
                subs = SUBS
            rows = [dict(resource(s, 0), net=dict(pna="Disabled")) for s in subs]
        else:
            rows = None if "publicPolicy=" in query else []
        if rows is None:
            assert "type !in~" in query and "'microsoft.storage/storageaccounts'" in query
        other = PER_SUB - 1
        total = len(rows) if rows is not None else other * len(subs)
        end = min(offset + opts["$top"], total)
        data = rows[offset:end] if rows is not None else [
            resource(subs[n//other], n%other+1) for n in range(offset, end)]
        result = dict(data=data, totalRecords=total)
        if end < total:
            result["$skipToken"] = str(end)
        payload = json.dumps(result).encode()
        self.send_response(200)
        self.send_header("Content-Length", str(len(payload)))
        if PACED:
            self.send_header("x-ms-user-quota-remaining", str(self.server.remaining))
            self.send_header("x-ms-user-quota-resets-after", f"00:00:{self.server.reset-now:.6f}")
        self.end_headers()
        self.wfile.write(payload)


def measure(mode, server, folder):
    server.connections = server.pages = server.reset = 0
    (folder/"calls").write_text("")
    previews = []
    start = time.perf_counter()

    def preview(chunk):
        previews.append((time.perf_counter()-start, len(chunk)))

    with patch.dict(os.environ, {"ORBIQ_AZURE_TRANSPORT": mode}), \
         patch.dict(capture.__globals__, HOME=folder/("tunnel" if "REQUESTS_CA_BUNDLE" in os.environ else mode)):
        snapshot = capture("azure", SUBS[0], progress=lambda _: None, preview=preview, network=mode=="network")
        elapsed = time.perf_counter()-start
        with closing(capture.__globals__["db"]()) as conn:
            stored, = conn.execute("SELECT payload FROM snapshots").fetchall()
        assert json.loads(stored[0]) == snapshot and "local-fixture" not in stored[0]
    calls = Counter((folder/"calls").read_text().splitlines())
    assert calls["rest"] == (server.pages if mode=="cli" else 0)
    assert calls["get-access-token"] == (0 if mode=="cli" else 1)
    assert server.connections == (server.pages if mode=="cli" else 1)
    count = len(snapshot["resources"])
    expected = 1 if mode=="network" else PER_SUB
    assert count == (expected+1)*len(SUBS)+2 == sum(size for _,size in previews)
    storage = {r["id"]: r["access"] for r in snapshot["resources"] if r["type"]=="microsoft.storage/storageaccounts"}
    assert storage == {resource(sub,0)["id"]:"private" for sub in SUBS}
    assert [size for _, size in previews[:2]] == [1, len(SUBS)+1] and not snapshot["missing"]
    assert not any(row.get("category") == "Partial" for row in snapshot["review"])
    if mode == "network":
        assert server.pages == 14
    print(f"{mode}: {count:,} records, {server.pages} requests, {server.connections} TLS connections, "
          f"{sum(calls.values())} CLI processes, directory {previews[1][0]:.2f}s, "
          f"first resources {previews[2][0]:.2f}s, SQLite commit {elapsed:.2f}s", flush=True)
    del snapshot["capturedAt"], snapshot["id"]
    return hashlib.sha256(json.dumps(snapshot,sort_keys=True).encode()).digest(), elapsed


def benchmark(folder, server):
    (folder/"az").write_text("#!"+sys.executable+"\n"+CLI)
    (folder/"az").chmod(0o700)
    (folder/"subs").write_text(json.dumps([dict(id=s, tenant="local") for s in SUBS]))
    (folder/"port").write_text(str(server.server_port))
    cert, key = folder/"cert.pem", folder/"key.pem"
    subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
                    "-subj", "/CN=localhost", "-addext", "subjectAltName=IP:127.0.0.1,DNS:management.azure.com",
                    "-keyout", key, "-out", cert], check=True, stderr=subprocess.PIPE)
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain(cert, key)
    server.socket = tls.wrap_socket(server.socket, server_side=True)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    original = http.client.HTTPSConnection

    def loopback(host, timeout):
        assert host == "management.azure.com"
        return original("127.0.0.1", server.server_port, timeout=timeout,
                        context=ssl.create_default_context(cafile=str(cert)))

    try:
        with patch.dict(os.environ, {"PATH":str(folder)}, clear=True), \
             patch("urllib.request.getproxies", return_value={}), \
             patch.object(capture.__globals__["providers"].azure_http, "HTTPSConnection", loopback):
            if PACED:
                measure("https", server, folder)
                measure("network", server, folder)
                return
            baseline, old = measure("cli", server, folder)
            current, new = measure("https", server, folder)
            assert baseline == current
            direct,_ = measure("network", server, folder)
            with ThreadingHTTPServer(("127.0.0.1",0),Tunnel) as proxy:
                proxy.socket=tls.wrap_socket(proxy.socket,server_side=True)
                proxy.graph_port=server.server_port
                threading.Thread(target=proxy.serve_forever,daemon=True).start()
                try:
                    addr=f"https://test:p%40ss@127.0.0.1:{proxy.server_port}"
                    with patch.dict(os.environ,{"REQUESTS_CA_BUNDLE":str(cert)}), \
                         patch("urllib.request.getproxies",return_value={"https":addr}), \
                         patch("urllib.request.proxy_bypass",return_value=False):
                        tunneled,_ = measure("network",server,folder)
                        assert direct == tunneled
                        print("Authenticated HTTPS proxy reused one verified tunnel.")
                finally:
                    proxy.shutdown()
            print(f"Identical snapshot content. Local fixture speedup {old/new:.2f}x.")
    finally:
        server.shutdown()


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as folder, ThreadingHTTPServer(("127.0.0.1", 0), Graph) as server:
        benchmark(Path(folder), server)
