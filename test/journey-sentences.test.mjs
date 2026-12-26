// tier: e2e
// Any plain line under steps is an English step. Flow calls, expressions and explicit steps keep their meaning.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname,resolve} from 'node:path';
import {stringify} from 'yaml';
import {parseProject,readProject} from '../dist/journey/project.js';
import {resolveFlows} from '../dist/journey/flows.js';
import {applyFlowRewrite,previewFlowRewrite} from '../dist/journey/flow-rewrite.js';
import {expandNativeApi} from '../dist/journey/api-native-flows.js';
import {validate,minimumVersion} from '../dist/schemas/index.js';
import {localStep} from '../dist/journey/line-steps.js';

const sentences=['Buy the cheapest book','Use the search box to find a book','If a popup appears, close it',
  'Repeat the search twice','Check that total == 5','Click #submit','GET /orders','Käufe das billigste Buch','reload'];
const project=(steps,extra={})=>({version:1,execution:[{executor:'browser',scenario:'shop',iterations:1}],
  scenarios:{shop:{steps}},...extra});

async function folder(t,files){
  const dir=await mkdtemp(join(tmpdir(),'sentences '));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  for(const [name,value] of Object.entries(files)){
    await mkdir(dirname(join(dir,name)),{recursive:true});
    await writeFile(join(dir,name),typeof value==='string'?value:stringify(value));
  }
  return dir;
}
const planOf=async(t,steps,files={})=>{
  const dir=await folder(t,{'shop.yaml':project(steps),...files});
  return readProject(join(dir,'shop.yaml'));
};

test('every refused sentence is a step, in a list, in then and else, and in a flow',async t=>{
  for(const sentence of sentences){
    const bundle=await planOf(t,[sentence,{if:'1 == 1',then:[sentence],else:[sentence]},'use steps'],
      {'flows/steps.yaml':{steps:[sentence]}});
    const [top,branch,called]=bundle.plans[0].steps;
    for(const step of [top,branch.then[0],branch.else[0],called])assert.equal(step.ai,sentence,sentence);
  }
});

test('a schema accepts the same sentences, in the new version only',()=>{
  for(const sentence of sentences){
    const file=project([sentence]);
    const version=minimumVersion('journey-project',file);
    assert.deepEqual(validate('journey-project','1.35.0',file),[],sentence);
    // A `use` line can also name a flow, so it does not raise the version: an older runner stops at the missing flow.
    if(/^use\s/i.test(sentence))continue;
    assert.equal(version,'1.35.0',sentence);
    assert.notDeepEqual(validate('journey-project','1.33.0',file),[],sentence);
  }
  assert.equal(minimumVersion('journey-project',project(['Click the button','use login'])),'1.33.0');
});

test('use lines: a flow call, a missing flow, or a sentence, frozen and not',async t=>{
  const flows={'flows/login.yaml':{steps:[{go:'https://a.example/'}]},'flows/sign in.yaml':{steps:[{go:'https://b.example/'}]},
    'flows/hello.yaml':{parameters:{who:'string'},steps:[{go:'https://c.example/${who}'}]}};
  const calls=await planOf(t,['use login','use sign in','use hello with who=Ann'],flows);
  assert.deepEqual(calls.plans[0].steps.map(step=>step.go),
    ['https://a.example/','https://b.example/','https://c.example/Ann']);
  for(const line of ['use nothing','use missing flow with who=Ann'])
    await assert.rejects(planOf(t,[line]),/flows[/\\]|ENOENT|nothing|missing flow/,line);
  const words=['Use the search box to find a book','Use ${secret.PIN} as the PIN'];
  const bundle=await planOf(t,words,flows);
  assert.deepEqual(bundle.plans[0].steps.map(step=>step.ai),words);

  const root=await folder(t,flows);
  const pins=resolveFlows(['use login','use sign in'],root,{}).pins;
  const frozen=resolveFlows(['use login','use sign in',...words],root,{frozen:true,pins});
  assert.deepEqual(frozen.steps.map(step=>step.go??step.ai),['https://a.example/','https://b.example/',...words]);
  assert.throws(()=>resolveFlows(['use login'],root,{frozen:true,pins:{}}),/Missing immutable pin/);
  assert.throws(()=>resolveFlows(['use nothing'],root,{frozen:true,pins}),/Missing immutable pin/);
});

test('a flow parameter inside a use sentence stays text and never selects a file',async t=>{
  const bundle=await planOf(t,['use find with thing=in'],{
    'flows/find.yaml':{parameters:{thing:'string'},steps:['Use ${thing} box to search','use sign ${thing}']},
    'flows/sign in.yaml':{steps:[{go:'https://b.example/'}]}});
  assert.deepEqual(bundle.plans[0].steps.map(step=>step.ai?.instruction??step.ai),['Use in box to search','use sign in']);
});

