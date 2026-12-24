// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {cpSync,mkdtempSync,readFileSync,rmSync,writeFileSync,readdirSync} from 'node:fs';
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {parse,stringify} from 'yaml';
import {compileJourney} from '../dist/journey/api.js';

// Locks written by the published 0.1.1 and 0.1.15 packages for every sentence form those versions read without AI.
const fixtures=new URL('fixtures/native-locks/',import.meta.url);
function copy(t,name){
  const dir=mkdtempSync(join(tmpdir(),'native-locks-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  cpSync(new URL(name+'/',fixtures),dir,{recursive:true});
  return {file:join(dir,'shop.yaml'),lock:join(dir,'shop.lock.yaml')};
}

test('old native locks replay without a provider, frozen or not, and stay byte for byte',async t=>{
  for(const name of readdirSync(fixtures))for(const frozen of [true,false]){
    const {file,lock}=copy(t,name),before=readFileSync(lock,'utf8');
    await compileJourney(file,{signal:t.signal,frozen});
    assert.equal(readFileSync(lock,'utf8'),before,name+' frozen='+frozen);
  }
});

// The old locks hold 127.0.0.1:8765. The test must not depend on that port being free, so Node and
// Chrome are told to reach the test's own server there. The locks stay as the old releases wrote them.
const page=`<!doctype html><div id="ready">ready</div><button id="buy" onclick="fetch('/bought')">Buy</button>
<button onclick="fetch('/signed-in')">Sign in</button><b id="total">3</b>
${['search','password','name'].map(id=>`<input id="${id}" oninput="fetch('/typed?${id}='+this.value)">`).join('')}`;

test('old native locks run frozen with no provider and send the stored requests and actions',{timeout:120000},async t=>{
  const seen=[];
  const server=createServer((req,res)=>{
    if(req.url==='/favicon.ico')return res.end();
    seen.push(req.method+' '+req.url);
    res.setHeader('content-type',req.url==='/'?'text/html':'application/json');
    res.end(req.url==='/'?page:'{"status":"confirmed"}');
  });
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(()=>{server.closeAllConnections();server.close();});
  const port=server.address().port;
  const browser=['GET /','GET /bought','GET /signed-in','GET /typed?search=book','GET /typed?password=fixture-pass'];
  const expected={
    '0.1.1-browser':browser,
    '0.1.15-browser':[...browser,'GET /typed?name=Ada'],
    '0.1.1-http':['GET /items','GET /order','GET /private'],
    '0.1.15-http':['GET /order','GET /items','GET /order','GET /then','GET /private'],
  };
  assert.deepEqual(readdirSync(fixtures).sort(),Object.keys(expected).sort());
  for(const [name,requests] of Object.entries(expected)){
    const {file,lock}=copy(t,name),dir=join(file,'..'),before=readFileSync(lock,'utf8');
    const redirect=join(dir,'redirect.mjs');
    writeFileSync(redirect,`import net from 'node:net';
import processes from 'node:child_process';
const connect=net.connect,spawn=processes.spawn;
net.connect=(options,...rest)=>connect(Number(options?.port)===8765?{...options,port:${port}}:options,...rest);
processes.spawn=(command,args,...rest)=>spawn(command,/chrom|headless_shell/.test(command)?
  [...args,'--host-resolver-rules=MAP 127.0.0.1:8765 127.0.0.1:${port}']:args,...rest);
`);
    const miniperf=(args,input='')=>new Promise(done=>{
      const child=spawn(process.execPath,['--import',pathToFileURL(redirect).href,
        fileURLToPath(new URL('../dist/cli.js',import.meta.url)),...args],
        {cwd:dir,timeout:60000,env:{...process.env,HOME:dir,XDG_CONFIG_HOME:dir}});
      let output='';
      child.stdout.on('data',chunk=>{output+=chunk;});
      child.stderr.on('data',chunk=>{output+=chunk;});
      child.stdin.end(input);
      child.on('close',status=>done({status,output}));
    });
    const secret=name.endsWith('browser')?'PASS':'TOKEN';
    const set=await miniperf(['secret','set',secret,'--for',file],'fixture-'+secret.toLowerCase()+'\n');
    assert.equal(set.status,0,set.output);
    seen.length=0;
    const result=await miniperf(['run',file,'--frozen','--trust-tools']);
    assert.equal(result.status,0,name+'\n'+result.output);
    assert.deepEqual(seen,requests,name);
    assert.equal(readFileSync(lock,'utf8'),before,name);
  }
});
