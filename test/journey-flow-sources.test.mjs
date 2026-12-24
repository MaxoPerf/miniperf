// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,readdir} from 'node:fs/promises';
import {execFile,execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {promisify} from 'node:util';
import {parse} from 'yaml';
import * as sdk from '@maxoperf/miniperf';
import {readProject} from '../dist/journey/project.js';

async function temp(t){
  const root=await mkdtemp(join(tmpdir(),'flow-src-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  return root;
}
async function write(root,files){
  for(const [name,body] of Object.entries(files)){
    await mkdir(join(root,name,'..'),{recursive:true});
    await writeFile(join(root,name),body);
  }
}
async function project(t,ref,sources){
  const root=await temp(t),cache=await temp(t);
  process.env.MINIPERF_FLOW_CACHE=cache;
  await write(root,{'miniperf.yaml':'scenarios: {main: {steps: [{use: "'+ref+'"}]}}\n','flow-sources.yaml':JSON.stringify({version:1,sources})});
  return {root,cache,file:join(root,'miniperf.yaml')};
}
// fetch, review, pin, then replay with sources, cache and declarations gone
async function pinAndReplay({root,cache,file},offlineCheck,options={}){
  const fetched=await sdk.fetchFlowSources(file,'main',options);
  const again=await sdk.fetchFlowSources(file,'main',{offline:true});
  assert.deepEqual(again.files,fetched.files);
  assert.equal(again.acquired,0);
  await offlineCheck?.();
  assert.throws(()=>sdk.planJourney(file),/Missing immutable pin/);
  const review=sdk.previewFlowSnapshot(file,'main');
  await sdk.pinJourneyFlows(file,'main',review.revision);
  await rm(cache,{recursive:true,force:true});
  await rm(join(root,'flow-sources.yaml'));
  return readProject(file).plans[0];
}
const git=(cwd,...args)=>execFileSync('git',['-c','user.name=speedy-develop','-c','user.email=dev@example.test',...args],{cwd,encoding:'utf8'}).trim();

test('git sources are fetched by commit, stay at that commit and replay offline',async t=>{
  const repo=await temp(t);
  git(repo,'init','-q');
  await write(repo,{'flows/login.yaml':'steps: [{use: form}]','flows/form.yaml':'steps: [{ai: "Click #first"}]'});
  git(repo,'add','.');git(repo,'commit','-qm','one');
  const sha=git(repo,'rev-parse','HEAD');
  await write(repo,{'flows/form.yaml':'steps: [{ai: "Click #second"}]'});
  git(repo,'commit','-qam','two');
  const p=await project(t,'git://shared@'+sha+'/flows/login.yaml',{shared:{git:'file://'+repo}});
  const plan=await pinAndReplay(p,()=>rm(repo,{recursive:true}));
  assert.match(JSON.stringify(plan.steps),/#first/);
});

test('git rejects mutable revisions, option-like and credential URLs, traversal and symlinks',async t=>{
  const repo=await temp(t);
  git(repo,'init','-q');
  await write(repo,{'flows/a.yaml':'steps: [{ai: "Click #a"}]'});
  execFileSync('ln',['-s','a.yaml',join(repo,'flows/link.yaml')]);
  git(repo,'add','.');git(repo,'commit','-qm','one');
  const sha=git(repo,'rev-parse','HEAD');
  const fails=async(ref,url,message)=>{
    const {file}=await project(t,ref,{s:{git:url}});
    await assert.rejects(sdk.fetchFlowSources(file,'main'),error=>{
      assert.doesNotMatch(error.message,/hunter2/);
      return message.test(error.message);
    });
  };
  await fails('git://s@main/flows/a.yaml','file://'+repo,/40/);
  await fails('git://s@'+sha+'/flows/a.yaml','--upload-pack=touch /tmp/x',/https, ssh or file/);
  await fails('git://s@'+sha+'/flows/a.yaml','ext::sh -c id',/https, ssh or file/);
  await fails('git://s@'+sha+'/flows/a.yaml','https://user:hunter2@example.test/r.git',/credentials/);
  await fails('git://s@'+sha+'/flows/../a.yaml','file://'+repo,/path/);
  await fails('git://s@'+sha+'/flows/link.yaml','file://'+repo,/regular file/);
  await fails('git://other@'+sha+'/flows/a.yaml','file://'+repo,/flow-sources/);
});

async function server(t,routes){
  const seen=[];
  const http=createServer((req,res)=>{
    seen.push({url:req.url,auth:req.headers.authorization,account:req.headers['x-account-id']});
    const body=routes[req.url];
    if(body===undefined){res.writeHead(404).end();return;}
    res.writeHead(200,{'content-type':Buffer.isBuffer(body)?'application/octet-stream':'application/json'});
    res.end(Buffer.isBuffer(body)?body:JSON.stringify(body));
  });
  await new Promise(done=>http.listen(0,'127.0.0.1',done));
  t.after(()=>{http.closeAllConnections();http.close();});
  return {origin:'http://127.0.0.1:'+http.address().port,seen};
}

test('packages are pinned by version and integrity without running lifecycle scripts',async t=>{
  const dir=await temp(t);
  await write(dir,{'package.json':JSON.stringify({name:'@acme/flows',version:'1.2.3',scripts:{prepack:'exit 1',install:'exit 1'}}),
    'flows/login.yaml':'steps: [{ai: "Click #packaged"}]'});
  execFileSync('npm',['pack','--ignore-scripts','--silent'],{cwd:dir});
  const tarball=await readFile(join(dir,'acme-flows-1.2.3.tgz'));
  const integrity='sha512-'+createHash('sha512').update(tarball).digest('base64');
  const routes={};
  const {origin}=await server(t,routes);
  routes['/@acme%2fflows/1.2.3']={dist:{tarball:origin+'/flows.tgz',integrity}};
  routes['/flows.tgz']=tarball;
  const ref='package://catalog@1.2.3/flows/login.yaml';
  const bad=await project(t,ref,{catalog:{npm:'@acme/flows',registry:origin,integrity:{'1.2.3':'sha512-'+'A'.repeat(86)+'=='}}});
  await assert.rejects(sdk.fetchFlowSources(bad.file,'main'),/integrity/);
  const missing=await project(t,ref,{catalog:{npm:'@acme/flows',registry:origin,integrity:{}}});
  await assert.rejects(sdk.fetchFlowSources(missing.file,'main'),/integrity/);
  const p=await project(t,ref,{catalog:{npm:'@acme/flows',registry:origin,integrity:{'1.2.3':integrity}}});
  await assert.rejects(sdk.fetchFlowSources(p.file,'main',{offline:true}),/offline/i);
  const plan=await pinAndReplay(p);
  assert.match(JSON.stringify(plan.steps),/#packaged/);
});

// feature: cliFlags/allow-token
test('workspace flow versions and their nested pins are acquired with a bearer token',async t=>{
  const base='/v1/workspaces/wsp_1/flows';
  const routes={
    [base+'?q=login&pageSize=200']:{items:[{id:'flw-1',name:'login'}],total:1},
    [base+'/flw-1/versions/3']:{version:3,flowId:'flw-1',
      source:[{lineId:'a',text:'Use form with WHO=${USER}'}],
      params:[{name:'USER',kind:'literal',required:false,default:{kind:'literal',text:'reader'}}],
      flowPins:[{flowId:'flw-2',name:'form',version:2}]},
    [base+'?q=form&pageSize=200']:{items:[{id:'flw-2',name:'form'}],total:1},
    [base+'/flw-2/versions/2']:{version:2,flowId:'flw-2',source:[{lineId:'b',text:'Click Buy for ${WHO}'}],
      params:[{name:'WHO',kind:'literal',required:true}],flowPins:[]},
  };
  const {origin,seen}=await server(t,routes);
  const p=await project(t,'maxoperf://team@3/flows/login.yaml',
    {team:{maxoperf:origin,account:'acc_1',workspace:'wsp_1',tokenEnv:'FLOW_TEST_TOKEN'}});
  delete process.env.FLOW_TEST_TOKEN;
  await assert.rejects(sdk.fetchFlowSources(p.file,'main'),/FLOW_TEST_TOKEN/);
  process.env.FLOW_TEST_TOKEN='secret-token';
  // The project file alone cannot send an environment variable anywhere.
  await assert.rejects(sdk.fetchFlowSources(p.file,'main'),/--allow-token/);
  await assert.rejects(sdk.fetchFlowSources(p.file,'main',{tokens:{FLOW_TEST_TOKEN:'https://other.test'}}),/--allow-token/);
  assert.equal(seen.length,0);
  const cli=await promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'project','fetch-flows',p.file,'--scenario','main','--allow-token','FLOW_TEST_TOKEN='+origin,'--json'],{env:process.env});
  assert.doesNotMatch(cli.stdout+cli.stderr,/secret-token|Click Buy/);
  assert.ok(seen.every(r=>r.auth==='Bearer secret-token'&&r.account==='acc_1'));
  for(const name of await readdir(p.cache,{recursive:true}))
    assert.doesNotMatch(await readFile(join(p.cache,name),'utf8').catch(()=>''),/secret-token/);
  // The downloaded parent embeds its local alias in the child URI. Reusing the
  // same server and workspace in another checkout must not import that alias.
  const second=await project(t,'maxoperf://other@3/flows/login.yaml',
    {other:{maxoperf:origin,account:'acc_1',workspace:'wsp_1',tokenEnv:'FLOW_TEST_TOKEN'}});
  process.env.MINIPERF_FLOW_CACHE=p.cache;
  const fetched=await sdk.fetchFlowSources(second.file,'main',{tokens:{FLOW_TEST_TOKEN:origin}});
  assert.deepEqual(fetched.files.map(file=>file.path),['maxoperf://other@2/flows/form.yaml','maxoperf://other@3/flows/login.yaml']);
  const plan=await pinAndReplay(p);
  assert.match(JSON.stringify(plan.steps),/Click Buy for reader/);
  assert.deepEqual(plan.resolution[0].source.calls,['maxoperf://team@3/flows/login.yaml','maxoperf://team@2/flows/form.yaml']);
});

test('imported MaxoPerf lines keep literal quotes and normalize onrun without erasing Auto',async()=>{
  const {importAIEditorLines,importAIInstructions}=await import('../dist/journey/import-ai.js');
  const step=rows=>parse(importAIEditorLines(rows).yaml).scenarios.main.steps[0].steps;
  const [called,automatic,inherited]=step([
    {lineId:'a',text:'Use open with PATH="C:\\temp", DIR="C:\\Users", TOKEN=secret:READER',executionMode:'onrun'},
    {lineId:'b',text:'Use open',executionMode:'auto'},
    {lineId:'c',text:'Use open'},
  ]);
  assert.deepEqual(called.with,{PATH:'C:\\temp',DIR:'C:\\Users',TOKEN:'${secret.READER}'});
  assert.equal(called.mode,'compile-on-run');
  assert.equal(automatic.mode,'auto');
  assert.equal(inherited.mode,undefined);
  assert.equal(parse(importAIInstructions('@onrun Use open with A="x, y"').yaml).scenarios.main.steps[0].steps[0].mode,'compile-on-run');
  assert.equal(step([{lineId:'a',text:'Click Buy',executionMode:'onrun'}])[0].ai.mode,'compile-on-run');
  assert.equal(parse(importAIInstructions('@onrun Click Buy').yaml).scenarios.main.steps[0].steps[0].ai.mode,'compile-on-run');
  assert.throws(()=>importAIInstructions('Use open with A="x'),/flow name and arguments/);
});

// feature: cliFlags/check-updates
test('workspace flows keep their default mode and report newer versions',async t=>{
  const base='/v1/workspaces/wsp_1/flows';
  const item=(id,name,compileMode)=>({id,name,compileMode,latestVersion:1});
  const flow=(source,flowPins=[])=>({source:source.map((text,i)=>({lineId:'l'+i,text})),params:[],flowPins});
  const login=item('flw-1','login','runtime'),form=item('flw-2','form','onrun');
  const routes={
    [base+'?q=login&pageSize=200']:{items:[login]},
    [base+'/flw-1/versions/1']:{...flow(['Click Sign in','Verify the name','Use form'],[{flowId:'flw-2',name:'form',version:1}]),compileMode:'runtime'},
    [base+'?q=form&pageSize=200']:{items:[form]},
    [base+'/flw-2/versions/1']:{...flow(['Click Buy']),compileMode:'onrun'},
  };
  const {origin}=await server(t,routes);
  const p=await project(t,'maxoperf://team@1/flows/login.yaml',
    {team:{maxoperf:origin,account:'acc_1',workspace:'wsp_1',tokenEnv:'FLOW_TEST_TOKEN'}});
  process.env.FLOW_TEST_TOKEN='secret-token';
  const tokens={FLOW_TEST_TOKEN:origin};
  const current=await sdk.fetchFlowSources(p.file,'main',{tokens,checkUpdates:true});
  assert.deepEqual(current.updates,[]);
  const cli=await promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'project','fetch-flows',p.file,'--scenario','main','--check-updates','--allow-token','FLOW_TEST_TOKEN='+origin,'--json'],{env:process.env});
  assert.deepEqual(JSON.parse(cli.stdout).updates,[]);
  const modes=sdk.fetchFlowSources(p.file,'main',{offline:true,checkUpdates:true});
  await assert.rejects(modes,/--offline/);
  login.latestVersion=3;
  form.compileMode='compiled';
  const {updates}=await sdk.fetchFlowSources(p.file,'main',{tokens,checkUpdates:true});
  assert.deepEqual(updates,[
    {path:'maxoperf://team@1/flows/form.yaml',pinned:1,latest:1,mode:'compiled'},
    {path:'maxoperf://team@1/flows/login.yaml',pinned:1,latest:3},
  ]);
  delete routes[base+'?q=form&pageSize=200'];
  routes[base+'?q=form&pageSize=200']={items:[]};
  const gone=await sdk.fetchFlowSources(p.file,'main',{tokens,checkUpdates:true});
  assert.deepEqual(gone.updates[0],{path:'maxoperf://team@1/flows/form.yaml',pinned:1,deleted:true});
  const review=sdk.previewFlowSnapshot(p.file,'main');
  await sdk.pinJourneyFlows(p.file,'main',review.revision);
  const {resolution}=readProject(p.file).plans[0];
  // Requested runtime remains active for the line and the nested flow keeps its default.
  assert.deepEqual(resolution.map(item=>item.mode),['runtime','runtime','compile-on-run']);
  for(const [mode,message] of [['runtime',/Cannot infer a safe runtime action/],['later',/does not know/]]){
    routes[base+'?q=typed&pageSize=200']={items:[item('flw-3','typed',mode)]};
    routes[base+'/flw-3/versions/1']={...flow(['Type reader into Name']),compileMode:mode};
    const bad=await project(t,'maxoperf://team@1/flows/typed.yaml',
      {team:{maxoperf:origin,account:'acc_1',workspace:'wsp_1',tokenEnv:'FLOW_TEST_TOKEN'}});
    await assert.rejects(sdk.fetchFlowSources(bad.file,'main',{tokens}),message);
  }
});

test('workspace acquisition binds the immutable version default and rejects a mutable-only default',async t=>{
  const base='/v1/workspaces/wsp_1/flows';
  const summary={id:'flw-1',name:'login',compileMode:'runtime'};
  const revision={params:[],source:[{lineId:'a',text:'Click Buy'}],flowPins:[],compileMode:'auto'};
  const routes={[base+'?q=login&pageSize=200']:{items:[summary]},[base+'/flw-1/versions/1']:revision};
  const {origin}=await server(t,routes);
  process.env.FLOW_TEST_TOKEN='secret-token';
  const options={tokens:{FLOW_TEST_TOKEN:origin}};
  const declaration={team:{maxoperf:origin,account:'acc_1',workspace:'wsp_1',tokenEnv:'FLOW_TEST_TOKEN'}};
  const p=await project(t,'maxoperf://team@1/flows/login.yaml',declaration);
  await sdk.fetchFlowSources(p.file,'main',options);
  const review=sdk.previewFlowSnapshot(p.file,'main');
  await sdk.pinJourneyFlows(p.file,'main',review.revision);
  assert.equal(readProject(p.file).plans[0].resolution[0].mode,'auto');
  summary.compileMode='compiled';
  assert.equal(readProject(p.file).plans[0].resolution[0].mode,'auto');
  const next=await project(t,'maxoperf://team@2/flows/login.yaml',declaration);
  routes[base+'/flw-1/versions/2']={...revision,compileMode:'compiled'};
  await sdk.fetchFlowSources(next.file,'main',options);
  const nextReview=sdk.previewFlowSnapshot(next.file,'main');
  await assert.rejects(sdk.pinJourneyFlows(next.file,'main',review.revision),/revision changed/i);
  await sdk.pinJourneyFlows(next.file,'main',nextReview.revision);
  assert.equal(readProject(next.file).plans[0].resolution[0].mode,'compiled');
  assert.equal(readProject(p.file).plans[0].resolution[0].mode,'auto');
  delete revision.compileMode;
  const q=await project(t,'maxoperf://team@3/flows/login.yaml',declaration);
  routes[base+'/flw-1/versions/3']=revision;
  await assert.rejects(sdk.fetchFlowSources(q.file,'main',options),/unversioned default mode/);
  revision.compileMode=null;
  await assert.rejects(sdk.fetchFlowSources(q.file,'main',options),/Re-save/);
});

// One workspace flow at version 1, plus any child flows it calls, fetched, pinned and planned.
async function workspaceModes(t,flows){
  const base='/v1/workspaces/wsp_1/flows',routes={};
  const names=Object.keys(flows);
  for(const [index,name] of names.entries()){
    const {compileMode,source}=flows[name];
    routes[base+'?q='+name+'&pageSize=200']={items:[{id:'flw-'+index,name,compileMode}]};
    routes[base+'/flw-'+index+'/versions/1']={params:[],compileMode,
      source:source.map((line,i)=>({lineId:name+i,...(typeof line==='string'?{text:line}:line)})),
      flowPins:names.map((child,i)=>({flowId:'flw-'+i,name:child,version:1}))};
  }
  const {origin}=await server(t,routes);
  const p=await project(t,'maxoperf://team@1/flows/'+names[0]+'.yaml',
    {team:{maxoperf:origin,account:'acc_1',workspace:'wsp_1',tokenEnv:'FLOW_TEST_TOKEN'}});
  process.env.FLOW_TEST_TOKEN='secret-token';
  await sdk.fetchFlowSources(p.file,'main',{tokens:{FLOW_TEST_TOKEN:origin}});
  const review=sdk.previewFlowSnapshot(p.file,'main');
  await sdk.pinJourneyFlows(p.file,'main',review.revision);
  const plan=readProject(p.file).plans[0];
  return {modes:plan.resolution.map(item=>item.mode),actions:plan.steps.map(step=>step.ai.action)};
}
const pinned={text:'Click Buy',pin:[{by:'css',value:'#buy'}]};

test('a pinned workspace line can be fetched under every default mode and an @onrun Use',async t=>{
  for(const [compileMode,mode] of [['compiled','compiled'],['onrun','compile-on-run'],['runtime','runtime']])
    assert.deepEqual((await workspaceModes(t,{buy:{compileMode,source:[pinned]}})).modes,[mode]);
  const nested=await workspaceModes(t,{
    parent:{compileMode:'compiled',source:[{text:'Use child',executionMode:'onrun'}]},
    child:{compileMode:'compiled',source:[pinned,'Click Pay']},
  });
  assert.deepEqual(nested.modes,['compile-on-run','compile-on-run']);
});

test('a versioned workspace retains its reviewed runtime Click line',async t=>{
  const snapshot=await workspaceModes(t,{buy:{compileMode:'runtime',source:['Click Buy']}});
  assert.deepEqual(snapshot.actions,['act']);
});

test('a workspace Check line never turns into a text assertion on its own',async t=>{
  const lines=['Click Buy','Check Remember me','Type reader into Name','Verify the total'];
  await assert.rejects(workspaceModes(t,{buy:{compileMode:'runtime',source:lines}}),
    /Cannot infer a safe runtime action/);
  await assert.rejects(workspaceModes(t,{
    parent:{compileMode:'compiled',source:[{text:'Use child',executionMode:'runtime'}]},
    child:{compileMode:'compiled',source:lines},
  }),/Cannot infer a safe runtime action/);
});

test('a workspace line stored as skipped is omitted, as MaxoPerf omits it',async t=>{
  const {actions}=await workspaceModes(t,{buy:{compileMode:'compiled',source:[{text:'Click Buy',pin:[{by:'css',value:'#buy'}]},{text:'Click Pay',skip:true},{text:'Click Done',skip:false}]}});
  assert.equal(actions.length,2);
  await assert.rejects(workspaceModes(t,{all:{compileMode:'compiled',source:[{text:'Click Pay',skip:true}]}}),/no active lines/);
});

// Bug: a substring search could hide a workspace flow after the first page.
// Fix: fetch and update checks use the same complete, exact-name lookup.
test('a later workspace page supplies the exact flow and its updates',async t=>{
  const base='/v1/workspaces/wsp_1/flows',query=base+'?q=login&pageSize=200';
  const first=Array.from({length:200},(_,i)=>({id:'flw-'+i,name:'a'+i+' login'}));
  const match={id:'flw-target',name:'Login',latestVersion:1};
  const routes={
    [query]:{items:first,total:201},
    [query+'&page=2']:{items:[match],total:201},
    [base+'/flw-target/versions/1']:{flowId:match.id,version:1,source:[{lineId:'a',text:'Click Buy'}],params:[],flowPins:[]},
  };
  const {origin}=await server(t,routes);
  const p=await project(t,'maxoperf://team@1/flows/login.yaml',
    {team:{maxoperf:origin,account:'acc_1',workspace:'wsp_1',tokenEnv:'FLOW_TEST_TOKEN'}});
  process.env.FLOW_TEST_TOKEN='secret-token';
  const tokens={FLOW_TEST_TOKEN:origin};
  await sdk.fetchFlowSources(p.file,'main',{tokens});
  match.latestVersion=2;
  const {stdout}=await promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'project','fetch-flows',p.file,'--scenario','main','--check-updates','--allow-token','FLOW_TEST_TOKEN='+origin,'--json']);
  assert.deepEqual(JSON.parse(stdout).updates,[{path:'maxoperf://team@1/flows/login.yaml',pinned:1,latest:2}]);
  match.id='flw-new';
  await assert.rejects(sdk.fetchFlowSources(p.file,'main',{tokens,checkUpdates:true}),/workspace flow identity/i);
  for(const broken of [{}, {items:[],total:201}, {items:[match],total:'bad'}]){
    routes[query+'&page=2']=broken;
    await assert.rejects(sdk.fetchFlowSources(p.file,'main',{tokens,checkUpdates:true}),/workspace flow list/i);
  }
  routes[query+'&page=2']={items:[first[0]],total:201};
  await assert.rejects(sdk.fetchFlowSources(p.file,'main',{tokens,checkUpdates:true}),/incomplete workspace flow list/i);
  // The target may be on another page. Missing total cannot establish deletion.
  routes[query]={items:first};
  await assert.rejects(sdk.fetchFlowSources(p.file,'main',{tokens,checkUpdates:true}),/incomplete workspace flow list/i);
});

