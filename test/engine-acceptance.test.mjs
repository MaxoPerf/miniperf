// tier: e2e
import test,{after,before} from 'node:test';
import assert from 'node:assert/strict';
import {execFile,spawn} from 'node:child_process';
import {createHash,generateKeyPairSync,randomUUID,sign} from 'node:crypto';
import {once} from 'node:events';
import {existsSync} from 'node:fs';
import {chmod,cp,mkdir,mkdtemp,readdir,readFile,rm,writeFile} from 'node:fs/promises';
import {createConnection,createServer} from 'node:net';
import {delimiter,dirname,join,resolve} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {fileURLToPath,pathToFileURL} from 'node:url';
import zlib from 'node:zlib';
import {capture,fixture} from '../scripts/http-golden.mjs';
import {installPackedCli,startLoggingServer} from './support/packed-cli.mjs';

const {cases}=JSON.parse(await readFile(fixture,'utf8'));
let cli,captured;
// The certificate of the golden record comes from the openssl program.
const skip=process.platform!=='linux';
before(async()=>{
  if(skip)return;
  cli=await installPackedCli();
  captured=await capture(cli.dist);
},{timeout:135000});
after(()=>cli?.remove());

// Saved totals: every saved row without its times and durations, as in the golden record.
async function savedTotals(directory){
  const totals=new Map();
  for(const file of await readdir(directory)){
    if(!/^maxoperf-(kpis|errors)\..*ldjson$/.test(file))continue;
    for(const line of (await readFile(join(directory,file),'utf8')).split('\n').filter(Boolean)){
      const row=JSON.parse(line);
      const key=JSON.stringify([file.split('.')[0],...['scenario_ref','executor','label','sample_kind','step_label',
        'outcome','responseCode','responseMessage','errorType'].map(name=>row[name])]);
      totals.set(key,(totals.get(key)??0)+(row.count??row.sample_count??0));
    }
  }
  return [...totals].sort(([a],[b])=>a.localeCompare(b)).map(([key,count])=>[...JSON.parse(key),count]);
}

/** Runs one project with the installed command and compares its requests and saved totals with a golden case. */
async function command(t,name,prepare,{respond,args=[],env,unordered}={}){
  const server=await startLoggingServer(respond);
  t.after(()=>server.close());
  const directory=await mkdtemp(join(cli.root,'project-'));
  const file=await prepare(directory,server.url);
  await cli.run(['run',file,'--output',join(directory,'results'),...args],{cwd:directory,env:env?.(server.url)});
  const sorted=rows=>unordered?[...rows].sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b))):rows;
  assert.deepStrictEqual(sorted(server.log()),sorted(cases[name].requests),'requests');
  assert.deepStrictEqual(await savedTotals(join(directory,'results')),cases[name].totals,'saved totals');
}

test('S03 golden journeys through the packed package',{skip},async t=>{
  assert.deepEqual(Object.keys(captured),Object.keys(cases),'the case list and the record differ');
  for(const [name,expected] of Object.entries(cases))
    await t.test(name,{skip:name==='encoding: zstd'&&!zlib.createZstdDecompress},()=>assert.deepStrictEqual(captured[name],expected));
});

const written={
  'body: json':{method:'POST',json:{name:'é',list:[1,true,null]}},
  'body: form':{method:'POST',form:{a:'x y&=é',b:2}},
  'headers: mixed case order':{headers:{'X-Zed':'1','B-b':'2',Authorization:'Bearer token-value','a-A':'4'}},
};
for(const [name,fields] of Object.entries(written))test('S03 packed command: '+name,{skip,timeout:40000},t=>
  command(t,name,async(directory,url)=>{
    const file=join(directory,'journey.yaml');
    await writeFile(file,JSON.stringify({version:1,execution:[{scenario:'golden',executor:'http',concurrency:1,iterations:1}],
      scenarios:{golden:{steps:[{request:{url:url+'/',...fields}}]}}}));
    return file;
  }));

function library(req){
  const json=value=>({headers:{'content-type':'application/json'},body:JSON.stringify(value)});
  if(req.url==='/api/catalog')return json({'book.list':[{'catalog number':17,'in stock':true}]});
  if(req.url==='/api/books')return json({books:[{id:17}]});
  return {headers:{'content-type':'text/html'},body:'<title>Library</title><button>Reserve book</button><output>Available</output>'};
}
const token='golden-token';
const examples={
  'journey/quoted-fields.yaml':{},
  'journey/retry.yaml':{respond:(req,n)=>n?{}:{status:503}},
  'journey/outputs.yaml':{},
  'journey/datasets.yaml':{unordered:true},
  'secret-binding/catalog.yaml':{args:['--env','SITE','--secret','CATALOG_TOKEN'],env:url=>({SITE:url,CATALOG_TOKEN:token})},
  'guided/secrets.yaml':{args:['--env','LIBRARY_URL','--secret','API_TOKEN'],env:url=>({LIBRARY_URL:url,API_TOKEN:token})},
};
for(const [name,options] of Object.entries(examples))test('S12 packed command: examples/'+name,{skip,timeout:40000},t=>
  command(t,'example: '+name,async(directory,url)=>{
    const source=resolve('examples',name),file=join(directory,name.split('/').at(-1));
    await writeFile(file,(await readFile(source,'utf8')).replaceAll('http://127.0.0.1:41417',url));
    if(name==='journey/outputs.yaml')await cp(join(dirname(source),'flows'),join(directory,'flows'),{recursive:true});
    return file;
  },{respond:library,...options}));

// The command cannot load a plugin from a journey, so the lifecycle plugin runs through the installed library.
test('S12 the lifecycle plugin sees the same events',{skip},()=>
  assert.deepStrictEqual(captured['feature: lifecycle plugin'],cases['feature: lifecycle plugin']));

