// tier: integration
import {test} from 'node:test';
import {runInNewContext} from 'node:vm';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {k6CorrelationPlugin} from '../dist/executors/load/k6-correlation-plugin.js';
import {startApiRuntimeBridge} from '../dist/journey/api-runtime-bridge.js';
import {compileNativeApi} from '../dist/journey/api-native-export.js';

const k6=process.env.MINIPERF_NATIVE_K6_BINARY??process.env.MINIPERF_K6_PATH;
const native={timeout:30000,skip:!k6&&'Requires native k6'};
const source=(base,users,iterations,path='$.catalog.id')=>`version: 1
execution:
  - {executor: http, scenario: books, concurrency: ${users}, iterations: ${iterations}}
scenarios:
  books:
    steps:
      - id: issue
        request:
          url: ${base}/issue
          status: 200
          extract: {item: '${path}', edition: '$.Edition'}
      - id: consume
        request:
          url: ${base}/consume?format=json
          status: 200
          query: {bookId: '\${item}', variant: '\${edition}'}
`;

test('k6 correlation exports a stable native module only when needed',()=>{
  const yaml=source('http://127.0.0.1:8000',1,1);
  const {files}=compileNativeApi(yaml,'k6');
  assert.deepEqual(Object.keys(files).sort(),['correlation.js','main.js']);
  assert.equal(files['correlation.js'],k6CorrelationPlugin());
  assert.deepEqual(files,compileNativeApi(yaml,'k6').files);
  const plain=compileNativeApi(yaml.replace(/^ +(?:extract|query):.*$/gm,''),'k6');
  assert.deepEqual(Object.keys(plain.files),['main.js']);
});

