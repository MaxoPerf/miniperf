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
import {parse,stringify} from 'yaml';
import {compileNativeApi} from '../dist/journey/api-native-export.js';
import {discoverApiCorrelation} from '../dist/journey/api-correlation.js';
import {approveApiCorrelation} from '../dist/journey/api-correlation-lock.js';
import {createProvider} from '../dist/journey/provider.js';

const cli=join(import.meta.dirname,'../dist/cli.js');
const k6=process.env.MINIPERF_NATIVE_K6_BINARY || process.env.MINIPERF_K6_PATH;
const signal=new AbortController().signal;

function plan(base='https://example.test'){
  return stringify({version:1,execution:[{executor:'http',scenario:'s',concurrency:1,iterations:2}],scenarios:{s:{steps:[
    {id:'open',request:{url:base+'/open',status:200}},
    {id:'lookup',request:{url:base+'/lookup',status:200}},
  ]}}});
}
// Two visits whose producer body holds a fresh value and whose consumer URL carries it.
function visits(base,type,body,param='ref'){
  return [1,2].map(n=>[
    {id:'open',url:base+'/open',status:200,body:body(n),responseHeaders:{'content-type':type}},
    {id:'lookup',url:base+'/lookup?'+param+'='+'v'+n,status:200,body:'{}'},
  ]);
}
const xml=n=>'<?xml version="1.0"?><orders><order id="v'+n+'"/><note>hello</note></orders>';
const xmlText=n=>'<orders><ref>v'+n+'</ref></orders>';
const html=n=>'<html><body><form><input type="hidden" name="formRef" value="v'+n+'"></form></body></html>';

const found=(body,type)=>discoverApiCorrelation(plan(),visits('https://example.test',type,body)).candidates.map(c=>c.path);

test('XML attributes and leaf elements, and HTML inputs, become candidates with bounded public selectors',()=>{
  assert.deepEqual(found(xml,'application/xml'),['xml:/orders/order/@id']);
  assert.deepEqual(found(xmlText,'text/xml; charset=utf-8'),['xml:/orders/ref']);
  assert.deepEqual(found(html,'text/html'),['html:formRef']);
});

test('the candidate never carries a value and approval writes the same selector the k6 runtime reads',()=>{
  const recordings=visits('https://example.test','application/xml',xml);
  const review=discoverApiCorrelation(plan(),recordings);
  assert.doesNotMatch(JSON.stringify(review.candidates),/\bv1\b|\bv2\b/);
  const approved=approveApiCorrelation(plan(),recordings,review.digest,review.candidates.map(c=>c.id));
  const steps=parse(approved.yaml).scenarios.s.steps;
  assert.deepEqual(Object.values(steps[0].request.extract),[{xml:'/orders/order/@id'}]);
  assert.match(compileNativeApi(approved.yaml,'k6').files['main.js'],/"xml":\s*"\/orders\/order\/@id"/);
  const form=visits('https://example.test','text/html',html);
  const second=discoverApiCorrelation(plan(),form);
  const approvedHtml=approveApiCorrelation(plan(),form,second.digest,second.candidates.map(c=>c.id));
  assert.deepEqual(Object.values(parse(approvedHtml.yaml).scenarios.s.steps[0].request.extract),[{html:'formRef'}]);
});

test('ambiguous, private, malformed, prefixed, DOCTYPE and CDATA markup is never nominated and masks its values',()=>{
  const cases={
    'duplicate sibling':n=>'<orders><order id="v'+n+'"/><order id="w'+n+'"/></orders>',
    'private attribute name':n=>'<orders><order token="v'+n+'"/></orders>',
    'private element name':n=>'<orders><sessionId>v'+n+'</sessionId></orders>',
    'mixed content':n=>'<orders><order>v'+n+'<x/></order></orders>',
    'unclosed':n=>'<orders><order id="v'+n+'"></orders>',
    'doctype':n=>'<!DOCTYPE orders><orders><ref>v'+n+'</ref></orders>',
    'cdata':n=>'<orders><ref><![CDATA[v'+n+']]></ref></orders>',
    'prefixed':n=>'<a:orders xmlns:a="u"><a:ref>v'+n+'</a:ref></a:orders>',
    'numeric reference':n=>'<orders><ref>v&#'+(48+n)+';</ref></orders>',
    'too deep':n=>'<a><b><c><d><e><f><g><h><i>v'+n+'</i></h></g></f></e></d></c></b></a>',
  };
  for(const [name,body] of Object.entries(cases))assert.deepEqual(found(body,'application/xml'),[],name);
  const inputs={
    'duplicate name':n=>'<input name="formRef" value="v'+n+'"><input name="formRef" value="x">',
    'password input':n=>'<input type="password" name="formRef" value="v'+n+'">',
    'private name':n=>'<input name="csrfToken" value="v'+n+'">',
    'no value':n=>'<input name="formRef">',
    'unknown entity':n=>'<input name="formRef" value="v&bogus;'+n+'">',
    'inside comment':n=>'<!-- <input name="formRef" value="v'+n+'"> -->',
  };
  for(const [name,body] of Object.entries(inputs))assert.deepEqual(found(body,'text/html'),[],name);
  // A markup body sent with another media type is not parsed at all.
  assert.deepEqual(found(xml,'application/json'),[]);
});

