// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const terminal = pathToFileURL(new URL('../dist/terminal/index.js', import.meta.url).pathname).href;
const control = pathToFileURL(new URL('../dist/control.js', import.meta.url).pathname).href;
const registry = pathToFileURL(new URL('../dist/controls/registry.js', import.meta.url).pathname).href;
const results = pathToFileURL(new URL('../dist/results.js', import.meta.url).pathname).href;
const nodeScript = `import {CohortController} from ${JSON.stringify(control)}; import {ActiveControlRegistry} from ${JSON.stringify(registry)}; import {attachTerminal} from ${JSON.stringify(terminal)}; import {ResultAggregator} from ${JSON.stringify(results)};
const {createServer}=await import('node:http');
const hits=[];
const observedWorkers=()=>Object.fromEntries(['one','two'].map(id=>[id,new Set(hits.filter(path=>path.startsWith('/'+id+'/'))).size]));
const server=createServer((req,res)=>{
  hits.push(req.url);res.on('error',()=>{});
  const counts=observedWorkers();
  if(counts.one===2 && counts.two===1) process.stderr.write('Loopback target holds two plus one\\n');
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const aggregate=new ResultAggregator();
for(let i=0;i<19;i++)aggregate.add({timestampMs:Date.now(),scenarioId:'cart',scenarioRef:'checkout',executor:'jmeter',label:'checkout',sampleKind:'transaction',outcome:'passed',elapsedMs:10});
aggregate.add({timestampMs:Date.now(),scenarioId:'cart',scenarioRef:'checkout',executor:'jmeter',label:'checkout',sampleKind:'transaction',outcome:'failed_error_code',elapsedMs:1000,error:{code:'503',message:'try later'}});
const cohorts=[], controls=new ActiveControlRegistry({runId:'run',sessionId:'session'});
for(const runnerId of ['one','two']){
  const cohort=new CohortController({runId:'run',sessionId:'session',runnerId,scenarioId:'cart',cases:[1,2,3,4],throughputUnit:'tasks',
    execute:async(item,worker)=>{await fetch('http://127.0.0.1:'+server.address().port+'/'+runnerId+'/'+worker.workerId,{signal:worker.signal});}});
  cohorts.push(cohort);cohort.start(1);controls.registerCohort(runnerId,cohort);
}
const ui=attachTerminal({aggregator:aggregate,controls,onStop:()=>{
  const terminalCounts=observedWorkers();
  for(const cohort of cohorts){
    const {revision}=cohort.snapshot();
    void cohort.command({kind:'stop',mode:'force',runId:'run',sessionId:'session',previousRevision:revision,revision:revision+1,correlationId:'stop'});
  }
  ui.finish('completed');ui.dispose();server.closeAllConnections();server.close();
  process.stdout.write('Observed workers '+JSON.stringify(terminalCounts)+'\\n');
  if(terminalCounts.one!==2 || terminalCounts.two!==3)process.exitCode=1;
}});
ui.refresh();`;
const runner = `import os,pty,fcntl,termios,struct,select,subprocess,sys,time
master,slave=pty.openpty()
fcntl.ioctl(slave,termios.TIOCSWINSZ,struct.pack('HHHH',int(sys.argv[1]),int(sys.argv[2]),0,0))
p=subprocess.Popen([sys.argv[3],'--input-type=module','-e',sys.argv[4]],stdin=slave,stdout=slave,stderr=slave,close_fds=True);os.close(slave)
data=b''
def read(t):
 global data
 end=time.monotonic()+t
 while time.monotonic()<end:
  ready,_,_=select.select([master],[],[],0.1)
  if ready:
   try:data+=os.read(master,65536)
   except OSError:break
def wait_for(needle, start=0):
 deadline=time.monotonic()+8
 while needle not in data[start:] and p.poll() is None and time.monotonic()<deadline:read(0.1)
 if needle not in data[start:]:
  p.kill();p.wait();raise RuntimeError('missing terminal state '+repr(needle))
def key(raw, expected):
 start=len(data);os.write(master,raw);wait_for(expected,start)
wait_for(b'RUNNING')
key(b'f',b'19 samples')
key(b'c',b'Requested concurrency')
key(b'a',b'All runners')
key(b'3',b'Fleet target: 3')
key(bytes([13]),b'3 planned')
key(b'y',b'two: applied')
wait_for(b'Loopback target holds two plus one')
assert b'one: applied' in data and b'3 planned' in data
key(b'a',b'Requested concurrency: (enter a number)')
fcntl.ioctl(master,termios.TIOCSWINSZ,struct.pack('HHHH',48,160,0,0));os.kill(p.pid,28)
key(b'4',b'Requested concurrency: 4')
key(b't',b'Requested concurrency: (enter a number)')
key(bytes([13]),b'enter a concurrency value')
key(b'3',b'Requested concurrency: 3')
key(bytes([13]),b'Confirm this change')
key(b'y',b'applied')
key(bytes([27]),b'19 samples')
key(b'q',b'Stop the running test')
os.write(master,b'y');read(0.3)
try:code=p.wait(timeout=5)
except subprocess.TimeoutExpired:p.kill();code=p.wait()
os.close(master);sys.stdout.buffer.write(data);sys.exit(code)`;
for (const [columns,rows] of [[80,24],[160,48]]) test(`real PTY ${columns}x${rows} handles filter, resize and stop`,()=>{
 const result=spawnSync('python3',['-c',runner,String(rows),String(columns),process.execPath,nodeScript],{encoding:'utf8',timeout:30000});
 assert.equal(result.status,0,result.stderr);assert.match(result.stdout,/Observed workers {"one":2,"two":3}/); assert.match(result.stdout,/checkout/);assert.match(result.stdout,/503/);assert.match(result.stdout,/Passed/);assert.match(result.stdout,/Stop the running test/);assert.match(result.stdout,/enter a concurrency value/i);assert.match(result.stdout,/Confirm this change/);assert.match(result.stdout,/applied.*revision 1/);assert.match(result.stdout,/19 samples/);assert.match(result.stdout,/Scenarios/);assert.match(result.stdout,/▶/);assert.match(result.stdout,/\x1b\[\?1049l/);
});
