// tier: e2e
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import test from 'node:test';
import {promisify} from 'node:util';
import {stringify} from 'yaml';

// Real-k6 run of the cookie, XML and HTML selectors: one visit per case, the follow-up request must carry
// the extracted value exactly, and a missing, duplicate or malformed value must stop the iteration before
// the follow-up request. Requires the pinned k6 binary.
const k6=process.env.MINIPERF_NATIVE_K6_BINARY||process.env.MINIPERF_K6_PATH;
const cli=join(import.meta.dirname,'../dist/cli.js');
const xml=body=>({type:'application/xml',body});
const html=body=>({type:'text/html',body});
const input=(value,extra='')=>'<form '+extra+'><input name="formRef" value="'+value+'"></form>';

// value is the expected follow-up query value, or undefined when the iteration must fail closed.
const kinds={
  setCookie:{selector:{setCookie:'sid'},cases:[
    [{cookies:['sid=private-one']},'private-one'],
    [{cookies:[]}],
    [{cookies:['sid=private-a','sid=private-b']}],
    [{cookies:['sid=private,comma']}],
    [{cookies:['other=private-x']}],
    [{cookies:['sid=private-final']},'private-final'],
  ]},
  xml:{selector:{xml:'/orders/order/@id'},cases:[
    [xml('<?xml version="1.0"?><orders><order id="private-one"/></orders>'),'private-one'],
    [xml('<orders></orders>')],
    [xml('<orders><order id="private-a"/><order id="private-b"/></orders>')],
    [xml('<orders><order id="private-open"></orders>')],
    [{type:'text/plain',body:'<orders><order id="private-wrong-type"/></orders>'}],
    [xml('<!DOCTYPE orders><orders><order id="private-doctype"/></orders>')],
    [xml('<orders><!-- <order id="private-decoy"/> --><order id="private-final"/></orders>'),'private-final'],
  ]},
  html:{selector:{html:'formRef'},cases:[
    [html(input('private-one')),'private-one'],
    [html('<form></form>')],
    [html(input('private-a')+input('private-b'))],
    [html('<form><input name="formRef"></form>')],
    [html('<!-- <input name="formRef" value="private-open">')],
    [html(input('private-final','id="x"')+'<!-- <input name="formRef" value="private-decoy"> -->'),'private-final'],
  ]},
};

for(const [kind,{selector,cases}] of Object.entries(kinds)){
  test('real k6 '+kind+' selector extracts once and fails closed on missing, duplicate and malformed values',{
    skip:!k6&&'Requires native k6',timeout:90000,
  },async t=>{
    const cwd=await mkdtemp(join(tmpdir(),'api-body-k6-'));
    t.after(()=>rm(cwd,{recursive:true,force:true}));
    const hits=[];
    let visit=0;
    const server=createServer((req,res)=>{
      const url=new URL(req.url,'http://127.0.0.1');
      if(url.pathname==='/open')visit++;
      hits.push([visit,url.pathname,[...url.searchParams]]);
      if(url.pathname!=='/open')return res.end('done');
      const [reply]=cases[visit-1];
      if(reply.cookies)res.setHeader('Set-Cookie',reply.cookies);
      res.writeHead(200,reply.type?{'Content-Type':reply.type}:{}).end(reply.body??'ok');
    });
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    t.after(()=>{server.closeAllConnections();server.close();});
    const base='http://127.0.0.1:'+server.address().port;
    await writeFile(join(cwd,'api.yaml'),stringify({
      version:1,
      execution:[{executor:'http',scenario:'shop',concurrency:1,iterations:cases.length}],
      scenarios:{shop:{steps:[
        {id:'open',request:{url:base+'/open',status:200,extract:{order:selector}}},
        {id:'lookup',request:{url:base+'/lookup',status:200,query:{ref:'${order}'}}},
      ]}},
    }));
    const result=await promisify(execFile)(process.execPath,[
      cli,'run','api.yaml','--executor','k6','--allow-generated','--json',
    ],{cwd,timeout:75000,signal:t.signal,env:{...process.env,HOME:cwd,TMPDIR:cwd,MINIPERF_K6_PATH:resolve(k6)}})
      .then(out=>({...out,code:0}),err=>err);
    const expected=[];
    let failed=0;
    for(const [index,[,value]] of cases.entries()){
      expected.push([index+1,'/open',[]]);
      if(value===undefined)failed++;
      else expected.push([index+1,'/lookup',[['ref',value]]]);
    }
    assert.doesNotMatch(result.stdout+result.stderr,/private-/);
    assert.deepEqual(hits,expected,result.stderr);
    assert.equal(result.code,3,result.stderr);
    const report=JSON.parse(result.stdout);
    assert.equal(report.ok,false);
    assert.deepEqual(report.observed,{requests:expected.length,failed});
  });
}
