// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runJourney} from '@maxoperf/miniperf';

async function serve(t,respond) {
  const calls=[];
  const server=createServer((req,res)=>{
    let body='';
    req.setEncoding('utf8').on('data',chunk=>body+=chunk).on('end',()=>{
      calls.push({method:req.method,path:req.url,headers:req.headers,body});
      respond(req,res);
    });
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  return {calls,base:'http://127.0.0.1:'+server.address().port};
}

async function run(t,text,options={}) {
  const directory=await mkdtemp(join(tmpdir(),'journey-scopes-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const file=join(directory,'journey.yaml');
  await writeFile(file,text);
  await runJourney(file,{directory:join(directory,'out'),signal:t.signal,...options});
}

test('headers merge, replace and remove at every scope, in any letter case, and stay on their origin',async t=>{
  const other=await serve(t,(_,res)=>res.end('ok'));
  const {base,calls}=await serve(t,(req,res)=>{
    if(req.url==='/away')res.writeHead(302,{location:other.base+'/landed'});
    res.end('ok');
  });
  await run(t,`
headers: {X-Project: project, X-Shared: project, X-Drop-Scenario: project, X-Drop-Transaction: project, X-Drop-Request: project}
scenarios:
  visit:
    headers: {x-SHARED: scenario, x-drop-scenario: null, X-Scenario: scenario}
    steps:
      - transaction: checkout
        headers: {X-shared: transaction, X-DROP-TRANSACTION: null, X-Transaction: transaction}
        steps:
          - request: {url: "${base}/request", headers: {x-shared: request, x-drop-request: null, X-Request: request}}
          - request: {url: "${base}/transaction"}
          - request: {url: "${base}/away"}
      - request: {url: "${base}/scenario"}
`);
  const names=['project','scenario','transaction','request','shared','drop-scenario','drop-transaction','drop-request'];
  const sent=call=>[call.path,Object.fromEntries(names.flatMap(name=>
    call.headers['x-'+name]===undefined?[]:[[name,call.headers['x-'+name]]]))];
  const inside={project:'project',scenario:'scenario',transaction:'transaction'};
  assert.deepEqual(calls.map(sent),[
    ['/request',{...inside,request:'request',shared:'request'}],
    ['/transaction',{...inside,shared:'transaction','drop-request':'project'}],
    ['/away',{...inside,shared:'transaction','drop-request':'project'}],
    ['/scenario',{project:'project',scenario:'scenario',shared:'scenario',
      'drop-transaction':'project','drop-request':'project'}],
  ]);
  assert.deepEqual(other.calls.map(sent),[['/landed',{}]]);
});

test('a native load driver refuses headerRules before sending anything',async t=>{
  const {base,calls}=await serve(t,(_,res)=>res.end('ok'));
  for(const [project,scenario] of [['headerRules: {"'+base+'": {X-Scoped: a}}',''],['','headerRules: {"'+base+'": {X-Scoped: a}}']])
    await assert.rejects(run(t,`
${project}
execution: [{executor: http, driver: k6, scenario: visit, concurrency: 1, iterations: 1}]
scenarios:
  visit:
    ${scenario}
    steps:
      - request: {url: "${base}/never"}
`,{allowGenerated:true}),/native HTTP (project|scenario).*headerRules|headerRules.*native HTTP/);
  assert.equal(calls.length,0);
});

// Output of projectHttpJourney (MaxoPerf packages/test-config/src/miniperf-http.ts) for one
// request per builder method, using every InteractiveHttpRequest field except urlBase (last test).
const builder=`version: 1
scenarios:
  builder:
    steps:
      - label: create
        request:
          method: POST
          url: __BASE__/orders
          headers:
            x-client: builder
            content-type: application/json
          params:
            - - tag
              - a
            - - tag
              - b
          body: '{"item":"tea","price":"$\${9}"}'
          status: 201
          assert:
            contains:
              - '"id"'
          assert-jsonpath:
            - jsonpath: $.item
              expected-value: tea
          extract:
            orderId:
              jsonpath: $.id
            missing:
              jsonpath: $.nothing
              default: none
      - label: __BASE__/orders/\${orderId}
        request:
          method: PUT
          url: __BASE__/orders/\${orderId}
          headers:
            x-missing: \${missing}
            content-type: application/x-www-form-urlencoded
          body: a=1&b=2
      - label: __BASE__/orders/\${orderId}
        request:
          method: PATCH
          url: __BASE__/orders/\${orderId}
          headers:
            content-type: text/plain
          body: plain
      - label: __BASE__/orders/\${orderId}
        request:
          method: DELETE
          url: __BASE__/orders/\${orderId}
          headers:
            content-type: application/xml
          body: <a/>
      - label: __BASE__/orders/\${orderId}
        request:
          method: GET
          url: __BASE__/orders/\${orderId}
      - label: __BASE__/orders
        request:
          method: HEAD
          url: __BASE__/orders
      - label: __BASE__/orders
        request:
          method: OPTIONS
          url: __BASE__/orders
`;

test('a MaxoPerf API builder projection runs natively with each method, body, check and extract',async t=>{
  const {base,calls}=await serve(t,(req,res)=>{
    if(req.method==='POST')res.writeHead(201,{'content-type':'application/json'});
    res.end(req.method==='POST'?'{"id":"o-1","item":"tea"}':'ok');
  });
  await run(t,builder.replaceAll('__BASE__',base));
  assert.deepEqual(calls.map(c=>[c.method,c.path,c.headers['content-type']??null,c.body]),[
    ['POST','/orders?tag=a&tag=b','application/json','{"item":"tea","price":"${9}"}'],
    ['PUT','/orders/o-1','application/x-www-form-urlencoded','a=1&b=2'],
    ['PATCH','/orders/o-1','text/plain','plain'],
    ['DELETE','/orders/o-1','application/xml','<a/>'],
    ['GET','/orders/o-1',null,''],
    ['HEAD','/orders',null,''],
    ['OPTIONS','/orders',null,''],
  ]);
  assert.equal(calls[0].headers['x-client'],'builder');
  assert.equal(calls[1].headers['x-missing'],'none');
});

test('the projected status and JSON checks fail the run when the response differs',async t=>{
  const {base,calls}=await serve(t,(_,res)=>{
    res.writeHead(201,{'content-type':'application/json'});
    res.end('{"id":"o-1","item":"coffee"}');
  });
  await assert.rejects(run(t,builder.replaceAll('__BASE__',base)),/HTTP assertion failed/);
  assert.equal(calls.length,1);
});

test('projected urlBase chips reach the bound tunnel and virtual service origins',async t=>{
  const tunnel=await serve(t,(_,res)=>res.end('ok'));
  const service=await serve(t,(_,res)=>res.end('ok'));
  // projectHttpJourney output for one tunnel and one virtual_service urlBase chip.
  const text=`
version: 1
scenarios:
  main:
    steps:
      - label: /orders
        request:
          method: GET
          url: \${tunnel.APP}/orders
      - label: /stock
        request:
          method: GET
          url: \${env.MAXOPERF_VS_SHOP_URL}/stock
`;
  const env={MAXOPERF_VS_SHOP_URL:service.base};
  await assert.rejects(run(t,text,{env}),/Missing tunnel APP/);
  assert.equal(tunnel.calls.length+service.calls.length,0);
  await run(t,text,{env,tunnels:{APP:tunnel.base}});
  assert.deepEqual([tunnel.calls.map(c=>c.path),service.calls.map(c=>c.path)],[['/orders'],['/stock']]);
});
