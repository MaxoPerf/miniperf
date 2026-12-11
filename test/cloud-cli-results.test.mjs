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
test('attached cloud CLI retains the provider reports and refuses unsupported local evaluation before sending',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'miniperf-provider-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const calls=[];
  const data={
    '/api/v4/tests/7':{id:7},'/api/v4/tests/7/start':{id:9},
    '/api/v4/masters/9/status':{progress:140},'/api/v4/masters/9/full':{sessions:[]},
    '/api/v4/masters/9/reports/aggregatereport/data':[{label:'checkout',samples:10}],
    '/api/v4/masters/9/reports/errorsreport/data?noDataError=false':[{code:503,count:1,token:'sensitive-value'}],
  };
  const server=createServer((req,res)=>{calls.push(req.url);
    if(req.url==='/api/v4/masters/9/status' && calls.filter(url=>url===req.url).length===1) {res.writeHead(503);res.end();return;}
    res.writeHead(data[req.url]?200:404,{'content-type':'application/json'});res.end(JSON.stringify({result:data[req.url]}));});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(r=>{server.close(r);server.closeAllConnections();}));
  const config={provisioning:'cloud',settings:{'artifacts-dir':'results'},modules:{cloud:{address:'http://127.0.0.1:'+server.address().port,token:'fixture','test-id':7}}};
  const run=async value=>{await writeFile(join(dir,'run.json'),JSON.stringify(value));return promisify(execFile)(process.execPath,[cli,'-n','run.json'],{cwd:dir});};
  const result=await run(config);
  assert.match(result.stdout+result.stderr,/Remote test completed/);
  assert.equal(calls.filter(url=>url==='/api/v4/masters/9/status').length,2);
  assert.equal(calls.filter(url=>url==='/api/v4/tests/7/start').length,1);
  const files=await readdir(join(dir,'results'));
  const load=async prefix=>JSON.parse(await readFile(join(dir,'results',files.find(s=>s.startsWith(prefix))),'utf8'));
  assert.deepEqual(await load('provider-aggregate'),[{label:'checkout',samples:10}]);
  assert.deepEqual(await load('provider-errors'),[{code:503,count:1,token:'********'}]);
  const count=calls.length;
  await assert.rejects(run({...config,reporting:[{module:'passfail',criteria:['fail>0']}]}), error=>error.code===1 && /per-second observations/.test(error.stdout+error.stderr));
  assert.equal(calls.length,count);
  const detached=await run({...config,modules:{cloud:{...config.modules.cloud,detach:true}}});
  assert.match(detached.stdout+detached.stderr,/Detached · remote run continues/);
});
