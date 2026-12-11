import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {HostedClient} from '../dist/services/provider.js';
import {previewBinding,applyBinding} from '../dist/services/provider-binding.js';

async function setup(t, files=[]) {
  const dir=await mkdtemp(join(tmpdir(),'miniperf-bind-')); const calls=[]; let version=1, origin;
  await writeFile(join(dir,'test.yml'),'execution:\n- scenario: main\nscenarios:\n  main:\n    script: script.js\n');
  await writeFile(join(dir,'script.js'),'console.log(42)');
  const server=createServer(async(req,res)=>{
    const chunks=[];for await(const c of req) chunks.push(c);const body=Buffer.concat(chunks);
    calls.push({method:req.method,url:req.url,headers:req.headers,body});res.setHeader('content-type','application/json');
    if(req.url==='/v1/tests/tst-0000000001') res.end(JSON.stringify({name:'sample',projectId:'prj-0000000001',workspaceId:'ws-0000000001',version}));
    else if(req.url==='/v1/tests/tst-0000000001/files' && req.method==='GET') res.end(JSON.stringify({files}));
    else if(req.url==='/v1/tests/tst-0000000001/files/initiate-upload') res.end(JSON.stringify({fileId:`file-${calls.length}`,uploadUrl:`${origin}/upload?signature=hidden`}));
    else if(req.url.startsWith('/upload?')) res.end('{}');
    else if(req.method==='DELETE' && req.url.startsWith('/v1/tests/tst-0000000001/files/')) {res.statusCode=204;res.end();}
    else if(req.url.endsWith('/complete-upload')) res.end('{}');
    else {res.statusCode=404;res.end('{}');}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));origin=`http://127.0.0.1:${server.address().port}`;
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));await rm(dir,{recursive:true,force:true});});
  return {dir,calls,version:v=>version=v,client:new HostedClient({apiOrigin:origin,apiKey:'key',accountId:'acn-0000000001'}),input:{projectDir:dir,entrypoint:'test.yml',assets:['script.js'],testId:'tst-0000000001',expectedProjectId:'prj-0000000001',expectedWorkspaceId:'ws-0000000001'}};
}
test('reviews exact files then performs initiate, unauthenticated PUT and digest completion',async t=>{
  const f=await setup(t); const preview=await previewBinding(f.client,f.input);
  assert.deepEqual(preview.files.map(x=>[x.filename,x.role,x.action]),[['test.yml','entrypoint','upload'],['script.js','test_asset','upload']]);
  assert.equal(f.calls.some(c=>c.method!=='GET'),false);
  await applyBinding(f.client,f.input,preview,{approved:true,digest:preview.digest});
  const init=f.calls.filter(c=>c.url.endsWith('/initiate-upload'));assert.equal(init.length,2);
  assert.equal(JSON.parse(init[0].body).fileRole,'entrypoint');
  const puts=f.calls.filter(c=>c.method==='PUT');assert.equal(puts.length,2);assert.equal(puts[0].headers.authorization,undefined);
  assert.equal(f.calls.filter(c=>c.url.endsWith('/complete-upload')).length,2);
});
test('changed file or remote test invalidates review before writes',async t=>{
  const f=await setup(t);const preview=await previewBinding(f.client,f.input);
  await writeFile(join(f.dir,'script.js'),'different');
  await assert.rejects(applyBinding(f.client,f.input,preview,{approved:true,digest:preview.digest}),/changed/);
  assert.equal(f.calls.some(c=>c.method!=='GET'),false);
  const next=await previewBinding(f.client,f.input); f.version(2);
  await assert.rejects(applyBinding(f.client,f.input,next,{approved:true,digest:next.digest}),/changed/);
  assert.equal(f.calls.some(c=>c.method!=='GET'),false);
});
test('unreviewed references and scope mismatch fail before writes',async t=>{
  const f=await setup(t);
  await assert.rejects(previewBinding(f.client,{...f.input,assets:[]}),/missing from binding/);
  await assert.rejects(previewBinding(f.client,{...f.input,expectedProjectId:'prj-0000000002'}),/scope/);
  assert.equal(f.calls.some(c=>c.method!=='GET'),false);
});

test('CLI wrapper validates hosted settings before network or writes',async()=>{
  const {provisionerFromSettings}=await import('../dist/services/provider-console.js');
  await assert.rejects(provisionerFromSettings({projectDir:'.',entrypoint:'test.yml',moduleSettings:{},env:{}}),/origin, API key and account ID/);
});


test('review enumerates replaced files and preserves unrelated remote files',async t=>{
  const f=await setup(t,[{fileId:'file-old',filename:'script.js',fileRole:'test_asset',uploadState:'ready',sha256Hex:'old'}, {fileId:'file-extra',filename:'other.csv',fileRole:'test_asset',uploadState:'ready',sha256Hex:'hash'}]);
  const preview=await previewBinding(f.client,f.input);
  assert.equal(preview.files.find(file=>file.filename==='script.js').action,'replace');
  assert.deepEqual(preview.untouchedRemote,['other.csv']);
  await applyBinding(f.client,f.input,preview,{approved:true,digest:preview.digest});
  const deleted=f.calls.filter(c=>c.method==='DELETE');
  assert.deepEqual(deleted.map(c=>c.url),['/v1/tests/tst-0000000001/files/file-old']);
});

test('noninteractive confirmation defaults to deny',async()=>{
  const {createConsoleConfirmation}=await import('../dist/services/provider-console.js');
  const confirm=createConsoleConfirmation();
  const out=process.stdout.write; process.stdout.write=()=>true;
  try {const response=await confirm.confirmBinding({hosted:{accountId:'a',projectId:'p',workspaceId:'w',testId:'t',cost:'unavailable',capacity:'unavailable',entitlement:'not-verified'},files:[],untouchedRemote:[],digest:'digest'});assert.equal(response.approved,false);} finally {process.stdout.write=out;}
});
