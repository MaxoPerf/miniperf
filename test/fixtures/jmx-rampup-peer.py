"""Loopback test peer for numeric JMeter ramp updates. Reports observed target requests."""
import json
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from multiprocessing.connection import Listener
from pathlib import Path
from threading import Event, Thread

directory = Path(sys.argv[1])
started = Event()
sent = False


class Target(BaseHTTPRequestHandler):
    def do_GET(self):
        started.set()
        with (directory/'visits').open('a') as output:
            print(self.path, file=output)
        time.sleep(0.18)
        self.send_response(200)
        self.end_headers()

    def log_message(self, *_):
        pass


with ThreadingHTTPServer(('127.0.0.1', 0), Target) as http, Listener(('127.0.0.1', 0), authkey=b'fixture') as control:
    Thread(target=http.serve_forever, daemon=True).start()
    print(json.dumps({'http':http.server_port, 'control':control.address[1]}), flush=True)
    while True:
        with control.accept() as connection:
            if started.is_set() and not sent:
                connection.send({'concurrency': 3, 'ramp_up_duration': 0, 'ramp_up_steps': None})
                sent = True
            else:
                connection.send(None)
