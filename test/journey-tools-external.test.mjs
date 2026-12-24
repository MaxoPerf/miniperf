// tier: integration
import {test} from 'node:test';
import {spawnSync,execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {mkdtemp, rm, writeFile, readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {createTools} from '../dist/journey/tools.js';

async function workspace(t) {
  const root=await mkdtemp(join(process.cwd(),'.journey-external-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  return root;
}

function tools(t,root,config,signal=new AbortController().signal) {
  const registry=createTools({tools:{shop:config}},root,signal);
  t.after(()=>registry.close());
  return (method,args={})=>registry.call('shop.'+method,args,{});
}

test('Python tools call sync and async functions by keyword in their project directory',async t=>{
  const root=await workspace(t);
  await writeFile(join(root,'shop.py'),`
from taxes import tax
def create(*, product, units=1):
    print("diagnostic")
    return {"product":product, "tax":tax(units)}
async def quote(*, units):
    return tax(units)
def fail():
    raise RuntimeError("PRIVATE")
`);
  await writeFile(join(root,'taxes.py'),'def tax(n): return 3*n');
  const call=tools(t,root,{python:'./shop.py'});
  assert.deepEqual(await call('create',{product:'café 🛒'}),{product:'café 🛒',tax:3});
  assert.equal(await call('quote',{units:5}),15);
  await assert.rejects(call('fail'),e=>/shop.fail/.test(e.message)&&!e.message.includes('PRIVATE'));
  await assert.rejects(call('__dict__'));
  await assert.rejects(call('missing'));
});

test('Executable tools receive JSON on stdin, with static arguments and no shell interpolation', async t=>{
  const root=await workspace(t);
  await writeFile(join(root,'cli.cjs'),`
    const {schemaVersion,method,arguments:args}=JSON.parse(require('node:fs').readFileSync(0,'utf8'));
    console.log(JSON.stringify({schemaVersion:1,result:{schemaVersion,method,args,argv:process.argv.slice(2)}}));
  `);
  const call=tools(t,root,{command:process.execPath,args:['cli.cjs','--dev'],functions:{check:{}}});
  const args={product:'$HOME ; *',active:false};
  assert.deepEqual(await call('check',args),{schemaVersion:1,method:'check',args,argv:['--dev']});
  await assert.rejects(call('other'),/Undeclared/);
  await assert.rejects(call('check',{bad:Infinity}));
});

test('Invalid config, invalid output and non-zero exits fail without exposing child output',async t=>{
  for(const payload of ['{}','{"schemaVersion":1}','{"schemaVersion":2,"result":"PRIVATE"}',
    '{"schemaVersion":1,"result":1,"extra":2}', 'PRIVATE\n{}','x'.repeat(1_048_577)]) {
    const source=payload.length>100 ? '"x".repeat(1048577)' : JSON.stringify(payload);
    const call=tools(t,process.cwd(),{command:process.execPath,args:['-e','process.stdout.write('+source+')']});
    await assert.rejects(call('run'),e=>/output/i.test(e.message)&&!e.message.includes('PRIVATE'));
  }
  const fail=tools(t,process.cwd(),{command:process.execPath,args:['-e','console.error("PRIVATE"); process.exit(17)']});
  await assert.rejects(fail('run'),e=>/17/.test(e.message)&&!e.message.includes('PRIVATE'));
  for(const cfg of [{command:'x',http:'http://localhost'},{command:'x',headers:{}},{module:'./x',args:[]},{http:'file:///tmp/no'},{command:'',args:[]}]) {
    await assert.rejects(tools(t,process.cwd(),cfg)('run'),/Invalid/);
  }
});

test('Cancellation reaps the actual CLI before rejecting, even if it ignores TERM', {timeout:8000},async t=>{
  const root=await workspace(t);
  const c=new AbortController();
  const cmd='process.on("SIGTERM",()=>{});require("node:fs").writeFileSync("ready",String(process.pid));setInterval(()=>{},1000)';
  const call=tools(t,root,{command:process.execPath,args:['-e',cmd]},c.signal);
  const rejection=assert.rejects(call('run'),/abort/i);
  let pid;
  try {
    for(let i=0;i<100&&!pid;i++) {
      pid=Number(await readFile(join(root,'ready'),'utf8').catch(()=>undefined));
      if(!pid) await delay(20);
    }
    assert.ok(pid);
  } finally { c.abort(); }
  await rejection;
  assert.throws(()=>process.kill(pid,0),{code:'ESRCH'});
});

test('HTTP tool POST accepts only the versioned response and never follows redirects',async t=>{
  const seen=[];
  const server=createServer(async(req,res)=>{
    const chunks=[];
    for await(const chunk of req) chunks.push(chunk);
    const data=JSON.parse(Buffer.concat(chunks).toString());
    seen.push([req.method,req.url,req.headers.authorization,data]);
    if(data.method==='redirect') return res.writeHead(307,{location:'/other'}).end();
    if(data.method==='fail') return res.writeHead(403).end('PRIVATE');
    if(data.method==='hang') return;
    if(data.method==='invalid') return res.end('PRIVATE');
    res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({schemaVersion:1,result:{count:5}}));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.close();server.closeAllConnections()});
  const cfg={http:'http://127.0.0.1:'+server.address().port+'/stock',headers:{Authorization:'Bearer fixture'}};
  const call=tools(t,process.cwd(),cfg);
  assert.deepEqual(await call('count',{sku:'123'}),{count:5});
  assert.deepEqual(seen,[['POST','/stock','Bearer fixture',{schemaVersion:1,method:'count',arguments:{sku:'123'}}]]);
  for(const method of ['redirect','fail','invalid']) await assert.rejects(call(method),e=>!e.message.includes('PRIVATE'));
  await assert.rejects(tools(t,process.cwd(),{...cfg,timeoutMs:100})('hang'),/timeout/i);
  assert.ok(seen.every(([,url])=>url==='/stock'));
});

// feature: projectKeys/tools aiKeys/tools pluginContributions/tools
test('Python timeout and closing a live executable leave no active user process', {timeout:8000},async t=>{
  const root=await workspace(t);
  await writeFile(join(root,'slow.py'),'def slow():\n    import time\n    time.sleep(60)\n');
  await assert.rejects(tools(t,root,{python:'slow.py',timeoutMs:100})('slow'),/timeout/i);
  const registry=createTools({tools:{shop:{command:process.execPath,args:['-e','setInterval(()=>{},1000)']}}},root,new AbortController().signal);
  const result=assert.rejects(registry.call('shop.run',{},{}),/abort/i);
  await registry.close();
  await result;
  await registry.close();
});

test('Local module errors and URL credentials cannot escape through diagnostics',async t=>{
  const root=await workspace(t);
  await writeFile(join(root,'private.mjs'),'export async function run({text}){throw Error(text)}');
  await assert.rejects(tools(t,root,'./private.mjs')('run',{text:'PRIVATE'}),e=>/shop.run/.test(e.message)&&!e.message.includes('PRIVATE'));
  await assert.rejects(tools(t,root,{http:'http://name:PRIVATE@localhost:8090/secret'})('run'),e=>!e.message.includes('PRIVATE'));
});

const docker=spawnSync('docker',['image','inspect','maven:3.9-eclipse-temurin-21'],{stdio:'ignore'}).status===0;
test('a JVM tool runs as an executable tool in a container and an unreadable class fails closed',{skip:!docker&&'needs docker with maven:3.9-eclipse-temurin-21',timeout:130000},async t=>{
  const root=await workspace(t);
  await writeFile(join(root,'T.java'),'public class T{public static void main(String[] a)throws Exception{String in=new String(System.in.readAllBytes());System.out.println("{\\"schemaVersion\\":1,\\"result\\":{\\"jvm\\":true,\\"echo\\":"+in.length()+"}}");}}\n');
  const run=(file)=>tools(t,root,{command:'docker',args:['run','-i','--rm','--network','none','-v',root+':/w:ro','maven:3.9-eclipse-temurin-21','java','/w/'+file],functions:{ping:{}},timeoutMs:50000});
  const out=await run('T.java')('ping',{a:1});
  assert.equal(out.jvm,true);
  assert.ok(out.echo>0);
  await assert.rejects(run('Missing.java')('ping',{a:1}),e=>/shop.ping/.test(e.message));
});

test('a tool checked out from a Git repository runs from that revision and a moved revision is visible',async t=>{
  const root=await workspace(t);
  const git=(...a)=>execFileSync('git',['-c','user.name=t','-c','user.email=t@example.test',...a],{cwd:root,stdio:'pipe'}).toString().trim();
  git('init','-q');
  const src=v=>`console.log(JSON.stringify({schemaVersion:1,result:{v:${v}}}));require('node:fs').readFileSync(0);`;
  await writeFile(join(root,'tool.cjs'),src(1));
  git('add','.');git('commit','-qm','one');
  const first=git('rev-parse','HEAD');
  const call=()=>tools(t,root,{command:process.execPath,args:['tool.cjs'],functions:{get:{}}})('get');
  assert.deepEqual(await call(),{v:1});
  await writeFile(join(root,'tool.cjs'),src(2));
  git('commit','-qam','two');
  assert.notEqual(git('rev-parse','HEAD'),first);
  assert.deepEqual(await call(),{v:2});
  git('checkout','-q',first);
  assert.deepEqual(await call(),{v:1});
});
