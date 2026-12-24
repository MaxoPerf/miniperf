// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile,spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {existsSync} from 'node:fs';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {rootCertificates} from 'node:tls';

const cli=resolve('dist/cli.js'),token='mpak_recorder_secret';
const har={log:{entries:[
  {request:{method:'GET',url:'http://shop.example.test/cart',headers:[]},response:{status:200,content:{mimeType:'text/html'}}},
  {request:{method:'GET',url:'http://shop.example.test/app.css',headers:[]},response:{status:200,content:{mimeType:'text/css'}}},
]}};
const site=(id,name,gateway)=>({id,name,gateway,direct:!gateway});

async function listen(t,handler){
  const server=createServer(handler);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  return server.address().port;
}
/** Records one pytest request through a stand-in for the recorder and its API. */
async function record(t,settings,{pdcs=[site('pdc-0000000001','Lab',true),site('pdc-0000000002','Yard',true)],recorders=[],never=false}={}){
  const calls=[],proxied=[];
  let status='stopped';
  const proxy=await listen(t,(req,res)=>{proxied.push(req.url);res.end('through');});
  const api=await listen(t,async(req,res)=>{
    let text='';
    for await(const chunk of req)text+=chunk;
    const url=new URL(req.url,'http://local'),key=req.method+' '+url.pathname;
    calls.push({key,query:url.search,body:text?JSON.parse(text):undefined});
    const id=/prc-\w{10}/.exec(url.pathname)?.[0]??'prc-0000000009';
    if(key.endsWith('/ca.pem'))return res.end(rootCertificates[0]);
    if(key.endsWith('/start'))status=never?'deploying':'ready';
    if(key.endsWith('/stop'))status='stopped';
    const row={id,status,...(status==='ready'&&{connect:{host:'127.0.0.1',port:proxy}})};
    const reply={
      'GET /v1/me':{apiKey:{accountId:'acn-0000000001'}},'GET /v1/proxy-recorders':{items:recorders},'GET /v1/proxy-recorders/capabilities':{pdcs},
      'POST /v1/proxy-recorders':row,[`GET /v1/proxy-recorders/${id}`]:row,[`POST /v1/proxy-recorders/${id}/stop`]:{recorder:row},
      [`POST /v1/proxy-recorders/${id}/start`]:{recorder:row,recording:{id:'trc-0000000001'}},[`GET /v1/proxy-recorders/${id}/credentials`]:{username:id,secret:'s'},
      'GET /v1/traffic-recordings/trc-0000000001/har':har,
    }[key];
    res.statusCode=reply?200:404;
    res.end(JSON.stringify(reply??{}));
  });
  const cwd=await mkdtemp(join(tmpdir(),'workload-recorder-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  await writeFile(join(cwd,'test_shop.py'),"import urllib.request\ndef test_shop():\n    assert urllib.request.urlopen('http://shop.example.test/cart').read() == b'through'\n");
  await writeFile(join(cwd,'run.yml'),JSON.stringify({settings:{'artifacts-dir':'out'},services:['proxy2jmx'],modules:{proxy2jmx:settings},
    execution:[{executor:'pytest',scenario:'checkout'}],scenarios:{checkout:{script:'test_shop.py'}}}));
  const env=Object.fromEntries(Object.entries(process.env).filter(([name])=>!name.startsWith('MAXOPERF_')));
  const {code,text}=await new Promise(done=>execFile(process.execPath,[cli,'run.yml'],{cwd,env:{...env,HOME:cwd,MAXOPERF_API_URL:'http://127.0.0.1:'+api,MAXOPERF_API_KEY:token},timeout:60000},
    (error,stdout,stderr)=>done({code:error?.code??0,text:stdout+stderr})));
  const plan=async name=>existsSync(join(cwd,name))?(await readFile(join(cwd,name),'utf8')).match(/[^>]*(?:cart|app\.css)(?=<\/stringProp>)/g):undefined;
  return {code,text,proxied,plan,made:calls.find(call=>call.key==='POST /v1/proxy-recorders')?.body,calls};
}
const har200=calls=>calls.find(call=>call.key.endsWith('/har'))?.query;
const missing=spawnSync('pytest',['--version']).status!==0&&'needs a working pytest';

// feature: workloadKeys/proxy2jmx workloadKeys/simple-output workloadKeys/smart-output workloadKeys/private-datacenter workloadKeys/exposure workloadKeys/recorder workloadKeys/reveal workloadKeys/start-timeout
test('recorder settings choose the recorder, its site and the plans of a real run',{timeout:120000,skip:missing},async t=>{
  const recorders=[{id:'prc-0000000005',name:'nightly',status:'stopped'}];
  const [created,named,direct,ambiguous,slow]=await Promise.all([
    record(t,{'private-datacenter':'Yard','simple-output':'all.jmx','smart-output':'pages.jmx'}),
    record(t,{recorder:'nightly',reveal:true},{recorders}),
    record(t,{'private-datacenter':'pdc-0000000001',exposure:'direct'}),
    record(t,{}),
    record(t,{'private-datacenter':'Lab','start-timeout':'50ms'},{never:true}),
  ]);
  assert.equal(created.code,0,created.text);
  assert.deepEqual(created.proxied,['http://shop.example.test/cart']);
  assert.deepEqual(created.made,{name:'miniperf-generated_checkout',privateDatacenterId:'pdc-0000000002',exposure:'gateway'});
  assert.deepEqual(await created.plan('all.jmx'),['/cart','/app.css']);
  assert.deepEqual(await created.plan('pages.jmx'),['/cart']);
  assert.equal(har200(created.calls),'');

  assert.equal(named.code,0,named.text);
  assert.equal(named.made,undefined);
  assert.ok(named.calls.some(call=>call.key==='POST /v1/proxy-recorders/prc-0000000005/start'));
  assert.equal(har200(named.calls),'?reveal=true');
  assert.ok(await named.plan('out/generated_checkout.smart.jmx'));

  assert.equal(direct.code,0,direct.text);
  assert.deepEqual([direct.made.privateDatacenterId,direct.made.exposure],['pdc-0000000001','direct']);

  assert.equal(ambiguous.code,1,ambiguous.text);
  assert.match(ambiguous.text,/private-datacenter[\s\S]*Lab[\s\S]*Yard/);
  assert.deepEqual([ambiguous.made,ambiguous.proxied],[undefined,[]]);

  assert.equal(slow.code,1,slow.text);
  assert.deepEqual(slow.proxied,[]);
  assert.ok(slow.calls.some(call=>call.key.endsWith('/stop')));
});
