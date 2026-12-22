"""Run one command on a pseudo-terminal, answer its questions and report the output and exit code."""
import fcntl, json, os, pty, select, signal, struct, subprocess, sys, termios, time

spec = json.load(sys.stdin)
master, slave = pty.openpty()
fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack('HHHH', 40, 120, 0, 0))
child = subprocess.Popen(spec['argv'], cwd=spec['cwd'], env=spec['env'], stdin=slave, stdout=slave, stderr=slave,
                         start_new_session=True, preexec_fn=lambda: fcntl.ioctl(0, termios.TIOCSCTTY, 0))
os.close(slave)
output, answers, seen, deadline = b'', list(spec.get('answers', [])), 0, time.time() + 60
while time.time() < deadline:
    if select.select([master], [], [], 0.2)[0]:
        try:
            chunk = os.read(master, 65536)
        except OSError:
            break
        if not chunk:
            break
        output += chunk
        if answers and answers[0][0].encode() in output[seen:]:
            seen = len(output)
            os.write(master, answers.pop(0)[1].encode())
    elif child.poll() is not None:
        break
if child.poll() is None:
    try:
        child.wait(5)
    except subprocess.TimeoutExpired:
        os.killpg(child.pid, signal.SIGKILL)
print(json.dumps({'code': child.wait(), 'output': output.decode('utf-8', 'replace')}))
