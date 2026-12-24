// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {once} from 'node:events';
import {existsSync} from 'node:fs';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parse} from 'yaml';

const dist=name=>fileURLToPath(new URL('../dist/'+name,import.meta.url)),cli=dist('cli.js');

async function setup(t,answer){
  const dir=await mkdtemp(join(tmpdir(),'miniperf-commands-')),calls=[];
  const server=createServer(async(req,res)=>{
    let raw='';
    for await(const part of req)raw+=part;
    calls.push({method:req.method,url:req.url,body:raw&&JSON.parse(raw)});
    const reply=answer(calls.at(-1));
    res.writeHead(reply?200:500,{'content-type':'application/json'}).end(JSON.stringify(reply??{}));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(async()=>{server.closeAllConnections();server.close();await rm(dir,{recursive:true,force:true});});
  const env={PATH:process.env.PATH,HOME:dir,TMPDIR:dir,XDG_CONFIG_HOME:join(dir,'config'),CI:'1'};
  return {dir,calls,origin:'http://127.0.0.1:'+server.address().port,
    save:(name,value)=>writeFile(join(dir,name),typeof value==='string'?value:JSON.stringify(value)),
    /** Runs one built command and returns its exit code and output. */
    start:(file,...args)=>new Promise(done=>execFile(process.execPath,[file,...args],{cwd:dir,env,timeout:30000},(error,stdout,stderr)=>
      done({code:error?error.code:0,stdout,stderr})))};
}

// feature: commands/ai
test('ai use picks the model that compile asks, and ai probe reports a bad reply',async t=>{
  let steps=[{click:{css:'#pay'}}];
  const s=await setup(t,()=>steps&&{choices:[{message:{content:JSON.stringify({steps,left:[]})}}]});
  const ai=(...args)=>s.start(cli,'ai',...args),endpoint=s.origin+'/v1';
  assert.equal((await ai('use','local','--model','fixture','--endpoint',endpoint)).code,0);
  assert.match((await ai('use','--show')).stdout,/fixture/);
  await s.save('miniperf.yaml',{scenarios:{shop:{steps:[{ai:{action:['click'],instruction:'Pay for the order'}}]}}});
  const compiled=await s.start(cli,'compile','--json');
  assert.equal(compiled.code,0,compiled.stderr);
  assert.deepEqual(s.calls.map(c=>[c.url,c.body.model]),[['/v1/chat/completions','fixture']]);
  assert.match(await readFile(join(s.dir,'miniperf.lock.yaml'),'utf8'),/#pay/);
  const probe=()=>ai('probe','--provider','local','--model','fixture','--endpoint',endpoint,'--check','compile','--send','--json');
  assert.equal((await probe()).code,1);
  steps=undefined;
  assert.equal((await probe()).code,1);
  assert.equal(s.calls.length,3);
  const unknown=await ai('pick');
  assert.equal(unknown.code,2);assert.match(unknown.stderr,/Unknown ai command "pick"/);
});

// feature: commands/record
test('record turns a HAR into a project that repeats its requests',async t=>{
  const s=await setup(t,()=>({state:'ok'}));
  const entry=(method,path)=>({request:{method,url:s.origin+path,headers:[{name:'Cookie',value:'sid=SECRET'}],cookies:[]},
    response:{status:200,headers:[],content:{mimeType:'application/json',text:'{}'}}});
  await s.save('in.har',{log:{version:'1.2',entries:[entry('GET','/cart'),entry('DELETE','/cart/1')]}});
  const record=()=>s.start(cli,'record','--from','har','in.har','--output','miniperf.yaml');
  assert.equal((await record()).code,0);
  assert.doesNotMatch(await readFile(join(s.dir,'miniperf.yaml'),'utf8'),/SECRET/);
  const ran=await s.start(cli,'run','--json');
  assert.equal(ran.code,0,ran.stderr);
  assert.deepEqual(s.calls.map(c=>c.method+' '+c.url),['GET /cart','DELETE /cart/1']);
  const again=await record();
  assert.equal(again.code,1);assert.match(again.stderr,/exist/i);
});

const url='https://shop.example';
for(const [name,input,requests] of [
  ['jmx2yaml',`<jmeterTestPlan><hashTree><TestPlan enabled="true"/><hashTree><ThreadGroup testname="users" enabled="true"><stringProp name="ThreadGroup.num_threads">2</stringProp></ThreadGroup><hashTree>
    <HTTPSamplerProxy testname="home" enabled="true"><stringProp name="HTTPSampler.protocol">https</stringProp><stringProp name="HTTPSampler.domain">shop.example</stringProp><stringProp name="HTTPSampler.path">/items</stringProp></HTTPSamplerProxy><hashTree/>
    </hashTree></hashTree></hashTree></jmeterTestPlan>`,[url+'/items']],
  ['soapui2yaml',`<con:soapui-project xmlns:con="http://eviware.com/soapui/config" name="Shop"><con:interface name="service" type="rest"><con:endpoints><con:endpoint>${url}</con:endpoint></con:endpoints>
    <con:resource name="get" path="/items"><con:method name="get" method="GET"><con:request name="one"><con:endpoint>${url}</con:endpoint><con:request/></con:request></con:method></con:resource></con:interface></con:soapui-project>`,[url+'/items']],
  ['swagger2yaml',JSON.stringify({swagger:'2.0',info:{title:'Shop'},host:'shop.example',schemes:['https'],basePath:'/v1',paths:{'/items':{get:{responses:{200:{description:'ok'}}}}}}),['${default-path}/items']],
])
// feature: commands/jmx2yaml commands/soapui2yaml commands/swagger2yaml
test(name+' writes a config with the requests of its input and nothing for a broken input',async t=>{
  const s=await setup(t,()=>null),convert=(...args)=>s.start(dist('converters/'+name+'.js'),...args);
  await s.save('input',input);
  const done=await convert('input','-q','-o','out.yml');
  assert.equal(done.code,0,done.stderr);
  const {scenarios,execution}=parse(await readFile(join(s.dir,'out.yml'),'utf8'));
  assert.deepEqual(Object.values(scenarios).flatMap(row=>row.requests.map(r=>r.url)),requests);
  assert.ok(Object.hasOwn(scenarios,execution[0].scenario));
  await s.save('broken',input.slice(0,input.length/2));
  const failed=await convert('broken','-q','-o','none.yml');
  assert.equal(failed.code,1,failed.stderr);
  assert.equal(existsSync(join(s.dir,'none.yml')),false);
  assert.equal((await convert('input','--bad')).code,2);
});
