import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';

const plugin = `
import {appendFileSync, existsSync, writeFileSync} from 'node:fs';
import {isMainThread} from 'node:worker_threads';
export default {
  manifest:{id:'probe',packageVersion:'1.0.0',sdkVersion:'^0.1.0',configSchema:{},hooks:[],sampleKinds:[],controls:[],capabilities:[]},
  contributions:{
    executors:{clock:{create({scenarioId}){return {async check(ctx){
      const timestamp=Date.now();
      await ctx.emit({kind:'observation',timestamp,timestampMs:timestamp,scenarioId,scenarioRef:'cart',executor:'probe:clock',
        label:'purchase',sampleKind:'transaction',outcome:'passed',elapsedMs:17});
      appendFileSync('ticks','.');
      return existsSync('finished');
    }}}}},
    panels:{
      evidence:{renderView(view) {return ['version '+view.schemaVersion,'population '+view.outcome+' '+view.sampleKind,'p95 '+view.p95Ms+' ms'].join('\\n')}},
      stalled:{renderView() {
        if (isMainThread) throw new Error('workload thread used for rendering');
        writeFileSync('entered','worker');
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,8000);
        return 'stale stalled reply';
      }},
      oversized:{renderView(){return 'x'.repeat(16385)}},
      legacy:{render(ctx){return 'legacy lifecycle '+typeof ctx.emit}},
    }
  }
};`;

const drive = `
import os,pty,fcntl,termios,struct,select,subprocess,sys,time
from pathlib import Path
master,slave=pty.openpty()
fcntl.ioctl(slave,termios.TIOCSWINSZ,struct.pack('HHHH',48,160,0,0))
p=subprocess.Popen(sys.argv[1:],stdin=slave,stdout=slave,stderr=slave)
os.close(slave)
data=b''
def until(ready, description):
    global data
    limit=time.monotonic()+12
    while not ready() and time.monotonic()<limit and p.poll() is None:
        if select.select([master],[],[],0.1)[0]:
            try: data+=os.read(master,65536)
            except OSError: break
    if not ready(): raise AssertionError(description+' '+repr(data[-1800:]))
def key(ch,expected):
    start=len(data)
    os.write(master,ch)
    until(lambda:expected in data[start:],str(expected))
try:
    until(lambda:Path('ticks').is_file(),'first workload sample')
    key(b'f',b'Transactions: Passed')
    key(b'p',b'population passed transaction')
    assert b'version 1' in data and b'p95 17 ms' in data
    key(b'p',b'probe:stalled: loading')
    until(lambda:Path('entered').is_file(),'worker entry')
    before=Path('ticks').stat().st_size
    until(lambda:Path('ticks').stat().st_size >= before+3,'workload continues during stalled render')
    key(bytes([27]),b'Transactions: Passed')
    key(b'p',b'Panel output exceeds 16 KiB')
    key(b'p',b'legacy lifecycle function')
    assert b'stale stalled reply' not in data
    Path('finished').touch()
    until(lambda:bytes([27])+b'[?1049l' in data,'terminal restoration')
    assert p.wait(timeout=12)==0
finally:
    if p.poll() is None: p.kill()
    p.wait()
    os.close(master)
`;

test('installed views use the terminal selection, isolate blocking work and leave legacy context available',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'miniperf-installed-panel-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const source=join(dir,'extension'), project=join(dir,'consumer');
  await mkdir(source); await mkdir(project);
  await writeFile(join(source,'package.json'),JSON.stringify({name:'panel-probe',version:'1.0.0',type:'module',exports:'./index.js'}));
  await writeFile(join(source,'index.js'),plugin);
  await writeFile(join(project,'package.json'),'{"name":"consumer","version":"1.0.0","private":true}');
  execFileSync('npm',['pack','--silent','--pack-destination',dir],{cwd:source});
  execFileSync('npm',['install','--offline','--ignore-scripts','--no-audit','--no-fund',join(dir,'panel-probe-1.0.0.tgz')],{cwd:project});
  await writeFile(join(project,'run.yml'),`settings:
  artifacts-dir: artifacts
  check-interval: 50ms
  plugins: [panel-probe]
execution:
- executor: probe:clock
  scenario: cart
scenarios:
  cart: {}
`);
  const result=spawnSync('python3',['-c',drive,process.execPath,resolve('dist/cli.js'),'run.yml'],{cwd:project,encoding:'utf8',timeout:45000});
  assert.equal(result.status,0,result.stderr || result.error?.message);
});
