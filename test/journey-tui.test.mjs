// tier: e2e
import test from 'node:test';
import {execFileSync} from 'node:child_process';
import {resolve} from 'node:path';
import {readerEnv} from './helpers-reader.mjs';

for(const mode of ['pause','resize'])test('local journey TUI drains held requests after '+mode,
  {skip:process.platform==='win32',timeout:30000},async t=>{
    const {env}=await readerEnv(t);
    execFileSync('python3',['-c',String.raw`
import os, pty, fcntl, termios, struct, select, subprocess, sys, time, json, tempfile
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
from threading import Event, Thread

held = [Event(), Event()]
release = [Event(), Event()]
hits = []
class Target(BaseHTTPRequestHandler):
    def do_GET(self):
        index = len(hits)
        hits.append(self.path)
        if index < 2:
            held[index].set()
            release[index].wait(10)
        self.send_response(200)
        self.end_headers()
    def log_message(self, *args):
        pass

with tempfile.TemporaryDirectory() as root, ThreadingHTTPServer(('127.0.0.1',0),Target) as server:
    Thread(target=server.serve_forever,daemon=True).start()
    with open(os.path.join(root,'demo.yaml'),'w') as f:
        load={'concurrency':2,'initialConcurrency':1,'duration':'20s'} if sys.argv[3]=='resize' else {'iterations':5}
        json.dump({'execution':[{'scenario':'checkout',**load}],
                   'scenarios':{'checkout':{'steps':[{'request':{'url':f'http://127.0.0.1:{server.server_port}/held'}}]}}},f)
    master,slave=pty.openpty()
    fcntl.ioctl(slave,termios.TIOCSWINSZ,struct.pack('HHHH',24,120,0,0))
    p=subprocess.Popen([sys.argv[1],sys.argv[2],'run','demo.yaml'],cwd=root,env={**os.environ,'CI':'1'},stdin=slave,stdout=slave,stderr=slave)
    os.close(slave)
    def key(value,expected):
        os.write(master,value)
        end=time.monotonic()+4
        data=b''
        while expected not in data:
            assert time.monotonic()<end, (expected,data[-1500:])
            if select.select([master],[],[],.1)[0]:
                data+=os.read(master,65536)
    try:
        assert held[0].wait(6)
        if sys.argv[3]=='resize':
            key(b'c',b'max 2')
            key(b'2',b'Requested concurrency: 2')
            key(bytes([13]),b'Confirm this change')
            key(b'y',b'1 of 1 applied')
        else:
            key(b'c',b'paused false')
            key(b'p',b'Confirm pause')
            key(b'y',b'1 of 1 applied')
            release[0].set()
            assert not held[1].wait(.3)
            key(b'r',b'Confirm resume')
            key(b'y',b'1 of 1 applied')
        assert held[1].wait(4)
        key(b's',b'Confirm stop')
        key(b'y',b'1 of 1 applied')
        assert p.poll() is None
        release[0].set()
        release[1].set()
        assert p.wait(4)==0
        assert hits==['/held','/held']
    finally:
        for event in release:
            event.set()
        if p.poll() is None:
            p.kill()
            p.wait()
        os.close(master)
        server.shutdown()
`,process.execPath,resolve('dist/cli.js'),mode],{env,timeout:27000});
  });

test('TUI rejects invalid runtime steps without showing a running test', {skip:process.platform==='win32'},async t=>{
  const {env}=await readerEnv(t);
  execFileSync('python3',['-c',String.raw`
import os, pty, select, subprocess, sys, tempfile
with tempfile.TemporaryDirectory() as root:
    with open(os.path.join(root,'miniperf.yaml'),'w') as f:
        f.write('scenarios:\n  main:\n    ai: {mode: runtime}\n    steps:\n      - ai: {instruction: PRIVATE, action: invalid}\n')
    master,slave=pty.openpty()
    try:
        result=subprocess.run([sys.argv[1],sys.argv[2],'run'],cwd=root,stdin=slave,stdout=slave,stderr=slave,timeout=12)
        frame=b''
        while select.select([master],[],[],0)[0]:
            frame+=os.read(master,65536)
        assert result.returncode!=0 and b'Expected runtime action' in frame, frame
        # The live view opens only after preparation, so a project that cannot be prepared never takes the screen.
        assert b'STARTING' not in frame and b'RUNNING' not in frame, frame
        assert b'PRIVATE' not in frame and os.listdir(root)==['miniperf.yaml']
    finally:
        os.close(master)
        os.close(slave)
`,process.execPath,resolve('dist/cli.js')],{env,timeout:15000});
});

