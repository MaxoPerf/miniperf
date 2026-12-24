// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {promisify} from 'node:util';
import {classicExecutors} from '../dist/executors/classic.js';

const cli=resolve('dist/cli.js');
async function fixture(t){
  const dir=await mkdtemp(join(tmpdir(),'classic-http-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const hits=[];
  const target=createServer((req,res)=>{
    hits.push({path:req.url,headers:req.headers});
    res.writeHead(200,{'Content-Length':2});
    res.end('ok');
  });
  target.listen(0,'127.0.0.1');
  await once(target,'listening');
  t.after(()=>{target.closeAllConnections();target.close();});
  const origin='http://127.0.0.1:'+target.address().port;
  async function run(executor,scenario,options={},modules={}){
    hits.length=0;
    const out=await mkdtemp(join(dir,'out-'));
    const config={modules,settings:{'artifacts-dir':out},execution:[{executor,scenario:'work',concurrency:2,iterations:2,...options}],scenarios:{work:scenario}};
    await writeFile(join(dir,'run.json'),JSON.stringify(config));
    await promisify(execFile)(process.execPath,[cli,'-n','run.json'],{cwd:dir,env:{...process.env,HOME:dir},timeout:15000});
    assert.equal(hits.length,4);
    const rows=(await readFile(join(out,'maxoperf-kpis.ldjson'),'utf8')).trim().split('\n').map(JSON.parse).filter(x=>x.outcome==='all'&&x.label===origin+hits[0].path);
    assert.equal(rows.reduce((total,x)=>total+x.count,0),4);
    return rows;
  }
  return {dir,origin,hits,run};
}

test('Siege CLI uses native target precedence, custom rc, extra flags, variables and configured concurrency',
  {skip:!process.env.MINIPERF_SIEGE_PATH},async t=>{
    const {dir,origin,hits,run}=await fixture(t);
    await writeFile(join(dir,'urls.txt'),origin+'/chosen\n');
    await writeFile(join(dir,'custom.rc'),'verbose = true\ncsv = true\ntimestamp = false\nfullurl = true\ndisplay-id = true\nshow-logfile = false\nlogging = false\nuser-agent = parity-fixture\n');
    const rows=await run('siege',{script:'urls.txt',requests:[origin+'/ignored'],headers:{'X-Scope':'global'}},
      {'rc-file':'custom.rc','hold-for':'20s'},{siege:{cmdline:'--no-parser --header=X-Cli:yes'}});
    assert.ok(hits.every(x=>x.path==='/chosen'&&x.headers['user-agent']==='parity-fixture'&&x.headers['x-scope']==='global'&&x.headers['x-cli']==='yes'));
    assert.ok(rows.every(x=>x.concurrency===2&&x.bytes===2*x.count&&x.label===origin+'/chosen'));
    await run('siege',{requests:[origin+'/$(ITEM)'],variables:{ITEM:'generated'}});
    assert.ok(hits.every(x=>x.path==='/generated'));
  });

test('ApacheBench CLI enables keepalive by default and gives request overrides precedence',
  {skip:!process.env.MINIPERF_AB_PATH},async t=>{
    const {origin,hits,run}=await fixture(t);
    for(const [scenario,request,enabled] of [[{},{},true],[{keepalive:true},{keepalive:false},false],[{keepalive:false},{keepalive:true},true]]){
      await run('ab',{...scenario,headers:{'X-Scope':'global'},timeout:'1200ms',
        requests:[{url:origin+'/first',headers:{'X-Step':'request'},...request},origin+'/ignored']});
      assert.ok(hits.every(x=>x.path==='/first'&&x.headers['x-scope']==='global'&&x.headers['x-step']==='request'
        &&(x.headers.connection?.toLowerCase()==='keep-alive')===enabled));
    }
  });

// integration feature: toolKeys/http
test('classic adapters reject malformed options before launching a binary',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'classic-invalid-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  for(const [executor,options,match] of [
    ['siege',{'rc-file':dir},/rc-file/],
    ['siege',{moduleSettings:{cmdline:42}},/cmdline/],
    ['siege',{scenario:{requests:['http://localhost/'],variables:{ITEM:'ok\nhttp://localhost/extra'}}},/variable/],
    ['ab',{scenario:{requests:[{url:'http://localhost/',keepalive:'false'}]}},/keepalive/]
  ]){
    const ctx={signal:new AbortController().signal,emit:async()=>{}};
    const task=classicExecutors[executor].create({scenarioId:'scope',iterations:1,artifactsDir:dir,scenario:{},...options},ctx);
    await assert.rejects(task.prepare(ctx),match);
  }
});
