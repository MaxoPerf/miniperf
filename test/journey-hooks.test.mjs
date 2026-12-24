// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {stringify} from 'yaml';
import {runJourney} from '@maxoperf/miniperf';

const events=names=>Object.fromEntries(names.split(' ').map(name=>[name,[{call:'log.note'}]]));
async function fixture(t,steps,hooks) {
  const root=await mkdtemp(join(process.cwd(),'.hooks-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'miniperf.yaml');
  await writeFile(join(root,'log.mjs'),`
    import {appendFileSync} from 'node:fs';
    export function note(args,{hook}){
      appendFileSync(new URL('./events',import.meta.url),[hook.scope,hook.event].join('.')+(args.position?'-'+args.position+'-'+args.item:'')+' ');
      if(args.fail || (args.status!==undefined && args.status!==201)) throw Error('private');
    }
    export function sign(args,{user}){return {'x-signed':'user-'+user.id,'x-remove':null}}
    export function action(){return 1}
  `);
  await writeFile(file,stringify({tools:{log:'./log.mjs'},hooks,scenarios:{cart:{
    hooks:events('before after onFailure onCancel teardown'),steps
  }}}));
  const result=async()=> (await readFile(join(root,'events'),'utf8')).trim().split(' ');
  const run=(signal=new AbortController().signal)=>runJourney(file,{signal,trustTools:true,directory:join(root,'out')});
  return {run,result,file,root};
}

test('project lifecycle surrounds transaction and local hooks in declaration order',async t=>{
  const hooks=events('beforeRun beforeUser beforeIteration beforeTransaction beforeStep beforeTool afterTool afterStep afterTransaction afterIteration afterUser afterRun teardown');
  const {run,result}=await fixture(t,[{transaction:'Shop',hooks:events('before after teardown'),steps:[
    {call:'log.action',hooks:events('before after teardown')}
  ]}],hooks);
  await run();
  assert.deepEqual(await result(),[
    'project.beforeRun','project.beforeUser','project.beforeIteration','scenario.before','project.beforeTransaction',
    'transaction.before','project.beforeStep','step.before','project.beforeTool','project.afterTool',
    'step.after','step.teardown','project.afterStep','transaction.after','transaction.teardown',
    'project.afterTransaction','scenario.after','scenario.teardown','project.afterIteration','project.afterUser',
    'project.afterRun','project.teardown'
  ]);
});

test('failure and teardown preserve the original error and still drain later cleanup',async t=>{
  const hooks=events('onFailure teardown');
  hooks.teardown.unshift({call:'log.note',with:{fail:true}});
  const {run,result}=await fixture(t,[{assert:false,hooks:events('onFailure teardown')}],hooks);
  await assert.rejects(run(),/Assertion failed/);
  assert.deepEqual(await result(),['scenario.before','step.onFailure','step.teardown','scenario.onFailure',
    'scenario.after','scenario.teardown','project.onFailure','project.teardown','project.teardown']);
});

test('unknown hooks are rejected before user work',async t=>{
  const {run}=await fixture(t,[{call:'log.action'}],events('beforeRnu'));
  await assert.rejects(run(),/beforeRnu/);
});

test('cancellation drains cleanup once using a bounded fresh signal',async t=>{
  const {run,result}=await fixture(t,[{await:{variable:'missing',timeout:'10s'},hooks:events('before onCancel teardown')}],events('onCancel teardown'));
  const controller=new AbortController();
  const pending=run(controller.signal);
  const rejected=assert.rejects(pending,/abort/i);
  for(let i=0;i<100;i++){
    if((await result().catch(()=>[])).includes('step.before')) break;
    await new Promise(resolve=>setTimeout(resolve,20));
  }
  controller.abort();
  await rejected;
  assert.deepEqual(await result(),['scenario.before','step.before','step.onCancel','step.teardown','scenario.onCancel','scenario.after',
    'scenario.teardown','project.onCancel','project.teardown']);
});

test('request hooks override and remove headers for this step, then see the response status',async t=>{
  const {createServer}=await import('node:http');
  const seen=[];
  const server=createServer((req,res)=>{
    seen.push([req.headers['x-signed'],req.headers['x-remove']]);
    res.writeHead(201).end();
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>server.close());
  const step={request:{url:'http://127.0.0.1:'+server.address().port,headers:{'X-Signed':'stale','X-Remove':'yes'}}};
  const {run,result}=await fixture(t,[step],{
    beforeRequest:[{call:'log.sign',save:'step.headers'}],
    afterRequest:[{call:'log.note',with:{status:'${step.response.status}'}}]
  });
  await run();
  assert.deepEqual(seen,[['user-1',undefined]]);
  assert.deepEqual(await result(),['scenario.before','project.afterRequest','scenario.after','scenario.teardown']);
});

test('loop and branch hooks wrap each visit, preserve the current item and skip unselected bodies',async t=>{
  const hooks=events('beforeLoop beforeLoopItem beforeBranch afterBranch afterLoopItem afterLoop');
  const each=events('before beforeEach afterEach after teardown');
  for(const name of ['beforeEach','afterEach'])each[name][0].with={position:'${loop.number}',item:'${item}'};
  const branch=events('before after teardown');
  const {run,result}=await fixture(t,[
    {'for-each':['red','blue'],hooks:each,do:[
      {if:true,hooks:branch,then:[{assert:true}],else:[{assert:false,hooks:events('before')}]}
    ]},
    {repeat:0,hooks:each,steps:[{assert:false}]}
  ],hooks);
  await run();
  assert.deepEqual(await result(),[
    'scenario.before','project.beforeLoop','loop.before',
    ...['1-red','2-blue'].flatMap(label=>[
      'project.beforeLoopItem','loop.beforeEach-'+label,'project.beforeBranch','branch.before','branch.after',
      'branch.teardown','project.afterBranch','loop.afterEach-'+label,'project.afterLoopItem']),
    'loop.after','loop.teardown','project.afterLoop',
    'project.beforeLoop','loop.before','loop.after','loop.teardown','project.afterLoop',
    'scenario.after','scenario.teardown'
  ]);
});

test('loop item cleanup drains after a nested failure and restores the outer loop binding',async t=>{
  const outer=events('afterEach onFailure teardown');
  outer.afterEach[0].with={position:'${loop.number}',item:'${item}'};
  const {run,result}=await fixture(t,[{'for-each':['outer'],hooks:outer,steps:[
    {'for-each':['inner'],hooks:outer,steps:[
      {if:false,hooks:events('after onFailure teardown'),then:[],else:[{assert:false}]}
    ]}
  ]}],events('afterBranch afterLoopItem afterLoop'));
  await assert.rejects(run(),/Assertion failed/);
  assert.deepEqual(await result(),[
    'scenario.before','branch.onFailure','branch.teardown','project.afterBranch',
    ...['inner','outer'].flatMap(value=>['loop.afterEach-1-'+value,'project.afterLoopItem','loop.onFailure','loop.teardown','project.afterLoop']),
    'scenario.onFailure','scenario.after','scenario.teardown'
  ]);
});

// feature: projectKeys/hooks scenarioKeys/hooks
test('misplaced per-item hooks fail before the first step',async t=>{
  const {run,result}=await fixture(t,[{assert:true,hooks:events('before')},
    {if:true,hooks:events('beforeEach'),then:[]}],{});
  await assert.rejects(run(),/beforeEach/);
  await assert.rejects(result(),{code:'ENOENT'});
});

test('cancellation drains the active item and branch and never enters a second item',async t=>{
  const {run,result}=await fixture(t,[{repeat:2,hooks:events('beforeEach afterEach onCancel teardown'),steps:[
    {if:true,hooks:events('onCancel teardown'),then:[
      {await:{variable:'missing',timeout:'10s'},hooks:events('before')}
    ]}
  ]}],events('afterBranch afterLoopItem afterLoop onCancel'));
  const controller=new AbortController();
  const rejected=assert.rejects(run(controller.signal),/abort/i);
  for(let i=0;i<100;i++){
    if((await result().catch(()=>[])).includes('step.before')) break;
    await new Promise(resolve=>setTimeout(resolve,20));
  }
  controller.abort();
  await rejected;
  assert.deepEqual(await result(),[
    'scenario.before','loop.beforeEach','step.before','branch.onCancel','branch.teardown','project.afterBranch',
    'loop.afterEach','project.afterLoopItem','loop.onCancel','loop.teardown','project.afterLoop',
    'scenario.onCancel','scenario.after','scenario.teardown','project.onCancel'
  ]);
});

test('worker, scenario, inference-free skip and retry events run in order',async t=>{
  const {createServer}=await import('node:http');
  let hits=0;
  const server=createServer((req,res)=>res.writeHead(++hits===1?503:200).end());
  t.after(()=>server.close());
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const request={url:'http://127.0.0.1:'+server.address().port,status:200,
    retry:{attempts:2,delayMs:1,statuses:[503]}};
  const {run,result}=await fixture(t,[{request},{if:false,then:[{call:'log.action'}]},
    {repeat:0,steps:[{call:'log.action'}]}],
    events('beforeRun beforeWorker beforeIteration beforeScenario onRetry onSkip afterScenario afterIteration afterWorker afterRun'));
  await run();
  assert.equal(hits,2);
  assert.deepEqual((await result()).filter(name=>name.startsWith('project.')),[
    'project.beforeRun','project.beforeWorker','project.beforeIteration','project.beforeScenario',
    'project.onRetry','project.onSkip','project.onSkip','project.afterScenario','project.afterIteration',
    'project.afterWorker','project.afterRun'
  ]);
});

// feature: stepActions/reload
test('navigation events wrap page loads only',{
  skip:!process.env.MINIPERF_TEST_CHROME&&'Set MINIPERF_TEST_CHROME',timeout:30000,
},async t=>{
  const {createServer}=await import('node:http');
  const server=createServer((req,res)=>res.writeHead(200,{'content-type':'text/html'}).end('<p>ready</p>'));
  t.after(()=>{server.closeAllConnections();server.close();});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const {run,result}=await fixture(t,[{go:'http://127.0.0.1:'+server.address().port},{assertText:{css:'p',expected:'ready'}},{reload:true}],
    events('beforeNavigation afterNavigation'));
  await run();
  assert.deepEqual((await result()).filter(name=>name.startsWith('project.')),
    ['project.beforeNavigation','project.afterNavigation','project.beforeNavigation','project.afterNavigation']);
});

test('added lifecycle events need journey-project 1.20.0',async()=>{
  const {validate,minimumVersion}=await import('../dist/schemas/index.js');
  for(const event of ['beforeScenario','beforeWorker','beforeNavigation','afterInference','onSkip','onRetry']){
    const project={version:1,execution:[{scenario:'shop'}],scenarios:{shop:{steps:[{go:'https://example.test'}]}},
      hooks:{[event]:[{call:'log.note'}]}};
    assert.deepEqual(validate('journey-project','1.20.0',project),[],event);
    assert.notDeepEqual(validate('journey-project','1.19.0',project),[],event);
    assert.equal(minimumVersion('journey-project',project),'1.20.0',event);
    const kebab=event.replace(/[A-Z]/g,letter=>'-'+letter.toLowerCase());
    const spelled={...project,hooks:{[kebab]:project.hooks[event]}};
    assert.deepEqual(validate('journey-project','1.20.0',spelled),[],kebab);
    assert.equal(minimumVersion('journey-project',spelled),'1.20.0',kebab);
    assert.notDeepEqual(validate('journey-project','1.20.0',{...project,hooks:{...project.hooks,...spelled.hooks}}),[],kebab);
  }
});

test('a throwing Inference hook surfaces its own error from a browser runtime step',{
  skip:!process.env.MINIPERF_TEST_CHROME&&'Set MINIPERF_TEST_CHROME',timeout:30000,
},async t=>{
  const {createServer}=await import('node:http');
  const server=createServer((req,res)=>res.writeHead(200,{'content-type':'text/html'}).end('<p>ready</p>'));
  t.after(()=>{server.closeAllConnections();server.close();});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const hooks={beforeInference:[{call:'log.note',with:{fail:true}}]};
  const {file,root}=await fixture(t,[{go:'http://127.0.0.1:'+server.address().port},
    {ai:{mode:'runtime',action:'assert',instruction:'Check the page'}}],hooks);
  let calls=0;
  await assert.rejects(runJourney(file,{signal:t.signal,trustTools:true,directory:join(root,'out'),
    runtimeProvider:{supportsVision:true,async decide(){calls++;}}}),/Tool log\.note failed/);
  assert.equal(calls,0);
});
