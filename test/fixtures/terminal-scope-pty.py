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
proc = subprocess.Popen(sys.argv[1:], stdin=slave, stdout=slave, stderr=slave, close_fds=True)
os.close(slave)
screen = '\x1b[H\x1b[2J'
frames = []


def expect(needles):
    data = b''
    deadline = time.monotonic() + 8
    while time.monotonic() < deadline:
        if select.select([master], [], [], 0.1)[0]:
            try:
                data += os.read(master, 65536)
            except OSError:
                break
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
    os.write(master, b'q')
    if proc.wait(timeout=4) != 0:
        raise AssertionError('inspect returned a nonzero exit')
    print(json.dumps(frames))
finally:
    if proc.poll() is None:
        proc.kill()
        proc.wait()
    os.close(master)
