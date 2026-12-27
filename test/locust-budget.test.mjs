// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {promisify} from 'node:util';

const native={skip:!process.env.MINIPERF_LOCUST_PATH && 'requires native Locust',timeout:60000};

// Every task appends a line to a counter file before its request, so a task started after the budget is visible.
async function budget(t,script,iterations) {
  const dir=await mkdtemp(join(tmpdir(),'locust-budget-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const server=createServer((req,res)=>res.end('ok'));
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const counter=join(dir,'counter.txt');
  await writeFile(counter,'');
  await writeFile(join(dir,'u.py'),script.replace('COUNTER',JSON.stringify(counter)));
  await writeFile(join(dir,'run.json'),JSON.stringify({settings:{'artifacts-dir':'out'},
    execution:[{executor:'locust',scenario:'s',iterations,concurrency:2}],
    scenarios:{s:{'default-address':'http://127.0.0.1:'+server.address().port,script:'u.py'}}}));
  const env={PATH:process.env.PATH,HOME:dir,MINIPERF_LOCUST_PATH:process.env.MINIPERF_LOCUST_PATH,MAXOPERF_RUN_ID:'assignment'};
  await promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'-n','run.json'],{cwd:dir,env,timeout:40000});
  return (await readFile(counter,'utf8')).trim().split('\n').length;
}

// feature: executors/locust
test('a zero-wait Locust user never starts a task after the request budget is spent',native,async t=>{
  // Managed iterations are per user: 2 users x 5.
  assert.equal(await budget(t,`from locust import HttpUser,task
class U(HttpUser):
    @task
    def go(self):
        open(COUNTER,'a').write('x\\n')
        self.client.get('/one')
`,5),10);
});

// feature: executors/locust
test('a zero-wait Locust task set stops at the request budget',native,async t=>{
  assert.equal(await budget(t,`from locust import HttpUser,TaskSet,task
class Flow(TaskSet):
    @task
    def go(self):
        open(COUNTER,'a').write('x\\n')
        self.client.get('/flow')
class U(HttpUser):
    tasks=[Flow]
`,5),10);
});
