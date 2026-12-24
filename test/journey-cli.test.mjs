// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,readdir,rm} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {createServer} from 'node:http';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {stringify} from 'yaml';
import {reader,readerEnv} from './helpers-reader.mjs';

async function fixture(t) {
  const {env}=await readerEnv(t);
  const cwd=await mkdtemp(join(process.cwd(),'.journey-'));
  const traffic=[];
  const server=createServer((req,res)=>{
    traffic.push([req.url,req.headers['x-source']]);
    if(req.url==='/upload') res.writeHead(200,{'content-type':'text/html'}).end('<input type=file onchange="document.querySelector(&quot;main&quot;).textContent=this.files[0].name"><main></main>');
    else if(req.url==='/login') res.writeHead(200,{'set-cookie':'login=test; Path=/; HttpOnly'}).end();
    else if(req.url==='/account' && req.headers.cookie==='login=test')
      res.writeHead(200,{'content-type':'text/html','set-cookie':'browser=yes; Path=/; HttpOnly'}).end('<main>Welcome</main>');
    else if(req.url==='/verify' && req.headers.cookie?.includes('browser=yes')) res.end('ok');
    else if(req.url==='/new') res.writeHead(200,{etag:'v1'}).end('{"id":"product"}');
    else if(req.url==='/product') res.end('<button onclick="this.textContent=123">Buy</button>');
    else {res.statusCode=404;res.end('missing');}
  });
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(async()=>{server.close();await rm(cwd,{recursive:true,force:true});});
  const base='http://127.0.0.1:'+server.address().port;
  const cli=(...args)=>promisify(execFile)(process.execPath,[resolve('dist/cli.js'),...args],{cwd,env,timeout:30000});
  const put=(name,obj)=>writeFile(join(cwd,name),typeof obj==='string'?obj:stringify(obj));
  return {base,traffic,cli,cwd,put,env};
}

test('multiple users, flow, real tool, request extraction and LDJSON survive CLI dispatch',async t=>{
  const {base,cli,cwd,traffic,put}=await fixture(t);
  await put('shop.mjs','export function path({id}) { return id; }');
  await put('order.yaml',{steps:[
    {request:{url:base+'/new',extract:{id:'$.id'}}},
    {call:'shop.path',with:{id:'${id}'},save:'product'},
    {request:{url:base+'/${product}',assert:{status:200}}}
  ]});
  await put('miniperf.yaml',{tools:{shop:'./shop.mjs'},headers:{'X-Source':'${user.id}-${iteration.id}'},
    execution:[{scenario:'cart',concurrency:2,iterations:2}],
    scenarios:{cart:{steps:[{transaction:'Shop',steps:[{use:'./order.yaml'}]}]}}});
  await assert.rejects(cli('run'),/trust-tools/);
  assert.equal(traffic.length,0);
  const {stdout}=await cli('run','--trust-tools','--json','--output','out');
  assert.equal(JSON.parse(stdout).completed,4);
  assert.equal(traffic.length,8);
  assert.deepEqual(traffic.filter(([url])=>url==='/product').map(([,h])=>h).sort(),['1-1','1-2','2-1','2-2']);
  const file=(await readdir(join(cwd,'out'))).find(f=>f.startsWith('maxoperf-kpis'));
  const rows=(await readFile(join(cwd,'out',file),'utf8')).trim().split('\n').map(JSON.parse);
  assert.ok(rows.some(r=>r.label==='Shop'));
});

test('compiled AI steps operate on the live page of the HTTP journey', {skip:!process.env.MINIPERF_TEST_CHROME},async t=>{
  const {base,cli,traffic,put}=await fixture(t);
  await put('miniperf.yaml',{browser:{executablePath:process.env.MINIPERF_TEST_CHROME},
    scenarios:{shop:{steps:[
      {request:{url:base+'/new',extract:{id:'$.id'}}},
      {go:base+'/${id}',headers:{'X-Source':'browser'}},{ai:'Click CSS button'},{assertText:{css:'button',expected:'123'}}
    ]}}});
  await cli('compile');
  assert.equal(traffic.length,0);
  await cli('run','--frozen','--trust-tools');
  assert.ok(traffic.some(([url,header])=>url==='/product'&&header==='browser'));
});

// feature: cliFlags/preview cliFlags/until
test('SDK and CLI share offline plans, partial compilation and frozen replay',async t=>{
  const {planJourney,compileJourney,runJourney}=await import('@maxoperf/miniperf');
  const {base,cli,cwd,traffic,put}=await fixture(t);
  const path=join(cwd,'miniperf.yaml');
  await put('miniperf.yaml',{scenarios:{
    purchase:{steps:[{if:true,then:[{request:{url:base+'/new'}}],else:[{repeat:2,do:[{id:'buy',ai:'Click CSS #buy'}]}]}]}
  }});
  const signal=new AbortController().signal;
  assert.equal(planJourney(path)[0].steps,2);
  assert.deepEqual(JSON.parse((await cli('plan','--json')).stdout).scenarios,planJourney(path));
  await assert.rejects(cli('compile','--preview','--step','buy'),/needs an AI provider to compile/);
  await assert.rejects(readFile(join(cwd,'miniperf.lock.yaml')),{code:'ENOENT'});
  await cli('compile','--until','1');
  await assert.rejects(cli('compile','--frozen'),/frozen/);
  const result=await compileJourney(path,{signal,changed:true,provider:reader});
  assert.equal(result.steps,2);
  const compiled=await readFile(join(cwd,'miniperf.lock.yaml'),'utf8');
  await cli('compile','--preview');
  assert.equal(await readFile(join(cwd,'miniperf.lock.yaml'),'utf8'),compiled);
  assert.equal(traffic.length,0);
  assert.equal((await runJourney(path,{signal,directory:join(cwd,'out'),frozen:true})).completed,1);
  assert.equal(traffic.length,1);
  await assert.rejects(cli('run','--preview'),/Use compile/);
});

