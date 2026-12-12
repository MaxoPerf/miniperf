import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdir,mkdtemp,readFile,writeFile,rm,stat} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {LdjsonWriter} from '../dist/ldjson.js';

const route='/v1/projects/proj-1/miniperf/e2e';
const secret='not-for-the-cloud';
const token='only-authenticated';
const stale='0'.repeat(64);

async function fixture(t) {
  const root=await mkdtemp(resolve('.cloud-'));
  const server=createServer(async (req,res)=>{
    let bytes='';
    for await(const chunk of req) bytes+=chunk;
    const body=bytes?JSON.parse(bytes):undefined;
    state.calls.push({method:req.method,path:req.url,headers:req.headers,body});
    res.setHeader('content-type','application/json; charset=utf-8');
    const send=(status,value)=>{res.statusCode=status;res.end(JSON.stringify(value));};
    if(state.override) return state.override(req,res,send);
    if(req.headers.authorization!=='Bearer '+token||req.headers['x-account-id']!=='account-1') return send(401,{});
    if(req.url===route+'/reports'&&req.method==='PUT') {
      if(body.revision!==state.source?.revision) return send(409,{});
      const digest=body.payload.contentSha256;
      state.reports.add(digest);
      return send(200,{revision:body.revision,digest,sequence:state.reports.size});
    }
    if(req.url!==route) return send(400,{});
    if(req.method==='GET') return state.source?send(200,state.source):send(404,{});
    if(req.method!=='PUT') return send(405,{});
    if(body.base!==(state.source?.revision??null)) return send(409,{});
    const {payload}=body;
    const {revision}=payload;
    const receipt={revision,digest:revision,sequence:++state.version};
    state.source={...receipt,payload};
    return send(200,receipt);
  });
  const state={calls:[],source:null,version:0,reports:new Set()};
  t.after(async()=>{
    server.closeAllConnections();
    server.close();
    await rm(root,{recursive:true,force:true});
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  const target=['--account','account-1','--project','proj-1','--name','e2e','--token-env','CLOUD_TOKEN'];
  const output=async (...args)=>{
    const {stdout}=await promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'cloud',...args],
      {cwd:root,env:{...process.env,CLOUD_TOKEN:token,PASS:secret},timeout:15000});
    assert.doesNotMatch(stdout,/only-authenticated|not-for-the-cloud|private-response/);
    return stdout;
  };
  const invoke=async (...args)=>JSON.parse(await output(...args,'--json'));
  const human=(...args)=>output(...args,'--origin',origin,...target);
  const cli=(...args)=>invoke(...args,'--origin',origin,...target);
  const source='# keep comments\nscenarios:\n  cart:\n    steps:\n      - use: ./shop.yaml\n';
  await writeFile(join(root,'miniperf.yaml'),source);
  await writeFile(join(root,'shop.yaml'),'steps:\n  - request: { url: "http://127.0.0.1:1", headers: { X-Auth: "${secret.PASS}" } }\n');
  await writeFile(join(root,'ignored.txt'),secret);
  async function push() {
    const {revision}=await cli('push');
    await cli('push','--apply','--base','new','--revision',revision);
    return revision;
  }
  return {root,origin,state,target,invoke,cli,human,source,push};
}