// In a browser scenario only the request steps use this request path. Page traffic is the browser's own.
const chrome=process.env.MINIPERF_TEST_CHROME;
test('a Playwright scenario sends its request steps itself and leaves page traffic to the browser',
  {skip:skip||(!chrome&&'Set MINIPERF_TEST_CHROME to a Chrome executable'),timeout:60000},async t=>{
    const server=await startLoggingServer(()=>({headers:{'content-type':'text/html'},body:'<link rel="icon" href="data:,"><h1>Library</h1>'}));
    t.after(()=>server.close());
    const directory=await mkdtemp(join(cli.root,'browser-')),file=join(directory,'journey.yaml');
    await writeFile(file,JSON.stringify({version:1,browser:{executablePath:chrome},
      execution:[{scenario:'golden',executor:'journey',concurrency:1,iterations:1}],
      scenarios:{golden:{steps:[{go:server.url+'/page'},{request:{url:server.url+'/items',status:200}}]}}}));
    // A browser path in a project needs consent.
    await cli.run(['run',file,'--trust-tools','--output',join(directory,'results')],{cwd:directory});
    const sent=path=>server.log().find(lines=>lines[1].startsWith('GET '+path+' '));
    assert.ok(sent('/page').some(line=>/^user-agent: Mozilla/i.test(line)),sent('/page').join('\n'));
    assert.deepStrictEqual(sent('/items'),['A','GET /items HTTP/1.1','host: 127.0.0.1:{A}','connection: keep-alive','accept: */*',
      'accept-language: *','sec-fetch-mode: cors','user-agent: undici','accept-encoding: gzip, deflate','','']);
  });

// Engine plugins, seen from a user who has only the installed package. Plugin code, journeys and servers are
// written here. MiniPerf runs without MINIPERF_ALLOW_UNSIGNED_PLUGINS, so signatures are checked.

const bin=()=>join(cli.root,'node_modules','.bin','miniperf');
const environment=(home,extra={})=>({PATH:dirname(bin())+delimiter+process.env.PATH,HOME:home,...extra});

/** A project folder below the install, so its imports and `npx miniperf` find the installed package. */
async function project(files){
  const directory=await mkdtemp(join(cli.root,'plugins-'));
  for(const [name,content] of Object.entries(files)){
    await mkdir(dirname(join(directory,name)),{recursive:true});
    // JSON is YAML. One key per line, so messages can name a line.
    await writeFile(join(directory,name),typeof content==='string'?content:JSON.stringify(content,null,1));
  }
  return directory;
}
const shell=(command,args,cwd,env={},timeout=30000)=>new Promise(done=>execFile(command,args,
  {cwd,timeout,env:environment(cwd,env)},(error,stdout,stderr)=>done({code:error?error.code??error.signal:0,stdout,stderr,output:stdout+stderr})));
const miniperf=(cwd,args,env,timeout)=>shell(bin(),args,cwd,env,timeout);

// The same journey through the package's library.
const sdkScript=`import * as miniperf from '@maxoperf/miniperf';
const [file,options]=[process.argv[2],JSON.parse(process.argv[3])];
try{console.log(JSON.stringify(await miniperf.runJourney(file,options)));}
catch(error){console.log(JSON.stringify({error:error.message}));process.exitCode=1;}
`;
async function fromLibrary(directory,file='journey.yaml',options={},env={}){
  await writeFile(join(directory,'sdk.mjs'),sdkScript);
  const result=await shell(process.execPath,['sdk.mjs',file,JSON.stringify({directory:'out',trustTools:true,...options})],directory,env);
  const last=result.stdout.trim().split('\n').at(-1);
  return {...result,report:last?.startsWith('{')?JSON.parse(last):{}};
}

/** The logging server of this file, with each request as an object. */
async function target(t,respond){
  const server=await startLoggingServer(respond);
  t.after(()=>server.close());
  server.requests=()=>server.log().map(lines=>{
    const [method,path]=lines[1].split(' '),end=lines.indexOf('');
    return {method,path,body:lines[end+1],headers:Object.fromEntries(lines.slice(2,end).map(line=>{
      const at=line.indexOf(': ');return [line.slice(0,at).toLowerCase(),line.slice(at+2)];}))};
  });
  server.paths=()=>server.requests().map(request=>request.path);
  return server;
}
const found=()=>({headers:{'content-type':'application/json'},body:'{"id":"i-7","stock":3}'});

async function everyFile(directory){
  const texts=[];
  for(const entry of await readdir(directory,{recursive:true,withFileTypes:true}))
    if(entry.isFile())texts.push(await readFile(join(entry.parentPath,entry.name),'utf8'));
  return texts.join('\n');
}
const appears=async file=>{
  for(let i=0;i<1000&&!existsSync(file);i++)await sleep(10);
  assert.ok(existsSync(file),file+' did not appear');
};
const count=(totals,outcome)=>totals.filter(row=>row[0]==='maxoperf-kpis'&&row[3]==='buy'&&row[4]==='request'&&row[6]===outcome).reduce((sum,row)=>sum+row.at(-1),0);

// One part of every kind. Each leaves a trace on the server or in a file of the project.
const parts=`import {appendFileSync,writeFileSync} from 'node:fs';
import {request} from 'node:http';
const trace=(file,text)=>appendFileSync(new URL(file,import.meta.url),text+'\\n');
export const contributions={
  schedulers:{twice:{create:()=>({admit:(user,iteration)=>iteration<=2})}},
  transports:{wire:{create:()=>({send:({url,method,headers,body,signal})=>new Promise((resolve,reject)=>{
    const outgoing=request(url,{method,headers:{...headers,'x-wire':'plugin'},signal},
      response=>resolve({status:response.statusCode,headers:response.headers,body:response}));
    outgoing.on('error',reject);outgoing.end(body);
  })})}},
  requestHooks:{stamp:{create:()=>({beforeRequest(sent,{user,iteration}){sent.headers['x-stamp']=user+'-'+iteration;}})}},
  steps:{publish:{run:async({message})=>'sent-'+message}},
  extractors:{id:{extract:response=>JSON.parse(response.body).id}},
  checks:{has:{check:(response,{want})=>response.body.includes(want)||'no '+want}},
  dataSources:{users:{create:()=>({length:9,row:index=>({name:'n'+index})})}},
  listeners:{rows:{create(){const rows=[];return {
    onSample(sample){if(sample.sampleKind==='request')rows.push(sample.label+','+sample.outcome);},
    postProcess(){writeFileSync(new URL('rows.csv',import.meta.url),rows.join('\\n'));}};}}},
  hooks:{note:{events:['beforeRun','afterRun'],run({event}){trace('events.log',event);}}},
};
`;
const journey=(origin,{row={},scenario={},steps,top={}}={})=>({version:1,plugins:['./p.mjs'],...top,
  execution:[{scenario:'buy',concurrency:1,iterations:1,...row}],
  scenarios:{buy:{...scenario,steps:steps??[{request:{url:origin+'/items'}}]}}});
const lines=async file=>existsSync(file)?(await readFile(file,'utf8')).split('\n').filter(Boolean):[];

