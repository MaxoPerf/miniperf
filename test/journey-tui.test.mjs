import test from 'node:test';
import {execFileSync} from 'node:child_process';
import {resolve} from 'node:path';

test('local journey TUI pauses admission, resumes and drains a held request',
  {skip:process.platform==='win32',timeout:30000},()=>{
    execFileSync('python3',['-c',String.raw`
import os, pty, fcntl, termios, struct, select, subprocess, sys, time, json, tempfile
from http.server import HTTPServer, BaseHTTPRequestHandler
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

with tempfile.TemporaryDirectory() as root, HTTPServer(('127.0.0.1',0),Target) as server:
    Thread(target=server.serve_forever,daemon=True).start()
    with open(os.path.join(root,'demo.yaml'),'w') as f:
        json.dump({'execution':[{'scenario':'checkout','iterations':5}],
                   'scenarios':{'checkout':{'steps':[{'request':{'url':f'http://127.0.0.1:{server.server_port}/held'}}]}}},f)
    master,slave=pty.openpty()
    fcntl.ioctl(slave,termios.TIOCSWINSZ,struct.pack('HHHH',24,120,0,0))
    p=subprocess.Popen([sys.argv[1],sys.argv[2],'run','demo.yaml'],cwd=root,stdin=slave,stdout=slave,stderr=slave)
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
`,process.execPath,resolve('dist/cli.js')],{timeout:27000});
  });
