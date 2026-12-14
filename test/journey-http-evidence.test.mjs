import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {checkedRequest} from '../dist/journey/http.js';
import {evaluateApiRuntime} from '../dist/journey/api-runtime.js';

async function server(t,respond){
  const app=createServer((req,res)=>{req.resume();respond(req,res);});
  app.listen(0,'127.0.0.1');
  await once(app,'listening');
  t.after(()=>{app.closeAllConnections();app.close();});
  return 'http://127.0.0.1:'+app.address().port;
}

const context=t=>({signal:t.signal,headers:{},cookies:new Map()});

test('only final evidence reaches the private callback after retries and redirects',async t=>{
  let count=0;
  const target=await server(t,(req,res)=>{
    if(!count++)return res.writeHead(503).end('ignore this attempt');
    res.writeHead(200,{'content-type':'application/json','x-final':'final'}).end('{"ok":true}');
  });
  const start=await server(t,(_,res)=>res.writeHead(302,{location:target+'/end?token=end-id'}).end());
  const step={},captures=[];
  const result=await checkedRequest({
    url:start+'/start?secret=start-id',auth:{bearer:'short'},headers:{'X-Private':'opaque'},
    retry:{attempts:2,delayMs:1,statuses:[503]},extract:{ok:'$.ok'},
  },context(t),undefined,step,data=>captures.push(data));
  assert.deepEqual(step,{response:{status:200,attempts:2}});
  assert.equal(captures.length,1);
  const {origin,response,secrets}=captures[0];
  assert.equal(origin,target);
  assert.deepEqual(response,{status:200,body:'{"ok":true}',headers:result.headers});
  assert.deepEqual(result,{...response,attempts:2,extracted:{ok:true}});
  for(const secret of ['short','opaque','start-id','end-id'])assert.ok(secrets.includes(secret));
  assert.doesNotMatch(JSON.stringify({step,result}),/short|opaque|start-id|end-id|secrets|origin/);
  result.headers['x-final']='changed';
  assert.equal(response.headers['x-final'],'final');
});

test('mask credentials, cookies and request inputs echoed under unrelated names before provider dispatch',async t=>{
  const echoes=['login-user','p4ss','suffix','hook-id','browser-value','reply-id','param-value-1',
    'query-value-2','url-value +123','nested-id-12345','p1n'];
  const url=await server(t,(_,res)=>res.writeHead(200,{
    'content-type':'application/json','set-cookie':'sid=reply-id; Path=/',
  }).end(JSON.stringify({echoes,state:'ready'})));
  const ctx={...context(t),headers:{'X-Tag':'suffix'},headerOverrides:{'X-Override':'hook-id'}};
  const browser={cookies:async()=>[{domain:'127.0.0.1',name:'session',value:'browser-value',path:'/',expires:-1}]};
  let capture;
  await checkedRequest({
    method:'POST',url:url+'/?search=url-value+%2B123',params:{a:'param-value-1'},query:{b:'query-value-2'},
    auth:{username:'login-user',password:'p4ss'},cookieTransfer:'from-browser',
    json:{profile:[{ref:'nested-id-12345',password:'p1n'}]},
  },ctx,browser,undefined,data=>{capture=data;});
  let observed;
  const result=await evaluateApiRuntime('Check readiness',capture.response,{
    provider:{async decideApi(_,data){
      observed=data;
      return {schemaVersion:2,observationId:data.observationId,kind:'assertion',outcome:'pass'};
    }},
    signal:t.signal,allowRuntime:true,budget:{remaining:1},secrets:capture.secrets,
  });
  assert.equal(result.outcome,'passed');
  assert.equal(observed.redacted,true);
  assert.deepEqual(JSON.parse(observed.response.body),{echoes:echoes.map(()=>'[REDACTED]'),state:'ready'});
  assert.equal(observed.response.headers,undefined);
});

test('collect form, multipart, cookie and decoded raw body echoes only for evaluation',async t=>{
  const url=await server(t,(_,res)=>res.end('ready'));
  for(const [spec,values] of [
    [{url:url+'/?token=s%2Bid',headers:{cookie:'id=c%2Bid'}},['s%2Bid','s+id','c%2Bid','c+id']],
    [{form:{password:'p+1n',item:'long-form-value'}},['p+1n','p%2B1n','long-form-value']],
    [{body:'secret=ap%2Bple&flag=yes',headers:{'content-type':'application/x-www-form-urlencoded'}},['ap+ple','ap%2Bple']],
    [{body:'{"data":{"token":"hello\\u0021"}}'},['hello!']],
    [{body:'long-body-value'},['long-body-value']],
    [{multipart:{file:{filename:'file.txt',content:Buffer.from('long-file-value').toString('base64'),encoding:'base64'}}},['long-file-value']],
    [{headers:{cookie:'a=one; b=two',authorization:'Basic '+Buffer.from('user:pass').toString('base64')}},['one','two','user','pass']],
  ]){
    const captures=[];
    await checkedRequest({method:'POST',url,...spec},context(t),undefined,undefined,data=>captures.push(data));
    assert.equal(captures.length,1);
    for(const value of values)assert.ok(captures[0].secrets.includes(value));
  }
});

test('failed assertions, unexpected HTTP status or unsafe echo sets never publish evidence',async t=>{
  const url=await server(t,(req,res)=>res.writeHead(req.url==='/error'?400:200).end('ready'));
  const check=spec=>checkedRequest({url,...spec},context(t),undefined,undefined,assert.fail);
  await assert.rejects(check({url:url+'/error'}),/HTTP 400/);
  await assert.rejects(check({status:201}),/assertion failed/);
  const headers=Object.fromEntries(Array.from({length:129},(_,i)=>['x-ref-'+i,'opaque-'+i]));
  for(const input of [{headers},{method:'POST',body:'{"token":"first","token":"second"}'}]){
    assert.equal((await check(input)).status,200);
  }
  const captures=[];
  await checkedRequest({url:url+'/error',status:400},context(t),undefined,undefined,e=>captures.push(e));
  assert.equal(captures[0].response.status,400);
});
