"""Loopback server for the terminal-owned snapshot console."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import webbrowser

class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def send(self, data, mime="application/json", status=200):
        self.send_response(status)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Content-Security-Policy", "default-src 'self'; img-src 'self' blob: data:; frame-ancestors 'none'; base-uri 'none'; object-src 'none'")
        try:
            self.end_headers()
            self.wfile.write(data)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            # Replacing a view cancels outstanding requests in the browser.
            self.close_connection = True


def serve(handler, port, browser, token, bind):
    with ThreadingHTTPServer(("127.0.0.1", port), handler) as server:
        host = f"127.0.0.1:{server.server_port}"
        origin = "http://" + host
        bind(host, origin)
        url = origin + "/#" + token
        print("Private console URL (do not share):",url,flush=True)
        print("ORBIQ CloudTwin is running locally. Keep this terminal open. Ctrl+C stops the console.",flush=True)
        if browser:
            if not webbrowser.open(url):
                print("Open the private address above in your browser.",flush=True)
        try:
            server.serve_forever()
        finally:
            print("CloudTwin stopped. Localhost is offline.",flush=True)
