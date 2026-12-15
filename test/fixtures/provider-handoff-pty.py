"""Approve each preview once, only after the actual console prompt."""
import os
import pty
import select
import subprocess
import sys
import time

master, slave = pty.openpty()
child = subprocess.Popen(sys.argv[1:], stdin=slave, stdout=slave, stderr=slave)
os.close(slave)
prompts = [b"Apply these reviewed files? [y/N]", b"Start this reviewed hosted run? [y/N]"]
output = bytearray()
offset = 0
deadline = time.monotonic() + 30
try:
    while time.monotonic() < deadline:
        if not select.select([master], [], [], 0.1)[0]:
            continue
        try:
            chunk = os.read(master, 8192)
        except OSError:
            break
        if not chunk:
            break
        output.extend(chunk)
        if prompts and prompts[0] in output[offset:]:
            offset = len(output)
            prompts.pop(0)
            os.write(master, b"y\n")
    sys.stdout.buffer.write(output)
    if child.poll() is None:
        child.wait(timeout=2)
    sys.exit(child.returncode or (1 if prompts else 0))
finally:
    if child.poll() is None:
        child.kill()
        child.wait()
    os.close(master)