test('preview, push, pull and sync preserve files, bind by name and reject overwrites',async t=>{
  const {root,state,cli,human,source}=await fixture(t);
  const preview=await cli('push');
  const {revision}=preview;
  assert.match(revision,/^[0-9a-f]{64}$/);
  assert.deepEqual(preview.added,['miniperf.yaml','shop.yaml']);
  assert.deepEqual(preview.bindings.secret,['PASS']);
  assert.equal(preview.base,'new');
  const message=await human('push');
  assert.match(message,/Review local connections · shop.yaml/);
  assert.ok(message.includes('--apply --revision '+revision+' --base new'));
  assert.equal(state.version,0);
  await assert.rejects(cli('push','--apply','--revision',revision),/--base/);
  await assert.rejects(cli('push','--apply','--base','new','--revision',stale),/revision/);
  assert.equal(state.version,0);
  await cli('push','--apply','--revision',revision,'--base','new');
  assert.equal(state.version,1);
  assert.doesNotMatch(JSON.stringify(state.source),/only-authenticated|not-for-the-cloud|ignored.txt/);
  assert.equal(Buffer.from(state.source.payload.files['miniperf.yaml'],'base64').toString(),source);
  const pull=await cli('pull','--output','copy');
  assert.equal(pull.revision,revision);
  await assert.rejects(stat(join(root,'copy')),{code:'ENOENT'});
  await cli('pull','--output','copy','--revision',revision,'--apply');
  assert.equal(await readFile(join(root,'copy/miniperf.yaml'),'utf8'),source);
  await assert.rejects(cli('pull','--output','copy','--revision',revision,'--apply'),/exists/);
  await writeFile(join(root,'copy/miniperf.yaml'),source+'# edited\n');
  const diff=await cli('diff','copy/miniperf.yaml');
  assert.deepEqual(diff.changed,['miniperf.yaml']);
  const sync=await cli('sync','copy/miniperf.yaml');
  assert.equal(sync.base,revision);
  assert.equal(state.version,1);
  await assert.rejects(cli('sync','--apply','--revision',sync.revision,'--base',revision),/direction/);
  await cli('sync','copy/miniperf.yaml','--direction','push','--apply','--revision',sync.revision,'--base',revision);
  assert.equal(state.version,2);
  await cli('sync','--direction','pull','--output','latest','--apply','--revision',sync.revision);
  assert.equal(await readFile(join(root,'latest/miniperf.yaml'),'utf8'),source+'# edited\n');
  await assert.rejects(cli('push','--apply','--revision',revision,'--base',revision),/conflict/i);
  assert.equal(state.version,2);
});

test('refuses unsafe destinations, redirects, failures and ambiguous writes without leaking credentials',async t=>{
  const {state,target,invoke,origin,cli}=await fixture(t);
  for(const url of ['http://example.org','https://user:pass@example.org','https://example.org/a','https://example.org?x=1']) {
    await assert.rejects(invoke('push','--origin',url,...target),/origin/i);
  }
  await assert.rejects(invoke('push','--origin',origin,...target.slice(0,-1),'UNSET_TOKEN'),/token/i);
  for(const name of ['bad.name','_bad','x'.repeat(81)]) {
    await assert.rejects(invoke('push','--origin',origin,...target.map(s=>s==='e2e'?name:s)),/--name/);
  }
  assert.equal(state.calls.length,0);
  state.override=(req,res,send)=>{res.setHeader('location',origin+'/unexpected');send(307,{secret:'private-response'});};
  await assert.rejects(cli('push'),e=>!e.stderr.includes('private-response')&&!e.stderr.includes(token));
  assert.equal(state.calls.length,1);
  state.override=undefined;
  const {revision}=await cli('push');
  state.override=(req,res,send)=>req.method==='GET'?send(404,{}):send(409,{detail:'private-response'});
  await assert.rejects(cli('push','--apply','--base','new','--revision',revision),/conflict/i);
  assert.equal(state.calls.filter(c=>c.method==='PUT').length,1);
  state.override=(req,res,send)=>req.method==='GET'?send(404,{}):send(200,{revision,digest:stale,sequence:1});
  await assert.rejects(cli('push','--apply','--base','new','--revision',revision),/receipt|response/i);
  assert.equal(state.calls.filter(c=>c.method==='PUT').length,2);
});

test('pull refuses damaged, unsafe and oversized remote bundles before creating output',async t=>{
  const {root,state,cli,push}=await fixture(t);
  const revision=await push();
  const pull=()=>cli('pull','--apply','--revision',revision,'--output','copy');
  for(const [key,value] of [['miniperf.yaml','ZXZpbA=='],['../escape','ZXZpbA==']]) {
    const altered=structuredClone(state.source);
    altered.payload.files[key]=value;
    state.override=(req,res,send)=>send(200,altered);
    await assert.rejects(pull());
  }
  for(const field of ['revision','digest']) {
    state.override=(req,res,send)=>send(200,{...state.source,[field]:stale});
    await assert.rejects(pull());
  }
  state.override=(req,res,send)=>{res.setHeader('content-length',30000000);send(200,{});};
  await assert.rejects(pull());
  for(const file of ['copy','escape']) await assert.rejects(stat(join(root,file)),{code:'ENOENT'});
});

