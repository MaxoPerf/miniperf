// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {stringify} from 'yaml';
import {runJourney} from '@maxoperf/miniperf';

// name: [steps, the paths the server receives, steps that fail after the first path, the message]
const failing=steps=>[{request:'/start'},...steps,{request:'/late'}];
const actions={
  request:[[{request:{url:'/orders',method:'POST',form:{tea:'2'},extract:{id:'$.id'}}},{request:'/orders/${id}'}],['POST /orders tea=2','GET /orders/17'],
    [{request:{url:'/missing',status:200}}],/404/,['GET /missing']],
  call:[[{call:'shop.price',with:{size:'large',cups:2},save:'cost'},{request:'/pay/${cost.total}'}],['GET /pay/14'],
    [{call:'shop.price',with:{size:'huge'}}],/Tool shop\.price failed/],
  use:[[{use:'pay.yaml',with:{size:'small'},save:{total:'cost'}},{request:'/receipt/${cost.total}'}],['GET /pay/5','GET /receipt/5'],
    [{use:'pay.yaml',with:{size:'huge'}}],/Tool shop\.price failed/],
  assert:[[{assert:'${stock} > 2'},{request:'/ok'}],['GET /ok'],[{assert:'${stock} > 3'}],/Assertion failed/],
  resetVariables:[[{call:'shop.price',with:{size:'small'},save:'stock'},{request:'/stock/${stock.total}'},{resetVariables:['stock']},{request:'/stock/${stock}'}],
    ['GET /stock/5','GET /stock/3'],[{call:'shop.price',with:{size:'small'},save:'once'},{resetVariables:['once']},{request:'/stock/${once}'}],/Unknown variable: once/],
  ai:[[{request:'/orders'},{ai:{mode:'runtime',action:'assert',instruction:'The order is paid'}},{request:'/ok'}],['GET /orders','GET /ok'],
    [{ai:{mode:'runtime',action:'assert',instruction:'The order is late'}}],/ASSERTION_FALSE/],
};

// feature: stepActions/request stepActions/call stepActions/use stepActions/assert stepActions/resetVariables stepActions/ai
test('request, tool, flow, condition, reset and runtime AI steps act on the server and stop their user when they fail',async t=>{
  const root=await mkdtemp(join(tmpdir(),'step-actions-'));
  const hits=[],asked=[];
  const server=createServer(async(req,res)=>{
    let body='';
    for await(const part of req)body+=part;
    hits.push(req.method+' '+req.url+(body&&' '+body));
    res.writeHead(req.url==='/missing'?404:200,{'content-type':'application/json'}).end('{"id":17,"state":"paid"}');
  });
  await new Promise(ready=>server.listen(0,'127.0.0.1',ready));
  t.after(async()=>{server.closeAllConnections();server.close();await rm(root,{recursive:true,force:true});});
  await writeFile(join(root,'shop.mjs'),'export function price({size,cups=1}){return {total:{small:5,large:7}[size].valueOf()*cups};}');
  await writeFile(join(root,'pay.yaml'),stringify({parameters:{size:{type:'string'}},outputs:['total'],steps:[
    {call:'shop.price',with:{size:'${size}'},save:'total'},{request:'/pay/${total.total}'}]}));
  const runtimeProvider={async decideApi(instruction,evidence){
    asked.push([instruction,evidence.response.body]);
    return {schemaVersion:2,observationId:evidence.observationId,kind:'assertion',outcome:instruction.includes('paid')?'pass':'fail'};
  }};
  const run=async(name,steps)=>{
    const file=join(root,name+'.yaml');
    await writeFile(file,stringify({baseURL:'http://127.0.0.1:'+server.address().port,variables:{stock:3},tools:{shop:'./shop.mjs'},
      execution:[{scenario:name,executor:'http'}],scenarios:{[name]:{steps}}}));
    hits.length=0;
    return runJourney(file,{directory:join(root,name),signal:t.signal,trustTools:true,runtimeProvider});
  };
  for(const [name,[steps,received,wrong,message,sent=[]]] of Object.entries(actions))await t.test(name,async()=>{
    assert.equal((await run(name,steps)).completed,1);
    assert.deepEqual(hits,received);
    await assert.rejects(run(name+'-wrong',failing(wrong)),message);
    assert.deepEqual(hits,['GET /start',...sent]);
  });
  assert.deepEqual(asked,[['The order is paid','{"id":17,"state":"paid"}'],['The order is late','{"id":17,"state":"paid"}']]);
});