// Bug: the same path could name a different server revision or a recreated child flow.
// Fix: compare version and flow identities before accepting a workspace dependency.
test('workspace fetch refuses mismatched versions and reused names in nested pins',async t=>{
  const base='/v1/workspaces/wsp_1/flows';
  const parent={flowId:'flw-1',version:1,source:[{lineId:'a',text:'Use form'}],params:[],
    flowPins:[{flowId:'flw-2',flowVersionId:'flv-2',name:'form',version:1}]};
  const child={flowId:'flw-2',id:'flv-2',version:1,source:[{lineId:'b',text:'Click Buy'}],params:[],flowPins:[]};
  const routes={
    [base+'?q=login&pageSize=200']:{items:[{id:parent.flowId,name:'login'}],total:1},
    [base+'/flw-1/versions/1']:parent,
    [base+'?q=form&pageSize=200']:{items:[{id:child.flowId,name:'form'}],total:1},
    [base+'/flw-2/versions/1']:child,
  };
  const {origin}=await server(t,routes);
  process.env.FLOW_TEST_TOKEN='secret-token';
  const tokens={FLOW_TEST_TOKEN:origin};
  for(const change of [{version:2},{flowId:'flw-3'},{id:'flv-3'},{id:undefined}]){
    const p=await project(t,'maxoperf://team@1/flows/login.yaml',
      {team:{maxoperf:origin,account:'acc_1',workspace:'wsp_1',tokenEnv:'FLOW_TEST_TOKEN'}});
    const reply={...child,...change};
    routes[base+'?q=form&pageSize=200'].items[0].id=reply.flowId;
    routes[base+'/'+reply.flowId+'/versions/1']=reply;
    await assert.rejects(sdk.fetchFlowSources(p.file,'main',{tokens}),/workspace flow identity/i);
    await assert.rejects(sdk.fetchFlowSources(p.file,'main',{offline:true}),/not cached|workspace flow identity/i);
  }
});

