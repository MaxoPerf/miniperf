// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {compileNativeApi} from '../dist/journey/api-native-export.js';
import {project,runGatling,runJMeter,runK6,runLocust,serve,skipGatling,skipJMeter,skipK6,skipLocust} from './api-intent-fixture.mjs';

// Each construct runs on every engine that is installed here and must produce the same ordered
// (method, path, status) sequence.
const engines=[['k6','k6',skipK6,runK6],['locust','locust',skipLocust,runLocust],['jmeter','jmeter',skipJMeter,runJMeter],['gatling','gatling',skipGatling,runGatling]];

const content='first line\nsecond line é\n';
const cases={
  branch:{
    steps:`      - id: me
        request: {url: 'BASE/me', status: 200, extract: {role: '$.role'}}
      - if: {var: role, equals: admin}
        then:
          - id: admin-page
            request: {url: 'BASE/admin', status: 200}
        else:
          - id: user-page
            request: {url: 'BASE/user', status: 200}
`,
    handler:()=>(req,res)=>res.writeHead(200,{'content-type':'application/json'}).end(req.url==='/me'?'{"role":"guest"}':'{}'),
    ok:true,sequence:[['GET','/me',200],['GET','/user',200]],
  },
  // The taken side too: a condition that is always false would still pass the case above.
  'branch taken':{
    steps:`      - id: me
        request: {url: 'BASE/me', status: 200, extract: {role: '$.role'}}
      - if: {var: role, equals: 'site admin+1'}
        then:
          - id: admin-page
            request: {url: 'BASE/admin', status: 200}
        else:
          - id: user-page
            request: {url: 'BASE/user', status: 200}
`,
    handler:()=>(req,res)=>res.writeHead(200,{'content-type':'application/json'}).end(req.url==='/me'?'{"role":"site admin+1"}':'{}'),
    ok:true,sequence:[['GET','/me',200],['GET','/admin',200]],
  },
  retry:{
    steps:`      - id: flaky
        request: {url: 'BASE/flaky', status: 200, retry: {attempts: 4, delayMs: 10, statuses: [503]}}
`,
    handler:()=>{let n=0;return (req,res)=>res.writeHead(++n<3?503:200).end('{}');},
    ok:true,sequence:[['GET','/flaky',503],['GET','/flaky',503],['GET','/flaky',200]],
  },
  'retry exhausted':{
    steps:`      - id: flaky
        request: {url: 'BASE/flaky', status: 200, retry: {attempts: 3, delayMs: 10, statuses: [503]}}
`,
    handler:()=>(req,res)=>res.writeHead(503).end('{}'),
    ok:false,sequence:[['GET','/flaky',503],['GET','/flaky',503],['GET','/flaky',503]],
  },
  'retry then extract':{
    steps:`      - id: ticket
        request: {url: 'BASE/ticket', status: 200, extract: {ticket: '$.ticket'}, retry: {attempts: 3, delayMs: 10, statuses: [503]}}
      - request: {url: 'BASE/use', status: 200, query: {t: '\${ticket}'}}
`,
    handler:(seen)=>{let n=0;return (req,res)=>{
      if(req.url.startsWith('/use'))seen.push(req.url);
      res.writeHead(++n<2?503:200,{'content-type':'application/json'}).end(n<2?'{}':'{"ticket":"t-1"}');
    };},
    ok:true,sequence:[['GET','/ticket',503],['GET','/ticket',200],['GET','/use',200]],seen:['/use?t=t-1'],
  },
  cleanup:{
    steps:`      - request: {url: 'BASE/boom', status: 200}
      - request: {url: 'BASE/after', status: 200}
      - request: {url: 'BASE/session', method: DELETE, status: 200, cleanup: true}
`,
    handler:()=>(req,res)=>res.writeHead(req.url==='/boom'?500:200).end('{}'),
    ok:false,sequence:[['GET','/boom',500],['DELETE','/session',200]],
  },
  // Cleanup runs outside the block that a failure leaves, so its retry has to stop by itself.
  'cleanup retry ending in failure':{
    steps:`      - request: {url: 'BASE/me', status: 200}
      - request: {url: 'BASE/session', status: 200, cleanup: true, retry: {attempts: 4, delayMs: 10, statuses: [503]}}
`,
    handler:()=>{let n=0;return (req,res)=>res.writeHead(req.url==='/me'?200:++n<2?503:500).end('{}');},
    ok:false,sequence:[['GET','/me',200],['GET','/session',503],['GET','/session',500]],
  },
  upload:{
    steps:`      - id: send
        request: {url: 'BASE/upload', method: POST, status: 201, upload: {field: report, filename: report.txt, contentType: text/plain, content: ${JSON.stringify(content)}}}
`,
    handler:(seen)=>(req,res,body)=>{
      const part=/filename="([^"]+)"\r\nContent-Type: ([^\r]+)\r\n\r\n([\s\S]*?)\r\n--/i.exec(body.toString('utf8'));
      seen.push([req.headers['content-type'].split(';')[0],part?.[1],part?.[2],part&&createHash('sha256').update(part[3]).digest('hex')]);
      res.writeHead(201).end('{}');
    },
    ok:true,sequence:[['POST','/upload',201]],
    seen:[['multipart/form-data','report.txt','text/plain',createHash('sha256').update(content).digest('hex')]],
  },
};

for(const [name,spec] of Object.entries(cases))
  for(const [engine,executor,skip,run,only] of engines)
    if(!only||only.includes(name))test(`${engine} observes the same sequence for ${name}`,{skip,timeout:120000},async t=>{
      const seen=[];
      const {base,log}=await serve(t,spec.handler(seen));
      const {files}=compileNativeApi(project(spec.steps,base),executor);
      const result=await run(t,files);
      assert.equal(result.code===0,spec.ok,result.stderr+result.stdout);
      assert.deepEqual(log,spec.sequence);
      if(spec.seen)assert.deepEqual(seen,spec.seen);
    });