test('frozen run checks only the selected flow, tool and data files before traffic',async t=>{
  const {cli,base,cwd,traffic,put}=await fixture(t);
  const {compileJourney,runJourney}=await import('@maxoperf/miniperf');
  const path=join(cwd,'miniperf.yaml');
  await put('rows.csv','id\nprivate-row\n');
  await put('cost.mjs','export function price(){return 10;}');
  await put('step.yaml',{steps:[{call:'cost.price'}]});
  await put('miniperf.yaml',{datasets:{rows:{file:'rows.csv'}},tools:{cost:'./cost.mjs'},scenarios:{
    catalog:{steps:[{request:{url:base+'/new'}},{use:'./step.yaml'}]},
    other:{steps:[{request:{url:base+'/new'}}]}
  }});
  await cli('compile');
  const lock=await readFile(join(cwd,'miniperf.lock.yaml'),'utf8');
  assert.match(lock,/cost.mjs/);
  assert.doesNotMatch(lock,/private-row|function price/);
  const signal=new AbortController().signal;
  const run=scenario=>runJourney(path,{scenario,signal,frozen:true,trustTools:true,directory:join(cwd,'out')});
  await put('cost.mjs','export function price(){return 11;}');
  await assert.rejects(run('catalog'),/cost.mjs/);
  assert.equal(traffic.length,0);
  assert.equal((await run('other')).completed,1);
  await compileJourney(path,{scenario:'catalog',signal});
  await put('step.yaml','# minor revision\nsteps: [{call: cost.price}]');
  await assert.rejects(run('catalog'),/step.yaml/);
  await put('rows.csv','id\nnew-row\n');
  await assert.rejects(run('other'),/rows.csv/);
  assert.equal(traffic.length,1);
});

test('AI calls only opted-in tools in both compilation and live evaluation', {skip:!process.env.MINIPERF_TEST_CHROME},async t=>{
  const {base,cwd,put}=await fixture(t);
  const {compileJourney,runJourney}=await import('@maxoperf/miniperf');
  const path=join(cwd,'miniperf.yaml');
  await put('catalog.mjs','export const count=({phase})=>({count:1,phase});');
  await put('miniperf.yaml',{
    browser:{executablePath:process.env.MINIPERF_TEST_CHROME},
    tools:{catalog:{module:'catalog.mjs',functions:{count:{ai:true}}}},
    scenarios:{shop:{steps:[
      {go:base+'/product'},
      {ai:{instruction:'Find the purchase button on the catalog page',tools:['catalog.count']}},
      {ai:{mode:'runtime',action:'assert',instruction:'Verify a single purchase',tools:['catalog.count']}}
    ]}}
  });
  const phases=[];
  const consult=async (access,phase)=>{
    assert.deepEqual(access.names,['catalog.count']);
    assert.deepEqual(await access.call('catalog.count',{phase}),{phase,count:1});
    phases.push(phase);
  };
  const provider={
    async compile(prompt,access){
      await consult(access,'compile');
      return [{click:{role:'button',name:'Buy'}}];
    },
    async decide(prompt,evidence,signal,access){
      await consult(access,'runtime');
      return {schemaVersion:2,observationId:evidence.observationId,kind:'assertion',outcome:'pass'};
    }
  };
  const settings={signal:new AbortController().signal,provider,providerId:'fixture'};
  await assert.rejects(compileJourney(path,settings),/trust-tools/i);
  assert.deepEqual(phases,[]);
  await compileJourney(path,{...settings,trustTools:true});
  await runJourney(path,{...settings,directory:join(cwd,'out'),trustTools:true,frozen:true});
  assert.deepEqual(phases,['compile','runtime']);
});

// feature: commands/run
test('native run ramps a finite cohort, bounds admission rate and drains users',async t=>{
  const {base,cli,put,traffic}=await fixture(t);
  await put('miniperf.yaml',{execution:[{scenario:'demo',iterations:2,concurrency:2,'ramp-up':'100ms',arrivalRate:10}],
    scenarios:{demo:{steps:[{request:{url:base+'/new'}}]}}});
  const result=await cli('run','--json');
  assert.equal(JSON.parse(result.stdout).completed,4);
  assert.equal(traffic.length,4);
});

// feature: commands/init cliFlags/type
test('init generates an executable browser or API starter without replacing a file',async t=>{
  const {base,cli,cwd,traffic}=await fixture(t);
  await cli('init','--url',base+'/new','--type','api');
  const file=join(cwd,'miniperf.yaml');
  const source=await readFile(file,'utf8');
  assert.match(source,/request:/);
  assert.equal(traffic.length,0);
  await assert.rejects(cli('init'),/already exists/);
  assert.equal(await readFile(file,'utf8'),source);
  await cli('run','--json');
  assert.equal(traffic.length,1);
  await cli('init','--type','browser','--url',base+'/product','--output','page.yaml');
  assert.equal(JSON.parse((await cli('plan','page.yaml','--json')).stdout).scenarios[0].steps,3);
  await assert.rejects(cli('init','--url','https://user:pass@example.test','--output','bad.yaml'),/credentials/);
});