const httpParts={
  scheduler:{row:{iterations:5,duration:'20s',scheduler:{plugin:'p:twice'}},
    effect:({server})=>assert.equal(server.requests().length,2)},
  transport:{scenario:{transport:{plugin:'p:wire'}},
    effect:({server})=>assert.equal(server.requests()[0].headers['x-wire'],'plugin')},
  requestHook:{scenario:{requestHooks:[{plugin:'p:stamp'}]},
    effect:({server})=>assert.equal(server.requests()[0].headers['x-stamp'],'1-1')},
  step:{steps:url=>[{plugin:'p:publish',with:{message:'hello'},save:'receipt'},{request:{url:url+'/${receipt}'}}],
    effect:({server})=>assert.deepEqual(server.paths(),['/sent-hello'])},
  extractor:{steps:url=>[{request:{url:url+'/items',extract:{id:{plugin:'p:id'}}}},{request:{url:url+'/${id}'}}],
    effect:({server})=>assert.deepEqual(server.paths(),['/items','/i-7'])},
  check:{steps:url=>[{request:{url:url+'/items',assert:[{plugin:'p:has',with:{want:'absent'}}]}}],fails:/p:has: no absent/,
    effect:({totals})=>assert.equal(count(totals,'failed_assertion'),1)},
  dataSource:{row:{iterations:3},top:{datasets:{users:{plugin:'p:users',allocation:'unique-per-iteration'}}},
    steps:url=>[{request:{url:url+'/${data.users.name}'}}],
    effect:({server})=>assert.deepEqual(server.paths(),['/n0','/n1','/n2'])},
  output:{row:{iterations:3},top:{outputs:[{plugin:'p:rows'}]},
    effect:async({directory})=>assert.deepEqual(await lines(join(directory,'rows.csv')),Array(3).fill('buy,passed'))},
  hooks:{effect:async({directory})=>assert.deepEqual(await lines(join(directory,'events.log')),['beforeRun','afterRun'])},
};
for(const [name,part] of Object.entries(httpParts))for(const from of ['CLI','SDK'])
  test('S08 '+name+' from the '+from,{skip,timeout:40000},async t=>{
    const server=await target(t,found);
    const directory=await project({'p.mjs':parts,
      'journey.yaml':journey(server.url,{...part,steps:part.steps?.(server.url)})});
    const result=from==='CLI'?await miniperf(directory,['run','journey.yaml','--trust-tools','--plain','--output','out'])
      :await fromLibrary(directory);
    assert.equal(result.code,part.fails?1:0,result.output);
    if(part.fails)assert.match(result.output+await everyFile(join(directory,'out')),part.fails);
    const totals=await savedTotals(join(directory,'out'));
    assert.equal(count(totals,'all'),server.requests().length,'saved requests and server requests differ');
    await part.effect({server,directory,totals});
  });

test('S08 a browser journey uses a scheduler, data, a step, an extractor, a check, an output and hooks',
  {skip:skip||(!chrome&&'Set MINIPERF_TEST_CHROME to a Chrome executable'),timeout:120000},async t=>{
    const server=await target(t,req=>req.url.startsWith('/page')
      ?{headers:{'content-type':'text/html'},body:'<link rel="icon" href="data:,"><h1>Library</h1>'}:found());
    const directory=await project({'p.mjs':parts,'journey.yaml':{version:1,plugins:['./p.mjs'],browser:{executablePath:chrome},
      datasets:{users:{plugin:'p:users',allocation:'unique-per-iteration'}},outputs:[{plugin:'p:rows'}],
      execution:[{scenario:'buy',executor:'journey',concurrency:1,iterations:5,duration:'40s',scheduler:{plugin:'p:twice'}}],
      scenarios:{buy:{steps:[{go:server.url+'/page'},
        {request:{url:server.url+'/${data.users.name}',extract:{id:{plugin:'p:id'}},assert:[{plugin:'p:has',with:{want:'stock'}}]}},
        {plugin:'p:publish',with:{message:'${id}'},save:'receipt'},{request:{url:server.url+'/${receipt}'}}]}}}});
    const result=await miniperf(directory,['run','journey.yaml','--trust-tools','--plain','--output','out'],{},55000);
    assert.equal(result.code,0,result.output);
    assert.deepEqual(server.paths().filter(path=>path!=='/page'),['/n0','/sent-i-7','/n1','/sent-i-7']);
    assert.equal(server.paths().filter(path=>path==='/page').length,2);
    assert.ok((await lines(join(directory,'rows.csv'))).length>=4);
    assert.deepEqual(await lines(join(directory,'events.log')),['beforeRun','afterRun']);
    // The same check fails the browser journey when its text is absent, so it did run above.
    const journey=await readFile(join(directory,'journey.yaml'),'utf8');
    assert.ok(journey.includes('stock'));
    await writeFile(join(directory,'journey.yaml'),journey.replace('stock','absent'));
    const absent=await miniperf(directory,['run','journey.yaml','--trust-tools','--plain','--output','again'],{},55000);
    assert.equal(absent.code,1,absent.output);
    assert.match(absent.output+await everyFile(join(directory,'again')),/p:has: no absent/);
  });

/** Starts the installed command with its control socket, which a supervisor asks for through the environment. */
async function controlled(t,directory){
  // A socket path has about 100 characters at most.
  const folder=await mkdtemp('/tmp/mp-control-'),path=join(folder,'s'),token=randomUUID(),sessionId=randomUUID();
  await chmod(folder,0o700);
  const child=spawn(bin(),['run','journey.yaml','--trust-tools','--plain','--output','out'],{cwd:directory,env:environment(directory,
    {MINIPERF_CONTROL_SOCKET:path,MINIPERF_CONTROL_TOKEN:token,MINIPERF_CONTROL_RUN_ID:'demo',MINIPERF_CONTROL_SESSION_ID:sessionId})});
  let output='';
  for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>{output+=chunk;});
  const exited=once(child,'exit').then(([code])=>({code,output}));
  t.after(async()=>{child.kill('SIGKILL');await rm(folder,{recursive:true,force:true});});
  const send=body=>new Promise((done,fail)=>{
    let text='';
    const socket=createConnection(path,()=>socket.write(JSON.stringify({id:'1',token,...body})+'\n'));
    socket.on('data',chunk=>{text+=chunk;}).on('end',()=>done(JSON.parse(text))).on('error',fail);
  });
  let sent=0;
  return {
    child,exited,
    async command(kind,extra={}){
      const {targets:[row]}=await send({op:'targets'});
      const answer=await send({op:'command',actorId:row.actorId,command:{kind,runId:'demo',sessionId,
        correlationId:'c'+sent++,previousRevision:row.revision,revision:row.revision+1,...extra}});
      return answer.receipt??answer;
    },
  };
}
const scheduled=(admit,{row={},extra=''}={})=>({'p.mjs':`import {existsSync,writeFileSync} from 'node:fs';
const released=()=>existsSync(new URL('release',import.meta.url));
const mark=()=>writeFileSync(new URL('admitting',import.meta.url),'');
export const contributions={schedulers:{s:{create(){${extra}return {admit:${admit}${extra&&',control'}};}}}};
`,row:{scheduler:{plugin:'p:s'},duration:'30s',iterations:undefined,...row}});
async function scheduledProject(server,admit,options){
  const {row,...files}=scheduled(admit,options);
  return project({...files,'journey.yaml':journey(server.url,{row})});
}

