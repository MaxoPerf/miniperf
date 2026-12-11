import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {ResultAggregator} from '../dist/results.js';
import {createInfluxReporter} from '../dist/services/influx.js';
async function fixture(t) {
  const calls=[];let failure=false;
  const server=createServer(async(req,res)=>{let body='';for await(const chunk of req)body+=chunk;calls.push({url:req.url,headers:req.headers,method:req.method,body});res.statusCode=failure?503:204;res.end();});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));
  return {calls,fail:()=>failure=true,port:server.address().port};
}
test('Influx writes authenticated measured points and labels with precise escaping',async t=>{
  const f=await fixture(t), results=new ResultAggregator();
  results.add({timestampMs:1000,scenarioId:'scn-0000000001',executor:'fixture',label:'checkout, cart',sampleKind:'transaction',outcome:'passed',elapsedMs:100,bytes:12,concurrency:1,partitionId:'runner-1'});
  const reporter=createInfluxReporter({application:'my app'},{host:'127.0.0.1',port:f.port,database:'results',measurement:'perf data',username:'user',password:'secret'},results);
  await reporter.flush();await reporter.flush();
  assert.deepEqual(f.calls.map(c=>c.method),['GET','POST']);
  assert.equal(f.calls[1].url,'/write?db=results&precision=s');
  assert.equal(f.calls[1].headers.authorization,`Basic ${Buffer.from('user:secret').toString('base64')}`);
  assert.match(f.calls[1].body,/perf\\ data,transaction=checkout\\,\\ cart,status=all,application=my\\ app count=1,avg=0\.1,pct0\.0=0\.1,pct50\.0=0\.1,pct90\.0=0\.1,pct95\.0=0\.1,pct99\.0=0\.1,pct100\.0=0\.1 1/);
});
test('Influx fails visibly on refused connection and retains single finalization',async t=>{
  const f=await fixture(t),results=new ResultAggregator();f.fail();
  results.add({timestampMs:1000,scenarioId:'s',executor:'fixture',label:'x',sampleKind:'transaction',outcome:'passed',elapsedMs:1});
  const reporter=createInfluxReporter({}, {host:'127.0.0.1',port:f.port,database:'d',measurement:'m'},results);
  await assert.rejects(reporter.flush(),/503/);await assert.rejects(reporter.flush(),/503/);assert.equal(f.calls.length,1);
});