test('native run uses a live TTY only interactively and restores the terminal', {skip:process.platform!=='linux'},async t=>{
  const {base,cwd,put,env}=await fixture(t);
  await put('miniperf.yaml',{scenarios:{inventory:{steps:[{request:{url:base+'/new'}}]}}});
  const run=async flags=>promisify(execFile)('script',['-qec','stty cols 160 rows 32; node "$CLI" run '+flags,'/dev/null'],
    {cwd,env:{...env,CLI:resolve('dist/cli.js'),CI:'1',NO_COLOR:'1'},timeout:20000});
  const {stdout}=await run('');
  assert.ok(stdout.includes('\x1b[?1049h'));
  assert.match(stdout,/inventory/);
  assert.match(stdout,/c controls/);
  assert.match(stdout,/completed/i);
  assert.ok(stdout.includes('\x1b[?1049l'));
  assert.doesNotMatch((await run('--plain')).stdout,/\x1b|c controls/);
  assert.equal(JSON.parse((await run('--json')).stdout).completed,1);
});

test('cookie sharing and scoped network recording span API and browser steps only by opt-in',{skip:!process.env.MINIPERF_TEST_CHROME},async t=>{
  const {base,cwd,cli,put,traffic}=await fixture(t);
  const steps=[
    {request:{url:base+'/login',cookieTransfer:'to-browser'}},
    {go:base+'/account'},
    {assertText:{css:'main',expected:'Welcome'}},
    {request:{url:base+'/verify',status:404}},
    {request:{url:base+'/verify',cookieTransfer:'from-browser',status:200}}
  ];
  const browser={recording:{har:true}};
  await put('miniperf.yaml',{browser,scenarios:{account:{steps}}});
  await assert.rejects(cli('run'),/trust-tools/);
  assert.equal(traffic.length,0);
  await put('miniperf.yaml',{browser:{...browser,executablePath:process.env.MINIPERF_TEST_CHROME},scenarios:{account:{steps}}});
  const result=await cli('run','--trust-tools','--output','out','--json');
  assert.equal(JSON.parse(result.stdout).completed,1);
  const files=await readdir(join(cwd,'out','user-1'),{recursive:true});
  const har=files.find(file=>file.endsWith('network.har'));
  assert.ok(har);
  const entries=JSON.parse(await readFile(join(cwd,'out','user-1',har),'utf8')).log.entries;
  assert.ok(entries.some(item=>item.request.url===base+'/account'));
});

test('browser uploads use reviewed project files and pin contents before any traffic',async t=>{
  const {base,cli,put,traffic}=await fixture(t);
  const input=file=>put('miniperf.yaml',{scenarios:{files:{steps:[
    {request:{url:base+'/new'}},
    {upload:{css:'input',file}}
  ]}}});
  await put('receipt.txt','first');
  await input('./receipt.txt');
  await cli('compile');
  await assert.rejects(cli('run','--frozen'),/trust-tools/);
  await put('receipt.txt','second');
  await assert.rejects(cli('run','--frozen','--trust-tools'),/dependency drift/);
  await input('../other.txt');
  await assert.rejects(cli('compile'),/project-local/);
  await input('${user.path}');
  await assert.rejects(cli('compile'),/literal/);
  assert.equal(traffic.length,0);
});

// feature: stepActions/upload
test('upload resolves relative to YAML in a different directory',{skip:!process.env.MINIPERF_TEST_CHROME},async t=>{
  const {base,cli,cwd,put}=await fixture(t);
  const {mkdir}=await import('node:fs/promises');
  await mkdir(join(cwd,'project'));
  await put('project/receipt.txt','content');
  await put('project/cart.yaml',{browser:{executablePath:process.env.MINIPERF_TEST_CHROME},scenarios:{cart:{steps:[
    {go:base+'/upload'},
    {upload:{css:'input',file:'receipt.txt'}},
    {assertText:{css:'main',expected:'receipt.txt'}}
  ]}}});
  await cli('compile','project/cart.yaml');
  await cli('run','project/cart.yaml','--frozen','--trust-tools');
});

test('compile publishes no scenario if a later provider fails or changes a dependency',async t=>{
  const {cwd,put}=await fixture(t);
  const {compileJourney}=await import('@maxoperf/miniperf');
  const path=join(cwd,'miniperf.yaml');
  const lock=join(cwd,'miniperf.lock.yaml');
  await put('rows.csv','id\n1\n');
  await put('miniperf.yaml',{datasets:{rows:{file:'rows.csv'}},scenarios:{
    first:{steps:[{ai:'Click #start'}]},
    second:{steps:[{ai:'Choose cart'}]}
  }});
  const compile=fn=>compileJourney(path,{signal:new AbortController().signal,provider:{compile:fn}});
  await assert.rejects(compile(async()=>{throw Error('offline');}),/provider failed/);
  await assert.rejects(readFile(lock),{code:'ENOENT'});
  await assert.rejects(compile(async()=>{
    await put('rows.csv','id\n2\n');
    return [{click:{css:'#cart'}}];
  }),/Dependencies changed/);
  await assert.rejects(readFile(lock),{code:'ENOENT'});
  await compile(async()=>[{click:{css:'#cart'}}]);
  const reviewed=await readFile(lock,'utf8');
  assert.match(reviewed,/first:/);
  assert.match(reviewed,/second:/);
  await put('rows.csv','id\n3\n');
  await assert.rejects(compile(async()=>{throw Error('offline');}),/provider failed/);
  assert.equal(await readFile(lock,'utf8'),reviewed);
});