async function run(t,issue,{users=1,iterations=1,disconnect=false,flags=[],live=false,path}={}){
  const cwd=await mkdtemp(join(tmpdir(),'k6-correlation-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  let issued=0;
  const uses=[];
  const server=createServer((req,res)=>{
    if(req.url==='/issue'){
      const id=++issued;
      res.writeHead(200,{'Content-Type':'application/json','Set-Cookie':'ticket='+id+'; Path=/'});
      return res.end(issue(id));
    }
    uses.push({path:req.url,cookie:req.headers.cookie});
    if(disconnect)return req.socket.destroy();
    res.end('received');
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const yaml=source('http://127.0.0.1:'+server.address().port,users,iterations,path);
  // A disconnect on an idle reused socket can cause the HTTP stack to retry a GET.
  // Exercise an operation which must never be resubmitted.
  const input=disconnect?yaml.replace('query:','method: POST\n          query:'):yaml;
  const {files,steps}=compileNativeApi(live?input+`      - id: checked
        ai: {mode: runtime, instruction: Was the request received?}
`:input,'k6');
  const decisions=[];
  const bridge=live?await startApiRuntimeBridge({
    steps,maxCalls:users*iterations,maxCallsPerUser:iterations,parallelism:users,allowRuntime:true,signal:t.signal,
    provider:{async decideApi(_,evidence){
      decisions.push(evidence.response);
      return {schemaVersion:2,kind:'assertion',observationId:evidence.observationId,outcome:'pass'};
    }},
  }):undefined;
  if(bridge)t.after(()=>bridge.close());
  for(const [name,text] of Object.entries(files))await writeFile(join(cwd,name),text);
  const result=await promisify(execFile)(k6,[
    'run','--quiet','--no-summary','--address','','--no-usage-report','--out','json=points.json',...flags,'main.js',
  ],{cwd,signal:t.signal,env:{PATH:process.env.PATH,HOME:cwd,...bridge?.environment}}).then(out=>({...out,code:0}),error=>error);
  const raw=await readFile(join(cwd,'points.json'),'utf8');
  assert.ok(!/privateId/.test(raw+result.stdout+result.stderr),'Extracted value in native log or metric');
  const failed=raw.trim().split('\n').filter(Boolean).map(line=>JSON.parse(line)).filter(
    p=>p.type==='Point'&&p.metric==='checks'&&p.data.value===0);
  return {issued,uses,decisions,code:result.code,stderr:result.stderr,failed};
}

const body=value=>JSON.stringify({catalog:{id:value},Edition:'new & revised'});
const rotating=id=>'privateId '+id+' /?+&=#%🦉';

test('native k6 preserves each visit’s rotated IDs and encodes query values exactly once',native,async t=>{
  const {code,stderr,issued,uses}=await run(t,id=>body(rotating(id)),{users:3,iterations:4});
  assert.equal(code,0,stderr);
  assert.equal(issued,12);
  assert.equal(uses.length,12);
  assert.equal(new Set(uses.map(item=>item.cookie)).size,12);
  for(const {path,cookie} of uses){
    const id=Number(cookie.slice('ticket='.length));
    assert.deepEqual([...new URL(path,'http://127.0.0.1').searchParams],
      [['format','json'],['bookId',rotating(id)],['variant','new & revised']]);
  }
});

test('missing, malformed, non-string, empty and oversized data fail checks without stale reuse',native,async t=>{
  const docs=[body(rotating(1)),body(undefined),body(42),body(null),body(''),body('é'.repeat(2049)),
    body('a')+' '.repeat(32768),body(['privateId']),
    '{"catalog":{"id":"a","\\u0069d":"privateId"},"Edition":"other"}',body('\ud800'),'{"catalog":{"id":"privateId"}',body('é'.repeat(2048))];
  const {code,stderr,issued,uses,failed}=await run(t,id=>docs[id-1],{iterations:docs.length});
  assert.equal(code,99,stderr);
  assert.equal(issued,docs.length);
  assert.deepEqual(uses.map(item=>item.cookie),['ticket=1','ticket='+docs.length]);
  assert.equal(failed.length,docs.length-2);
});

test('failed correlated requests never log extracted query values',native,async t=>{
  const {code,stderr,uses,failed}=await run(t,id=>body(rotating(id)),{disconnect:true});
  assert.equal(code,99,stderr);
  assert.equal(uses.length,1);
  assert.equal(failed.length,1);
});

test('k6 rejects HTTP debug mode before disclosing correlation data',native,async t=>{
  const {code,issued}=await run(t,id=>body(rotating(id)),{flags:['--http-debug=full']});
  assert.equal(code,108);
  assert.equal(issued,0);
});

test('correlation failures prevent dependent requests and their live assertions',native,async t=>{
  const result=await run(t,id=>body(id===2?null:rotating(id)),{iterations:3,live:true});
  assert.equal(result.code,99,result.stderr);
  assert.deepEqual(result.uses.map(use=>use.cookie),['ticket=1','ticket=3']);
  assert.deepEqual(result.decisions,Array(2).fill({status:200,body:'received'}));
});

test('k6 correlation distinguishes object keys from numeric JSON array indices',()=>{
  const module=k6CorrelationPlugin().replace(/^import .*;$/gm,'').replace('export function','function');
  const create=runInNewContext(module+'\ncreateCorrelation',{
    exec:{test:{options:{}}},check:()=>false,fail:()=>{throw Error('Rejected');},
  });
  const extract=(data,path)=>create().extract({
    url:'http://127.0.0.1/orders',body:JSON.stringify(data),
  },{item:path});
  const orders=[{id:'one'},{id:'two'}];
  extract({orders},['orders',1,'id']);
  extract([[{id:'ok'}]],[0,0,'id']);
  extract({'0':'ok'},['0']);
  for(const key of ['0','length',true,null,-1,0.5,2,65536]) {
    assert.throws(()=>extract({orders},['orders',key,'id']), /Rejected/);
  }
  assert.throws(()=>extract({'0':'ok'},[0]), /Rejected/);
  const nested=n=>Array.from({length:n}).reduce(value=>[value],'ok');
  extract(nested(16),Array(16).fill(0));
  assert.throws(()=>extract(nested(17),Array(17).fill(0)),/Rejected/);
});

test('native k6 uses the first order ID and skips invalid array lookups before live checks',native,async t=>{
  const docs=[[{id:rotating(1)},{id:'other'}],[],{'0':{id:'wrong type'}},[null],[{id:3}],[{id:rotating(6)}]];
  const result=await run(t,id=>JSON.stringify({orders:docs[id-1],Edition:'new'}),{
    path:'$.orders[0].id',iterations:docs.length,live:true,
  });
  assert.equal(result.code,99,result.stderr);
  assert.equal(result.issued,docs.length);
  assert.equal(result.failed.length,4);
  assert.deepEqual(result.uses.map(({path,cookie})=>[new URL(path,'http://127.0.0.1').searchParams.get('bookId'),cookie]),
    [[rotating(1),'ticket=1'],[rotating(6),'ticket=6']]);
  assert.deepEqual(result.decisions,Array(2).fill({status:200,body:'received'}));
});
