// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {tmpdir} from 'node:os';
import {request} from '../dist/journey/http.js';
import {createVariables} from '../dist/journey/variables.js';

async function fixture(t,handler){
  const server=createServer(handler);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  return 'http://127.0.0.1:'+server.address().port;
}
const context=extra=>({headers:{},signal:new AbortController().signal,cookies:new Map(),...extra});
const page=t=>fixture(t,(req,res)=>{
  if(req.url.startsWith('/xml')){
    res.setHeader('content-type','application/xml');
    return res.end('<a xmlns="urn:d" xmlns:m="urn:m"><b>one</b></a>');
  }
  if(req.url==='/many')return res.end('<p></p>'.repeat(4097));
  res.writeHead(201,{'content-type':'text/html'});res.end('<p>x1</p><p>x2</p><p>x3</p>');
});

test('regex subjects read the status code and the response URL',async t=>{
  const url=await page(t);
  const {extracted}=await request({url:url+'/order/77',status:201,extract:{
    code:{regex:'\\d+',subject:'http-code'},order:{regex:'/order/(\\d+)',subject:'url'}},
    'extract-regexp':{same:{regexp:'order/(\\d+)',subject:'url'}}},context());
  assert.deepEqual(extracted,{code:'201',order:'77',same:'77'});
});

test('match number zero picks a random match for every selector kind',async t=>{
  const url=await page(t);
  t.mock.method(Math,'random',()=>0.99);
  const {extracted}=await request({url,extract:{r:{regex:'x\\d','match-no':0},c:{css:'p','match-no':0}},
    'extract-css-jquery':{d:'p'}},context());
  assert.deepEqual(extracted,{r:'x3',c:'x3',d:'x3'});
});

test('use-namespaces keeps the default namespace and root prefixes stay usable',async t=>{
  const url=await page(t)+'/xml';
  const {extracted}=await request({url,extract:{plain:{xpath:'/a/b'},
    local:{xpath:'/*[namespace-uri()="urn:d"]/*','use-namespaces':true}}},context());
  assert.deepEqual(extracted,{plain:'one',local:'one'});
  await assert.rejects(request({url,extract:{v:{xpath:'/a/b','use-namespaces':true}}},context()),
    {message:/missing extraction for v/});
  await assert.rejects(request({url,extract:{v:{xpath:'//nope:b'}}},context()),{message:/XPath evaluation failed for v/});
});

test('selector limits and missing template groups fail loudly',async t=>{
  const url=await page(t);
  await assert.rejects(request({url:url+'/many',extract:{v:{css:'p'}}},context()),{message:/exceeded 4096 matches for v/});
  await assert.rejects(request({url:url+'/many',extract:{v:{regex:'<p>'}}},context()),{message:/exceeded 4096 matches for v/});
  await assert.rejects(request({url,'extract-regexp':{v:{regexp:'(x)',template:'$2$'}}},context()),/Invalid HTTP request/);
});

test('markup selectors honor the sensitive flag in both directions',async t=>{
  const url=await page(t);
  const vars=createVariables({},tmpdir(),{});
  await request({url,extract:{token:{regex:'x1',sensitive:false},short:{regex:'x2',sensitive:true}}},
    context({onSensitive:vars.mark}));
  assert.equal(vars.redact('x1 x2'),'x1 [REDACTED]');
});