test('a masked markup value that reaches a later query is not a candidate',()=>{
  const recordings=visits('https://example.test','application/xml',n=>'<orders><order token="v'+n+'"/></orders>');
  assert.deepEqual(discoverApiCorrelation(plan(),recordings).candidates,[]);
});

test('cookie values stay masked: a Set-Cookie value that reaches a query is still no candidate',()=>{
  const recordings=[1,2].map(n=>[
    {id:'open',url:'https://example.test/open',status:200,body:'{}',responseHeaders:{'set-cookie':'sid=v'+n+'; Path=/'}},
    {id:'lookup',url:'https://example.test/lookup?ref=v'+n,status:200,body:'{}'},
  ]);
  assert.deepEqual(discoverApiCorrelation(plan(),recordings).candidates,[]);
});

test('the provider accepts only bounded xml and html candidate paths',async t=>{
  const server=createServer(async(req,res)=>{
    for await(const chunk of req);
    res.end(JSON.stringify({choices:[{message:{content:JSON.stringify({ids:[]}),role:'assistant'},finish_reason:'stop'}]}));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const provider=createProvider({provider:'local',model:'test',signal,apiKey:'private-key',endpoint:'http://127.0.0.1:'+server.address().port+'/v1'});
  const base={id:'c-'+'a'.repeat(64),producer:'open',consumer:'lookup',parameter:'ref',ambiguous:false};
  for(const path of ['xml:/orders/order/@id','xml:/orders/ref','html:formRef'])
    assert.deepEqual(await provider.selectCorrelation([{...base,path}],signal),[],path);
  for(const path of ['xml:/orders//ref','xml:ref','xml:/orders/token','xml:/a/b/c/d/e/f/g/h/i','html:csrfToken','html:','xml:/orders/ref[1]'])
    await assert.rejects(provider.selectCorrelation([{...base,path}],signal),path);
});

test('k6 sends the XML attribute, the XML element and the HTML input value the review approved',{
  skip:!k6||process.platform==='win32',timeout:90000,
},async t=>{
  const cwd=await mkdtemp(join(tmpdir(),'api-markup-correlation-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  const hits=[];
  let visit=0;
  const server=createServer((req,res)=>{
    const url=new URL(req.url,'http://127.0.0.1');
    if(url.pathname==='/open'){
      visit++;
      const kind=['xml','element','html'][(visit-1)%3];
      const body=kind==='xml'?xml(visit):kind==='element'?xmlText(visit):html(visit);
      res.writeHead(200,{'content-type':kind==='html'?'text/html':'application/xml'}).end(body);
      hits.push(['open',kind]);
    }else{
      hits.push([url.pathname,[...url.searchParams]]);
      res.end('{}');
    }
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const base='http://127.0.0.1:'+server.address().port;
  // Approve one selector per kind from recorded visits, then run each approved plan on k6.
  const kinds=[['xml',xml,'application/xml'],['element',xmlText,'application/xml'],['html',html,'text/html']];
  for(const [index,[kind,body,type]] of kinds.entries()){
    const source=plan(base).replace('iterations: 2','iterations: 1');
    const recordings=visits(base,type,body);
    const review=discoverApiCorrelation(source,recordings);
    const approved=approveApiCorrelation(source,recordings,review.digest,review.candidates.map(c=>c.id));
    await writeFile(join(cwd,kind+'.yaml'),approved.yaml);
    visit=index;
    hits.length=0;
    const result=await promisify(execFile)(process.execPath,[cli,'run',kind+'.yaml','--executor','k6','--allow-generated','--json'],
      {cwd,timeout:75000,signal:t.signal,env:{...process.env,HOME:cwd,TMPDIR:cwd,MINIPERF_K6_PATH:resolve(k6)}})
      .then(out=>({...out,code:0}),err=>err);
    assert.equal(result.code,0,result.stderr+result.stdout);
    // The consumer received exactly the value the producer response held for this visit.
    assert.deepEqual(hits,[['open',kind],['/lookup',[['ref','v'+(index+1)]]]],kind);
  }
});
