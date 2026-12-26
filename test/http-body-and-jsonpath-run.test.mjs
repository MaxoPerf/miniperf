// tier: e2e
// Real files against a local server, on one core and on several: GET and HEAD with a body, JSONPath filters and
// descent in checks and extractions, how a number compares with a text, and the content type of a text body.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {stringify} from 'yaml';
import {runJourney} from '../dist/journey/api.js';

const cli=resolve('dist/cli.js');
const document={
  items:[{id:1,kind:'a',price:5},{id:2,kind:'b',price:15},{id:3,kind:'a',price:25}],
  tree:{id:9,child:{id:10,list:[{id:11}]}},
  count:2,code:'7',
};

async function target(t) {
  const dir=await mkdtemp(join(tmpdir(),'http-body-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const seen=[];
  const server=createServer(async (request,response)=>{
    let body='';
    for await (const chunk of request)body+=chunk;
    seen.push({method:request.method,url:request.url,body,type:request.headers['content-type'],length:request.headers['content-length']});
    if(request.url==='/data')response.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify(document));
    else response.end('ok');
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  return {dir,seen,base:'http://127.0.0.1:'+server.address().port};
}

const transactions=requests=>Object.entries(requests).map(([label,request])=>({transaction:label,steps:[{request}]}));
const project=(steps,executionOptions={})=>({version:1,scenarios:{s:{steps}},
  execution:[{scenario:'s',executor:'http',iterations:2,concurrency:2,onFailure:'next-transaction',...executionOptions}]});

/** One run in this process. Returns the transaction samples by label. */
async function run(t,base,requests,cores) {
  const file=join(base.dir,'run-'+cores+'.yaml');
  await writeFile(file,stringify(project(transactions(requests))));
  const samples=[];
  await runJourney(file,{directory:join(base.dir,'out-'+cores),signal:t.signal,cores,frozen:true,
    sample:sample=>{if(sample.sampleKind==='transaction')samples.push(sample);}});
  const byLabel={};
  for(const sample of samples)(byLabel[sample.label]??=[]).push(sample.outcome);
  return byLabel;
}
const allPassed=(byLabel,label,count=4)=>byLabel[label]?.length===count&&byLabel[label].every(outcome=>outcome==='passed');
const noneePassed=(byLabel,label,count=4)=>byLabel[label]?.length===count&&byLabel[label].every(outcome=>outcome!=='passed');

for(const cores of [1,2]) {
  test('GET and HEAD send the body that is written, on '+cores+' core(s)',async t=>{
    const base=await target(t);
    const outcome=await run(t,base,{
      get:{url:base.base+'/get',method:'GET',body:'abc'},
      head:{url:base.base+'/head',method:'HEAD',body:'xyz'},
      json:{url:base.base+'/json',method:'GET',json:{a:1}},
      plain:{url:base.base+'/plain'},
    },cores);
    for(const label of ['get','head','json','plain'])assert.ok(allPassed(outcome,label),label+' '+JSON.stringify(outcome));
    const of=url=>base.seen.filter(item=>item.url===url);
    assert.equal(of('/get').length,4);
    assert.ok(of('/get').every(item=>item.method==='GET'&&item.body==='abc'&&item.length==='3'));
    assert.ok(of('/head').every(item=>item.method==='HEAD'&&item.body==='xyz'));
    assert.ok(of('/json').every(item=>item.method==='GET'&&item.body==='{"a":1}'&&item.type==='application/json'));
    assert.ok(of('/plain').every(item=>item.body===''&&item.length===undefined));
  });

  test('JSONPath filters, descent, wildcards, slices and unions pass and fail as written, on '+cores+' core(s)',async t=>{
    const base=await target(t);
    const check=(jsonpath,expected)=>({url:base.base+'/data','assert-jsonpath':[{jsonpath,'expected-value':expected}]});
    const url=base.base+'/data';
    const outcome=await run(t,base,{
      filter:check("$.items[?(@.kind=='a')].id",[1,3]),
      and:check("$.items[?(@.kind=='a' && @.price>10)].id",[3]),
      or:check("$.items[?(@.kind=='b' || @.price<10)].id",[1,2]),
      compare:check('$.items[?(@.price>=15)].id',[2,3]),
      descent:check('$..id',[1,2,3,9,10,11]),
      deep:check('$.tree..id',[9,10,11]),
      wildcard:check('$.items[*].kind',['a','b','a']),
      slice:check('$.items[1:].id',[2,3]),
      union:check('$.items[0,2].id',[1,3]),
      exists:{url,'assert-jsonpath':[{jsonpath:'$.items[?(@.kind)].id'}]},
      absent:{url,'assert-jsonpath':[{jsonpath:'$.items[?(@.nothing)].id',validate:false}]},
      wrongFilter:check("$.items[?(@.kind=='a')].id",[1]),
      wrongAnd:check("$.items[?(@.kind=='a' && @.price>30)].id",[3]),
      wrongDescent:check('$..id',[1,2,3]),
      none:{url,'assert-jsonpath':[{jsonpath:"$.items[?(@.kind=='z')].id"}]},
    },cores);
    for(const label of ['filter','and','or','compare','descent','deep','wildcard','slice','union','exists','absent'])
      assert.ok(allPassed(outcome,label),label+' '+JSON.stringify(outcome));
    for(const label of ['wrongFilter','wrongAnd','wrongDescent','none'])assert.ok(noneePassed(outcome,label),label+' '+JSON.stringify(outcome));
  });

  test('JSONPath extractions with filters and descent feed the next request, on '+cores+' core(s)',async t=>{
    const base=await target(t);
    const outcome=await run(t,base,{
      read:{url:base.base+'/data',extract:{
        cheap:"$.items[?(@.kind=='a' && @.price<10)].id",
        every:'$..id',
        tail:'$.items[-1].id',
        slice:'$.items[1:3].price',
      }},
      use:{url:base.base+'/use/${cheap.0}/${every.5}/${tail}/${slice.0}-${slice.1}'},
    },cores);
    assert.ok(allPassed(outcome,'use'),JSON.stringify(outcome));
    assert.equal(base.seen.filter(item=>item.url==='/use/1/11/3/15-25').length,4);
  });

  test('the first match of a path is taken on request and compared with its type, on '+cores+' core(s)',async t=>{
    const base=await target(t);
    const url=base.base+'/data';
    const check=(jsonpath,expected)=>({url,'assert-jsonpath':[{jsonpath,first:true,...(expected!==undefined&&{'expected-value':expected})}]});
    const outcome=await run(t,base,{
      read:{url,extract:{id:{jsonpath:'$..id',first:true},none:{jsonpath:"$.items[?(@.kind=='z')].id",first:true,default:'gone'}}},
      use:{url:base.base+'/first/${id}/${none}'},
      list:check('$.items[*].kind','a'),
      number:check('$..id',1),
      exists:check('$..price'),
      other:check('$.items[*].kind','b'),
      numberAsText:check('$..id','1'),
      single:check('$.count','2'),
      missing:check('$..nothing'),
    },cores);
    for(const label of ['use','list','number','exists'])assert.ok(allPassed(outcome,label),label+' '+JSON.stringify(outcome));
    for(const label of ['other','numberAsText','single','missing'])assert.ok(noneePassed(outcome,label),label+' '+JSON.stringify(outcome));
    assert.equal(base.seen.filter(item=>item.url==='/first/1/gone').length,4);
  });

  test('a number and a text compare as documented in a check, on '+cores+' core(s)',async t=>{
    const base=await target(t);
    const url=base.base+'/data';
    const check=(jsonpath,expected)=>({url,'assert-jsonpath':[{jsonpath,'expected-value':expected}]});
    const outcome=await run(t,base,{
      numberAsText:check('$.count','2'),
      numberAsNumber:check('$.count',2),
      textAsText:check('$.code','7'),
      textAsNumber:check('$.code',7),
      numberAsOtherText:check('$.count','2.0'),
      numberInFilterAsText:check("$.items[?(@.id=='1')].id",[1]),
      numberInFilter:check('$.items[?(@.id==1)].id',[1]),
      objectAsText:check('$.tree','[object Object]'),
    },cores);
    for(const label of ['numberAsText','numberAsNumber','textAsText','numberInFilter'])assert.ok(allPassed(outcome,label),label+' '+JSON.stringify(outcome));
    for(const label of ['textAsNumber','numberAsOtherText','numberInFilterAsText','objectAsText'])
      assert.ok(noneePassed(outcome,label),label+' '+JSON.stringify(outcome));
  });
}

/** The command of the installed package. A platform run has an assignment and a manifest. */
async function command(base,cores,{platform}) {
  const file=join(base.dir,'text-'+cores+(platform?'-platform':'')+'.yaml');
  await writeFile(file,stringify(project(transactions({
    text:{url:base.base+'/text',method:'POST',body:'hello'},
    named:{url:base.base+'/named',method:'POST',body:'hello',headers:{'Content-Type':'application/x-custom'}},
    json:{url:base.base+'/jsonbody',method:'POST',json:{a:1}},
  }),{iterations:1,concurrency:2})));
  const manifest=join(base.dir,'manifest.json');
  await writeFile(manifest,JSON.stringify({version:1,scenarios:[{executor:'http',scenarioRef:'s',scenarioId:'scn-0000000001',executionIndex:0,artifactStem:'00-scn-0000000001'}]}));
  const args=['run',file,'--json','--output',join(base.dir,'cli-'+cores+(platform?'p':'')),'--cores',String(cores),...platform?['--platform-run']:[]];
  const child=spawn(process.execPath,[cli,...args],{cwd:base.dir,stdio:['ignore','pipe','pipe'],
    env:{PATH:process.env.PATH,HOME:base.dir,...platform&&{MAXOPERF_RUN_ID:'run-1',MAXOPERF_RUNNER_ID:'worker-1',MAXOPERF_SCENARIO_MANIFEST:manifest}}});
  let text='';
  child.stdout.on('data',d=>{text+=d;});
  child.stderr.on('data',d=>{text+=d;});
  const [code]=await once(child,'close');
  assert.equal(code,0,text);
}

for(const cores of [1,2]) {
  test('a text body has the header of the standalone command and none in a platform run, on '+cores+' core(s)',async t=>{
    const standalone=await target(t);
    await command(standalone,cores,{platform:false});
    const text=standalone.seen.filter(item=>item.url==='/text');
    assert.equal(text.length,2);
    assert.ok(text.every(item=>item.body==='hello'&&item.type==='text/plain;charset=UTF-8'),JSON.stringify(text));

    const platform=await target(t);
    await command(platform,cores,{platform:true});
    const sent=url=>platform.seen.filter(item=>item.url===url);
    assert.equal(sent('/text').length,2);
    assert.ok(sent('/text').every(item=>item.body==='hello'&&item.type===undefined&&item.length==='5'),JSON.stringify(sent('/text')));
    // A header that the file sets, and the type of a JSON body, are untouched.
    assert.ok(sent('/named').every(item=>item.type==='application/x-custom'));
    assert.ok(sent('/jsonbody').every(item=>item.type==='application/json'));
  });
}