test('S08 a live throughput command reaches a scheduler',{skip,timeout:40000},async t=>{
  const server=await target(t,found);
  const directory=await scheduledProject(server,
    `async(user,iteration,{signal})=>{if(iteration>1)await new Promise(done=>{const timer=setTimeout(done,gap);
      wake=()=>{clearTimeout(timer);done();};signal.addEventListener('abort',()=>clearTimeout(timer),{once:true});});return true;}`,
    {extra:`let gap=30000,wake=()=>{};
const control={capabilities:[{kind:'throughput'}],apply(command){gap=1000/command.target;wake();return {status:'applied',observed:{rate:command.target}};}};`});
  const run=await controlled(t,directory);
  for(let i=0;i<1000&&!server.requests().length;i++)await sleep(10);
  await sleep(300);
  if(run.child.exitCode!==null)assert.fail((await run.exited).output);
  assert.equal(server.requests().length,1,'the scheduler waits 30 s before the change');
  const receipt=await run.command('throughput',{target:50});
  assert.equal(receipt.status,'applied',JSON.stringify(receipt));
  for(let i=0;i<500&&server.requests().length<10;i++)await sleep(10);
  assert.ok(server.requests().length>=10,String(server.requests().length));
  await run.command('stop');
  assert.equal((await run.exited).code,0);
});

// A transport written from the public types alone.
const typedTransport=`import {request} from 'node:http';
import type {PluginContributions,TransportResponse} from '@maxoperf/miniperf/sdk';
export const contributions:PluginContributions={transports:{own:{create(){return {
  send({url,method,headers,body,signal}){
    return new Promise<TransportResponse>((resolve,reject)=>{
      const outgoing=request(url,{method,headers:{...headers,'x-own':'1'},signal},response=>resolve({status:response.statusCode!,
        headers:response.headers as TransportResponse['headers'],body:response,discard:()=>{response.destroy();}}));
      outgoing.on('error',reject);
      outgoing.end(body);
    });
  },
};}}}};
`;
test('S09 a transport written from the public types gives the results of the default',
  {skip:skip||!process.features.typescript,timeout:60000},async t=>{
    const respond=req=>req.url==='/login'?{status:302,headers:{location:'/home','set-cookie':'sid=s1; Path=/'}}
      :{headers:{'content-type':'application/json'},body:JSON.stringify({id:'i-7',cookie:req.headers.cookie??null})};
    const run=async transport=>{
      const server=await target(t,respond);
      const directory=await project({'own.ts':typedTransport,'journey.yaml':{version:1,plugins:['./own.ts'],
        execution:[{scenario:'buy',concurrency:1,iterations:2}],
        scenarios:{buy:{...transport&&{transport:{plugin:'own:own'}},steps:[
          {request:{url:server.url+'/get',status:200,extract:{id:'$.id'}}},
          {request:{url:server.url+'/login',method:'POST',json:{id:'${id}'},status:200}},
          {request:{url:server.url+'/cart',method:'POST',form:{a:'é b'},status:200,assert:{contains:'sid=s1'}}}]}}}});
      const result=await miniperf(directory,['run','journey.yaml','--trust-tools','--plain','--output','out']);
      assert.equal(result.code,0,result.output);
      return {directory,totals:await savedTotals(join(directory,'out')),
        seen:server.requests().map(({method,path,body,headers})=>({method,path,body,cookie:headers.cookie,type:headers['content-type'],
          own:headers['x-own']}))};
    };
    const builtIn=await run(false),plugin=await run(true);
    assert.deepEqual([...new Set(plugin.seen.map(request=>request.own))],['1']);
    assert.equal(builtIn.seen.length,8);
    const comparable=rows=>rows.map(({own,...request})=>request);
    assert.deepEqual(comparable(plugin.seen),comparable(builtIn.seen));
    assert.deepEqual(plugin.totals,builtIn.totals);
    const root=fileURLToPath(new URL('..',import.meta.url));
    const typed=await shell(process.execPath,[join(root,'node_modules/typescript/bin/tsc'),'--noEmit','--strict','--skipLibCheck',
      '--module','nodenext','--target','es2022','--types','node','--typeRoots',join(root,'node_modules/@types'),'own.ts'],plugin.directory);
    assert.equal(typed.code,0,typed.output);
  });

test('S10 iteration limit and deadline hold against a scheduler',{skip,timeout:40000},async t=>{
  const server=await target(t,found);
  const eager=await scheduledProject(server,'()=>true',{row:{concurrency:2,iterations:3}});
  const limited=await miniperf(eager,['run','journey.yaml','--trust-tools','--plain','--output','out']);
  assert.equal(limited.code,0,limited.output);
  assert.equal(server.requests().length,6);
  const stuck=await scheduledProject(server,'()=>new Promise(()=>{})',{row:{duration:'1s'}});
  const started=Date.now();
  const ended=await miniperf(stuck,['run','journey.yaml','--trust-tools','--plain','--output','out']);
  assert.equal(ended.code,0,ended.output);
  assert.ok(Date.now()-started<10000);
  assert.equal(server.requests().length,6);
});

