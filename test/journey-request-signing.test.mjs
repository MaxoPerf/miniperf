// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {request} from '../dist/journey/http.js';

const key='signing-key';
const hmac=text=>createHmac('sha256',key).update(text).digest('hex');

async function origins(t){
  const calls=[];
  const bases={};
  for(const site of ['shop','cdn']){
    const server=createServer(async(req,res)=>{
      let body='';
      for await(const chunk of req)body+=chunk;
      calls.push({site,url:req.url,signature:req.headers['x-signature'],custom:req.headers['x-sum'],
        expected:hmac(req.method+'\n'+req.url+'\n'+body)});
      const url=new URL(req.url,'http://local');
      const to=url.searchParams.get('to');
      if(to)return res.writeHead(Number(url.searchParams.get('code')??302),
        {location:to.replace(/^cdn:/,bases.cdn)}).end();
      res.end('ok');
    });
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    t.after(()=>{server.closeAllConnections();server.close();});
    bases[site]='http://127.0.0.1:'+server.address().port;
  }
  return {calls,...bases};
}
const context=(marked=[])=>({signal:new AbortController().signal,cookies:new Map(),onSensitive:value=>marked.push(value)});

test('sign covers the final method, path, query and body of every same-origin hop',async t=>{
  const {calls,shop}=await origins(t);
  const marked=[];
  const sign={secret:key};
  await request({url:shop+'/orders',method:'POST',json:{id:1},params:{a:'b c'},sign},context(marked));
  await request({url:shop+'/form',method:'POST',form:{q:'a b&c'},sign},context());
  // A 303 drops the body and changes the method. The next hop is signed as sent.
  await request({url:shop+'/submit?code=303&to=/done',method:'POST',body:'data',sign},context());
  await request({url:shop+'/named',headers:{'x-sum':'replaced'},sign:{secret:key,header:'X-Sum'}},context());
  assert.deepEqual(calls.map(c=>c.url.split('?')[0]),['/orders','/form','/submit','/done','/named']);
  for(const call of calls.slice(0,4))assert.equal(call.signature,call.expected,call.url);
  assert.equal(calls[4].custom,calls[4].expected);
  assert.deepEqual(marked,[key]);
});

test('a cross-origin redirect receives no signature and multipart cannot be signed',async t=>{
  const {calls,shop}=await origins(t);
  await request({url:shop+'/a?to=cdn:/b',sign:{secret:key}},context());
  assert.equal(calls[0].signature,calls[0].expected);
  assert.equal(calls[1].signature,undefined);
  await assert.rejects(request({url:shop+'/c',method:'POST',multipart:{a:'b'},sign:{secret:key}},context()),/multipart/);
  await assert.rejects(request({url:shop+'/c',sign:{secret:''}},context()),/sign/);
  assert.equal(calls.length,2);
});
