// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtemp,writeFile,readFile,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {request} from '../dist/journey/http.js';
import {createVariables} from '../dist/journey/variables.js';

async function fixture(t, handler) {
  const server = createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {server.closeAllConnections();server.close();});
  return 'http://127.0.0.1:' + server.address().port;
}
const context=extra=>({headers:{},signal:new AbortController().signal,cookies:new Map(),...extra});
const html='<html><body><ul><li class="item" data-id="a1"> First\n  item </li><li class="item" data-id="a2">Second</li></ul>'+
  '<input name="JSESSIONID-x" value="s-123"></body></html>';
const xml='<?xml version="1.0"?><stock xmlns="urn:shop" xmlns:m="urn:meta"><sku code="A">one</sku><sku code="B">two</sku><m:tag>t</m:tag></stock>';
const page=(t)=>fixture(t,(req,res)=>{
  if(req.url==='/xml'){res.setHeader('content-type','application/xml');return res.end(xml);}
  if(req.url==='/login'){res.writeHead(302,{location:'/html','set-cookie':['sid=cookie-value-1; Path=/']});return res.end();}
  res.writeHead(200,{'content-type':'text/html','x-build':'b-77'});res.end(html);
});

test('native selectors pick the requested match and fail on a miss without a default',async t=>{
  const url=await page(t);
  const {extracted}=await request({url,extract:{
    second:{css:'li.item','match-no':2},id:{css:'li.item',attribute:'data-id'},first:{css:'li'},
    word:{regex:'data-id="(a\\d)"','match-no':2},whole:{regex:'s-\\d+'},
    pair:{regex:'name="(\\w+)-(\\w)"',template:'$2$:$1$'},build:{regex:'X-Build: (\\S+)',subject:'headers'},
    missing:{css:'table',default:'none'},
  }},context());
  assert.deepEqual(extracted,{second:'Second',id:'a1',first:'First item',word:'a2',whole:'s-123',
    pair:'x:JSESSIONID',build:'b-77',missing:'none'});
  for(const selector of [{css:'table'},{regex:'nothing'},{css:'li','match-no':3},{css:'li',attribute:'href'}])
    await assert.rejects(request({url,extract:{gone:selector}},context()),
      {name:'AssertionError',message:/missing extraction for gone/});
  const {extracted:x}=await request({url:url+'/xml',extract:{
    sku:{xpath:'/stock/sku','match-no':2},code:{xpath:'//sku/@code'},count:{xpath:'count(//sku)'},tag:{xpath:'//m:tag'},
  }},context());
  assert.deepEqual(x,{sku:'two',code:'A',count:'2',tag:'t'});
  await assert.rejects(request({url,extract:{bad:{xpath:'//li'}}},context()),{message:/expected an XML response/});
});

test('shorthand extractor keys keep JMeter defaults, match numbering and NOT_FOUND',async t=>{
  const url=await page(t);
  const {extracted}=await request({url,
    'extract-regexp':{first:'data-id="(\\w+)"',all:{regexp:'data-id="(\\w+)"','match-no':-1},no:'absent(x)',
      zero:{regexp:'s-\\d+',template:0}},
    'extract-css-jquery':{session:{expression:'input[name~=JSESSIONID-x]',attribute:'value'},blank:{expression:'li',attribute:'href'},
      gone:{expression:'table',default:'D'}},
  },context());
  assert.deepEqual(extracted,{first:'a1',all:'NOT_FOUND',all_1:'a1',all_2:'a2',all_matchNr:'2',no:'NOT_FOUND',
    zero:'s-123',session:'s-123',blank:'',gone:'D'});
  const {extracted:x}=await request({url:url+'/xml','extract-xpath':{sku:'/stock/sku',none:{xpath:'//none','validate-xml':false,
    'use-tolerant-parser':false,'ignore-whitespace':false}}},context());
  assert.deepEqual(x,{sku:'one',sku_1:'one',sku_2:'two',sku_matchNr:'2',none:'NOT_FOUND',none_matchNr:'0'});
});

