"""Drive the installed CLI's keyboard and capture complete terminal frames."""
import fcntl
import json
import os
import pty
import select
import signal
import struct
import subprocess
import sys
import termios
import time

spec = json.load(sys.stdin)
master, slave = pty.openpty()


def resize(fd, width, height):
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', height, width, 0, 0))


resize(slave, *spec['size'])
def stop_driver(signum, frame):
    raise SystemExit(128+signum)
signal.signal(signal.SIGTERM, stop_driver)
proc = subprocess.Popen(sys.argv[1:], stdin=slave, stdout=slave, stderr=slave, close_fds=True)
os.close(slave)
screen = '\x1b[H\x1b[2J'
frames = []
suite_deadline = time.monotonic() + 35


def expect(needles):
    data = b''
    # Only a limit for a hang: Node alone can need ten seconds on a crowded CI machine.
    deadline = min(suite_deadline, time.monotonic() + 25)
    while time.monotonic() < deadline:
        if select.select([master], [], [], 0.1)[0]:
            try:
                data += os.read(master, 65536)
            except OSError:
                break
            if len(data) > 512 * 1024:
                raise AssertionError('terminal frame exceeded byte budget')
            frame = data.decode(errors='replace').split(screen)[-1].replace('\r', '')
            if all(word in frame for word in needles):
                return frame
    raise AssertionError(f'missing {needles!r}\n{data.decode(errors="replace")[-2000:]}')


try:
    for action in spec['actions']:
        if 'resize' in action:
            resize(master, *action['resize'])
            os.kill(proc.pid, signal.SIGWINCH)
        if 'key' in action:
            os.write(master, action['key'].encode())
        frames.append(expect(action['expect']))
    os.write(master, spec.get('exitKeys','q').encode())
    if proc.wait(timeout=4) != spec.get('exitCode',0):
        raise AssertionError('inspect returned a nonzero exit')
    print(json.dumps(frames))
finally:
    if proc.poll() is None:
        proc.kill()
        proc.wait()
    os.close(master)