test('detaching a flow keeps a use sentence inside it',async t=>{
  const words='Use the search box to find a book';
  const dir=await folder(t,{'shop.yaml':project(['use outer']),'flows/outer.yaml':{steps:[words]}});
  const file=join(dir,'shop.yaml');
  const {revision}=previewFlowRewrite(file,'shop','steps[0]');
  await applyFlowRewrite(file,'shop',revision,'steps[0]');
  const updated=await readFile(file,'utf8');
  assert.match(updated,new RegExp('- "?'+words));
  await assert.rejects(async()=>previewFlowRewrite(join(await folder(t,{'shop.yaml':project([words])}),'shop.yaml'),'shop','steps[0]'),
    /Select a flow call to detach/);
});

test('explicit steps, checks, mode lines and data keep their meaning',async t=>{
  const bundle=await planOf(t,[{ai:'Click the button'},'Is the order confirmed?']);
  assert.deepEqual(bundle.plans[0].steps.map(step=>step.ai),['Click the button','Is the order confirmed?']);
  await assert.rejects(planOf(t,['@runtime Click the button']),/step must be a mapping/);
  await assert.rejects(planOf(t,['Use the token sk-live-0123456789abcdef0123456789abcdef']),/public prompt text|credential/i);
  await assert.rejects(planOf(t,['Open ${broken']),/invalid interpolation/);
  await assert.rejects(planOf(t,['x'.repeat(2001)]),/2000 characters/);
});

test('one word left before # is an error; more words stay a warning',()=>{
  const problems=line=>parseProject('version: 1\nexecution: [{executor: browser, scenario: s, iterations: 1}]\nscenarios:\n  s:\n    steps:\n      - '+line+'\n','a.yaml').problems;
  for(const line of ['Click #submit','ai: Click #submit','reload # again'])
    assert.deepEqual(problems(line).map(p=>[p.code,p.severity]),[['comment_cut','error']],line);
  assert.deepEqual(problems('Open the cart # twice').map(p=>[p.code,p.severity]),[['comment_cut','warning']]);
});

test('a wrong expression says how to ask AI',()=>{
  const file=step=>'version: 1\nexecution: [{executor: http, scenario: s, iterations: 1}]\nscenarios:\n  s:\n    steps:\n      - {request: {url: "http://127.0.0.1:1/"}}\n      - '+step+'\n';
  for(const step of ['{if: "${a} ==", then: []}','{assert: "a =="}','{while: total (, maxAttempts: 2, timeout: 1s, steps: []}',
    '{until: a b c, repeat: 2, timeout: 1s, steps: []}','{switch: nope nope, cases: {a: [], b: []}}'])
    assert.throws(()=>parseProject(file(step),'a.yaml'),/a\.yaml:7:9.* To ask AI, write a question that ends with \?$/,step);
  assert.throws(()=>parseProject(file('{if: {actual: 1}, then: []}'),'a.yaml'),error=>!error.message.includes('To ask AI'));
});

test('a --executor reader refuses a sentence as an English step',async t=>{
  const root=await folder(t,{});
  for(const sentence of sentences){
    const yaml=stringify({version:1,execution:[{executor:'http',scenario:'shop',iterations:1}],
      scenarios:{shop:{steps:[{request:{url:'https://a.example/',status:200}},sentence]}}});
    const {apiNativePlan}=await import('../dist/journey/api-native-plan.js');
    assert.throws(()=>apiNativePlan(expandNativeApi(yaml,root).yaml),
      /cannot be compiled for --executor|must contain only public text|literal, non-empty/,sentence);
  }
});

test('every sentence compiles with a scripted provider as a step, in then and else, and in a flow',{timeout:90000},async t=>{
  const asked=[];
  const server=createServer(async(req,res)=>{
    let body='';
    for await(const chunk of req)body+=chunk;
    // Later lines carry the earlier steps in front of their own sentence.
    const sentence=JSON.parse(JSON.parse(body).messages.at(-1).content).instruction.split('\n').at(-1);
    asked.push(sentence);
    const steps=sentence==='Click #submit'?[{click:{css:'#submit'}}]:[{runtime:'assert'}];
    res.end(JSON.stringify({choices:[{message:{content:JSON.stringify({steps,left:[]})},finish_reason:'stop'}]}));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const dir=await folder(t,{'shop.yaml':project([...sentences,{if:'1 == 1',then:sentences,else:sentences},'use steps']),
    'flows/steps.yaml':{steps:sentences},
    'config/miniperf/config.json':JSON.stringify({compile:{provider:'local',model:'m',endpoint:'http://127.0.0.1:'+server.address().port+'/v1'}})});
  // An empty PATH and home: no installed agent can be found, only the scripted model.
  const env={PATH:dir,HOME:dir,XDG_CONFIG_HOME:join(dir,'config'),TMPDIR:tmpdir()};
  const [code,output]=await new Promise(done=>execFile(process.execPath,[resolve('dist/cli.js'),'compile','shop.yaml','--allow-generated','--no-share-page'],
    {cwd:dir,env,timeout:80000},(error,stdout,stderr)=>done([error?.code??0,stdout+stderr])));
  assert.equal(code,0,output);
  assert.match(output,/Compiled 36 steps/);
  // A refresh of the page is written without a model; every other sentence went to it.
  assert.deepEqual(sentences.filter(sentence=>localStep(sentence)),['reload']);
  for(const sentence of sentences.filter(sentence=>!localStep(sentence)))assert.ok(asked.includes(sentence),sentence);
});