test('a concurrent edit to a later scenario supersedes the whole pending batch',async t=>{
  const {cwd,put}=await fixture(t);
  const {compileJourney}=await import('@maxoperf/miniperf');
  const path=join(cwd,'miniperf.yaml');
  const lock=join(cwd,'miniperf.lock.yaml');
  const signal=new AbortController().signal;
  await put('miniperf.yaml',{scenarios:{
    first:{steps:[{ai:'Choose cart'}]},
    second:{steps:[{ai:'Choose delivery'}]}
  }});
  let winner;
  await assert.rejects(compileJourney(path,{signal,provider:{async compile(instruction){
    if(instruction==='Choose cart'){
      await compileJourney(path,{signal,scenario:'second',provider:{compile:async()=>[{click:{css:'#winner'}}]}});
      winner=await readFile(lock,'utf8');
    }
    return [{click:{css:'#old'}}];
  }}}),/superseded/);
  assert.match(winner,/#winner/);
  assert.equal(await readFile(lock,'utf8'),winner);
});

test('split provider settings reject ambiguous routing before any inference',async t=>{
  const {base,cwd,put,traffic,env}=await fixture(t);
  await put('miniperf.yaml',{scenarios:{shop:{steps:[
    {ai:'Find the purchase button on the catalog page'},
    {ai:{action:'assert',mode:'runtime',instruction:'Check confirmation'}}
  ]}}});
  const compiler=['--compile-provider','local','--compile-model','writer','--compile-endpoint',base];
  for(const [args,message] of [
    [['run','--stream'],/provider/],
    [['run',...compiler,'--runtime-stream'],/runtime-provider/],
    [['run',...compiler,'--runtime-provider','maxoperf','--runtime-stream'],/Free runtime/],
    [['run',...compiler,'--provider','claude'],/shared provider/],
    [['run',...compiler,'--runtime-api-key-env','SOME_KEY'],/runtime-provider/],
    [['run',...compiler],/Runtime AI requires/],
    [['run',...compiler,'--runtime-provider','agy','--runtime-endpoint',base],/unsupported_operation/],
    [['run','--runtime-provider','claude'],/needs an AI provider to compile\.\nCompile first: miniperf compile miniperf\.yaml/],
    [['compile','--preview','--runtime-provider','codex'],/do not apply/],
    [['plan',...compiler],/do not apply/]
  ]) await assert.rejects(promisify(execFile)(process.execPath,[resolve('dist/cli.js'),...args],{cwd,timeout:30000,
    // No agent command on PATH and no saved settings: nothing may be detected.
    env:{...env,PATH:join(cwd,'.none'),XDG_CONFIG_HOME:join(cwd,'.xdg')}}),error=>message.test(error.stderr));
  const {runJourney}=await import('@maxoperf/miniperf');
  const settings={directory:join(cwd,'out'),signal:t.signal,compileProvider:{compile:assert.fail}};
  const run=extra=>runJourney(join(cwd,'miniperf.yaml'),{...settings,...extra});
  await assert.rejects(run({provider:{compile:assert.fail}}),/shared provider/);
  await assert.rejects(run({runtimeProvider:{compile:assert.fail}}),/implement decide/);
  await assert.rejects(run({}),/Runtime AI requires/);
  assert.deepEqual(traffic,[]);
  assert.deepEqual(await readdir(cwd),['miniperf.yaml']);
});

// feature: cliFlags/compile-stream
// feature: cliFlags/compile-endpoint cliFlags/compile-model cliFlags/compile-provider cliFlags/runtime-api-key-env
// feature: cliFlags/runtime-endpoint cliFlags/runtime-model cliFlags/runtime-provider cliFlags/runtime-stream
test('split endpoints isolate keys, prompts, visual evidence and frozen replay',{
  skip:!process.env.MINIPERF_TEST_CHROME,timeout:60000
},async t=>{
  const {base,cwd,put,env:base_env}=await fixture(t);
  const calls=[];
  async function endpoint(phase){
    const server=createServer(async(req,res)=>{
      let text='';
      for await(const part of req) text+=part;
      const {messages,model,stream}=JSON.parse(text);
      const content=messages[1].content;
      calls.push([phase,model,stream,req.headers.authorization,typeof content==='string'?'text':content[1]?.type]);
      const buy={click:{role:'button',name:'Buy'}};
      const result=phase==='compile'?JSON.parse(content).view?{steps:[buy,{done:true,left:[]}]}:{steps:[buy],left:[]}:
        {decision:{schemaVersion:2,kind:'assertion',outcome:'pass',observationId:JSON.parse(content[0].text).evidence.observationId}};
      if(stream){
        const part={choices:[{index:0,delta:{content:JSON.stringify(result)},finish_reason:'stop'}]};
        return res.writeHead(200,{'content-type':'text/event-stream'}).end('data: '+JSON.stringify(part)+'\n\ndata: [DONE]\n\n');
      }
      res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({choices:[{message:{content:JSON.stringify(result)}}]}));
    });
    await new Promise(done=>server.listen(0,'127.0.0.1',done));
    t.after(()=>server.close());
    return 'http://127.0.0.1:'+server.address().port+'/v1';
  }
  await put('miniperf.yaml',{browser:{executablePath:process.env.MINIPERF_TEST_CHROME},scenarios:{shop:{steps:[
    {go:base+'/product'},{ai:'Find the purchase button on the catalog page'},
    {assertText:{css:'button',expected:'123'}},
    {ai:{action:'assert',mode:'runtime',instruction:'Check confirmation'}}
  ]}}});
  const compile=['--compile-provider','local','--compile-model','writer','--compile-endpoint',await endpoint('compile'),'--compile-api-key-env','WRITER_KEY'];
  const runtime=['--runtime-provider','local','--runtime-model','reader','--runtime-endpoint',await endpoint('runtime'),'--runtime-api-key-env','READER_KEY'];
  const run=(args,env)=>promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'run','--trust-tools','--json',...args],{cwd,env:{...base_env,...env},timeout:30000});
  const env={READER_KEY:'read-only-secret'};
  const first=await run([...compile,'--compile-stream',...runtime,'--allow-generated'],{...env,WRITER_KEY:'write-only-secret'});
  assert.equal(JSON.parse(first.stdout).completed,1);
  const lock=await readFile(join(cwd,'miniperf.lock.yaml'),'utf8');
  assert.match(lock,/local\/writer/);
  assert.doesNotMatch(lock+first.stdout+first.stderr,/only-secret|local\/reader/);
  assert.equal(JSON.parse((await run([...runtime,'--runtime-stream','--frozen'],env)).stdout).completed,1);
  const visual=stream=>['runtime','reader',stream,'Bearer read-only-secret','image_url'];
  assert.deepEqual(calls,[['compile','writer',true,'Bearer write-only-secret','text'],visual(false),visual(true)]);
  const {runJourney}=await import('@maxoperf/miniperf');
  const seen=[];
  await rm(join(cwd,'miniperf.lock.yaml'));
  await runJourney(join(cwd,'miniperf.yaml'),{signal:t.signal,directory:join(cwd,'out'),trustTools:true,allowGenerated:true,
    compileProvider:{async compile(){seen.push('compile');return [{click:{role:'button',name:'Buy'}}];}},
    runtimeProvider:{async decide(_,e){seen.push('runtime');return {schemaVersion:2,kind:'assertion',outcome:'pass',observationId:e.observationId};}}
  });
  assert.deepEqual(seen,['compile','runtime']);
});

