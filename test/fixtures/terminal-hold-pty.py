"""Run a command on a real pseudo-terminal, press keys on cue and report what stayed in the terminal."""
import fcntl
import json
import os
import pty
import re
import select
import signal
import struct
import subprocess
import sys
import termios
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Thread

spec = json.load(sys.stdin)


class Target(BaseHTTPRequestHandler):
    def do_GET(self):
        time.sleep(spec.get('delay', 0))
        self.send_response(503 if self.path == '/fail' else 200)
        self.send_header('content-length', '0')
        self.end_headers()

    do_POST = do_GET

    def log_message(self, *args):
        pass


server = ThreadingHTTPServer(('127.0.0.1', 0), Target)
server.daemon_threads = True
Thread(target=server.serve_forever, daemon=True).start()
for name, text in spec.get('files', {}).items():
    with open(name, 'w') as handle:
        handle.write(text.replace('TARGET', f'http://127.0.0.1:{server.server_port}'))

master, slave = pty.openpty()
fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack('HHHH', spec['rows'], spec['columns'], 0, 0))
proc = subprocess.Popen(sys.argv[1:], stdin=slave, stdout=slave, stderr=slave)
os.close(slave)
data = b''
signal.signal(signal.SIGTERM, lambda *_: sys.exit(1))


def read():
    global data
    if select.select([master], [], [], 0.05)[0]:
        try:
            data += os.read(master, 65536)
        except OSError:
            time.sleep(0.05)


def last_frame():
    text = data.decode(errors='replace')
    return text.split('\x1b[H\x1b[2J')[-1].split('\x1b[?1049l')[0].replace('\r', '')


frames = []
try:
    for step in spec['steps']:
        deadline = time.monotonic() + 15
        while not all(word in last_frame() for word in step['expect']):
            if time.monotonic() > deadline or proc.poll() is not None:
                raise AssertionError(f"missing {step['expect']!r}\n{data.decode(errors='replace')[-3000:]}")
            read()
        # The process must still be there, waiting for the person.
        time.sleep(step.get('settle', 0))
        read()
        frames.append(last_frame())
        if proc.poll() is not None:
            raise AssertionError('the screen closed without a key press')
        if 'key' in step:
            os.write(master, step['key'].encode())
    deadline = time.monotonic() + 15
    while proc.poll() is None:
        if time.monotonic() > deadline:
            raise AssertionError(f'did not exit\n{data.decode(errors="replace")[-3000:]}')
        read()
    for _ in range(5):
        read()
    text = data.decode(errors='replace')
    after = re.sub(r'\x1b\[[0-9;?]*[a-zA-Z]', '', text.split('\x1b[?1049l')[-1]).replace('\r', '')
    print(json.dumps({'status': proc.returncode, 'frames': frames, 'after': after}))
finally:
    if proc.poll() is None:
        proc.kill()
        proc.wait()
    os.close(master)
    server.shutdown()
