"""A self-contained pytest suite: one pass, one deliberate assertion failure."""
import json
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from urllib.request import urlopen


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        body = json.dumps({"books": ["atlas", "ledger"]}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


def fetch():
    server = HTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        with urlopen("http://127.0.0.1:%d/books" % server.server_port, timeout=5) as r:
            return json.load(r)["books"]
    finally:
        server.shutdown()
        server.server_close()


def test_lists_books():
    assert fetch() == ["atlas", "ledger"]


def test_expected_failure_is_reported():
    # Set MINIPERF_EXAMPLE_FAIL=1 to see a failed_assertion outcome.
    import os
    if os.environ.get("MINIPERF_EXAMPLE_FAIL"):
        assert fetch() == []
