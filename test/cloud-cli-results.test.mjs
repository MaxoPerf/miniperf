// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp, readdir, readFile, writeFile, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {tmpdir} from 'node:os';
const cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url));
// feature: modules/cloud
test('attached cloud CLI retains the provider reports and refuses unsupported local evaluation before sending',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'miniperf-provider-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const calls=[];
  const run1='/v1/runs/run-0000000009';
  const data={
    'GET /v1/accounts':{accounts:[{id:'acn-0000000001',name:'Acme'}]},
    'GET /v1/workspaces':{workspaces:[{id:'ws-0000000001',name:'Main'}]},
    'GET /v1/projects':{projects:[{id:'prj-0000000001',name:'Shop',workspaceId:'ws-0000000001'}]},
    'GET /v1/tests/tst-0000000007':{testId:'tst-0000000007',name:'Saved',projectId:'prj-0000000001'},
    'POST /v1/runs':{runId:'run-0000000009',status:'queued'},
    ['GET '+run1]:{status:'passed'},
    ['GET '+run1+'/executive-summary']:{run:{durationMs:2000},requestStats:[{label:'checkout',samples:10}]},
    ['GET '+run1+'/dashboard/overview']:{latencyBars:[]},
    ['GET '+run1+'/dashboard/errors']:{items:[{code:503,count:1,token:'sensitive-value'}]},
  };
  const server=createServer((req,res)=>{const key=req.method+' '+req.url.split('?')[0];calls.push(key);
    if(key==='GET '+run1 && calls.filter(call=>call===key).length===1) {res.writeHead(503);res.end();return;}
    res.writeHead(data[key]?200:404,{'content-type':'application/json'});res.end(JSON.stringify(data[key]??{}));});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(r=>{server.close(r);server.closeAllConnections();}));
  const env={...process.env,HOME:dir,MAXOPERF_API_URL:'http://127.0.0.1:'+server.address().port,MAXOPERF_API_KEY:'mpak_test_fixture'};
  delete env.MAXOPERF_ACCOUNT_ID;
  const config={provisioning:'cloud',settings:{'artifacts-dir':'results'},modules:{cloud:{'test-id':'tst-0000000007',project:'Shop','check-interval':'1ms'}}};
  const run=async value=>{await writeFile(join(dir,'run.json'),JSON.stringify(value));return promisify(execFile)(process.execPath,[cli,'-n','run.json'],{cwd:dir,env});};
  const result=await run(config);
  assert.match(result.stdout+result.stderr,/Remote test completed/);
  assert.equal(calls.filter(call=>call==='GET '+run1).length,2);
  assert.equal(calls.filter(call=>call==='POST /v1/runs').length,1);
  const files=await readdir(join(dir,'results'));
  const load=async prefix=>JSON.parse(await readFile(join(dir,'results',files.find(s=>s.startsWith(prefix))),'utf8'));
  assert.deepEqual(await load('provider-aggregate'),{requestStats:[{label:'checkout',samples:10}],latencyBars:[],durationMs:2000});
  assert.deepEqual(await load('provider-errors'),{items:[{code:503,count:1,token:'********'}]});
  const count=calls.length;
  await assert.rejects(run({...config,reporting:[{module:'passfail',criteria:['fail>0']}]}), error=>error.code===1 && /per-second observations/.test(error.stdout+error.stderr));
  assert.equal(calls.length,count);
  const detached=await run({...config,modules:{cloud:{...config.modules.cloud,detach:true}}});
  assert.match(detached.stdout+detached.stderr,/Detached · remote run continues/);
});
