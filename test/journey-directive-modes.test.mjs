// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {stringify,parse} from 'yaml';
import {compileJourney,createJourneyProvider,runJourney,previewJourneyFreeze,freezeJourney} from '@maxoperf/miniperf';
import {validate,minimumVersion} from '../dist/schemas/index.js';

async function setup(t,steps) {
  const root=await mkdtemp(join(tmpdir(),'directive-mode-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'shop.yaml'), lock=join(root,'shop.lock.yaml');
  await writeFile(file,stringify({browser:{name:'chrome',executablePath:process.env.MINIPERF_TEST_CHROME},scenarios:{shop:{steps}}}));
  const compile=compileProvider=>compileJourney(file,{compileProvider,signal:t.signal});
  return {file,lock,root,compile};
}

for(const mode of ['auto','compiled','compile-on-run']){
  test(mode+' binds read kind and local typing, and retains them on frozen browser replay',{
    timeout:45000,skip:!process.env.MINIPERF_TEST_CHROME,
  },async t=>{
    let visits=0;
    const server=createServer((req,res)=>{
      if(req.url==='/favicon.ico')return res.writeHead(204).end();
      visits++;
      res.writeHead(200,{'content-type':'text/html'}).end('<input id="city"><input id="product"><output id="ready">Loading</output>');
    });
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    t.after(()=>{server.closeAllConnections();server.close();});
    const steps=[
      {go:'http://127.0.0.1:'+server.address().port},
      {ai:{instruction:'Enter the city',action:'type',input:'Local fixture 314',mode}},
      {ai:{instruction:'Read the value of the city input',action:'read',mode},save:'city'},
      {ai:{instruction:'Choose a sample product',mode,data:'synthetic',action:['type']}},
      {ai:{instruction:'Mark the page ready',mode,action:['scriptEval']}},
      {ai:{instruction:'Wait for #ready to be visible within 2s',mode}},
      {ai:{instruction:'Read text from #ready',mode},save:'status'},
      {assertText:{css:'#ready',expected:'Ready'}},
      {assertValue:{css:'#product',expected:'Mock product'}},
      {assertValue:{css:'#city',expected:'${city}'}},
      {assertText:{css:'#ready',expected:'${status}'}},
    ];
    const {file,root,lock,compile}=await setup(t,steps);
    let calls=0;
    const compiler={compile:async(prompt,access,page,sequence)=>{
      calls++;
      assert.doesNotMatch(prompt,/Local fixture 314/);
      assert.equal(page,undefined);
      if(prompt.endsWith('Wait for #ready to be visible within 2s'))return [{wait:{css:'#ready',condition:'visible',timeout:'2s'}}];
      if(sequence?.[0]==='storeText')return [{storeText:{css:'#ready'}}];
      if(sequence[0]==='scriptEval')return [{scriptEval:{vars:{},code:"document.querySelector('#ready').textContent='Ready'"}}];
      if(prompt.includes('synthetic public test data'))return [{type:{css:'#product',value:'Mock product'}}];
      if(sequence[0]==='type')return [{type:{css:'#city',value:'__MINIPERF_LOCAL_INPUT__'}}];
      assert.deepEqual(sequence,['storeValue']);
      return [{storeValue:{css:'#city'}}];
    }};
    await compile(compiler);
    await compile(compiler);
    assert.equal(calls,mode==='compile-on-run'?12:6);
    assert.equal(visits,0);
    const reviewed=parse(await readFile(lock,'utf8'));
    assert.equal(minimumVersion('journey-lock',reviewed),'1.4.0');
    assert.ok(validate('journey-lock','1.3.0',reviewed).length);
    assert.deepEqual(validate('journey-lock','1.4.0',reviewed),[]);
    assert.deepEqual(reviewed.scenarios.shop.steps.map(step=>step.actions[0]),[
      {type:{css:'#city',value:'Local fixture 314'}},{storeValue:{css:'#city'}},
      {type:{css:'#product',value:'Mock product'}},{scriptEval:{vars:{},code:"document.querySelector('#ready').textContent='Ready'"}},
      {wait:{css:'#ready',condition:'visible',timeout:'2s'}},{storeText:{css:'#ready'}}]);
    const preview=await previewJourneyFreeze(file);
    const output=join(root,'copy');
    const copy=await freezeJourney(file,output,preview.revision);
    const result=await runJourney(join(output,copy.entry),{signal:t.signal,frozen:true,strictReplay:true,trustTools:true,directory:join(root,'results')});
    assert.equal(result.completed,1);
    assert.equal(result.failed,0);
    assert.equal(visits,1);
  });
}

test('reads cannot grant typing, a value read, script execution or a tool call',async t=>{
  for(const action of [{click:{css:'#go'}},{type:{css:'#x',value:'x'}},{storeValue:{css:'#private'}},
    {scriptEval:{vars:{},code:'1'}},{call:'demo.check',with:{}}]){
    const {compile}=await setup(t,[{ai:{instruction:'Read the message',action:'read',mode:'compiled'},save:'message'}]);
    await assert.rejects(compile({compile:async()=>[action]}),/expected one storeText action/);
  }
  for(const fields of [{action:'read'},{action:'type',input:'Bearer secret-token-123'}]){
    const {compile}=await setup(t,[{ai:{instruction:'Use the field',mode:'compiled',...fields}}]);
    let calls=0;
    await assert.rejects(compile({compile:async()=>{calls++;return [];}}),/save destination|local input/);
    assert.equal(calls,0);
  }
});

test('plain read and assertion instructions keep their effect boundaries',async t=>{
  const noSave=await setup(t,['Read the account field']);
  let calls=0;
  await assert.rejects(noSave.compile({compile:async()=>{calls++;return [];}}),/save destination/);
  assert.equal(calls,0);
  const check=await setup(t,['Verify that the label is displayed']);
  await assert.rejects(check.compile({compile:async()=>[{click:{css:'#save'}}]}),/expected only text assertions/);
});

test('credentials in directive guidance fail before compilation',async t=>{
  const token='ghp_'+'a'.repeat(36);
  const {compile}=await setup(t,[{ai:{instruction:'Read the message',action:'read',directives:[token]},save:'message'}]);
  let calls=0;
  await assert.rejects(compile({compile:async()=>{calls++;return [];}}),e=>/secret reference|public/.test(e.message)&&!e.message.includes(token));
  assert.equal(calls,0);
});

test('the compiler transport sends selector guidance and keeps input bindings local',async t=>{
  const requests=[];
  const server=createServer(async(req,res)=>{
    let raw='';
    for await(const chunk of req)raw+=chunk;
    requests.push(JSON.parse(raw));
    const action=requests.length===1?{type:{css:'#password',value:'__MINIPERF_LOCAL_INPUT__'}}:{storeText:{css:'output'}};
    res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({choices:[{
      finish_reason:'stop',message:{content:JSON.stringify({steps:[action],...(requests.length===1&&{left:[]})})}
    }]}));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.closeAllConnections();server.close();});
  const {compile,lock}=await setup(t,[
    {ai:{instruction:'Enter the supplied value',action:'type',input:'${secret.DEMO_INPUT}',mode:'compiled'}},
    {ai:{instruction:'Read the displayed message',action:'read',directives:['Use the public output']},save:'message'}
  ]);
  const provider=createJourneyProvider({provider:'local',model:'fixture',endpoint:'http://127.0.0.1:'+server.address().port+'/v1',signal:t.signal});
  await compile(provider);
  assert.equal(requests.length,2);
  assert.doesNotMatch(JSON.stringify(requests),/DEMO_INPUT/);
  assert.match(requests[1].messages[0].content,/storeText/);
  assert.match(JSON.parse(requests[1].messages[1].content).instruction,/Use the public output\nRead the displayed message/);
  const steps=parse(await readFile(lock,'utf8')).scenarios.shop.steps;
  assert.equal(steps[0].actions[0].type.value,'${secret.DEMO_INPUT}');
  assert.deepEqual(steps[1].actions,[{storeText:{css:'output'}}]);
});
