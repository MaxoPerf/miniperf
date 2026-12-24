// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile,spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdir,mkdtemp,open,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';

const cli=resolve('dist/cli.js'),token='worker-token-fixture';

/** A worker that runs the commands it gets. Its JMeter writes one sample, then stays when the plan says so. */
async function fixture(t){
  const cwd=await mkdtemp(join(tmpdir(),'workload-remote-')),worker=join(cwd,'worker'),bin=join(cwd,'bin'),calls=[];
  await Promise.all([mkdir(worker),mkdir(bin)]);
  await writeFile(join(bin,'jmeter'),`#!/bin/sh
echo $$ >> '${cwd}/pids'
while [ $# -gt 0 ]; do case "$1" in -l) log=$2;; -t) plan=$2;; esac; shift; done
printf 'timeStamp,elapsed,label,responseCode,responseMessage,success\\n%s000,10,checkout,200,OK,true\\n' "$(date +%s)" > "$log"
if grep -q stay "$plan"; then exec sleep 60; fi
`,{mode:0o755});
  const env={...process.env,PATH:bin+':'+process.env.PATH};
  const server=createServer(async(req,res)=>{
    const url=new URL(req.url,'http://worker'),send=(status,value)=>res.writeHead(status,{'content-type':'application/json'}).end(JSON.stringify(value));
    calls.push(url.pathname);
    if(req.headers.authorization!=='Bearer '+token){req.resume();return send(401,{});}
    const file=url.searchParams.get('path');
    if(url.pathname==='/info')return send(200,{os:'linux',rootPath:worker});
    if(url.pathname==='/upload'){
      const form=await new Request('http://worker/upload',{method:'POST',headers:{'content-type':req.headers['content-type']},body:req,duplex:'half'}).formData();
      await mkdir(dirname(file),{recursive:true});
      await writeFile(file,Buffer.from(await form.get('file').arrayBuffer()));
      return send(200,{});
    }
    if(url.pathname==='/file'){
      const handle=await open(file).catch(()=>undefined);
      if(!handle)return send(404,{});
      const {bytesRead,buffer}=await handle.read(Buffer.alloc(65536),0,65536,Number(url.searchParams.get('offset')));
      await handle.close();
      return send(200,{chunk:buffer.subarray(0,bytesRead).toString('base64')});
    }
    let body='';
    for await(const part of req)body+=part;
    const {command,workingDir}=JSON.parse(body);
    if(command.startsWith('sh '))return send(200,{pid:spawn('sh',['-c','exec '+command],{cwd:workingDir,env,stdio:'ignore'}).pid});
    execFile('sh',['-c',command],{cwd:workingDir??worker,env},(error,stdout)=>send(200,{output:stdout}));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const pids=async()=>(await readFile(join(cwd,'pids'),'utf8').catch(()=>'')).split('\n').filter(Boolean).map(Number);
  t.after(async()=>{
    server.closeAllConnections();server.close();
    for(const pid of await pids())try{process.kill(pid,'SIGKILL');}catch{ /* already gone */ }
    await rm(cwd,{recursive:true,force:true});
  });
  await writeFile(join(cwd,'once.jmx'),'<jmeterTestPlan/>');
  await writeFile(join(cwd,'stay.jmx'),'<jmeterTestPlan><!-- stay --></jmeterTestPlan>');
  const start=async(id,script,settings)=>{
    await writeFile(join(cwd,id+'.yml'),JSON.stringify({settings:{'artifacts-dir':'out-'+id},
      modules:{'remote-jmeter':{'bridge-url':'http://127.0.0.1:'+server.address().port,...settings}},
      execution:[{executor:'remote-jmeter',scenario:'shop'}],scenarios:{shop:{script}}}));
    const child=spawn(process.execPath,[cli,'-n',id+'.yml'],{cwd,env:{...process.env,HOME:cwd},stdio:['ignore','pipe','pipe']});
    const result={child,text:''};
    for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>{result.text+=chunk;});
    t.after(()=>child.kill('SIGKILL'));
    result.closed=once(child,'close');
    return result;
  };
  const run=async(...args)=>{
    calls.length=0;
    const started=await start(...args),[code]=await started.closed;
    return {code,text:started.text,calls:[...calls]};
  };
  return {cwd,worker,start,run,pids};
}
const alive=pid=>{try{process.kill(pid,0);return true;}catch{return false;}};
const linux={timeout:120000,skip:process.platform!=='linux'&&'A bridge worker runs on Linux'};

// feature: workloadKeys/bridge-token
test('bridge-token signs in to the worker',linux,async t=>{
  const {cwd,run,pids}=await fixture(t);
  const signed=await run('signed','once.jmx',{'bridge-token':token});
  assert.equal(signed.code,0,signed.text);
  const rows=(await readFile(join(cwd,'out-signed','maxoperf-kpis.ldjson'),'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(rows.filter(row=>row.label==='checkout'&&row.outcome==='passed').reduce((sum,row)=>sum+row.count,0),1);
  for(const [id,value,message,calls] of [['wrong','another-token',/HTTP 401/,['/info']],['number',5,/bridge-token must be a string/,[]]]){
    const refused=await run(id,'once.jmx',{'bridge-token':value});
    assert.deepEqual([refused.code,refused.calls],[1,calls],refused.text);
    assert.match(refused.text,message);
    assert.doesNotMatch(refused.text,/another-token/);
  }
  assert.equal((await pids()).length,1);
});

// feature: workloadKeys/orphan-timeout
test('orphan-timeout stops the remote run after the controller is gone',linux,async t=>{
  const {worker,start,run,pids}=await fixture(t);
  const controller=await start('orphan','stay.jmx',{'bridge-token':token,'orphan-timeout':'2s'});
  for(let i=0;i<150&&!(await pids()).length;i++)await sleep(100);
  const [pid]=await pids();
  assert.ok(pid,controller.text);
  await sleep(4000);
  assert.ok(alive(pid),'a polling controller keeps the run alive');
  controller.child.kill('SIGKILL');
  // The default waits two minutes, so an end within 20 seconds comes from the setting.
  for(let i=0;i<200&&(alive(pid)||(await readdir(worker)).length);i++)await sleep(100);
  assert.equal(alive(pid),false);
  assert.deepEqual(await readdir(worker),[]);
  const refused=await run('short','once.jmx',{'bridge-token':token,'orphan-timeout':'500ms'});
  assert.deepEqual([refused.code,refused.calls],[1,[]]);
  assert.match(refused.text,/orphan-timeout requires a whole number of seconds/);
});