test('report preview and upload pin approved project and content, excluding private local evidence',async t=>{
  const {root,state,cli,push}=await fixture(t);
  const revision=await push();
  const directory=join(root,'results');
  await mkdir(directory);
  const writer=await LdjsonWriter.create({directory,flushIntervalMs:0});
  try {
    await writer.add({scenarioId:'private',scenarioRef:'private',executor:'journey',sampleKind:'transaction',
      label:'COMBINED',timestampMs:1000,outcome:'passed',elapsedMs:1310});
  } finally {await writer.finalize();}
  await writeFile(join(directory,'run.ai.ldjson'),'private-model-response');
  const {digest}=await cli('upload-results','results');
  assert.match(digest,/^[0-9a-f]{64}$/);
  await assert.rejects(cli('upload-results','results','--apply','--revision',revision,'--digest',stale),/digest/i);
  await assert.rejects(cli('upload-results','results','--apply','--revision',stale,'--digest',digest),/revision/i);
  assert.equal(state.reports.size,0);
  for(let n=0;n<2;n++) {
    await cli('upload-results','results','--apply','--revision',revision,'--digest',digest);
    assert.equal(state.reports.size,1);
  }
  const {payload}=state.calls.at(-1).body;
  assert.equal(payload.provenance,'external');
  assert.equal(payload.trusted,false);
  assert.equal(payload.contentSha256,digest);
  assert.equal(payload.transaction.count,1);
  assert.doesNotMatch(JSON.stringify(payload),/private/);
});

test('historical reads bind the selected revision and never silently use the latest project',async t=>{
  const {root,state,cli,human,push,source}=await fixture(t);
  const old=await push();
  const previous=structuredClone(state.source);
  await writeFile(join(root,'miniperf.yaml'),source+'# later\n');
  const current=(await cli('push')).revision;
  await cli('push','--apply','--base',old,'--revision',current);
  const before=state.calls.length;
  await assert.rejects(cli('push','--at',old),/--at/);
  await assert.rejects(cli('sync','--direction','push','--at',old),/--at/);
  await assert.rejects(cli('pull','--at','bad'),/--at/);
  await assert.rejects(cli('pull','--at',old,'--apply','--revision',current,'--output','copy'),/confirm/);
  assert.equal(state.calls.length,before);
  state.override=(req,res,send)=>send(200,state.source);
  const pull=()=>cli('pull','--at',old,'--apply','--revision',old,'--output','copy');
  await assert.rejects(pull(),/revision mismatch/);
  state.override=(req,res,send)=>send(404,{});
  await assert.rejects(pull(),/revision not found/);
  await assert.rejects(stat(join(root,'copy')),{code:'ENOENT'});
  state.override=(req,res,send)=>send(200,previous);
  const diff=await cli('diff','--at',old);
  assert.equal(diff.selectedRevision,old);
  assert.equal(diff.revision,current);
  assert.deepEqual(diff.changed,['miniperf.yaml']);
  assert.ok((await human('pull','--at',old)).includes('--at '+old+' --apply --revision '+old));
  assert.equal((await pull()).revision,old);
  assert.equal(await readFile(join(root,'copy/miniperf.yaml'),'utf8'),source);
  assert.equal(state.source.revision,current);
  assert.ok(state.calls.slice(before).every(c=>c.method==='GET'&&c.path===route+'?revision='+old));
});

test('push binds the reviewed head sequence even when the previous content returns',async t=>{
  const {root,cli,state,push,source,human}=await fixture(t);
  const old=await push();
  await writeFile(join(root,'miniperf.yaml'),source+'# edited\n');
  const preview=await cli('push');
  assert.equal(preview.baseSequence,1);
  assert.match(await human('push'),/--base-sequence 1/);
  const apply=['push','--apply','--revision',preview.revision,'--base',old,'--base-sequence'];
  state.source.sequence=state.version=3;
  await assert.rejects(cli(...apply,'1'),/sequence changed/);
  await assert.rejects(cli(...apply,'0'),/positive sequence/);
  await assert.rejects(cli('pull','--base-sequence','3'),/base-sequence/);
  assert.equal(state.calls.filter(c=>c.method==='PUT').length,1);
  assert.equal((await cli(...apply,'3')).sequence,4);
  assert.equal(state.calls.at(-1).body.baseSequence,3);
  assert.equal((await cli(...apply,'3')).unchanged,true);
  assert.equal(state.calls.filter(c=>c.method==='PUT').length,2);
});