test('installed agy receives live Chrome evidence over ACP and returns an observation-bound assertion',{
  skip:process.platform==='win32'||!process.env.MINIPERF_TEST_CHROME,timeout:60000
},async t=>{
  const {base,cwd,put,traffic,env:base_env}=await fixture(t);
  await put('miniperf.yaml',{browser:{executablePath:process.env.MINIPERF_TEST_CHROME},scenarios:{shop:{steps:[
    {go:base+'/product'},{ai:{mode:'runtime',action:'assert',instruction:'Verify the Buy button'}}
  ]}}});
  await writeFile(join(cwd,'agy'),String.raw`#!/usr/bin/env node
    import assert from 'node:assert/strict';
    import {createInterface} from 'node:readline';
    const send=message=>console.log(JSON.stringify({jsonrpc:'2.0',...message}));
    const sessionId='fixture-session';
    const methods=['initialize','session/new','session/prompt'];
    for await(const line of createInterface({input:process.stdin})){
      const {jsonrpc,id,method,params}=JSON.parse(line);
      assert.equal(jsonrpc,'2.0');
      assert.equal(method,methods.shift());
      if(method==='initialize'){
        assert.equal(params.protocolVersion,1);
        send({id,result:{protocolVersion:1,agentCapabilities:{promptCapabilities:{image:true}}}});
      }else if(method==='session/new'){
        send({id,result:{sessionId}});
      }else{
        assert.equal(params.sessionId,sessionId);
        const text=params.prompt.filter(part=>part.type==='text').map(part=>part.text).join('\n');
        const image=params.prompt.find(part=>part.type==='image');
        assert.equal(image.mimeType,'image/png');
        const png=Buffer.from(image.data,'base64');
        assert.equal(png.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
        assert.match(text,/Verify the Buy button/);
        assert.doesNotMatch(text,/iVBORw0KGgo/);
        const {evidence}=JSON.parse(text.trim().split('\n').at(-1));
        assert.equal(png.readUInt32BE(16),evidence.viewport.width);
        assert.equal(png.readUInt32BE(20),evidence.viewport.height);
        assert.ok(evidence.elements.some(e=>e.role==='button'&&e.name==='Buy'));
        const decision={schemaVersion:2,kind:'assertion',outcome:'pass',observationId:evidence.observationId};
        const update={sessionUpdate:'agent_message_chunk',content:{type:'text',text:JSON.stringify(decision)}};
        send({method:'session/update',params:{sessionId,update}});
        send({id,result:{stopReason:'end_turn'}});
        break;
      }
    }
  `,{mode:0o700});
  const env={...base_env,PATH:cwd+':'+base_env.PATH,HOME:cwd};
  const {stdout,stderr}=await promisify(execFile)(process.execPath,[
    resolve('dist/cli.js'),'run','--trust-tools','--json','--progress','--runtime-provider','agy'
  ],{cwd,env,timeout:30000});
  assert.equal(JSON.parse(stdout).completed,1);
  assert.equal(traffic.filter(([url])=>url==='/product').length,1);
  const {runtimeReceipt}=JSON.parse(stderr);
  assert.equal(runtimeReceipt.outcome,'passed');
  assert.equal(runtimeReceipt.decisions,1);
  assert.doesNotMatch(stdout+stderr,/iVBORw0KGgo|Verify the Buy button/);
});