for(const [name,end] of [['stop',run=>run.command('stop')],['Ctrl-C',run=>run.child.kill('SIGINT')]])
  test('S10 '+name+' ends a scheduler that never answers',{skip,timeout:30000},async t=>{
    const server=await target(t,found);
    const directory=await scheduledProject(server,'()=>{mark();return new Promise(()=>{});}');
    const run=await controlled(t,directory);
    await appears(join(directory,'admitting'));
    const started=Date.now();
    await end(run);
    const {code,output}=await run.exited;
    assert.ok(Date.now()-started<10000);
    // Ctrl-C ends a run without plugins with exit code 1 too.
    assert.equal(code,name==='stop'?0:1,output);
    if(name==='Ctrl-C')assert.match(output,/Run stopped before it finished/);
    assert.equal(server.requests().length,0);
  });

test('S10 pause holds a user that the scheduler lets go anyway',{skip,timeout:30000},async t=>{
  const server=await target(t,found);
  const directory=await scheduledProject(server,'async()=>{mark();while(!released())await new Promise(done=>setTimeout(done,10));return true;}',
    {row:{iterations:1}});
  const run=await controlled(t,directory);
  await appears(join(directory,'admitting'));
  assert.equal((await run.command('pause')).status,'applied');
  // The scheduler lets the user go only now, so the pause is in force by then.
  await writeFile(join(directory,'release'),'');
  await sleep(900);
  assert.equal(server.requests().length,0);
  assert.equal((await run.command('resume')).status,'applied');
  assert.equal((await run.exited).code,0);
  assert.equal(server.requests().length,1);
});

// A call that never returns. The library takes a shorter plugin time limit than the 60 s default.
const listener=body=>`{listeners:{o:{create:()=>({${body}})}}}`;
const never='new Promise(()=>{})';
for(const [call,contributions,outcome] of [
  ['create',`{listeners:{o:{create:()=>${never}}}}`,{requests:0,error:/p:o create\(\) did not finish within 1000 ms/}],
  ['prepare',listener(`prepare:()=>${never},onSample(){}`),{requests:0,error:/p:o prepare\(\) did not finish within 1000 ms/}],
  ['onSample',listener(`onSample:()=>${never}`),{requests:1,error:/p:o onSample\(\) did not finish within 1000 ms/}],
  ['close',`{schedulers:{o:{create:()=>({admit:()=>true,close:()=>${never}})}}}`,
    {requests:1,warning:/p:o close\(\) did not finish within 1000 ms/}],
])test('S10 '+call+' that never returns cannot keep a run alive',{skip,timeout:30000},async t=>{
  const server=await target(t,found);
  const directory=await project({'p.mjs':'export const contributions='+contributions+';\n',
    'journey.yaml':journey(server.url,contributions.startsWith('{schedulers')
      ?{row:{duration:'10s',scheduler:{plugin:'p:o'}}}:{top:{outputs:[{plugin:'p:o'}]}})});
  const started=Date.now();
  const result=await fromLibrary(directory,'journey.yaml',{pluginTimeoutMs:1000});
  assert.ok(Date.now()-started<15000,result.output);
  if(outcome.error)assert.match(result.report.error??result.output,outcome.error);
  else{assert.equal(result.code,0,result.output);assert.match(result.output,outcome.warning);}
  assert.equal(server.requests().length,outcome.requests);
});

for(const [name,pause,reason] of [['endless body','0',/exceeds|too large|limit/i],['endless slow body','200',/tim(?:ed )?out|timeout/i]])
  test('S10 an '+name+' ends at a limit',{skip,timeout:40000},async t=>{
    const server=await target(t,found);
    const directory=await project({'p.mjs':`export const contributions={transports:{t:{create:()=>({async send(){
  return {status:200,headers:{},body:(async function*(){for(;;){${pause==='0'?'':`await new Promise(done=>setTimeout(done,${pause}));`}yield new Uint8Array(1<<20);}})()};
}})}}};
`,'journey.yaml':journey(server.url,{scenario:{transport:{plugin:'p:t'}},steps:[{request:{url:server.url+'/items',timeout:'3s'}}]})});
    const started=Date.now();
    const result=await miniperf(directory,['run','journey.yaml','--trust-tools','--plain','--output','out']);
    assert.ok(Date.now()-started<20000);
    assert.equal(result.code,1,result.output);
    assert.match(result.output+await everyFile(join(directory,'out')),reason);
  });

// Each part throws what it was given: a secret, and an environment value that only the plugin mask hides.
const boom='throw Error("refused "+key+" "+token)';
const throwing={
  scheduler:[`{schedulers:{x:{create:({key,token})=>({admit(){${boom}}})}}}`,use=>({row:{duration:'10s',scheduler:use}})],
  transport:[`{transports:{x:{create:({key,token})=>({async send(){${boom}}})}}}`,use=>({scenario:{transport:use}})],
  requestHook:[`{requestHooks:{x:{create:({key,token})=>({beforeRequest(){${boom}}})}}}`,use=>({scenario:{requestHooks:[use]}})],
  step:[`{steps:{x:{async run({key,token}){${boom}}}}}`,use=>({steps:()=>[use]})],
  extractor:[`{extractors:{x:{extract(response,{key,token}){${boom}}}}}`,use=>({steps:url=>[{request:{url,extract:{v:use}}}]})],
  check:[`{checks:{x:{check(response,{key,token}){${boom}}}}}`,use=>({steps:url=>[{request:{url,assert:[use]}}]})],
  dataSource:[`{dataSources:{x:{create:({key,token})=>({row(){${boom}}})}}}`,use=>({top:{datasets:{d:{...use,allocation:'unique-per-user'}}},
    steps:url=>[{request:{url:url+'/${data.d.name}'}}]})],
  output:[`{listeners:{x:{create:({key,token})=>({onSample(){${boom}}})}}}`,use=>({top:{outputs:[use]}})],
};
for(const [name,[contributions,use]] of Object.entries(throwing))
  test('S10 a secret thrown by a '+name+' stays out of output and files',{skip,timeout:40000},async t=>{
    const server=await target(t,found),secret='sk-live-9f31c2',value='env-7aa10b';
    const options=use({plugin:'p:x',with:{key:'${secret.KEY}',token:'${env.TOKEN}'}});
    const directory=await project({'p.mjs':'export const contributions='+contributions+';\n',
      'journey.yaml':journey(server.url,{...options,steps:options.steps?.(server.url)})});
    const result=await miniperf(directory,['run','journey.yaml','--trust-tools','--plain','--secret','KEY','--env','TOKEN','--output','out'],
      {KEY:secret,TOKEN:value});
    assert.equal(result.code,1,result.output);
    const written=result.output+await everyFile(directory);
    assert.match(written,/refused \[REDACTED\] \[REDACTED\]/);
    assert.ok(!written.includes(secret)&&!written.includes(value),'a hidden value was written');
  });

