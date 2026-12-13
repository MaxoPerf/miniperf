import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {execFile} from 'node:child_process';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {promisify} from 'node:util';
import {createCloudProvisioner} from '../dist/services/hosted.js';
import {discoverCloud} from '../dist/services/cloud-discovery.js';

const cli=resolve('dist/cli.js');
const accounts=[{id:1,name:'Primary'},{id:2,name:'Other'}];
const locations=[{id:'a-functional',title:'Functional',sandbox:true,purposes:{functional:true}},
  {id:'z-sandbox',title:'Load sandbox',sandbox:true},{id:'us-central1-a',title:'Central',sandbox:false}];
const workspaces=[{id:3,name:'Enabled',accountId:1,enabled:true},{id:4,name:'Disabled',accountId:1,enabled:false,locations:[{id:'hidden'}]},
  {id:5,name:'Other',accountId:2,enabled:true,locations:[{id:'harbor-private',title:'Private DC'}]}];
const project={id:6,name:'Project',workspaceId:3},saved={id:7,name:'Taurus Cloud Test',projectId:6};
function provider(path) {
  const u=new URL(path,'http://fixture'),q=u.searchParams;
  switch(u.pathname) {
    case '/api/v4/accounts':return {result:accounts};
    case '/api/v4/workspaces':return {result:workspaces.filter(w=>String(w.accountId)===q.get('accountId'))};
    case '/api/v4/workspaces/3':return {result:{...workspaces[0],locations}};
    case '/api/v4/user':return {result:{defaultProject:{accountId:1,workspaceId:3,id:6}}};
    case '/api/v4/projects/6':return {result:project};
    case '/api/v4/projects':return {result:[project]};
    case '/api/v4/tests/7':return {result:saved};
    case '/api/v4/tests':return Number(q.get('skip'))===0 ? {total:101,result:Array.from({length:100},(_,i)=>({id:i+100,name:'Other',projectId:6}))} : {total:101,result:[saved]};
    default:throw Error('Unexpected request '+path);
  }
}
async function fixture(t,respond=provider) {
  const dir=await mkdtemp(join(tmpdir(),'cloud-discovery-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const calls=[];
  const server=createServer((req,res)=>{
    calls.push([req.method,req.url,req.headers['x-api-key']]);
    try {assert.equal(req.method,'GET');res.end(JSON.stringify(respond(req.url)));}
    catch{res.statusCode=404;res.end('{}');}
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(r=>{server.close(r);server.closeAllConnections();}));
  const base={provisioning:'cloud',settings:{'artifacts-dir':'results',plugins:['missing-fixture-package']},
    modules:{blazemeter:{address:'http://127.0.0.1:'+server.address().port,token:'fixture-secret'},cloud:{}},
    execution:[{scenario:{requests:['http://127.0.0.1:'+server.address().port+'/MUST-NOT-RUN']}}],
    reporting:[{module:'blazemeter','test-id':7}],services:[{module:'shellexec',prepare:'touch unexpected'}]};
  const run=async (config,args=[])=>{
    await writeFile(join(dir,'run.json'),JSON.stringify(config));
    return promisify(execFile)(process.execPath,[cli,...args,'run.json'],{cwd:dir,env:{...process.env,HOME:dir},timeout:12000});
  };
  return {dir,base,calls,run};
}
test('locations CLI lists enabled workspace locations in order and exits before plugins, services, reports or workloads',async t=>{
  const {base,calls,dir,run}=await fixture(t);
  const out=await run(base,['-n','-q','-locations']);
  const log=out.stdout+out.stderr;
  assert.match(log,/a-functional\s+Functional[\s\S]*harbor-private\s+Private DC[\s\S]*us-central1-a\s+Central[\s\S]*z-sandbox/);
  assert.doesNotMatch(log,/hidden|fixture-secret|Remote run started|Detached/);
  assert.deepEqual(calls.map(x=>x[1]),['/api/v4/accounts','/api/v4/workspaces?accountId=1&enabled=true&limit=100&skip=0',
    '/api/v4/workspaces?accountId=2&enabled=true&limit=100&skip=0','/api/v4/workspaces/3']);
  assert.ok(calls.every(([method,,key])=>method==='GET' && key==='fixture-secret'));
  const count=calls.length;
  await assert.rejects(run(base,['-locations','-o','provisioning=local']),e=>e.code===1 && /read-only cloud/.test(e.stdout+e.stderr));
  assert.equal(calls.length,count);await assert.rejects(readFile(join(dir,'unexpected')),e=>e.code==='ENOENT');
});
test('read-only saved-test CLI discovers default and named scopes including paginated tests and default fallback',async t=>{
  const {base,calls,run}=await fixture(t);
  base.modules.cloud={'prepare-only':true};
  const source=await run(base); // loads the pinned built-in default location
  for(const output of [source.stdout,source.stderr]) assert.ok(!output.toLowerCase().includes(saved.name.toLowerCase()));
  assert.match(source.stdout+source.stderr,/account 1, workspace 3, project 6, test 7 .*default location us-central1-a/);
  assert.ok(calls.some(([,path])=>path==='/api/v4/tests?projectId=6&name=Taurus+Cloud+Test&limit=100&skip=100'));
  base.modules.cloud={...base.modules.cloud,account:'Primary',workspace:'Enabled',project:'Project',test:7,'default-location':'absent'};
  const named=await run(base,['-n']);
  assert.match(named.stdout+named.stderr,/default location z-sandbox/);
  assert.ok(calls.some(([,path])=>path==='/api/v4/projects?workspaceId=3&name=Project&limit=100&skip=0'));
  assert.ok(calls.every(([method])=>method==='GET'));
  assert.ok(!calls.some(([,path])=>/start|terminate/.test(path)));
});
test('preflight keeps the exact explicit lookup and renders the returned name on both CLI streams',async t=>{
  const wanted='Suite '+saved.name.toUpperCase();
  const {base,calls,run}=await fixture(t,path=>path.startsWith('/api/v4/tests?')
    ? {result:[{...saved,name:wanted}]} : provider(path));
  base.modules.cloud={'prepare-only':true,test:wanted};
  const {stdout,stderr}=await run(base);
  assert.ok(calls.some(([,path])=>new URL(path,'http://fixture').searchParams.get('name')===wanted));
  assert.match(stdout,/Suite \[external\] CLOUD TEST/);
  assert.ok(![stdout,stderr].some(out=>out.includes(wanted)));
  await assert.rejects(run(base,['--'+wanted]), error=>error.code===2 &&
    /Unknown option: --Suite \[external\] CLOUD TEST/.test(error.stderr) &&
    ![error.stdout,error.stderr].some(out=>out.includes(wanted)));
});
test('scope mismatches, missing objects and ambiguous names fail read-only preflight',async()=>{
  for(const [settings,pattern] of [[{account:'missing'},/No matching provider account/],
    [{workspace:4},/No matching provider workspace/],[{project:'missing'},/No matching provider project/],
    [{test:'absent'},/No matching provider test/]]) await assert.rejects(discoverCloud(async path=>provider(path),settings),pattern);
  await assert.rejects(discoverCloud(async path=>path==='/api/v4/tests/7'?{result:{...saved,projectId:17}}:provider(path),{test:7}),/outside the selected project/);
  await assert.rejects(discoverCloud(async path=>path.startsWith('/api/v4/tests?')?{result:[saved,{...saved,id:8}]}:provider(path),{}),/Ambiguous provider test/);
  await assert.rejects(discoverCloud(async path=>path.startsWith('/api/v4/workspaces?')?{result:[]}:provider(path),{'dump-locations':true}),/no active workspaces/);
});
test('saved test links and the first sorted eligible location preserve scope',async()=>{
  const read=async path=>path==='/api/v4/workspaces/3' ? {result:{...workspaces[0],locations:[
    {id:'z-last',title:'Last',sandbox:false},{id:'a-first',title:'First',sandbox:false}]}} : provider(path);
  const link='https://a.blazemeter.com/app/#/accounts/1/workspaces/3/projects/6/tests/7';
  assert.match(await discoverCloud(read,{test:link}),/account 1, workspace 3, project 6, test 7 .*default location a-first/);
  await assert.rejects(discoverCloud(read,{test:link,account:2}),/Conflicting provider scope/);
  await assert.rejects(discoverCloud(read,{test:7,'test-id':8}),/Conflicting provider test selectors/);
});

test('cloud provisioner factories also expose a read-only lifecycle for location dumps',async t=>{
  const {base,calls}=await fixture(t),seen=[];
  const cloud=createCloudProvisioner({hasLocalExecutions:true},{...base.modules.blazemeter,dumpLocations:true,testId:7},
    {explicitHosted:true,output:text=>seen.push(text)});
  await cloud.prepare();await cloud.startup?.();assert.equal(await cloud.check(),true);await cloud.shutdown?.();
  assert.ok(calls.length>0 && calls.every(([method])=>method==='GET'));assert.match(seen[0],/harbor-private/);
});

test('locations CLI exits one after its GETs when no workspace is enabled',async t=>{
  const {base,calls,run}=await fixture(t,path=>path.startsWith('/api/v4/workspaces?')?{result:[]}:provider(path));
  await assert.rejects(run(base,['-n','-locations']),e=>e.code===1 && /no active workspaces/.test(e.stdout+e.stderr));
  assert.deepEqual(calls.map(x=>x[1]),['/api/v4/accounts','/api/v4/workspaces?accountId=1&enabled=true&limit=100&skip=0',
    '/api/v4/workspaces?accountId=2&enabled=true&limit=100&skip=0']);
});

test('copied provider tabs use ID lookup without forwarding their suffix or defaulting scope',async t=>{
  const {base,calls,run}=await fixture(t);
  const link='https://a.blazemeter.com/app/#/accounts/01/workspaces/3/projects/6/tests/007';
  base.modules.cloud={'prepare-only':true,account:1,test:link+'/history/details?filter=private-tab#summary'};
  const {stdout,stderr}=await run(base);
  assert.match(stdout+stderr,/account 1, workspace 3, project 6, test 7 /);
  assert.doesNotMatch(stdout+stderr,/private-tab/);
  assert.ok(calls.some(([,path])=>path==='/api/v4/tests/7'));
  assert.ok(calls.every(([method,path])=>method==='GET' && !/private-tab|tests\?|user$/.test(path)));
  for(const tail of ['/','?view=history','#summary','/history/details/']){
    assert.match(await discoverCloud(async path=>provider(path),{test:link+tail}),/test 7 /);
  }
  await assert.rejects(discoverCloud(async path=>provider(path),{test:link+'/report?id=1',workspace:5}),/Conflicting provider scope/);
});

test('shared provider options and a renamed built-in keep preflight read-only',async t=>{
  const {base,calls,run}=await fixture(t);
  base.provisioning='selected';
  base.modules.selected={class:'bzt.modules.blazemeter.CloudProvisioning',testId:7};
  base.modules.blazemeter.prepareOnly=true;
  const {stdout,stderr}=await run(base);
  assert.match(stdout+stderr,/project 6, test 7 /);
  assert.ok(calls.some(([,path])=>path==='/api/v4/tests/7'));
  assert.ok(calls.every(([method])=>method==='GET'));
});