test('cookie selectors read cookies set anywhere in the redirect chain',async t=>{
  const url=await page(t);
  const {extracted}=await request({url:url+'/login',extract:{sid:{cookie:'sid'},other:{cookie:'nope',default:''}}},context());
  assert.deepEqual(extracted,{sid:'cookie-value-1',other:''});
  await assert.rejects(request({url,extract:{sid:{cookie:'sid'}}},context()),{message:/missing extraction for sid/});
});

test('invalid selectors stop before dispatch and costly evaluation is bounded',async t=>{
  let calls=0;
  const url=await fixture(t,(req,res)=>{calls++;res.end(req.url==='/big'?'x'.repeat(1024*1024+1):'a'.repeat(40)+'!');});
  for(const bad of [{regex:'('},{regex:'\\Qx\\E'},{regex:'a',template:2},{xpath:'//a['},{css:'li['},{css:'li','match-no':-1}])
    await assert.rejects(request({url,extract:{v:bad}},context()),/Invalid HTTP request/);
  await assert.rejects(request({url,'extract-xpath':{v:{xpath:'//a','validate-xml':true}}},context()),/Invalid HTTP request/);
  await assert.rejects(request({url,extract:{v:{css:'a'}},'extract-regexp':{v:'(a)'}},context()),/Duplicate HTTP extraction/);
  assert.equal(calls,0);
  const started=Date.now();
  await assert.rejects(request({url,extract:{v:{regex:'^(a+)+$'}}},context()),{message:/exceeded 1000 ms/});
  assert.ok(Date.now()-started<10000);
  await assert.rejects(request({url:url+'/big',extract:{v:{regex:'x'}}},context()),/byte limit/);
});

test('sensitive extractions are marked and redacted through derived text',async t=>{
  const url=await page(t);
  const vars=createVariables({},tmpdir(),{secrets:{key:'declared-secret'}});
  const onSensitive=vars.mark;
  await request({url:url+'/login',extract:{sid:{cookie:'sid'},authToken:{css:'input',attribute:'value'},
    build:{header:'x-build',sensitive:true},plain:{css:'li'},token:{css:'table',default:'fallback-text'}}},context({onSensitive}));
  assert.equal(vars.redact('cookie-value-1 s-123 b-77 First item fallback-text declared-secret'),
    '[REDACTED] [REDACTED] [REDACTED] First item fallback-text [REDACTED]');
  assert.equal(vars.contains({header:'Bearer s-123'}),true);
  assert.equal(vars.contains(['public']),false);
});

test('a journey keeps extracted and tool-derived values out of its failure message',async t=>{
  const url=await fixture(t,(req,res)=>{
    res.setHeader('content-type','application/json');
    res.end('{"token":"tok-9f3a7c"}');
  });
  const root=await mkdtemp(join(tmpdir(),'miniperf-sensitive-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  await writeFile(join(root,'tool.mjs'),
    'export const encode=args=>Buffer.from(args.value).toString("base64");\n'+
    'export const fail=args=>{throw Error("nope")};\n');
  await writeFile(join(root,'project.yml'),`
tools: {codec: ./tool.mjs}
execution: [{scenario: s, iterations: 1}]
scenarios:
  s:
    steps:
      - request: {url: '${url}', extract: {token: $.token}}
      - call: codec.encode
        with: {value: '\${token}'}
        save: encoded
      - barrier: {name: '\${token}|\${encoded}', count: 2, timeoutMs: 50}
`);
  await assert.rejects(promisify(execFile)(process.execPath,
    [resolve('dist/cli.js'),'run','project.yml','--trust-tools','--output','results','--json'],{cwd:root}),
    error=>{
      assert.match(error.stdout+error.stderr,/barrier:\[REDACTED\]\|\[REDACTED\]/);
      assert.doesNotMatch(error.stdout+error.stderr,/tok-9f3a7c|dG9rLTlmM2E3Yw/);
      return true;
    });
});