// Bug: sibling Use lines imported whichever version of a child appeared first.
// Fix: source.lineId identifies the call, while source.flow.lineId belongs to the child.
test('sibling workspace calls follow their own immutable version in either pin order',async t=>{
  const base='/v1/workspaces/wsp_1/flows';
  const pin=version=>({flowId:'flw-form',flowVersionId:'flv-'+version,name:'form',version});
  const marker=(lineId,version,depth=0)=>({action:'click',source:{lineId,text:'Use form',
    flow:{...pin(version),depth,lineId:'inside-form'}}});
  const parent={id:'flv-login',flowId:'flw-login',version:1,
    source:[{lineId:'a',text:'Use form'},{lineId:'b',text:'Use form'}],params:[],
    steps:[{action:'if',then:[marker('a',1),marker('a',1),marker('a',2,1)],else:[{action:'repeat',do:[marker('b',2)]}]}]};
  const child=version=>({flowId:'flw-form',version,id:'flv-'+version,source:[{lineId:'inside-form',text:'Click version '+version}],params:[],flowPins:[]});
  const routes={
    [base+'?q=login&pageSize=200']:{items:[{id:parent.flowId,name:'login'}],total:1},
    [base+'?q=form&pageSize=200']:{items:[{id:'flw-form',name:'form'}],total:1},
    [base+'/flw-login/versions/1']:parent,
    [base+'/flw-form/versions/1']:child(1),
    [base+'/flw-form/versions/2']:child(2),
  };
  const {origin}=await server(t,routes);
  const fixture=()=>project(t,'maxoperf://team@1/flows/login.yaml',
    {team:{maxoperf:origin,account:'acc_1',workspace:'wsp_1',tokenEnv:'FLOW_TEST_TOKEN'}});
  process.env.FLOW_TEST_TOKEN='secret-token';
  const tokens={FLOW_TEST_TOKEN:origin};
  for(const order of [[1,2],[2,1]]){
    parent.flowPins=order.map(pin);
    const plan=await pinAndReplay(await fixture(),undefined,{tokens});
    assert.deepEqual(plan.resolution.map(row=>row.source.calls.at(-1)),[
      'maxoperf://team@1/flows/form.yaml','maxoperf://team@2/flows/form.yaml']);
    assert.deepEqual(plan.steps.map(step=>step.ai.instruction),['Click version 1','Click version 2']);
  }
  for(const bad of [[],[marker('a',1),marker('b',2,1)],[marker('a',1),marker('a',2),marker('b',2)],
    [marker('a',3),marker('b',2)]]){
    parent.steps=bad;
    const {file}=await fixture();
    await assert.rejects(sdk.fetchFlowSources(file,'main',{tokens}),/ambiguous|invalid workspace flow pin/i);
  }

  parent.source=[{lineId:'gate',text:'If ready?:',executionMode:'runtime'},
    {lineId:'a',text:'Use form',depth:1},{lineId:'fallback',text:'Otherwise:'},{lineId:'b',text:'Use form',depth:1}];
  const gate={action:'if',condition:{ai:'ready?'},then:[{action:'loop',do:[marker('a',1)]}],
    else:[{action:'foreach',do:[{action:'loopOverData',do:[marker('b',2)]}]}]};
  const choice={switch:{ai:'Status?'},cases:{ready:[marker('a',1)],
    pending:[{while:{ai:'More?'},maxAttempts:2,timeout:'1s',steps:[marker('b',2)]}]}};
  for(const root of [gate,choice]){
    parent.steps=[root];
    const plan=await pinAndReplay(await fixture(),undefined,{tokens});
    const [branch]=plan.steps;
    assert.deepEqual(branch.if,{ai:'ready?',mode:'runtime',modeSource:'ai'});
    assert.deepEqual([branch.then[0].ai.instruction,branch.else[0].ai.instruction],['Click version 1','Click version 2']);
  }
  // A stale marker in the other arm must never fall back to a unique name.
  parent.flowPins=[pin(1)];
  parent.steps=[gate];
  await assert.rejects(sdk.fetchFlowSources((await fixture()).file,'main',{tokens}),/invalid workspace flow pin/i);
});

