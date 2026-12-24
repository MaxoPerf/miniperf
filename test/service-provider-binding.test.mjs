// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {HostedClient} from '../dist/services/provider.js';
import {previewBinding,applyBinding} from '../dist/services/provider-binding.js';

async function setup(t, files=[]) {
  const dir=await mkdtemp(join(tmpdir(),'miniperf-bind-')); const calls=[]; let version=1, origin, dropCreate=false;
  await writeFile(join(dir,'test.yml'),'execution:\n- scenario: main\nscenarios:\n  main:\n    script: script.js\n');
  await writeFile(join(dir,'script.js'),'console.log(42)');
  const server=createServer(async(req,res)=>{
    const chunks=[];for await(const c of req) chunks.push(c);const body=Buffer.concat(chunks);
    calls.push({method:req.method,url:req.url,headers:req.headers,body});res.setHeader('content-type','application/json');
    if(req.url==='/v1/projects/prj-0000000001') res.end(JSON.stringify({id:'prj-0000000001',workspaceId:'ws-0000000001',version}));
    else if(req.method==='POST' && req.url==='/v1/tests') {if(dropCreate) {req.socket.destroy();return;} res.statusCode=201;res.end(JSON.stringify({testId:'tst-0000000001',name:'fresh'}));}
    else if(req.url==='/v1/tests/tst-0000000001') res.end(JSON.stringify({name:'sample',projectId:'prj-0000000001',workspaceId:'ws-0000000001',version}));
    else if(req.url==='/v1/tests/tst-0000000001/files' && req.method==='GET') res.end(JSON.stringify({files}));
    else if(req.url==='/v1/tests/tst-0000000001/files/initiate-upload') res.end(JSON.stringify({fileId:`file-${calls.length}`,uploadUrl:`${origin}/upload?signature=hidden`}));
    else if(req.url.startsWith('/upload?')) res.end('{}');
    else if(req.method==='PUT' && req.url.endsWith('/content')) {const {createHash}=await import('node:crypto'); const content=JSON.parse(body).content; res.end(JSON.stringify({fileId:'file-old',sha256Hex:createHash('sha256').update(content).digest('hex')}));}
    else if(req.url.endsWith('/complete-upload')) res.end('{}');
    else {res.statusCode=404;res.end('{}');}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));origin=`http://127.0.0.1:${server.address().port}`;
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));await rm(dir,{recursive:true,force:true});});
  return {dir,calls,version:v=>version=v,dropCreate:()=>dropCreate=true,client:new HostedClient({apiOrigin:origin,apiKey:'key',accountId:'acn-0000000001'}),input:{projectDir:dir,entrypoint:'test.yml',assets:['script.js'],testId:'tst-0000000001',expectedProjectId:'prj-0000000001',expectedWorkspaceId:'ws-0000000001'}};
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
  assert.equal(f.calls.some(c=>c.method==='DELETE'),false);
  assert.ok(f.calls.some(c=>c.method==='PUT' && c.url==='/v1/tests/tst-0000000001/files/file-old/content'));
});

test('noninteractive confirmation defaults to deny',async()=>{
  const {createConsoleConfirmation}=await import('../dist/services/provider-console.js');
  const confirm=createConsoleConfirmation();
  const out=process.stdout.write; process.stdout.write=()=>true;
  try {const response=await confirm.confirmBinding({hosted:{accountId:'a',projectId:'p',workspaceId:'w',testId:'t',cost:'unavailable',capacity:'unavailable',entitlement:'not-verified'},files:[],untouchedRemote:[],digest:'digest'});assert.equal(response.approved,false);} finally {process.stdout.write=out;}
});


test('unsafe replacement refuses all writes, even when other new files precede it',async t=>{
  const f=await setup(t,[{fileId:'file-old',filename:'script.js',fileRole:'entrypoint',uploadState:'ready',sha256Hex:'old'}]);
  const preview=await previewBinding(f.client,f.input);
  await assert.rejects(applyBinding(f.client,f.input,preview,{approved:true,digest:preview.digest}),/Cannot safely replace/);
  assert.equal(f.calls.some(c=>c.method!=='GET'),false);
});


