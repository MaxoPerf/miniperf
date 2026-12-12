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
      appendFileSync(new URL('./events',import.meta.url),[hook.scope,hook.event].join('.')+' ');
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
  return {run,result};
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