test('source line identity wins when two workspace flows exchange names',async t=>{
  const base='/v1/workspaces/wsp_1/flows';
  const pin=(name,n)=>({flowId:'flw-'+n,flowVersionId:'flv-'+n,name,version:1});
  const first=pin('second',1),second=pin('first',2);
  const marker=(lineId,child)=>({action:'click',source:{lineId,text:'Use '+lineId,
    flow:{...child,depth:0,lineId:'inside'}}});
  const parent={id:'flv-login',flowId:'flw-login',version:1,params:[],
    source:[{lineId:'first',text:'Use first'},{lineId:'second',text:'Use second'}],
    steps:[marker('first',first),marker('second',{...second,name:'second'})],flowPins:[second,first]};
  const routes={
    [base+'?q=login&pageSize=200']:{items:[{id:parent.flowId,name:'login'}],total:1},
    [base+'/flw-login/versions/1']:parent,
  };
  for(const entry of [first,second]){
    routes[base+'?q='+entry.name+'&pageSize=200']={items:[{id:entry.flowId,name:entry.name}],total:1};
    routes[base+'/'+entry.flowId+'/versions/1']={id:entry.flowVersionId,flowId:entry.flowId,version:1,
      source:[{lineId:'inside',text:'Click '+entry.flowId}],params:[],flowPins:[]};
  }
  const {origin}=await server(t,routes);
  const p=await project(t,'maxoperf://team@1/flows/login.yaml',
    {team:{maxoperf:origin,account:'acc_1',workspace:'wsp_1',tokenEnv:'FLOW_TEST_TOKEN'}});
  process.env.FLOW_TEST_TOKEN='secret-token';
  const plan=await pinAndReplay(p,undefined,{tokens:{FLOW_TEST_TOKEN:origin}});
  assert.deepEqual(plan.steps.map(step=>step.ai.instruction),['Click flw-1','Click flw-2']);
  // The list can retain a deleted child with the active replacement's name and version.
  first.name=second.name;
  const ambiguous=await project(t,'maxoperf://team@1/flows/login.yaml',
    {team:{maxoperf:origin,account:'acc_1',workspace:'wsp_1',tokenEnv:'FLOW_TEST_TOKEN'}});
  await assert.rejects(sdk.fetchFlowSources(ambiguous.file,'main',{tokens:{FLOW_TEST_TOKEN:origin}}),/ambiguous workspace flow pin/i);
});

// Bug: a workspace Check with an explicit runtime mode was silently recompiled.
// Fix: stop before planning a different operation and name the available choices.
test('ambiguous workspace runtime Check requires an explicit action',async t=>{
  await assert.rejects(workspaceModes(t,{buy:{compileMode:'compiled',source:[{text:'Check Remember me',executionMode:'runtime'}]}}),/line 1.*Verify.*Click/);
});

test('workspace defaults respect nested Auto and accept both compile-on-run spellings',async t=>{
  const snapshot=await workspaceModes(t,{
    buy:{compileMode:'runtime',source:['Is the order confirmed?',{text:'Use child',executionMode:'auto'},{text:'Verify receipt',executionMode:'compile-on-run'}]},
    child:{compileMode:'compile-on-run',source:['Click Buy']},
  });
  assert.deepEqual(snapshot.modes,['runtime','auto','compile-on-run']);
  assert.deepEqual(snapshot.actions,['assert',undefined,undefined]);
  assert.deepEqual((await workspaceModes(t,{buy:{compileMode:'runtime',source:[{text:'Click Buy',executionMode:'auto'}]}})).modes,['auto']);
});