// feature: cliFlags/compile-api-key-env
test('installed compiler uses only explicitly bound keys in split mode',{skip:process.platform==='win32'},async t=>{
  const {cwd,put,env:base_env}=await fixture(t);
  await put('miniperf.yaml',{scenarios:{shop:{steps:[{ai:'Find the purchase button on the catalog page'}]}}});
  await writeFile(join(cwd,'codex'),`#!/usr/bin/env node
    process.stdin.resume();
    const key=process.env.CODEX_API_KEY;
    console.log(JSON.stringify({steps:[{click:{css:key==='bound'?'#bound':key?'#inherited':'#clean'}}],left:[]}));
  `,{mode:0o700});
  const env={...base_env,PATH:cwd+':'+base_env.PATH,HOME:cwd,CODEX_API_KEY:'ambient',COMPILER_KEY:'bound'};
  for(const [args,target] of [
    [['--compile-provider','codex'],'#clean'],
    [['--compile-provider','codex','--compile-api-key-env','COMPILER_KEY'],'#bound'],
    [['--provider','codex'],'#inherited']
  ]){
    await promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'compile',...args],{cwd,env,timeout:30000});
    const lock=join(cwd,'miniperf.lock.yaml');
    assert.ok((await readFile(lock,'utf8')).includes(target));
    await rm(lock);
  }
});

test('two concurrent Chrome users exhaust the same limit shown by the offline plan',{
  skip:!process.env.MINIPERF_TEST_CHROME,timeout:60000
},async t=>{
  const {base,cwd,put}=await fixture(t);
  const {planJourney,runJourney}=await import('@maxoperf/miniperf');
  const file=join(cwd,'miniperf.yaml'),directory=join(cwd,'out');
  await put('miniperf.yaml',{browser:{executablePath:process.env.MINIPERF_TEST_CHROME},
    execution:[{scenario:'shop',concurrency:2}],
    scenarios:{shop:{steps:[{go:base+'/product'},
      {repeat:16,steps:[{ai:{mode:'runtime',action:'assert',instruction:'Check the product'}}]}
    ]}}});
  const [{runtimeAI}]=planJourney(file,{explain:true});
  assert.equal(runtimeAI.initialDecisions,32);
  assert.equal(runtimeAI.runBudget.maxDecisions,30);
  const calls=new Set();
  await assert.rejects(runJourney(file,{signal:t.signal,directory,trustTools:true,
    runtimeProvider:{async decide(_,e){
      calls.add(e.observationId);
      return {schemaVersion:2,observationId:e.observationId,kind:'assertion',outcome:'pass'};
    }}
  }),/RUNTIME_AI_BUDGET_EXCEEDED/);
  assert.equal(calls.size,30);
  const log=(await readdir(directory)).find(name=>name.endsWith('.ai.ldjson'));
  const receipts=(await readFile(join(directory,log),'utf8')).trim().split('\n').map(line=>JSON.parse(line));
  assert.equal(new Set(receipts.map(r=>r.userId)).size,2);
  assert.equal(receipts.reduce((n,r)=>n+r.decisions,0),30);
  assert.equal(receipts.filter(r=>r.outcome==='passed').length,30);
  assert.ok(receipts.some(r=>r.reasonCode==='RUNTIME_AI_BUDGET_EXCEEDED'&&r.decisions===0));
});

// feature: cliFlags/url
test('a positional v1 step project uses the native run path and accepts run flags',async t=>{
  const {base,cli,traffic,put}=await fixture(t);
  await cli('init','--url',base+'/new','--output','smoke.yaml');
  const result=await cli('smoke.yaml','--json','--output','positional');
  assert.equal(JSON.parse(result.stdout).completed,1);
  assert.deepEqual(traffic.map(([url])=>url),['/new']);
  await put('api.json',JSON.stringify({version:1,scenarios:{shop:{steps:[{request:{url:base+'/product'}}]}}}));
  await cli('api.json');
  assert.deepEqual(traffic.map(([url])=>url),['/new','/product']);
});

test('native projects cannot silently consume overlay aliases, unsupported versions or extra files',async t=>{
  const {base,cli,traffic,put}=await fixture(t);
  const scenarios={smoke:{steps:[{request:{url:base+'/new'}}]}};
  await put('one.yaml',{version:1,scenarios});
  await put('two.yaml',{version:2,scenarios});
  await put('extra.yml',{settings:{env:{A:'example'}}});
  await put('parent.yaml',{'included-configs':['one.yaml']});
  await assert.rejects(cli('-n','parent.yaml'),e=>e.code===1&&/only one native project/.test(e.stdout));
  await assert.rejects(cli('two.yaml'),/Unsupported journey version/);
  for(const args of [['one.yaml','extra.yml'],['one.yaml','-lint'],['one.yaml','-o','execution.0.iterations=2'],['-lint','one.yaml'],['extra.yml','one.yaml']]){
    await assert.rejects(cli(...args),/only one native project|Unknown option|Expected one project file/);
  }
  for(const args of [['one.yaml','-o','execution.0.iterations=2'],['run','one.yaml','-oexecution.0.iterations=2']])
    await assert.rejects(cli(...args),e=>/Native projects do not take configuration overrides/.test(e.stdout+e.stderr));
  assert.equal(traffic.length,0);
});

test('a versioned configuration with workload steps stays on the composition path',async t=>{
  const {cli,cwd,put}=await fixture(t);
  await put('workload.yaml',{version:1,settings:{'artifacts-dir':'results','check-updates':false},
    cli:{linter:{'lint-and-exit':true}},execution:[{steps:5,scenario:{script:'example.jmx'}}]});
  await cli('workload.yaml','-n','-o','execution.0.steps=7');
  assert.equal(JSON.parse(await readFile(join(cwd,'results/effective.json'),'utf8')).execution[0].steps,7);
});