for(const [name,change] of [['origin','request.url=OTHER'],['method',"request.method='DELETE'"],['body',"request.body='x'"]])
  test('S10 a request hook that changes the '+name+' is refused',{skip,timeout:40000},async t=>{
    const server=await target(t,found),other=await target(t,found);
    const directory=await project({'p.mjs':`export const contributions={requestHooks:{x:{create:()=>({beforeRequest(request){
  ${change.replace('OTHER',JSON.stringify(other.url+'/items'))};}})}}};
`,'journey.yaml':journey(server.url,{scenario:{requestHooks:[{plugin:'p:x'}]}})});
    const result=await miniperf(directory,['run','journey.yaml','--trust-tools','--plain','--output','out']);
    assert.equal(result.code,1,result.output);
    assert.match(result.output+await everyFile(join(directory,'out')),/p:x/);
    assert.deepEqual([server.requests().length,other.requests().length],[0,0]);
  });

test('S10 a write that fails after it was sent is received once',{skip,timeout:40000},async t=>{
  const server=await target(t,found);
  const directory=await project({'p.mjs':`export const contributions={transports:{t:{create:()=>({async send({url,method,body}){
  await (await fetch(url,{method,body})).text();
  throw Error('connection lost');
}})}}};
`,'journey.yaml':journey(server.url,{scenario:{transport:{plugin:'p:t'}},steps:[{request:{url:server.url+'/orders',method:'POST',body:'one'}}]})});
  const result=await miniperf(directory,['run','journey.yaml','--trust-tools','--plain','--output','out']);
  assert.equal(result.code,1,result.output);
  assert.match(result.output+await everyFile(join(directory,'out')),/UncertainError|delivery uncertain/i);
  assert.equal(server.requests().length,1);
});

for(const [name,options,message] of [
  ['an unknown name',{row:{duration:'5s',scheduler:{plugin:'p:thrice'}}},
    /Unknown scheduler "p:thrice" at execution\[0\]\.scheduler \(journey\.yaml:\d+\)\. Loaded: p:twice/],
  ['a name of the wrong kind',{scenario:{transport:{plugin:'p:twice'}}},
    /Unknown transport "p:twice" at scenarios\.buy\.transport \(journey\.yaml:\d+\)\. Loaded: p:wire/],
  ['bad options',{scenario:{requestHooks:[{plugin:'p:sized',with:{size:'big'}}]}},
    /Invalid options for p:sized at scenarios\.buy\.requestHooks\[0\] \(journey\.yaml:\d+\): \/size must be number/],
  ['a part that throws',{scenario:{requestHooks:[{plugin:'p:broken'}]}},
    /p:broken create(?:\(\))? failed at scenarios\.buy\.requestHooks\[0\] \(journey\.yaml:\d+\): no key/],
])test('S11 '+name+' fails with the plugin and the line, before traffic',{skip,timeout:30000},async t=>{
  const server=await target(t,found);
  const directory=await project({'p.mjs':parts.replace('requestHooks:{',`requestHooks:{
    sized:{schema:{type:'object',properties:{size:{type:'number'}}},create:()=>({})},
    broken:{create(){throw Error('no key');}},`),'journey.yaml':journey(server.url,options)});
  const result=await miniperf(directory,['run','journey.yaml','--trust-tools','--plain','--output','out']);
  assert.equal(result.code,1,result.output);
  assert.match(result.output,message);
  assert.equal(server.requests().length,0);
});

const header=value=>`{requestHooks:{add:{create:()=>({beforeRequest(request){request.headers['x-from']='${value}';}})}}}`;
/** An installed package, signed with a key made for this test unless `key` is absent. */
async function install(directory,{signed=true,head=''}={}){
  const files={
    'index.js':head+`export default {manifest:{id:'acme',packageVersion:'1.0.0',sdkVersion:'^0.1.0',capabilities:[],configSchema:{},hooks:[],sampleKinds:[],controls:[]},
  contributions:${header('package')}};\n`,
    'package.json':JSON.stringify({name:'acme-pack',version:'1.0.0',type:'module',main:'index.js'}),
  };
  const folder=join(directory,'node_modules','acme-pack'),digest=createHash('sha256');
  await mkdir(folder,{recursive:true});
  for(const name of Object.keys(files).sort()){
    await writeFile(join(folder,name),files[name]);
    digest.update(name+'\0'+createHash('sha256').update(files[name]).digest('hex')+'\n');
  }
  if(!signed)return {};
  const {publicKey,privateKey}=generateKeyPairSync('ed25519');
  await writeFile(join(folder,'miniperf-plugin.sig'),JSON.stringify({signature:sign(null,digest.digest(),privateKey).toString('base64')}));
  await writeFile(join(directory,'trusted.pem'),publicKey.export({type:'spki',format:'pem'}));
  return {MINIPERF_PLUGIN_TRUSTED_KEYS:join(directory,'trusted.pem')};
}

for(const [name,plugin,from] of [['a package in plugins:','acme-pack','file'],['a package with --plugin','acme-pack','flag'],
  ['a project file in plugins:','./own.mjs','file'],['a project file with --plugin','./own.mjs','flag']])
  test('S13 '+name+' runs',{skip,timeout:30000},async t=>{
    const server=await target(t,found),pack=plugin==='acme-pack',id=pack?'acme':'own';
    const directory=await project({'own.mjs':'export const contributions='+header('file')+';\n',
      'journey.yaml':journey(server.url,{top:{plugins:from==='file'?[plugin]:[]},scenario:{requestHooks:[{plugin:id+':add'}]}})});
    const env=pack?await install(directory):{};
    const result=await miniperf(directory,['run','journey.yaml','--plain','--output','out',
      ...pack&&from==='flag'?[]:['--trust-tools'],...from==='flag'?['--plugin',plugin]:[]],env);
    assert.equal(result.code,0,result.output);
    assert.equal(server.requests()[0].headers['x-from'],pack?'package':'file');
  });

