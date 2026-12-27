// tier: e2e
import test,{describe} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {once} from 'node:events';
import {existsSync} from 'node:fs';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {parse,stringify} from 'yaml';

/** A shop and a model on one server. `hits` are the paths of the shop, `calls` the questions to the model. */
async function setup(t){
  const dir=await mkdtemp(join(tmpdir(),'journey-flags-')),hits=[],calls=[];
  const server=createServer(async(req,res)=>{
    let raw='';
    for await(const part of req)raw+=part;
    res.setHeader('content-type','application/json');
    if(!/^\/(judge|v1)\b/.test(req.url)){
      hits.push(req.url);
      return res.end(req.url==='/tool'?'{"schemaVersion":1,"result":{"quantity":3}}':'{"status":"paid"}');
    }
    const body=JSON.parse(raw),text=body.messages.at(-1).content;
    calls.push({url:req.url,model:body.model,stream:body.stream,key:req.headers.authorization});
    const content=JSON.stringify(req.url.startsWith('/judge')?{judge:{score:.9,verdict:'pass',reasoning:'ok'}}:text.includes('observationId')
      ?{decision:{schemaVersion:2,kind:'assertion',observationId:JSON.parse(text).evidence.observationId,outcome:'pass'}}
      :{steps:[{request:{method:'GET',url:/GET (\S+) and expect/.exec(text)[1],status:200,followRedirects:false}}],
        ...(body.messages[0].content.includes('"left"')&&{left:[]})});
    if(!body.stream)return res.end(JSON.stringify({choices:[{message:{content},finish_reason:'stop'}]}));
    res.setHeader('content-type','text/event-stream');
    res.end('data: '+JSON.stringify({choices:[{index:0,delta:{content},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n');
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();return rm(dir,{recursive:true,force:true});});
  const base='http://127.0.0.1:'+server.address().port,
    // Without the search path of the user no installed agent answers in place of the model below.
    env={PATH:dir,HOME:dir,XDG_CONFIG_HOME:dir,JUDGE_KEY:'judge-key'};
  const run=(...args)=>new Promise(done=>{
    hits.length=calls.length=0;
    execFile(process.execPath,[resolve('dist/cli.js'),...args],{cwd:dir,env,timeout:30000},
      (error,stdout,stderr)=>done({code:error?error.code:0,stdout,stderr}));
  });
  const json=async(...args)=>{
    const result=await run(...args,'--json');
    assert.equal(result.code,0,args.join(' ')+'\n'+result.stderr+result.stdout);
    return JSON.parse(result.stdout);
  };
  const refused=async(error,...args)=>{
    const result=await run(...args);
    assert.notEqual(result.code,0,args.join(' '));
    assert.match(result.stderr,error,args.join(' '));
    assert.deepEqual([hits,calls],[[],[]],args.join(' '));
  };
  const write=(name,steps,more={})=>writeFile(join(dir,name),stringify({version:1,execution:[{scenario:'shop',executor:'http'}],scenarios:{shop:{steps}},...more}));
  return {dir,base,env,hits,calls,run,json,refused,write};
}
const paid={ai:{instruction:'The order is paid',mode:'runtime',action:'assert'}};

describe('options of a journey',{concurrency:2},()=>{
  // feature: cliFlags/compile-only cliFlags/runtime-only cliFlags/show cliFlags/reset cliFlags/stream
  test('saved AI settings answer the phase that they were saved for, until they are reset',{timeout:90000},async t=>{
    const {dir,base,calls,json,refused,write}=await setup(t);
    const save=(model,...flags)=>json('ai','use','local','--endpoint',base+'/v1','--model',model,...flags);
    await save('decider','--runtime-only');
    await write('shop.yaml',[{ai:'GET '+base+'/order and expect 200'},paid]);
    await refused(/needs an AI provider to compile/,'compile','shop.yaml');
    await save('compiler','--compile-only');
    await json('compile','shop.yaml');
    assert.deepEqual(calls.map(row=>[row.model,row.stream]),[['compiler',false]]);
    await json('run','shop.yaml','--frozen');
    assert.deepEqual(calls.map(row=>row.model),['decider']);
    await json('run','shop.yaml','--frozen','--provider','local','--model','shared','--endpoint',base+'/v1','--stream');
    assert.deepEqual(calls.map(row=>[row.model,row.stream]),[['shared',true]]);
    await refused(/provider/,'run','shop.yaml','--frozen','--stream');
    await refused(/Usage/,'ai','use','local','--compile-only','--runtime-only');
    const shown=await json('ai','use','--show');
    assert.deepEqual([shown.compile.model,shown.runtime.model],['compiler','decider']);
    await json('ai','use','--reset');
    assert.equal(existsSync(join(dir,'miniperf/config.json')),false);
    assert.equal((await json('ai','use','--show')).compile,undefined);
    await refused(/provider/,'run','shop.yaml','--frozen');
  });

  // feature: cliFlags/correlate
  test('compile sends no probe unless --correlate is given',{timeout:90000},async t=>{
    const {base,hits,run,write}=await setup(t);
    await write('shop.yaml',[{ai:'GET '+base+'/order and expect 200'},{ai:'GET '+base+'/cart and expect 200'}]);
    const provider=['--compile-provider','local','--compile-model','m','--compile-endpoint',base+'/v1'];
    const plain=await run('compile','shop.yaml',...provider);
    assert.equal(plain.code,0,plain.stderr);
    assert.deepEqual(hits,[]);
    assert.doesNotMatch(plain.stderr,/Probing/);
    const probed=await run('compile','shop.yaml','--correlate',...provider);
    assert.equal(probed.code,0,probed.stderr);
    assert.match(probed.stderr,/to link responses\. Omit --correlate to skip\.\n/);
    assert.ok(hits.includes('/order')&&hits.includes('/cart'),hits.join());
  });

  // feature: cliFlags/judge-api-key-env cliFlags/env cliFlags/frozen cliFlags/baseline
  test('a run takes only the values that its options name, and ci compares it with the named baseline',{timeout:90000},async t=>{
    const {dir,base,env,hits,calls,json,refused,run,write}=await setup(t);
    const order={url:base+'/${env.PLACE}/order',status:200};
    await write('shop.yaml',[{request:{...order,judge:{rubric:'names the order',threshold:.7}}}]);
    env.PLACE='berlin';
    const judge=['--judge-provider','local','--judge-model','m','--judge-endpoint',base+'/judge','--judge-api-key-env'];
    await json('run','shop.yaml','--env','PLACE',...judge,'JUDGE_KEY');
    assert.deepEqual([hits,calls.map(row=>row.key)],[['/berlin/order'],['Bearer judge-key']]);
    await refused(/env\.PLACE/,'run','shop.yaml',...judge,'JUDGE_KEY');
    await refused(/UNSET_KEY is not set/,'run','shop.yaml','--env','PLACE',...judge,'UNSET_KEY');

    await write('shop.yaml',[{ai:'GET '+base+'/order and expect 200'}]);
    const provider=['--compile-provider','local','--compile-model','m','--compile-endpoint',base+'/v1'];
    await refused(/lock is stale or missing/,'run','shop.yaml','--frozen',...provider);
    await json('compile','shop.yaml',...provider);
    await json('run','shop.yaml','--frozen');
    assert.deepEqual([hits,calls],[['/order'],[]]);
    await write('shop.yaml',[{ai:'GET '+base+'/cart and expect 200'}]);
    await refused(/lock is stale or missing/,'run','shop.yaml','--frozen',...provider);

    await mkdir(join(dir,'ci'));
    await write('ci/shop.yaml',[{request:{url:base+'/order',status:200}}]);
    await writeFile(join(dir,'last.json'),JSON.stringify({results:[{id:'ci/shop.yaml',outcome:'fail'}]}));
    const ci=await run('ci','--tests','ci/*.yaml','--baseline','last.json');
    assert.equal(ci.code,0,ci.stderr);
    assert.match(ci.stdout,/baseline ci\/shop\.yaml: fail -> pass/);
    await refused(/--baseline must be an existing file or a plain git ref/,'ci','--tests','ci/*.yaml','--baseline','a..b');
  });

  // feature: cliFlags/browsers cliFlags/http cliFlags/package cliFlags/example cliFlags/accept-ambiguous
  test('plan, tools, record and compile write what their options select',{timeout:90000},async t=>{
    const {dir,base,hits,json,refused,run,write}=await setup(t),read=name=>readFile(join(dir,name),'utf8');
    await writeFile(join(dir,'page.yaml'),stringify({scenarios:{shop:{steps:[{go:base+'/'}]}}}));
    assert.deepEqual((await json('plan','page.yaml','--browsers','firefox,webkit')).scenarios[0].browsers,['firefox','webkit']);
    await refused(/Unsupported browser/,'plan','page.yaml','--browsers','netscape');

    await mkdir(join(dir,'node_modules/stock-tools'),{recursive:true});
    await writeFile(join(dir,'node_modules/stock-tools/package.json'),JSON.stringify({name:'stock-tools',version:'1.0.0',type:'module',exports:'./index.js'}));
    await writeFile(join(dir,'node_modules/stock-tools/index.js'),"export const count=()=>({quantity:7});\n");
    await write('miniperf.yaml',[]);
    const tools=(...args)=>['project','tools',...args];
    for(const [name,source,quantity] of [['packed',['--package','stock-tools'],7],['remote',['--http',base+'/tool'],3]]){
      await json(...tools('add',name,...source,'--function','count','--write'));
      assert.match(JSON.stringify(await json(...tools('try',name+'.count','--args','{}','--trust-tools'))),new RegExp('"quantity":'+quantity));
      assert.deepEqual(hits,name==='remote'?['/tool']:[]);
      await refused(/trust/i,...tools('try',name+'.count','--args','{}'));
    }
    await refused(/without credentials/,...tools('add','other','--http','https://u:p@example.test/','--function','count','--write'));

    await writeFile(join(dir,'shop.json'),JSON.stringify({openapi:'3.0.3',info:{title:'Shop',version:'1'},servers:[{url:base}],paths:{'/orders':{get:{operationId:'orders',
      parameters:[{name:'q',in:'query',schema:{type:'string'},examples:{books:{value:'books'},maps:{value:'maps'}}}]}}}}));
    const record=(name,output)=>['record','--from','openapi','shop.json','--example',name,'--output',output];
    assert.equal((await run(...record('maps','maps.yaml'))).code,0);
    assert.match(await read('maps.yaml'),/q: maps|q=maps/);
    await refused(/toys/,...record('toys','toys.yaml'));

    const visits=[1,2].map(n=>[{id:'new',url:base+'/new',status:200,body:JSON.stringify({book:{id:'id-'+n},copy:'id-'+n})},
      {id:'find',url:base+'/find?item=id-'+n,status:200,body:'{}'}]);
    await writeFile(join(dir,'visits.json'),JSON.stringify(visits));
    await write('api.yaml',['new','find'].map(id=>({id,request:{url:base+'/'+id,status:200}})));
    const review=await json('plan','api.yaml','--correlate','visits.json'),candidate=review.candidates.find(row=>row.path==='$.book.id');
    assert.equal(candidate.ambiguous,true);
    const approve=['compile','api.yaml','--correlate','visits.json','--approve-correlation',review.digest,'--accept-correlation',candidate.id,'--output','linked'];
    await refused(/ambiguous/i,...approve);
    await json(...approve,'--accept-ambiguous');
    assert.match(JSON.stringify(parse(await read('linked/api.yaml')).scenarios.shop.steps),/\$\.book\.id/);
  });

  // feature: cliFlags/live cliFlags/allow-generated cliFlags/resource-sha256
  test('live compilation, generated steps and a pinned resource each need their option',{timeout:90000},async t=>{
    const {dir,base,hits,env,json,refused,run,write}=await setup(t);
    await writeFile(join(dir,'log.mjs'),"import {appendFile} from 'node:fs/promises';\nexport const add=async ({text})=>{await appendFile('log',text);return {};};\n");
    await writeFile(join(dir,'log.yaml'),stringify({tools:{log:{module:'log.mjs'}},scenarios:{shop:{steps:[{call:'log.add',with:{text:'x'}}]}}}));
    await json('compile','log.yaml','--trust-tools');
    assert.equal(existsSync(join(dir,'log')),false);
    await refused(/--trust-tools/,'compile','log.yaml','--live');
    await json('compile','log.yaml','--live','--trust-tools');
    assert.equal(await readFile(join(dir,'log'),'utf8'),'x');

    await json('ai','use','local','--endpoint',base+'/v1','--model','m');
    await write('shop.yaml',[{ai:'GET '+base+'/order and expect 200'}]);
    await refused(/--allow-generated|Compile first/,'run','shop.yaml');
    await json('run','shop.yaml','--allow-generated');
    assert.deepEqual(hits,['/order']);

    await writeFile(join(dir,'tunnels.json'),JSON.stringify({APP:{id:'tun-0000000001',origin:'https://app.example.test'}}));
    const sha='c'.repeat(64),sent=[];
    const cloud=createServer(async(req,res)=>{
      let raw='';
      for await(const part of req)raw+=part;
      const {name,revision,placement,tunnelRefs,resourceSha256}=JSON.parse(raw);
      sent.push(resourceSha256);
      res.setHeader('content-type','application/json').end(JSON.stringify({name,revision,placement,tunnelRefs,resourceSha256,testId:'tst-0000000001',proof:'b'.repeat(64),
        users:1,count:1,estimatedVuHours:.025,browsers:['chrome']}));
    }).listen(0,'127.0.0.1');
    await once(cloud,'listening');
    t.after(()=>{cloud.closeAllConnections();cloud.close();});
    env.CLOUD_TOKEN='cloud-token';
    const register=(...flags)=>['cloud','register','--origin','http://127.0.0.1:'+cloud.address().port,'--account','account-1','--project','proj-1','--name','checkout',
      '--token-env','CLOUD_TOKEN','--revision','a'.repeat(64),'--region','us-east-1','--workers','1','--seconds','90','--key','register-1','--output','review.json','--apply',...flags];
    await refused(/--resource-sha256/,...register('--resource-sha256',sha));
    await refused(/resource/i,...register('--tunnel-refs','tunnels.json','--resource-sha256','latest'));
    assert.deepEqual(sent,[]);
    const saved=await run(...register('--tunnel-refs','tunnels.json','--resource-sha256',sha));
    assert.equal(saved.code,0,saved.stderr);
    assert.deepEqual(sent,[sha]);
    assert.equal(JSON.parse(await readFile(join(dir,'review.json'),'utf8')).test.resourceSha256,sha);
  });
});