test('frozen nested API flows return JSONPath and header values to the caller',async t=>{
  const {base,cli,traffic,put}=await fixture(t);
  await put('lookup.yaml',{outputs:['item','version'],steps:[
    {request:{url:base+'/new','extract-jsonpath':{item:'$.id'},extract:{version:{header:'etag'}}}}
  ]});
  await put('checkout.yaml',{outputs:['order','tag'],steps:[
    {use:'./lookup.yaml',save:{item:'order',version:'tag'}},
    {request:{url:base+'/${order}',headers:{'X-Source':'inside-${tag}'}}}
  ]});
  await put('miniperf.yaml',{version:1,scenarios:{shop:{steps:[
    {use:'./checkout.yaml',save:{order:'purchase',tag:'rev'}},
    {request:{url:base+'/${purchase}',headers:{'X-Source':'after-${rev}'}}}
  ]}}});
  await cli('compile');
  assert.deepEqual(traffic,[]);
  await cli('run','--frozen');
  assert.deepEqual(traffic,[['/new',undefined],['/product','inside-v1'],['/product','after-v1']]);
});

test('incompatible device selection stops a mixed project before any traffic',async t=>{
  const {base,cli,traffic,put}=await fixture(t);
  await put('miniperf.yaml',{version:1,browser:'firefox',scenarios:{
    shop:{browser:{device:'iPhone 13'},steps:[{request:{url:base+'/new'}},{go:base+'/product'}]}
  }});
  await assert.rejects(cli('run','--json'));
  assert.deepEqual(traffic,[]);
  for(const args of [['plan'],['compile'],['compile','--live']]){
    await assert.rejects(cli(...args),/Firefox.*mobile/);
    assert.deepEqual(traffic,[]);
  }
});

test('inherited runtime action errors stop compilation and execution before provider or HTTP traffic',async t=>{
  const {base,cwd,put,cli,traffic}=await fixture(t);
  await put('miniperf.yaml',{scenarios:{shop:{steps:[
    {request:{url:base+'/new'}},
    {ai:'Choose a product'},
    {use:'./visual.yaml',mode:'runtime'}
  ]}}});
  await put('visual.yaml',{steps:[{ai:{instruction:'PRIVATE',action:'invalid'}}]});
  const provider=['--provider','local','--model','writer','--endpoint',base];
  for(const args of [['compile',...provider],['run',...provider],['project','pack','miniperf.yaml']]){
    await assert.rejects(cli(...args),error=>{
      assert.match(error.stderr,/runtime action act, assert, type or read/);
      assert.doesNotMatch(error.stderr,/PRIVATE/);
      return true;
    });
  }
  assert.deepEqual(traffic,[]);
  assert.deepEqual((await readdir(cwd)).sort(),['miniperf.yaml','visual.yaml']);
});

test('SDK reports execution start once after validation and before any scenario traffic',async t=>{
  const {runJourney}=await import('@maxoperf/miniperf');
  const {base,cwd,put,traffic}=await fixture(t);
  const file=join(cwd,'miniperf.yaml');
  const starts=[];
  const settings={directory:join(cwd,'results'),signal:t.signal,onExecutionStart:()=>starts.push(traffic.length)};
  const main={steps:[{request:{url:base+'/new'}}]};
  await put('miniperf.yaml',{scenarios:{main,invalid:{steps:[{ai:{instruction:'Check',action:null},mode:'runtime'}]}}});
  await assert.rejects(runJourney(file,settings),/runtime action/);
  assert.deepEqual(starts,[]);
  assert.deepEqual(traffic,[]);
  await put('miniperf.yaml',{scenarios:{main,second:main}});
  await runJourney(file,settings);
  assert.deepEqual(starts,[0]);
  assert.equal(traffic.length,2);
});

async function headerRecorder(t,steps){
  const seen=[];
  const model=createServer((req,res)=>{
    // The same server is the tested app (GET) and the model (POST).
    if(req.method==='GET')return res.writeHead(200,{'content-type':'application/json'}).end('{"state":"paid"}');
    seen.push(req.headers);
    res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({choices:[{message:{content:'{}'}}]}));
  });
  await new Promise(done=>model.listen(0,'127.0.0.1',done));
  t.after(()=>{model.closeAllConnections();model.close();});
  const {cwd,put,env}=await fixture(t);
  await put('miniperf.yaml',{execution:[{executor:'http',scenario:'shop',iterations:1}],
    scenarios:{shop:{steps:[{request:{url:'http://127.0.0.1:'+model.address().port+'/order'}},...steps]}}});
  const miniperf=role=>promisify(execFile)(process.execPath,[resolve('dist/cli.js'),role==='compile'?'compile':'run',
    '--'+role+'-provider','local','--'+role+'-model','m','--'+role+'-endpoint','http://127.0.0.1:'+model.address().port+'/v1',
    '--'+role+'-api-key-env','GATEWAY_KEY','--'+role+'-api-key-header','x-'+role+'-key'],
    {cwd,timeout:30000,env:{...env,GATEWAY_KEY:'gateway-secret'}}).catch(error=>error);
  return {seen,miniperf};
}

// feature: cliFlags/compile-api-key-header
test('--compile-api-key-header sends the compile key in that header instead of bearer authorization',async t=>{
  const {seen,miniperf}=await headerRecorder(t,[{ai:{instruction:'Open the order',allow:{methods:['GET'],origins:['https://shop.test']}}}]);
  const output=await miniperf('compile');
  assert.ok(seen.length,output.stderr);
  assert.equal(seen[0]['x-compile-key'],'gateway-secret');
  assert.equal(seen[0].authorization,undefined);
});