const marking="import {writeFileSync} from 'node:fs';\nwriteFileSync(new URL('MARK',import.meta.url),'x');\n";
test('S14 without consent or a signature no plugin code runs, and check and plan never run it',{skip,timeout:60000},async t=>{
  const server=await target(t,found);
  const directory=await project({'helper.mjs':'export const value=1;\n',
    'own.mjs':"import './helper.mjs';\n"+marking.replace('MARK','imported.txt')+'export const contributions='+header('file')+';\n',
    'journey.yaml':journey(server.url,{top:{plugins:['./own.mjs']},scenario:{requestHooks:[{plugin:'own:add'}]}}),
    'packaged.yaml':journey(server.url,{top:{plugins:['acme-pack']},scenario:{requestHooks:[{plugin:'acme:add'}]}})});
  await install(directory,{signed:false,head:marking.replace('MARK','../../package-imported.txt')});
  const ran=()=>['imported.txt','package-imported.txt'].filter(name=>existsSync(join(directory,name)));

  const unconsented=await miniperf(directory,['run','journey.yaml','--plain','--output','out']);
  assert.equal(unconsented.code,1,unconsented.output);
  assert.match(unconsented.output,/Plugin file \.\/own\.mjs runs code from this project\. Review it, then use --trust-tools\./);
  const unsigned=await miniperf(directory,['run','packaged.yaml','--trust-tools','--plain','--output','out']);
  assert.equal(unsigned.code,1,unsigned.output);
  assert.match(unsigned.output,/Plugin acme-pack is unsigned/);
  for(const command of ['check','plan'])for(const file of ['journey.yaml','packaged.yaml']){
    const result=await miniperf(directory,[command,file]);
    assert.equal(result.code,0,result.output);
  }
  assert.deepEqual(ran(),[]);
  assert.equal(server.requests().length,0);
  // The same files do run once allowed, so the absent marker means something.
  const allowed=await miniperf(directory,['run','journey.yaml','--trust-tools','--plain','--output','out']);
  assert.equal(allowed.code,0,allowed.output);
  assert.deepEqual(ran(),['imported.txt']);

  const {previewJourneyBundle}=await import(pathToFileURL(join(cli.dist,'index.js')));
  const revision=()=>previewJourneyBundle(join(directory,'journey.yaml')).revision;
  const seen=[revision()];
  for(const name of ['own.mjs','helper.mjs']){
    await writeFile(join(directory,name),(await readFile(join(directory,name),'utf8'))+'\n// edited\n');
    seen.push(revision());
  }
  assert.equal(new Set(seen).size,3,seen.join('\n'));
});

const kinds={scheduler:['schedulers','waves'],transport:['transports','node'],'request-hook':['requestHooks','header'],
  step:['steps','echo'],extractor:['extractors','field'],check:['checks','status'],'data-source':['dataSources','users'],output:['listeners','csv']};
for(const [kind,[contribution,part]] of Object.entries(kinds))
  test('S15 scaffold, check and run a '+kind,{skip:skip||!process.features.typescript,timeout:60000},async t=>{
    const server=await target(t,found);
    const directory=await project({'package.json':{name:'author',private:true}});
    const name='mine-'+kind,use={plugin:name+':'+part};
    const options={
      scheduler:{row:{duration:'10s',scheduler:{...use,with:{everyMs:50,size:1}}}},
      transport:{scenario:{transport:use}},
      'request-hook':{scenario:{requestHooks:[use]}},
      step:{steps:[{...use,with:{message:'hello'},save:'said'},{request:{url:server.url+'/${said}'}}]},
      extractor:{steps:[{request:{url:server.url+'/items',extract:{id:use}}},{request:{url:server.url+'/${id}'}}]},
      check:{steps:[{request:{url:server.url+'/items',assert:[use]}}]},
      'data-source':{top:{datasets:{users:use}},steps:[{request:{url:server.url+'/${data.users.name}'}}]},
      output:{top:{outputs:[{...use,with:{file:'samples.csv'}}]}},
    }[kind];
    const file='plugins/'+name+'.ts';
    const npx=args=>shell('npx',['miniperf',...args],directory);
    await mkdir(join(directory,'plugins'));
    const created=await npx(['sdk','scaffold',file,'--kind',kind]);
    assert.equal(created.code,0,created.output);
    const checked=await npx(['sdk','check',file]);
    assert.equal(checked.code,0,checked.output);
    assert.ok(checked.output.includes('Engine part: '+name+':'+part+' ('+contribution+' passed)'),checked.output);
    await writeFile(join(directory,'journey.yaml'),JSON.stringify(journey(server.url,{...options,top:{...options.top,plugins:['./'+file]}}),null,1));
    const run=await npx(['run','journey.yaml','--trust-tools','--plain','--output','out']);
    assert.equal(run.code,0,run.output);
    assert.deepEqual(server.paths(),{step:['/hello'],extractor:['/items','/i-7'],'data-source':['/user-1']}[kind]??['/items']);
    if(kind==='request-hook')assert.equal(server.requests()[0].headers['x-load-test'],'miniperf');
    if(kind==='output'){
      const [head,...written]=await lines(join(directory,'samples.csv'));
      assert.equal(head,'timestamp,label,outcome,elapsedMs');
      assert.ok(written.length&&written.every(line=>line.includes(',passed,')),written.join('\n'));
    }
  });

