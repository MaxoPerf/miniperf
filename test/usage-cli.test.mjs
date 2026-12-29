// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

const cli=resolve('dist/cli.js');
const marker='MARKER_8f3a9c';
// Starting the command takes most of the time here, so independent cases start four at a time.
const four=async(cases,check)=>{for(let at=0;at<cases.length;at+=4)await Promise.all(cases.slice(at,at+4).map(check));};

/** A target, a collector that remembers every raw request, and a home that is not ours. Every address is local. */
async function rig(t,mode='ok'){
  const dir=mkdtempSync(join(tmpdir(),'mp-usage-cli-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const listen=async handler=>{const server=createServer(handler);server.listen(0,'127.0.0.1');await once(server,'listening');
    t.after(()=>{server.closeAllConnections();server.close();});return server;};
  const target=await listen((_,res)=>res.end('ok'));
  const raw=[];
  const collector={raw,mode,hold:[]};
  const server=await listen((req,res)=>{
    let body='';req.on('data',d=>body+=d);
    req.on('end',()=>{
      raw.push({url:req.url,headers:req.headers,body});
      if(collector.mode==='hang')return collector.hold.push(res);
      if(collector.mode==='500'){res.statusCode=500;return res.end();}
      if(collector.mode==='redirect'){res.statusCode=307;res.setHeader('location','http://127.0.0.1:1/elsewhere');return res.end();}
      res.statusCode=204;res.end();
    });
  });
  const port=server.address().port,tport=target.address().port;
  const home=join(dir,'home');mkdirSync(home);
  const project=join(dir,'a.yaml');
  writeFileSync(project,`version: 1\nscenarios:\n  s:\n    steps:\n      - request: {url: 'http://127.0.0.1:${tport}/x', method: GET}\nexecution:\n  - scenario: s\n    executor: http\n    concurrency: 1\n    iterations: 1\n`);
  const env={PATH:process.env.PATH,HOME:home,XDG_CONFIG_HOME:join(home,'.config'),MINIPERF_TELEMETRY_URL:`http://127.0.0.1:${port}/v1/miniperf/usage`};
  const state=join(home,'.config','miniperf','usage.json');
  const run=(args,{env:more={},stdin='ignore',signal,when}={})=>{
    const started=Date.now();
    const child=spawn(process.execPath,[cli,...args],{cwd:dir,env:{...env,...more},stdio:[stdin,'pipe','pipe']});
    let stdout='',stderr='';
    child.stdout.on('data',d=>stdout+=d);child.stderr.on('data',d=>stderr+=d);
    // The signal goes out once the command shows that it runs, never before its handlers exist.
    let sent=!signal;
    const check=()=>{if(!sent&&when.test(stdout+stderr)){sent=true;setTimeout(()=>child.kill(signal),300);}};
    child.stdout.on('data',check);child.stderr.on('data',check);
    return once(child,'close').then(([status,sig])=>({status,sig,stdout,stderr,ms:Date.now()-started}));
  };
  const events=()=>raw.map(r=>JSON.parse(r.body));
  return {dir,home,project,env,state,run,collector,events,raw,port,tport};
}

test('M5 one event per command, and none for help, version or a bare miniperf',async t=>{
  const r=await rig(t);
  await r.run(['check',r.project]);
  await r.run(['definitelynotacommand']);
  await r.run(['--help']);await r.run(['--version']);await r.run([]);
  await r.run(['run',r.project]);
  const [check,unknown,run]=r.events();
  assert.equal(r.events().length,3);
  assert.equal(check.command,'check');assert.equal(check.script,'none');assert.deepEqual(check.executors,[]);assert.equal(check.users,'unknown');
  assert.equal(unknown.command,'unknown');assert.equal(unknown.result,'usage_error');
  assert.deepEqual([run.command,run.script,run.executors,run.users,run.result,run.ai,run.source,run.startedBy],['run','journey',['http'],'1','passed','none','local','program']);
  assert.equal(r.raw[0].headers['content-type'],'application/json');assert.equal(r.raw[0].headers['user-agent'],'miniperf');
  assert.equal(r.raw[0].url,'/v1/miniperf/usage');
});

test('M5 ci with two files is one event with the union; watch and import are one event each',async t=>{
  const r=await rig(t);
  writeFileSync(join(r.dir,'b.yaml'),readFileSync(r.project,'utf8').replace('executor: http','executor: journey').replace("- request: {","- go: 'about:blank'\n      - request: {"));
  const ci=await r.run(['ci','--tests','*.yaml','--output',join(r.dir,'out')]);
  assert.ok([0,1].includes(ci.status),ci.stderr);
  const sent=r.events().filter(e=>e.command==='ci');
  assert.equal(r.events().length,1,JSON.stringify(r.events()));
  assert.equal(sent[0].script,'journey');assert.ok(sent[0].executors.includes('http'));
  r.raw.length=0;
  const watch=r.run(['watch','check',r.project],{signal:'SIGTERM',when:/--- miniperf check/});
  const w=await watch;assert.equal(w.status,0,w.stderr);
  assert.deepEqual(r.events().map(e=>[e.command,e.result]),[['watch','stopped']]);
  r.raw.length=0;
  writeFileSync(join(r.dir,'bad.ndjson'),'not a capture');
  const imported=await r.run(['import','bad.ndjson','--format','miniperf-capture','--output',join(r.dir,'imp')]);
  assert.notEqual(imported.status,0);
  assert.deepEqual(r.events().map(e=>[e.command,e.result]),[['import','error']]);
});

test('M6 a dead, slow, refusing or redirecting endpoint changes nothing but at most a second, then a pause',async t=>{
  const r=await rig(t);
  const base=await r.run(['check',r.project],{env:{MINIPERF_TELEMETRY:'0'}});
  for(const mode of ['500','hang','redirect','closed']){
    rmSync(r.state,{force:true});r.raw.length=0;
    r.collector.mode=mode==='closed'?'ok':mode;
    const env=mode==='closed'?{MINIPERF_TELEMETRY_URL:'http://127.0.0.1:1/v1/miniperf/usage'}:{};
    const first=await r.run(['check',r.project],{env});
    assert.deepEqual([first.status,first.stdout,first.stderr],[base.status,base.stdout,base.stderr],mode);
    assert.ok(first.ms<base.ms+2500,mode+' took '+first.ms+' against '+base.ms);
    assert.ok(JSON.parse(readFileSync(r.state,'utf8')).failedAt>0,mode);
    const before=r.raw.length;
    await r.run(['check',r.project],{env});
    assert.equal(r.raw.length,before,mode+': the second command sends nothing');
    for(const res of r.collector.hold)res.destroy();
  }
});

// feature: workloadKeys/telemetry
test('M7 each opt-out stops the request and the state file; debug prints and sends nothing',async t=>{
  const r=await rig(t);
  const home=r.home;
  await four([{MINIPERF_TELEMETRY:'0'},{MINIPERF_TELEMETRY:'disabled'},{MINIPERF_TELEMETRY:'OFF'},{DO_NOT_TRACK:'1'}],async env=>{
    const result=await r.run(['check',r.project],{env});
    assert.equal(result.status,0,JSON.stringify(env));
  });
  writeFileSync(join(home,'.miniperf-rc'),'{"telemetry":false}\n');
  await four([['check',r.project],['-n','check',r.project]],args=>r.run(args));
  assert.equal(r.raw.length,0);assert.equal(existsSync(r.state),false);
  rmSync(join(home,'.miniperf-rc'));
  const debug=await r.run(['check',r.project],{env:{MINIPERF_TELEMETRY:'debug'}});
  const line=debug.stderr.split('\n').find(row=>row.startsWith('miniperf usage data: '));
  assert.ok(line,debug.stderr);
  assert.equal(JSON.parse(line.slice('miniperf usage data: '.length)).command,'check');
  assert.equal(debug.stdout.includes('miniperf usage data'),false);
  assert.equal(r.raw.length,0);assert.equal(existsSync(r.state),false);
  await four([[{DO_NOT_TRACK:'1'},'DO_NOT_TRACK is set'],[{MINIPERF_TELEMETRY_URL:''},'this is a source checkout']],async([env,reason])=>{
    const out=await r.run(['check',r.project],{env:{MINIPERF_TELEMETRY:'debug',...env}});
    assert.match(out.stderr,new RegExp('miniperf usage data: not sent, '+reason.replace(/[.~]/g,'\\$&')),reason);
  });
  writeFileSync(join(home,'.miniperf-rc'),'{ nope');
  assert.match((await r.run(['check',r.project],{env:{MINIPERF_TELEMETRY:'debug'}})).stderr,/not sent, ~\/\.miniperf-rc cannot be read/);
  rmSync(join(home,'.miniperf-rc'));
  mkdirSync(join(home,'.config','miniperf'),{recursive:true});
  writeFileSync(r.state,JSON.stringify({failedAt:Date.now()}));
  assert.match((await r.run(['check',r.project],{env:{MINIPERF_TELEMETRY:'debug'}})).stderr,/not sent, the last attempt failed less than 24 hours ago/);
  await four([['--help'],['--version'],[]],async args=>{
    const out=await r.run(args,{env:{MINIPERF_TELEMETRY:'debug'}});
    assert.equal(out.stderr.includes('miniperf usage data'),false,args.join(' '));
  });
  assert.equal(r.raw.length,0);
});

test('M8 nothing taken from a file, an address, a header, the environment, a plugin or an error reaches the request',async t=>{
  const r=await rig(t);
  const file=join(r.dir,marker+'.yaml');
  writeFileSync(file,readFileSync(r.project,'utf8')
    .replace("method: GET}","method: GET, headers: {X-"+marker+": "+marker+"}}")
    .replace('s:\n','s:\n    # '+marker+'\n',1)+'# prompt '+marker+'\n');
  const env={MARKER_ENV:marker,[marker]:marker,MAXOPERF_RUN_ID:'',MINIPERF_TELEMETRY_URL:r.env.MINIPERF_TELEMETRY_URL};
  await r.run(['run',file,'--env','MARKER_ENV','--plugin','example-'+marker],{env});
  await r.run(['run',join(r.dir,'missing-'+marker+'.yaml')],{env});
  await r.run(['check','--executor',marker,r.project],{env});
  await r.run(['run','http://'+marker+'.invalid/path?q='+marker],{env});
  await r.run(['--'+marker],{env});
  assert.ok(r.raw.length>=3,'events expected, got '+r.raw.length);
  for(const request of r.raw)assert.equal(JSON.stringify(request).includes(marker),false,JSON.stringify(request));
  assert.ok(r.events().some(e=>e.error===null&&e.result!=='passed'||e.result==='error'));
});

test('M9 the notice: once, on a terminal, after the output, never when it cannot be true',async t=>{
  const r=await rig(t);
  const py=`import os,pty,subprocess,sys,json,fcntl,termios,struct
m,s=pty.openpty();fcntl.ioctl(s,termios.TIOCSWINSZ,struct.pack('HHHH',24,80,0,0))
p=subprocess.run(sys.argv[1:],stdout=subprocess.PIPE,stderr=s,stdin=subprocess.DEVNULL)
os.close(s);buf=b''
while True:
  try:
    d=os.read(m,4096)
  except OSError: break
  if not d: break
  buf+=d
print(json.dumps({'stdout':p.stdout.decode(),'stderr':buf.decode(),'status':p.returncode}))`;
  const terminal=(args,env={})=>new Promise((done,fail)=>{
    const child=spawn('python3',['-I','-c',py,process.execPath,cli,...args],{cwd:r.dir,env:{...r.env,TERM:'xterm-256color',...env}});
    let out='';child.stdout.on('data',d=>out+=d);child.on('error',fail);
    child.on('close',()=>{try{done(JSON.parse(out));}catch(error){fail(Error(out+error));}});
  });
  const plain='MiniPerf sends anonymous usage data. Turn it off with MINIPERF_TELEMETRY=0';
  const first=await terminal(['check',r.project]);
  assert.ok(first.stderr.includes(plain),first.stderr);
  assert.ok(first.stderr.includes('\x1b[2m'+plain),'dim');
  assert.ok(first.stderr.includes('https://miniperf.io/library/docs-telemetry.html'));
  for(const row of first.stderr.split(/\r?\n/))assert.ok(row.replace(/\x1b\[[0-9;]*m/g,'').length<=80,row);
  assert.equal(r.events().length,1);
  assert.equal(JSON.parse(readFileSync(r.state,'utf8')).notice,true);
  assert.equal(r.events()[0].firstRun,true);
  const second=await terminal(['check',r.project]);
  assert.equal(second.stderr.includes('anonymous usage data'),false);
  assert.equal(r.events().length,2);assert.equal(r.events()[1].firstRun,false);
  // Every other case, each on a machine that has never shown it.
  const fresh=async(args,env)=>{
    const x=await rig(t);
    const out=await new Promise((done,fail)=>{
      const child=spawn('python3',['-I','-c',py,process.execPath,cli,...args.map(a=>a==='PROJECT'?x.project:a)],{cwd:x.dir,env:{...x.env,TERM:'xterm-256color',...env}});
      let text='';child.stdout.on('data',d=>text+=d);child.on('error',fail);child.on('close',()=>done(JSON.parse(text)));
    });
    return {out,x};
  };
  const cases=[[['--help'],{}],[['--version'],{}],[['check','PROJECT'],{MINIPERF_TELEMETRY:'0'}],[['check','PROJECT'],{DO_NOT_TRACK:'1'}],
    [['check','PROJECT'],{MINIPERF_DISABLE_DOWNLOADS:'1',MINIPERF_TELEMETRY_URL:''}],[['check','PROJECT'],{MINIPERF_TELEMETRY:'debug'}],
    [['check','PROJECT','--json'],{}],[['check','PROJECT'],{CI:'true'}]];
  await four(cases,async([args,env])=>{
    const {out}=await fresh(args,env);
    assert.equal(out.stderr.includes('anonymous usage data'),false,args.join(' ')+JSON.stringify(env)+out.stderr);
  });
  // Plain without colour.
  const calm=await fresh(['check','PROJECT'],{NO_COLOR:'1'});
  assert.ok(calm.out.stderr.includes(plain));assert.equal(calm.out.stderr.includes('\x1b['),false);
  // A pipe on standard error: nothing is shown, and the notice is not spent.
  const piped=await rig(t);
  const quiet=await piped.run(['check',piped.project]);
  assert.equal(quiet.stderr.includes('anonymous usage data'),false);
  assert.equal(JSON.parse(readFileSync(piped.state,'utf8')).notice,undefined);
  // A folder that cannot be written: no notice and no event.
  const locked=await rig(t);
  mkdirSync(join(locked.home,'.config'));
  writeFileSync(join(locked.home,'.config','miniperf'),'a file where the folder belongs');
  const none=await terminal2(locked,py,['check',locked.project]);
  assert.equal(none.stderr.includes('anonymous usage data'),false);
  assert.equal(locked.raw.length,0);
});
const terminal2=(x,py,args)=>new Promise((done,fail)=>{
  const child=spawn('python3',['-I','-c',py,process.execPath,cli,...args],{cwd:x.dir,env:{...x.env,TERM:'xterm-256color'}});
  let out='';child.stdout.on('data',d=>out+=d);child.on('error',fail);child.on('close',()=>done(JSON.parse(out)));
});

test('M10 a child that the assistant starts reports as the assistant with the state of its parent, and is silent when the parent is',async t=>{
  const r=await rig(t);
  const parentState=join(r.dir,'parent-usage.json');
  writeFileSync(parentState,JSON.stringify({notice:true,month:'2020-01'}));
  const child=await r.run(['run',r.project],{env:{MINIPERF_USAGE_PARENT:parentState,HOME:join(r.dir,'other-home'),XDG_CONFIG_HOME:join(r.dir,'other-home','.config')}});
  assert.equal(child.status,0,child.stderr);
  const [event]=r.events();
  assert.deepEqual([event.startedBy,event.firstRun,event.firstThisMonth,event.command],['assistant',false,true,'run']);
  assert.equal(JSON.parse(readFileSync(parentState,'utf8')).month,new Date().toISOString().slice(0,7));
  assert.equal(existsSync(join(r.dir,'other-home','.config','miniperf','usage.json')),false);
  // What the parent hands to the child, for each reason to stay silent.
  const probe=(env)=>new Promise((done,fail)=>{
    const p=spawn(process.execPath,['--input-type=module','-e',"const {childUsageEnv}=await import('./dist/usage.js');console.log(JSON.stringify(childUsageEnv()))"],
      {cwd:resolve('.'),env:{PATH:process.env.PATH,...env}});
    let out='';p.stdout.on('data',d=>out+=d);p.on('error',fail);p.on('close',()=>done(JSON.parse(out)));
  });
  const ok={HOME:r.home,XDG_CONFIG_HOME:join(r.home,'.config'),MINIPERF_TELEMETRY_URL:r.env.MINIPERF_TELEMETRY_URL};
  assert.deepEqual(await probe(ok),{MINIPERF_USAGE_PARENT:r.state,MINIPERF_TELEMETRY_URL:r.env.MINIPERF_TELEMETRY_URL});
  for(const more of [{MINIPERF_TELEMETRY:'0'},{DO_NOT_TRACK:'1'},{MINIPERF_TELEMETRY_URL:'',MINIPERF_DISABLE_DOWNLOADS:'1'},{MINIPERF_TELEMETRY_URL:'',MAXOPERF_RUN_ID:'x'}])
    assert.deepEqual(await probe({...ok,...more}),{MINIPERF_TELEMETRY:'0'},JSON.stringify(more));
  writeFileSync(join(r.home,'.miniperf-rc'),'{"telemetry":false}');
  assert.deepEqual(await probe(ok),{MINIPERF_TELEMETRY:'0'});
  rmSync(join(r.home,'.miniperf-rc'));
  mkdirSync(join(r.home,'.config','miniperf'),{recursive:true});
  writeFileSync(r.state,JSON.stringify({failedAt:Date.now()}));
  assert.deepEqual(await probe(ok),{MINIPERF_TELEMETRY:'0'});
});

test('M11 Ctrl+C and SIGTERM report stopped and end the process as before',async t=>{
  const r=await rig(t);
  writeFileSync(r.project,readFileSync(r.project,'utf8').replace('iterations: 1','duration: 60s').replace('concurrency: 1','concurrency: 1'));
  for(const signal of ['SIGINT','SIGTERM']){
    r.raw.length=0;
    const quiet=await r.run(['run',r.project],{env:{MINIPERF_TELEMETRY:'0'},signal,when:/00:0\d/});
    const loud=await r.run(['run',r.project],{signal,when:/00:0\d/});
    assert.deepEqual([loud.status,loud.sig],[quiet.status,quiet.sig],signal);
    assert.equal(loud.stdout.replace(/\d/g,'#').length>0,quiet.stdout.replace(/\d/g,'#').length>0);
    assert.deepEqual(r.events().map(e=>[e.command,e.result]),[['run','stopped']],signal);
    await delay(50);
  }
});

test('M12 on a managed worker: silent without an address, with one the source is maxoperf and no install facts',async t=>{
  const r=await rig(t);
  await r.run(['check',r.project],{env:{MAXOPERF_RUN_ID:'run-1',MINIPERF_TELEMETRY_URL:''}});
  assert.equal(r.raw.length,0);
  await r.run(['check',r.project],{env:{MAXOPERF_RUN_ID:'run-1'}});
  const [event]=r.events();
  assert.deepEqual([event.source,event.firstRun,event.firstThisMonth,event.ci],['maxoperf',false,false,false]);
  assert.equal(existsSync(r.state)&&'month' in JSON.parse(readFileSync(r.state,'utf8')),false);
});