// feature: cliFlags/runtime-api-key-header
test('--runtime-api-key-header sends the runtime key in that header instead of bearer authorization',async t=>{
  const {seen,miniperf}=await headerRecorder(t,[{ai:{mode:'runtime',action:'assert',instruction:'The order is paid'}}]);
  const output=await miniperf('runtime');
  assert.ok(seen.length,output.stderr);
  assert.equal(seen[0]['x-runtime-key'],'gateway-secret');
  assert.equal(seen[0].authorization,undefined);
});

// One compile: consent flags, not a compiler choice, decide whether a browser pass may run.
async function emptyProvider(t,reply={steps:[]}) {
  const server=createServer(async(req,res)=>{
    for await(const chunk of req);
    res.setHeader('content-type','application/json');
    res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(reply)}}]}));
  });
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(()=>{server.closeAllConnections();server.close();});
  return ['--provider','local','--model','test','--endpoint','http://127.0.0.1:'+server.address().port+'/v1'];
}
const failure=(promise)=>promise.then(()=>assert.fail('expected a failure'),error=>error);

test('compile flags: --share-page is accepted without traffic, and consent guards match the SDK',async t=>{
  const {base,cli,put,traffic}=await fixture(t);
  await put('shop.yaml',{scenarios:{shop:{steps:[{go:base+'/product'},{ai:'Click CSS button'}]}}});
  for(const flags of [['--share-page'],['--share-page','--preview']])
    await cli('compile','shop.yaml',...flags);
  assert.deepEqual(traffic,[]);
  // --evaluate-runtime and --ask need a browser pass: --live, or --allow-generated with page sharing on.
  for(const flag of ['--evaluate-runtime','--ask']){
    const guard=/with compile --live, or with --allow-generated/;
    assert.match((await failure(cli('compile','shop.yaml',flag))).stderr,guard);
    assert.match((await failure(cli('compile','shop.yaml',flag,'--allow-generated','--no-share-page'))).stderr,guard);
    assert.match((await failure(cli('compile','shop.yaml',flag,'--allow-generated','--share-page','--preview'))).stderr,guard);
    for(const flags of [['--allow-generated'],['--allow-generated','--share-page']]){
      const consented=await cli('compile','shop.yaml',flag,...flags).catch(error=>error);
      assert.doesNotMatch(consented.stderr,/Use --(ask|evaluate-runtime) with compile --live, or/);
    }
  }
});

test('compile flags: consent flags resolve project secrets like --live; plain compile does not',async t=>{
  const {base,cli,put}=await fixture(t);
  await put('shop.yaml',{scenarios:{shop:{steps:[{go:base+'/product'},{ai:'Click Buy'},{type:{css:'input',value:'${secret.ACCESS_TOKEN}'}}]}}});
  const missing=/Missing secret ACCESS_TOKEN/;
  const empty=await emptyProvider(t);
  assert.match((await failure(cli('compile','shop.yaml','--live',...empty))).stderr,missing);
  assert.match((await failure(cli('compile','shop.yaml','--allow-generated',...empty))).stderr,missing);
  assert.match((await failure(cli('compile','shop.yaml','--allow-generated','--share-page',...empty))).stderr,missing);
  // Without consent to send the page, compile stays offline: no secret prompt, and the provider reads the sentence alone.
  await put('shop.yaml',{scenarios:{shop:{steps:[{go:base+'/product'},{ai:'Click CSS #buy'},{type:{css:'input',value:'${secret.ACCESS_TOKEN}'}}]}}});
  await cli('compile','shop.yaml','--allow-generated','--no-share-page');
  await cli('compile','shop.yaml');
  // Nothing is left to compile, so consent opens no browser.
  await cli('compile','shop.yaml','--allow-generated');
});

test('compile without consent names the step and the flag to add, and exits non-zero',async t=>{
  const {base,cli,put,traffic,cwd}=await fixture(t);
  await put('shop.yaml',{scenarios:{shop:{steps:[{go:base+'/product'},{ai:'Buy the book'}]}}});
  const error=await failure(cli('compile','shop.yaml',...await emptyProvider(t)));
  assert.notEqual(error.code,0);
  assert.match(error.stderr,/shop\.yaml:\d+ "Buy the book" needs to see the page\. Compile it once: miniperf compile shop\.yaml --allow-generated/);
  assert.deepEqual(traffic,[]);
  await assert.rejects(readFile(join(cwd,'shop.lock.yaml')),{code:'ENOENT'});
});

test('a --live compile warns on stderr and keeps --json stdout one document',{timeout:60000},async t=>{
  assert.ok(process.env.MINIPERF_TEST_CHROME,'MINIPERF_TEST_CHROME must name a Chrome binary: this proof never skips');
  const {base,cli,put}=await fixture(t);
  await put('shop.yaml',{scenarios:{shop:{browser:{executablePath:process.env.MINIPERF_TEST_CHROME,timeout:'4s'},
    steps:[{go:base+'/product'},{ai:'Does the shop look right?'}]}}});
  const {stdout,stderr}=await cli('compile','shop.yaml','--live','--trust-tools','--allow-generated','--share-page','--json','--progress',
    ...await emptyProvider(t,{steps:[{runtime:'assert'},{done:true,left:[]}]}));
  assert.equal(JSON.parse(stdout).schemaVersion,'1.2.0');
  // With --json --progress stderr is one JSON object per line, warnings included.
  const lines=stderr.split('\n').filter(Boolean).map(line=>JSON.parse(line));
  assert.ok(lines.some(line=>/not checked/.test(line.warning)),stderr);
});
