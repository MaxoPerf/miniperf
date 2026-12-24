// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile,spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {createServer as tcpServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {createInterface} from 'node:readline';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const cli=resolve('dist/cli.js');
const listen=async(t,server)=>{
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections?.();server.close();});
  return server.address().port;
};

/** A local app, a MaxoPerf API and an installed tunnel package that only writes down what it was asked to open. */
async function setup(t){
  const dir=await mkdtemp(join(tmpdir(),'connect-flags-')),hits=[],api=[];
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const app=await listen(t,createServer((req,res)=>{hits.push(req.method+' '+req.url);res.end('stock');}));
  const cloud=await listen(t,createServer(async(req,res)=>{
    let body='';
    for await(const part of req)body+=part;
    api.push({request:req.method+' '+req.url,account:req.headers['x-account-id'],...body&&{body:JSON.parse(body)}});
    res.setHeader('content-type','application/json');
    res.end(JSON.stringify(req.method==='POST'?{connectSessionId:'cs-1'}:{state:'active'}));
  }));
  await mkdir(join(dir,'packages/@maxoperf/tunnel'),{recursive:true});
  await writeFile(join(dir,'packages/@maxoperf/tunnel/index.js'),`exports.runTunnelClient=({port,token,server})=>{
    require('fs').appendFileSync(process.env.TUNNELS,JSON.stringify({port,token,server})+'\\n');
    let stop;
    const done=new Promise(resolve=>{stop=resolve;});
    return {url:Promise.resolve('https://shop.tunnel.example/'),done,close:async()=>stop(0)};
  };`);
  await writeFile(join(dir,'connect.yaml'),JSON.stringify({version:1,capabilities:{
    shop:{app:'http://127.0.0.1:'+app,paths:['/stock']},office:{app:'http://127.0.0.1:'+app,paths:['/office']}}}));
  const env={PATH:process.env.PATH,HOME:dir,XDG_CONFIG_HOME:dir,NODE_PATH:join(dir,'packages'),TUNNELS:join(dir,'tunnels'),TUNNEL_TOKEN:'mptt_fixture',
    MAXOPERF_API_URL:'http://127.0.0.1:'+cloud,MAXOPERF_API_KEY:'key-1',MAXOPERF_ACCOUNT_ID:'acc-1',MAXOPERF_WORKSPACE_ID:'ws-1'};
  const run=(...args)=>new Promise(done=>execFile(process.execPath,[cli,...args],{cwd:dir,env,timeout:30000},
    (error,stdout,stderr)=>done({code:error?error.code:0,stdout,stderr})));
  const start=async(...args)=>{
    const child=spawn(process.execPath,[cli,...args],{cwd:dir,env});
    t.after(()=>child.kill('SIGKILL'));
    const events=[],exit=once(child,'exit');
    const ready=new Promise((done,fail)=>{
      createInterface({input:child.stdout}).on('line',line=>{const event=JSON.parse(line);events.push(event);if(event.event==='ready')done(event);});
      exit.then(([code])=>fail(Error('exit '+code)));
    });
    return {child,events,exit,ready:await ready};
  };
  const tunnels=async()=>(await readFile(join(dir,'tunnels'),'utf8').catch(()=>'')).split('\n').filter(Boolean).map(line=>JSON.parse(line));
  return {dir,app,hits,api,env,run,start,tunnels};
}

// feature: cliFlags/allow cliFlags/register cliFlags/run cliFlags/publish cliFlags/publish-token cliFlags/ttl cliFlags/project
test('connect opens, publishes and registers only the capability that was named',{timeout:60000},async t=>{
  const {dir,hits,api,run,start,tunnels}=await setup(t);
  await writeFile(join(dir,'journey.yaml'),JSON.stringify({scenarios:{shop:{steps:[{request:{url:'http://127.0.0.1:3000/cart'}}]}}}));
  const preview=JSON.parse((await run('connect','--project','journey.yaml','--json')).stdout);
  assert.deepEqual([preview.started,preview.project],[false,[{resource:'http://127.0.0.1:3000',requires:'live-connection'}]]);

  const tokens=['--publish','shop','--publish-token','shop=TUNNEL_TOKEN'];
  const {ready,child,exit,events}=await start('connect','--json','--allow','shop',...tokens,'--register','--run','run-0123456789');
  assert.deepEqual(ready.capabilities.map(row=>[row.name,row.publicOrigin]),[['shop','https://shop.tunnel.example']]);
  const [{origin,tokenFile}]=ready.capabilities;
  assert.deepEqual((await tunnels()).map(({port,token})=>[port,token]),[[Number(new URL(origin).port),'mptt_fixture']]);
  assert.equal((await fetch(origin+'/stock')).status,401);
  assert.equal(await (await fetch(origin+'/stock',{headers:{'miniperf-session':await readFile(tokenFile,'utf8')}})).text(),'stock');
  assert.deepEqual(hits,['GET /stock']);
  assert.deepEqual([api[0].request,api[0].account,api[0].body.runId,api[0].body.capabilities.map(row=>row.name)],
    ['POST /v1/connect-sessions','acc-1','run-0123456789',['shop']]);
  child.kill('SIGINT');
  assert.deepEqual(await exit,[0,null]);
  assert.equal(api.at(-1).request,'DELETE /v1/connect-sessions/cs-1');
  assert.ok(events.length);

  const started=Date.now(),short=await start('connect','--json','--allow','office','--ttl','1s');
  assert.deepEqual(short.ready.capabilities.map(row=>[row.name,row.publicOrigin]),[['office',undefined]]);
  assert.deepEqual(await short.exit,[0,null]);
  assert.ok(Date.now()-started>=1000);
  assert.deepEqual([(await tunnels()).length,api.filter(row=>row.request.startsWith('POST')).length],[1,1]);

  for(const [args,error] of [[['--allow','cellar'],/Undeclared capability cellar/],[['--allow','shop','--ttl','9h'],/--ttl/],[['--ttl','1m'],/Consent/],
    [['--allow','shop','--publish','office'],/requires --allow office/],[['--allow','shop','--publish','shop','--publish-token','shop=UNSET_TOKEN'],/set environment variable/],
    [['--allow','shop','--register','--run','latest'],/--run needs a run ID/],[['--allow','shop','--project','journey.yaml'],/--project applies to a preview/]]){
    const refused=await run('connect',...args);
    assert.notEqual(refused.code,0,args.join(' '));
    assert.match(refused.stderr,error,args.join(' '));
  }
  assert.equal((await tunnels()).length,1);
});

