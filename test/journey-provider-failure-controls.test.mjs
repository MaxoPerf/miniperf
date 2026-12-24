// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {probeJourneyProvider} from '@maxoperf/miniperf';

// TASK-1941 AC4 controls on the HTTP adapter: rate limit, expired credential, disconnect after dispatch, offline.
async function opts(t,handler){
  const s=createServer(handler);
  await new Promise(r=>s.listen(0,'127.0.0.1',r));
  t.after(()=>{s.closeAllConnections();s.close();});
  return {provider:'local',model:'m',endpoint:'http://127.0.0.1:'+s.address().port,signal:AbortSignal.timeout(15000)};
}
for(const [name,handler,expected] of [
  ['rate limit',(q,r)=>{r.writeHead(429).end();},'rate_limited'],
  ['expired credential',(q,r)=>{r.writeHead(401).end('private-detail');},'unauthorized'],
  ['disconnect after dispatch',(q,r)=>{q.on('data',()=>{});q.on('end',()=>q.socket.destroy());},null],
]) test('compile probe '+name+' is not certified and sends once',async t=>{
  let n=0;
  const o=await opts(t,(q,r)=>{n++;handler(q,r);});
  const out=await probeJourneyProvider(o,'compile',true);
  assert.notEqual(out.status,'passed');
  if(expected)assert.equal(out.status,expected);
  assert.equal(n,1);
  assert.ok(!JSON.stringify(out).includes('private-detail'));
});
test('offline endpoint is not certified',async()=>{
  const out=await probeJourneyProvider({provider:'local',model:'m',endpoint:'http://127.0.0.1:1',signal:AbortSignal.timeout(15000)},'compile',true);
  assert.notEqual(out.status,'passed');
  console.log('offline status',out.status);
});