test('fresh test creation requires explicit scope and content review and executes once',async t=>{
  const {FreshBinding}=await import('../dist/services/provider-binding.js');
  const f=await setup(t);
  const input={projectDir:f.dir,entrypoint:'test.yml',assets:['script.js'],projectId:'prj-0000000001',workspaceId:'ws-0000000001',name:'fresh',engineKind:'k6',loadProfile:{virtualUsers:1,agentCount:1,rampUpSeconds:0,durationSeconds:60},locationPlan:{managedRegions:['us-east-1']}};
  const binding=new FreshBinding(f.client,input), preview=await binding.preview();
  assert.equal(preview.cost,'unavailable'); assert.equal(f.calls.some(c=>c.method!=='GET'),false);
  const [a,b]=await Promise.all([binding.create(preview,{approved:true,digest:preview.digest}),binding.create(preview,{approved:true,digest:preview.digest})]);
  assert.equal(a,'tst-0000000001'); assert.equal(b,a);
  const creates=f.calls.filter(c=>c.method==='POST' && c.url==='/v1/tests');assert.equal(creates.length,1);
  assert.deepEqual(JSON.parse(creates[0].body),{projectId:input.projectId,name:'fresh',type:'single',authoringMode:'upload',engineKind:'k6',loadProfile:input.loadProfile,locationPlan:input.locationPlan});
  assert.equal(f.calls.some(c=>c.url==='/v1/runs'),false);
});
test('fresh review rejects modified local input or scope before creation',async t=>{
  const {FreshBinding}=await import('../dist/services/provider-binding.js');
  const f=await setup(t);
  const input={projectDir:f.dir,entrypoint:'test.yml',assets:['script.js'],projectId:'prj-0000000001',workspaceId:'ws-0000000001',name:'fresh',engineKind:'k6',loadProfile:{virtualUsers:1,agentCount:1,rampUpSeconds:0,durationSeconds:60},locationPlan:{managedRegions:['us-east-1']}};
  const binding=new FreshBinding(f.client,input), preview=await binding.preview();
  await writeFile(join(f.dir,'script.js'),'changed');
  await assert.rejects(binding.create(preview,{approved:true,digest:preview.digest}),/changed/);
  assert.equal(f.calls.some(c=>c.method==='POST'),false);
});


test('ambiguous create failure is never automatically retried',async t=>{
  const {FreshBinding}=await import('../dist/services/provider-binding.js');
  const f=await setup(t);f.dropCreate();
  const input={projectDir:f.dir,entrypoint:'test.yml',assets:['script.js'],projectId:'prj-0000000001',workspaceId:'ws-0000000001',name:'fresh',engineKind:'k6',loadProfile:{virtualUsers:1,agentCount:1,rampUpSeconds:0,durationSeconds:60},locationPlan:{managedRegions:['us-east-1']}};
  const binding=new FreshBinding(f.client,input), preview=await binding.preview(), approval={approved:true,digest:preview.digest};
  await assert.rejects(binding.create(preview,approval),/result is unknown/);
  await assert.rejects(binding.create(preview,approval),/result is unknown/);
  assert.equal(f.calls.filter(c=>c.method==='POST' && c.url==='/v1/tests').length,1);
  assert.equal(f.calls.some(c=>c.url==='/v1/runs'),false);
});

test('fresh lifecycle reports created test then requires separate approval before uploads and run',async t=>{
  const {createFreshBindingProvisioner}=await import('../dist/services/provider-binding.js');
  const f=await setup(t); let saved;
  const input={projectDir:f.dir,entrypoint:'test.yml',assets:['script.js'],projectId:'prj-0000000001',workspaceId:'ws-0000000001',name:'fresh',engineKind:'k6',loadProfile:{virtualUsers:1,agentCount:1,rampUpSeconds:0,durationSeconds:60},locationPlan:{managedRegions:['us-east-1']}};
  const instance=createFreshBindingProvisioner('maxoperf',input,{client:f.client,onTestCreated:id=>saved=id,confirmCreate:async p=>({approved:true,digest:p.digest}),confirmBinding:async p=>({approved:false,digest:p.digest}),confirmRun:async p=>({approved:true,digest:p.digest,idempotencyKey:'key'})});
  await instance.prepare(); await assert.rejects(instance.startup(),/confirmation/);
  assert.equal(saved,'tst-0000000001');
  assert.equal(f.calls.filter(c=>c.method==='POST' && c.url==='/v1/tests').length,1);
  assert.equal(f.calls.some(c=>c.url.includes('initiate-upload') || c.url==='/v1/runs'),false);
});

test('automatic preview follows shared includes, inline scripts and data sources once',async t=>{
  const f=await setup(t);
  await writeFile(join(f.dir,'test.yml'),'included-configs: [common.json, common.json]\nexecution:\n- scenario: {script: script.js}\n');
  await writeFile(join(f.dir,'common.json'),JSON.stringify({scenarios:{cart:{'data-sources':[{path:'values.yaml'}]}}}));
  // A data file can itself look like a config; the runner only discovers configuration includes.
  await writeFile(join(f.dir,'values.yaml'),'included-configs: [private.txt]\n');
  await writeFile(join(f.dir,'private.txt'),'unrelated');
  const input={...f.input,assets:undefined};
  const preview=await previewBinding(f.client,input);
  assert.deepEqual(preview.files.map(file=>file.filename),['test.yml','common.json','script.js','values.yaml']);
  await writeFile(join(f.dir,'values.yaml'),'changed data\n');
  await assert.rejects(applyBinding(f.client,input,preview,{approved:true,digest:preview.digest}),/changed/);
  assert.equal(f.calls.some(c=>c.method!=='GET'),false);
});
test('automatic preview identifies directory-dependent references before uploading',async t=>{
  const f=await setup(t);
  const {mkdir}=await import('node:fs/promises');
  await mkdir(join(f.dir,'nested'));
  await writeFile(join(f.dir,'nested','data.csv'),'n\n1');
  await writeFile(join(f.dir,'test.yml'),'scenarios: {cart: {data-sources: [nested/data.csv]}}');
  await assert.rejects(previewBinding(f.client,{...f.input,assets:undefined}),/cannot preserve reference nested\/data.csv/);
  assert.equal(f.calls.some(c=>c.method!=='GET'),false);
});
