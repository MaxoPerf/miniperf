// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, writeFile, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {planJourney,compileJourney,runJourney} from '@maxoperf/miniperf';

test('AI condition is planned offline without evaluating it', async t => {
  const root=await mkdtemp(join(process.cwd(),'.control-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'trip.yaml');
  await writeFile(file,JSON.stringify({execution:[{executor:'http',scenario:'trip'}],scenarios:{trip:{steps:[
    {request:{url:'https://example.com/'}},
    {switch:{ai:'What is the order status?'},cases:{ready:[{request:{url:'https://example.com/ready'}}],pending:[]}}
  ]}}}));
  assert.doesNotThrow(()=>planJourney(file,{explain:true}));
});

test('decision demand follows maximum paths and loop bounds',async t=>{
  const root=await mkdtemp(join(process.cwd(),'.control-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'trip.yaml');
  const request={request:{url:'https://example.com/'}};
  const question={decide:{ai:'Ready?'},save:'ready'};
  const write=async(steps,concurrency=1,iterations=1)=>writeFile(file,JSON.stringify({execution:[{executor:'http',scenario:'trip',concurrency,iterations}],scenarios:{trip:{steps:[request,...steps]}}}));
  await write([{switch:{ai:'Status?'},cases:{ready:[request,question],pending:[request,question,request,question,request,question]}}],2,2);
  assert.equal(planJourney(file,{explain:true})[0].runtimeAI.initialDecisions,16);
  await write([{repeat:3,until:{ai:'Done?'},timeout:'10s',refresh:{url:'https://example.com/',method:'GET'},steps:[{waitFor:{ai:'Ready?',maxAttempts:4,timeout:'10s',refresh:{url:'https://example.com/'}}}]}]);
  assert.equal(planJourney(file,{explain:true})[0].runtimeAI.initialDecisions,15);
  await write(Array.from({length:30},()=>[request,question]).flat());
  assert.equal(planJourney(file,{explain:true})[0].runtimeAI.initialDecisions,30);
  await write(Array.from({length:31},()=>[request,question]).flat());
  assert.throws(()=>planJourney(file),/demand|30/i);
});

test('rejects invalid bounded and dormant controls offline',async t=>{
  const root=await mkdtemp(join(process.cwd(),'.control-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'trip.yaml');
  for(const step of [
    {waitFor:{ai:'Ready?',timeout:'2s'}},
    {while:{ai:'More?'},maxAttempts:2,steps:[]},
    {repeat:2,until:{ai:'Done?'},timeout:'2s',steps:[]},
    {switch:{ai:'State?'},cases:{only:[]}},
    {switch:{ai:'State?'},cases:{yes:[],no:[{decide:{ai:' '},save:'x'}]}},
    {decide:{ai:'State?',choices:['yes','yes']},save:'answer'},
    {if:{ai:'Ready?',expression:'true'},then:[]},
    {waitFor:{ai:'Ready?',maxAttempts:2,'max-attempts':2,timeout:'2s'}},
  ]){
    await writeFile(file,JSON.stringify({execution:[{executor:'http',scenario:'trip'}],scenarios:{trip:{steps:[step]}}}));
    assert.throws(()=>planJourney(file),undefined,JSON.stringify(step));
    await assert.rejects(compileJourney(file,{signal:new AbortController().signal}),undefined,JSON.stringify(step));
    await assert.rejects(runJourney(file,{signal:new AbortController().signal}),undefined,JSON.stringify(step));
  }
});

test('legacy browser follow-up allowance does not multiply new controls',async t=>{
  const root=await mkdtemp(join(process.cwd(),'.control-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'trip.yaml');
  await writeFile(file,JSON.stringify({execution:[{executor:'browser',scenario:'trip'}],scenarios:{trip:{steps:[
    {ai:{instruction:'Check the cart',action:'assert'},mode:'runtime'},
    {decide:{ai:'Is it ready?'},save:'ready'}
  ]}}}));
  const budget=planJourney(file,{explain:true})[0].runtimeAI;
  assert.equal(budget.initialDecisions,2);
  assert.equal(budget.peakDemand,4);
});

test('decision destinations in file flows bind to each call',async t=>{
  const root=await mkdtemp(join(process.cwd(),'.control-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const flow=join(root,'choose.yaml'),file=join(root,'trip.yaml');
  await writeFile(flow,JSON.stringify({outputs:['answer'],steps:[
    {decide:{ai:'Ready?'},save:'flow.local'},
    {switch:{ai:'Which?'},cases:{yes:[{decide:{ai:'Good?'},save:'answer'}],no:[{decide:{ai:'Bad?'},save:'answer'}]}}
  ]}));
  await writeFile(file,JSON.stringify({execution:[{executor:'browser',scenario:'trip'}],scenarios:{trip:{steps:[{use:'./choose.yaml',save:'first'},{use:'./choose.yaml',save:'second'}]}}}));
  assert.doesNotThrow(()=>planJourney(file,{explain:true}));
});

test('authored decisions cannot target generated flow locals',async t=>{
  const root=await mkdtemp(join(process.cwd(),'.control-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'trip.yaml');
  await writeFile(file,JSON.stringify({execution:[{executor:'browser',scenario:'trip'}],scenarios:{trip:{steps:[{decide:{ai:'Ready?'},save:'flow._1.local'}]}}}));
  assert.throws(()=>planJourney(file),/generated flow destinations/);
});

test('expanded controls carry stable preorder paths and reject duplicate identities',async()=>{
  const {controlTree}=await import('../dist/journey/control.js');
  const tree=controlTree([{switch:{ai:'State?'},cases:{yes:[{decide:{ai:'Ready?'},save:'x'}],no:[]}}],'browser');
  assert.deepEqual(tree.map(({path,evidence,children})=>({path,evidence,children})),[
    {path:'steps[0]',evidence:'page',children:['cases.yes','cases.no']},
    {path:'steps[0].cases.yes[0]',evidence:'page',children:[]},
  ]);
  assert.throws(()=>controlTree([{id:'same',decide:{ai:'One?'},save:'a'},{id:'same',decide:{ai:'Two?'},save:'b'}],'browser'),/duplicate control ID/);
  assert.throws(()=>controlTree([{request:{url:'https://example.com/'}},{decide:{ai:'Ready?'},save:'x'}],'journey'),/select.*executor/);
});

test('invalid dormant controls are rejected before any application traffic',async t=>{
  const {createServer}=await import('node:http');
  const server=createServer((req,res)=>{hits++;res.end('ok');});
  let hits=0;
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const root=await mkdtemp(join(process.cwd(),'.control-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'trip.yaml'),url=`http://127.0.0.1:${server.address().port}/`;
  await writeFile(file,JSON.stringify({execution:[{executor:'http',scenario:'trip'}],scenarios:{trip:{steps:[
    {request:{url}},{switch:{ai:'State?'},cases:{ready:[],pending:[{while:{ai:'More?'},timeout:'2s',steps:[]}]}}
  ]}}}));
  assert.throws(()=>planJourney(file),/attempt bound/);
  await assert.rejects(compileJourney(file,{signal:new AbortController().signal}),/attempt bound/);
  await assert.rejects(runJourney(file,{signal:new AbortController().signal}),/attempt bound/);
  assert.equal(hits,0);
});

test('flow parameters cannot target generated flow locals',async t=>{
  const root=await mkdtemp(join(process.cwd(),'.control-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'trip.yaml');
  await writeFile(join(root,'choose.yaml'),JSON.stringify({parameters:{dest:'string'},steps:[{decide:{ai:'Ready?'},save:'${dest}'}]}));
  await writeFile(file,JSON.stringify({execution:[{executor:'browser',scenario:'trip'}],scenarios:{trip:{steps:[{use:'./choose.yaml',with:{dest:'flow._1.local'}}]}}}));
  assert.throws(()=>planJourney(file),/generated flow destinations/i);
});