// feature: cliFlags/expose
test('run --expose publishes the local port and sends the journey through its address',{timeout:60000},async t=>{
  const {dir,app,run,tunnels}=await setup(t);
  await writeFile(join(dir,'journey.yaml'),JSON.stringify({version:1,execution:[{scenario:'shop',executor:'http'}],scenarios:{shop:{steps:[
    {request:{url:'${tunnel.shop}/stock',status:200}}]}}}));
  const missing=await run('run','journey.yaml','--frozen');
  assert.notEqual(missing.code,0);
  assert.match(missing.stderr,/shop/);
  // The address of the fixture does not exist, so the run fails after it was published.
  const published=await run('run','journey.yaml','--frozen','--expose','shop='+app);
  assert.notEqual(published.code,0);
  assert.deepEqual((await tunnels()).map(row=>row.port),[app]);
  const bad=await run('run','journey.yaml','--frozen','--expose','shop=0');
  assert.match(bad.stderr,/local port/);
  assert.equal((await tunnels()).length,1);
});

// feature: cliFlags/http-port cliFlags/http-token-env cliFlags/allow-evidence-details
test('mcp serves HTTP on the chosen port, asks for the token and keeps evidence closed without its flag',{timeout:60000},async t=>{
  const {dir,env,run}=await setup(t);
  const side={headers:{},body_text:'stock is empty',body_truncated:false,body_bytes:14,body_encoding:'utf-8',body_content_type:'text/plain',body_availability:'captured'};
  await writeFile(join(dir,'evidence.json'),JSON.stringify([{schema_version:1,scenario_id:'s',scenario_ref:'ref',executor:'jmeter',label_id:'id',sample_label:'checkout',
    role:'first',role_index:0,timestamp:1000,duration_ms:10,response_code:'503',response_message:'no',error_key:'e',
    capture_source:'jmeter',request:{...side,method:'GET',url:null},response:{...side,status:503}}]));
  env.MCP_TOKEN='a'.repeat(32);
  for(const allowed of [false,true]){
    const spare=tcpServer(),port=await listen(t,spare);
    await new Promise(done=>spare.close(done));
    const child=spawn(process.execPath,[cli,'mcp','--workspace',dir,'--http-port',String(port),'--http-token-env','MCP_TOKEN',
      ...allowed?['--allow-evidence-details']:[]],{cwd:dir,env});
    t.after(()=>child.kill('SIGKILL'));
    const url=new URL('http://127.0.0.1:'+port+'/mcp');
    await Promise.race([once(child.stderr,'data'),once(child.stdout,'data')]);
    assert.equal((await fetch(url,{method:'POST',body:'{}'})).status,401);
    const client=new Client({name:'test',version:'1'});
    await client.connect(new StreamableHTTPClientTransport(url,{requestInit:{headers:{authorization:'Bearer '+env.MCP_TOKEN}}}));
    const reply=await client.callTool({name:'evidence_detail',arguments:{path:'evidence.json',scenarioId:'s',index:0,includeBody:true}});
    assert.equal(!reply.isError,allowed,JSON.stringify(reply));
    assert.equal(JSON.stringify(reply).includes('stock is empty'),allowed);
    await client.close();
    child.kill('SIGKILL');
  }
  const refused=await run('mcp','--workspace',dir,'--http-port','0','--http-token-env','UNSET_TOKEN');
  assert.notEqual(refused.code,0);
  assert.match(refused.stderr,/UNSET_TOKEN|token/i);
});