// The guide marks every block as a file to save, a command, a server, expected output or an excerpt of the example.
test('S16 the guide works as written in an empty folder',{skip:skip||!process.features.typescript,timeout:120000},async t=>{
  const guide=await readFile(new URL('../site/guides/engine-plugins.md',import.meta.url),'utf8');
  const blocks=[...guide.matchAll(/(?:<!-- (file: \S+|excerpt: \S+|run(?: exit=\d)?|serve|output) -->\n)?^```(\w+)\n([\s\S]*?)^```$/gm)];
  assert.equal(blocks.length,guide.match(/^```\w/gm).length);
  // Not below the install, where npm would install into the folder above.
  const folder=await mkdtemp(join(dirname(cli.root),'.engine-guide-'));
  // Without its own package.json, npm would install into a folder above this one that has one.
  await writeFile(join(folder,'package.json'),'{"private":true}');
  let server,output='';
  t.after(async()=>{server?.kill();await rm(folder,{recursive:true,force:true});});
  const probe=createServer().listen(0,'127.0.0.1');
  await once(probe,'listening');
  const {port}=probe.address();
  probe.close();
  const local=text=>text.replaceAll('4173',String(port));
  let commands=0;
  for(const [,marker,language,body] of blocks){
    assert.ok(marker,'a '+language+' block has no marker:\n'+body);
    const [kind,value]=marker.split(/:? /);
    if(kind==='file'){
      await mkdir(dirname(join(folder,value)),{recursive:true});
      await writeFile(join(folder,value),local(body));
    }else if(kind==='serve'){
      server=spawn(process.execPath,body.trim().split(' ').slice(1),{cwd:folder,stdio:'ignore'});
      for(let ready=false;!ready;await sleep(50))ready=await fetch('http://127.0.0.1:'+port+'/').then(()=>true,()=>false);
    }else if(kind==='run'){
      for(const line of body.trim().split('\n')){
        const result=await shell('bash',['-c',line],folder);
        assert.equal(result.code,Number(value?.split('=')[1]??0),line+'\n'+result.output);
        output=result.output;
        commands++;
      }
    }else if(kind==='output')for(const line of body.trim().split('\n'))assert.ok(output.includes(line),'missing "'+line+'" in:\n'+output);
  }
  assert.ok(commands>=8,String(commands));
});

// Every refused cell. Without a `plugins` list, the message has to name the reference itself.
const use={plugin:'p:x'};
const references={
  scheduler:[{row:{duration:'5s',scheduler:use}},'execution[0].scheduler'],
  transport:[{scenario:{transport:use}},'scenarios.buy.transport'],
  requestHooks:[{scenario:{requestHooks:[use]}},'scenarios.buy.requestHooks[0]'],
  step:[{steps:[use]},'scenarios.buy.steps[0]'],
  extractor:[{steps:[{request:{url:'http://127.0.0.1:1/',extract:{v:use}}}]},'scenarios.buy.steps[0].request.extract.v'],
  check:[{steps:[{request:{url:'http://127.0.0.1:1/',assert:[use]}}]},'scenarios.buy.steps[0].request.assert[0]'],
  dataSource:[{top:{datasets:{d:use}}},'datasets.d'],
  output:[{top:{outputs:[use]}},'outputs[0]'],
  hooks:[{top:{plugins:['./p.mjs']}},'plugins[0]'],
};
const refusing='export const contributions={};\n'+marking.replace('MARK','imported.txt');
const drivers=['k6','jmeter','locust','gatling','selenium','k6-browser'];
/** Runs every journey file of a folder through the library in one process. */
async function refusals(directory,files,options){
  await writeFile(join(directory,'all.mjs'),`import {runJourney} from '@maxoperf/miniperf';
const messages={};
for(const file of JSON.parse(process.argv[2]))messages[file]=await runJourney(file,{directory:'out',trustTools:true,...JSON.parse(process.argv[3])})
  .then(()=>'ran',error=>error.message);
console.log(JSON.stringify(messages));
`);
  const result=await shell(process.execPath,['all.mjs',JSON.stringify(files),JSON.stringify(options)],directory);
  assert.equal(result.code,0,result.output);
  return JSON.parse(result.stdout.trim().split('\n').at(-1));
}

for(const driver of drivers)test('S17 the '+driver+' driver refuses every engine part',{skip,timeout:40000},async t=>{
  const server=await target(t,found);
  const browser=driver==='selenium'||driver==='k6-browser';
  const files={'p.mjs':refusing};
  for(const [name,[options]] of Object.entries(references))files[name+'.yaml']=journey(server.url,
    {...options,top:{plugins:undefined,...options.top},row:{driver,executor:browser?'browser':'http',...options.row}});
  const directory=await project(files);
  const messages=await refusals(directory,Object.keys(files).slice(1),{});
  for(const [name,[,path]] of Object.entries(references)){
    const message=messages[name+'.yaml'];
    assert.ok(message.startsWith('Engine plugins need the built-in engine. Remove driver: '+driver+' or '+path+' (')&&
      /\.yaml:\d+\)\.$/.test(message),name+': '+message);
  }
  const command=await miniperf(directory,['run','transport.yaml','--trust-tools','--plain']);
  assert.ok(command.output.includes('Remove driver: '+driver+' or scenarios.buy.transport'),command.output);
  assert.equal(server.requests().length,0);
  assert.ok(!existsSync(join(directory,'imported.txt')));
});

test('S17 a managed run refuses every engine part before loading it',{skip,timeout:40000},async t=>{
  const server=await target(t,found);
  const files={'p.mjs':refusing};
  for(const [name,[options]] of Object.entries(references))files[name+'.yaml']=journey(server.url,options);
  const directory=await project(files);
  const messages=await refusals(directory,Object.keys(files).slice(1),{assignment:{}});
  for(const name of Object.keys(references))assert.equal(messages[name+'.yaml'],
    'Engine plugins run only in local MiniPerf. Remove plugins from the journey or run it locally.',name);
  assert.equal(server.requests().length,0);
  assert.ok(!existsSync(join(directory,'imported.txt')));
});

test('S17 the plan report of a project bundle lists plugins and loads none',{skip,timeout:60000},async t=>{
  const server=await target(t,found);
  const directory=await project({'p.mjs':refusing,'miniperf.yaml':journey(server.url)});
  const compiled=await miniperf(directory,['compile','miniperf.yaml']);
  assert.equal(compiled.code,0,compiled.output);
  const preview=await miniperf(directory,['project','pack','--json']);
  assert.equal(preview.code,0,preview.output);
  const {revision}=JSON.parse(preview.stdout.trim().split('\n').at(-1));
  const packed=await miniperf(directory,['project','pack','--output','bundle.zip','--revision',revision]);
  assert.equal(packed.code,0,packed.output);
  const inspected=await miniperf(directory,['project','inspect','bundle.zip','--frozen','--json']);
  assert.equal(inspected.code,0,inspected.output);
  assert.deepEqual(JSON.parse(inspected.stdout.trim().split('\n').at(-1)).plan.permissions,['plugins']);
  assert.equal(server.requests().length,0);
  assert.ok(!existsSync(join(directory,'imported.txt')));
});

for(const key of ['transport','requestHooks'])test('S17 a browser scenario refuses '+key,{skip,timeout:30000},async t=>{
  const server=await target(t,found);
  const directory=await project({'p.mjs':refusing,
    'journey.yaml':journey(server.url,{...references[key][0],steps:[{go:server.url+'/page'}]})});
  const result=await miniperf(directory,['run','journey.yaml','--trust-tools','--plain','--output','out']);
  assert.equal(result.code,1,result.output);
  assert.ok(result.output.includes(key+' applies only to HTTP requests. Scenario buy runs a browser.'),result.output);
  assert.equal(server.requests().length,0);
  assert.ok(!existsSync(join(directory,'imported.txt')));
});