test('local journey TUI holds a decrease, drains to zero, restarts and cancels on SIGINT with no child left',
  {skip:process.platform!=='linux',timeout:40000},async t=>{
    const {env}=await readerEnv(t);
    execFileSync('python3',['-c',String.raw`
import os, pty, fcntl, termios, struct, select, signal, subprocess, sys, time, json, tempfile
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
from threading import Event, Thread

held = []
release = []
class Target(BaseHTTPRequestHandler):
    def do_GET(self):
        gate = Event()
        held.append(self.path)
        release.append(gate)
        gate.wait(20)
        self.send_response(200)
        self.end_headers()
    def log_message(self, *args):
        pass

with tempfile.TemporaryDirectory() as root, ThreadingHTTPServer(('127.0.0.1',0),Target) as server:
    Thread(target=server.serve_forever,daemon=True).start()
    with open(os.path.join(root,'demo.yaml'),'w') as f:
        json.dump({'execution':[{'scenario':'checkout','concurrency':2,'initialConcurrency':2,'duration':'30s'}],
                   'scenarios':{'checkout':{'steps':[{'request':{'url':f'http://127.0.0.1:{server.server_port}/'+chr(36)+'{user.id}/'+chr(36)+'{iteration.id}'}}]}}},f)
    master,slave=pty.openpty()
    fcntl.ioctl(slave,termios.TIOCSWINSZ,struct.pack('HHHH',30,140,0,0))
    p=subprocess.Popen([sys.argv[1],sys.argv[2],'run','demo.yaml'],cwd=root,env={**os.environ,'CI':'1'},stdin=slave,stdout=slave,stderr=slave)
    os.close(slave)
    seen=b''
    def read(seconds):
        global seen
        end=time.monotonic()+seconds
        while time.monotonic()<end:
            if select.select([master],[],[],.05)[0]:
                try: seen+=os.read(master,65536)
                except OSError: return
    def wait(condition,label,seconds=6):
        end=time.monotonic()+seconds
        while not condition():
            assert time.monotonic()<end, (label,len(held),seen[-1500:])
            read(.1)
    def key(value,expected):
        global seen
        seen=b''
        os.write(master,value)
        wait(lambda: expected in seen, expected)
    def resize(value):
        os.write(master,b'\x1b')
        read(.4)
        key(b'c',b'max 2')
        key(value,b'Requested concurrency: '+value)
        key(bytes([13]),b'Confirm this change')
    try:
        wait(lambda: len(held)==2,'both users')
        key(b'c',b'max 2')
        key(b'1',b'Requested concurrency: 1')
        key(bytes([13]),b'Confirm this change')
        key(b'y',b'pending')
        read(.5)
        assert b'1 of 1 applied' not in seen, 'decrease must stay unconfirmed while requests are held'
        seen=b''
        release[0].set(); release[1].set()
        wait(lambda: b'1 of 1 applied' in seen,'applied decrease')
        wait(lambda: len(held)==3,'survivor continues')
        assert held[2].endswith('/2') and held[2][:-2] in (held[0][:-2],held[1][:-2]), held
        resize(b'0')
        key(b'y',b'pending')
        seen=b''
        release[2].set()
        wait(lambda: b'1 of 1 applied' in seen,'drained to zero')
        read(.6)
        assert len(held)==3, held
        resize(b'2')
        key(b'y',b'1 of 1 applied')
        wait(lambda: len(held)==5,'restart')
        assert all(path.endswith('/1') for path in held[3:]) and len(set(held))==5, held
        children=open(f'/proc/{p.pid}/task/{p.pid}/children').read().split()
        p.send_signal(signal.SIGINT)
        wait(lambda: p.poll() is not None,'exit after SIGINT',8)
        assert p.returncode!=0, p.returncode
        assert len(held)==5, held
        assert not [c for c in children if os.path.exists(f'/proc/{c}')], children
    finally:
        for event in release:
            event.set()
        if p.poll() is None:
            p.kill()
            p.wait()
        os.close(master)
        server.shutdown()
`,process.execPath,resolve('dist/cli.js')],{env,timeout:35000});
  });
