// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createSocket} from 'node:dgram';
import {createServer} from 'node:http';
import {createServer as createNetServer} from 'node:net';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';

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
      collector.during?.();
      if(collector.mode==='hang')return collector.hold.push(res);
      if(collector.mode==='half'){res.writeHead(200);res.write('a');return collector.hold.push(res);}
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

/** A local engine plugin, written as files so that nothing is installed. */
function enginePlugin(dir,name,check){
  const plugin=join(dir,'node_modules',name);
  mkdirSync(plugin,{recursive:true});
  writeFileSync(join(plugin,'package.json'),JSON.stringify({name,version:'1.0.0',type:'module',exports:'./index.mjs'}));
  writeFileSync(join(plugin,'index.mjs'),`export default {manifest:{id:'${name}',packageVersion:'1.0.0',sdkVersion:'^0.1.0',configSchema:{type:'object'},
    hooks:['check'],sampleKinds:['transaction'],controls:[],capabilities:[]},
    contributions:{executors:{'${name}':{create:()=>({check:${check}})}}}};`);
  writeFileSync(join(dir,'plugin.yaml'),`settings: {plugins: [${name}]}\nexecution:\n  - executor: '${name}:${name}'\n    scenario: s\nscenarios:\n  s: {requests: []}\n`);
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
  assert.equal(sent[0].script,'journey');assert.deepEqual(sent[0].executors,['http','journey']);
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
  writeFileSync(join(home,'.miniperf-rc'),'telemetry: off');
  assert.match((await r.run(['check',r.project],{env:{MINIPERF_TELEMETRY:'debug'}})).stderr,/not sent, telemetry is false in ~\/\.miniperf-rc/);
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
  // An engine from a plugin, with the marker in the package, plugin and engine names.
  const name=marker.toLowerCase().replace('_','-');
  enginePlugin(r.dir,name,'()=>true');
  const own=await r.run(['run','plugin.yaml'],{env:{...env,MAXOPERF_RUN_ID:undefined,MINIPERF_ALLOW_UNSIGNED_PLUGINS:'1'}});
  assert.equal(own.status,0,own.stdout+own.stderr);
  for(const request of r.raw)assert.equal(JSON.stringify(request).toLowerCase().includes(name)||JSON.stringify(request).includes(marker),false,JSON.stringify(request));
  const events=r.events();
  assert.equal(events.length,6,JSON.stringify(events));
  assert.deepEqual([events[1].command,events[1].result,events[1].error],['run','error',null]);
  assert.deepEqual([events[5].executors,events[5].result],[['custom'],'passed']);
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
  // Machine output is the same with and without telemetry, and the command still counts.
  const machine=await rig(t);
  const without=await terminal2(machine,py,['check',machine.project,'--json'],{MINIPERF_TELEMETRY:'0'});
  assert.equal(machine.raw.length,0);
  const withIt=await terminal2(machine,py,['check',machine.project,'--json']);
  assert.deepEqual([withIt.stdout,withIt.stderr,withIt.status],[without.stdout,without.stderr,without.status]);
  assert.ok(without.stdout.length>0);
  assert.deepEqual(machine.events().map(e=>e.command),['check']);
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
const terminal2=(x,py,args,env={})=>new Promise((done,fail)=>{
  const child=spawn('python3',['-I','-c',py,process.execPath,cli,...args],{cwd:x.dir,env:{...x.env,TERM:'xterm-256color',...env}});
  let out='';child.stdout.on('data',d=>out+=d);child.on('error',fail);child.on('close',()=>done(JSON.parse(out)));
});

test('a command that saves while another one sends does not lose what that one stored',async t=>{
  const r=await rig(t);
  r.collector.mode='500';
  // Another command stores the shown notice while this request is open.
  r.collector.during=()=>{mkdirSync(join(r.state,'..'),{recursive:true});writeFileSync(r.state,'{"notice":true}');};
  await r.run(['check',r.project]);
  const saved=JSON.parse(readFileSync(r.state,'utf8'));
  assert.equal(saved.notice,true);assert.ok(saved.failedAt>0);
});

test('an answer that stalls does not hold the command, also when memory is cleaned up meanwhile',async t=>{
  const r=await rig(t);
  for(const mode of ['hang','half']){
    r.collector.mode=mode;rmSync(r.state,{force:true});r.raw.length=0;
    const gc='data:text/javascript,setInterval(()=>globalThis.gc(),50).unref()';
    const child=spawn(process.execPath,['--expose-gc','--import',gc,cli,'check',r.project],{cwd:r.dir,env:r.env,stdio:'ignore'});
    const guard=setTimeout(()=>child.kill('SIGKILL'),30_000);
    const [status]=await once(child,'close');clearTimeout(guard);
    assert.equal(status,0,mode);assert.equal(r.raw.length,1,mode);
    for(const res of r.collector.hold)res.destroy();
  }
});

test('a connection that never opens holds the command for a second at most',async t=>{
  const r=await rig(t);
  // Takes the connection and never answers the greeting of TLS. For the client this is the same as a firewall that drops every packet.
  const mute=createNetServer(()=>{});mute.listen(0,'127.0.0.1');await once(mute,'listening');
  const sockets=new Set();mute.on('connection',socket=>{sockets.add(socket);socket.on('error',()=>{});});
  t.after(()=>{for(const socket of sockets)socket.destroy();mute.close();});
  const patch=join(r.dir,'dispatcher.mjs');
  writeFileSync(patch,`import {Agent,setGlobalDispatcher} from ${JSON.stringify(import.meta.resolve('undici'))};setGlobalDispatcher(new Agent());`);
  // `check` loads the network code of Node before the message, an unknown command does not. The third one has a connection setting of its own.
  for(const [args,env] of [[['check',r.project],{}],[['nosuchword'],{}],[['check',r.project],{NODE_OPTIONS:'--import '+pathToFileURL(patch).href}]]){
    rmSync(r.state,{force:true});sockets.clear();
    const base=await r.run(args,{env:{...env,MINIPERF_TELEMETRY:'0'}});
    const held=await r.run(args,{env:{...env,MINIPERF_TELEMETRY_URL:`https://127.0.0.1:${mute.address().port}/v1/miniperf/usage`}});
    assert.deepEqual([held.status,held.stdout,held.stderr],[base.status,base.stdout,base.stderr],args[0]);
    assert.equal(sockets.size,1,args[0]);
    // Generous for a busy machine; the limit of an unfinished connection in fetch would add more than ten.
    assert.ok(held.ms<base.ms+5000,args[0]+': '+held.ms+' against '+base.ms);
    assert.ok(JSON.parse(readFileSync(r.state,'utf8')).failedAt>0,args[0]);
  }
});

test('an answer that is not one, and a connection that closes early, change nothing',async t=>{
  const r=await rig(t);
  let reply;
  const odd=createNetServer(socket=>{socket.on('error',()=>{});socket.once('data',()=>reply?socket.write(reply):socket.destroy());});
  odd.listen(0,'127.0.0.1');await once(odd,'listening');t.after(()=>odd.close());
  const base=await r.run(['nosuchword'],{env:{MINIPERF_TELEMETRY:'0'}});
  for(reply of ['HTTP/1.1 101 Switching Protocols\r\nconnection: upgrade\r\nupgrade: x\r\n\r\n','HTTP/1.1 100 Continue\r\n\r\n','not http\r\n\r\n','']){
    rmSync(r.state,{force:true});
    const odder=await r.run(['nosuchword'],{env:{MINIPERF_TELEMETRY_URL:`http://127.0.0.1:${odd.address().port}/v1/miniperf/usage`}});
    assert.deepEqual([odder.status,odder.stdout,odder.stderr],[base.status,base.stdout,base.stderr],reply);
    assert.ok(odder.ms<base.ms+5000,odder.ms+' against '+base.ms);
    assert.ok(JSON.parse(readFileSync(r.state,'utf8')).failedAt>0,reply);
  }
});

test('a name server that never answers holds the command for a second at most; one that answers does not stop the message',async t=>{
  const r=await rig(t);
  const names=createSocket('udp4');names.bind(0,'127.0.0.1');await once(names,'listening');t.after(()=>names.close());
  let asked=0,answer=false;
  // Answers "no such name" by setting the answer bit and code 3 in the question.
  names.on('message',(m,from)=>{asked++;if(answer){m[2]|=0x80;m[3]=(m[3]&0xf0)|3;names.send(m,from.port,from.address);}});
  const patch=join(r.dir,'names.mjs');
  // The name points to the collector here, so only the first question goes to the name server above.
  writeFileSync(patch,`import dns from 'node:dns';const {Resolver}=dns.promises,ask=Resolver.prototype.resolve4;
Resolver.prototype.resolve4=function(name){this.setServers(['127.0.0.1:${names.address().port}']);return ask.call(this,name);};
dns.lookup=(name,options,done)=>process.nextTick(done,null,options.all?[{address:'127.0.0.1',family:4}]:'127.0.0.1',4);`);
  const env={NODE_OPTIONS:'--import '+pathToFileURL(patch).href,MINIPERF_TELEMETRY_URL:`http://collector.example.test:${r.port}/v1/miniperf/usage`};
  const base=await r.run(['check',r.project],{env:{MINIPERF_TELEMETRY:'0'}});
  const held=await r.run(['check',r.project],{env});
  assert.deepEqual([held.status,held.stdout,held.stderr],[base.status,base.stdout,base.stderr]);
  assert.ok(asked>0);assert.equal(r.raw.length,0);
  assert.ok(held.ms<base.ms+2500,held.ms+' against '+base.ms);
  assert.ok(JSON.parse(readFileSync(r.state,'utf8')).failedAt>0);
  rmSync(r.state);answer=true;
  await r.run(['check',r.project],{env});
  assert.equal(r.raw.length,1);
});

test('the scripts that start the command with an environment of their own turn usage data off',()=>{
  for(const file of ['qualify-npm','journey-peers','agent-provider'])
    assert.match(readFileSync('scripts/ci/'+file+'.mjs','utf8'),/MINIPERF_TELEMETRY: ?'0'/,file);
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
  // Debug and the CI or MaxoPerf fact must reach a child that runs with a clean environment.
  assert.deepEqual(await probe({...ok,MINIPERF_TELEMETRY:'debug'}),{MINIPERF_USAGE_PARENT:r.state,MINIPERF_TELEMETRY_URL:r.env.MINIPERF_TELEMETRY_URL,MINIPERF_TELEMETRY:'debug'});
  assert.equal((await probe({...ok,CI:'true'})).MINIPERF_USAGE_QUIET,'ci');
  assert.equal((await probe({...ok,MAXOPERF_RUN_ID:'x'})).MINIPERF_USAGE_QUIET,'maxoperf');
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

test('M11 Ctrl+C typed in the live dashboard reports stopped',{skip:process.platform==='win32'},async t=>{
  const r=await rig(t);
  // A classic project: the journey dashboard has its own stop path, which the signal case above shares.
  enginePlugin(r.dir,'endless',`()=>new Promise(done=>setTimeout(done,200,false))`);
  // In raw mode the key reaches the dashboard and no signal is sent.
  const py=`import os,pty,subprocess,sys,fcntl,termios,struct,select,time
m,s=pty.openpty();fcntl.ioctl(s,termios.TIOCSWINSZ,struct.pack('HHHH',30,100,0,0))
p=subprocess.Popen(sys.argv[1:],stdin=s,stdout=s,stderr=s);os.close(s);buf=b'';pressed=False;end=time.time()+30
while time.time()<end:
  if select.select([m],[],[],0.1)[0]:
    try: d=os.read(m,4096)
    except OSError: break
    if not d: break
    buf+=d
  if not pressed and b'00:0' in buf: time.sleep(0.3);os.write(m,b'\\x03');pressed=True
if p.poll() is None: time.sleep(1)
if p.poll() is None: p.kill()
sys.stdout.write(('pressed ' if pressed else 'never ')+buf.decode(errors='replace')[-2000:]);p.wait()`;
  const out=await new Promise((done,fail)=>{
    const child=spawn('python3',['-I','-c',py,process.execPath,cli,'run','plugin.yaml'],{cwd:r.dir,env:{...r.env,TERM:'xterm-256color',MINIPERF_ALLOW_UNSIGNED_PLUGINS:'1'}});
    let text='';child.stdout.on('data',d=>text+=d);child.on('error',fail);child.on('close',()=>done(text));
  });
  assert.ok(out.startsWith('pressed '),out);
  assert.deepEqual(r.events().map(e=>[e.command,e.result,e.startedBy]),[['run','stopped','terminal']],out);
});

test('M10 the load run that the assistant starts reports as the assistant, and not at all when the assistant is opted out',{skip:!['linux','darwin'].includes(process.platform)},async t=>{
  const r=await rig(t);
  const work=join(r.dir,'work');mkdirSync(work);
  const origin=`http://127.0.0.1:${r.tport}`;
  writeFileSync(join(work,'run.json'),JSON.stringify({execution:[{executor:'k6',scenario:'s',concurrency:1,iterations:1,'cohort-control':{'max-vus':1}}],
    scenarios:{s:{requests:[origin+'/x']}}}));
  // A stand-in for k6: the event is about the command that the assistant starts, not about its engine.
  const k6=join(r.dir,'k6');writeFileSync(k6,'#!/bin/sh\nexit 1\n',{mode:0o755});
  const launcher=`const {LocalRunSessions}=await import(${JSON.stringify(pathToFileURL(resolve('dist/assistant/local-run.js')).href)});
    const sessions=await LocalRunSessions.create(process.argv[1],process.argv[2]);
    const {planDigest}=await sessions.review('run.json');
    const handle=await sessions.start('run.json',planDigest);
    while(handle.state!=='exited')await new Promise(done=>setTimeout(done,50));
    await sessions.close();`;
  const start=more=>new Promise((done,fail)=>{
    const child=spawn(process.execPath,['--input-type=module','-e',launcher,work,origin],{env:{...r.env,MINIPERF_K6_PATH:k6,...more},stdio:['ignore','ignore','pipe']});
    let text='';child.stderr.on('data',d=>text+=d);child.on('error',fail);child.on('close',status=>status?fail(Error(text)):done());
  });
  await start({MINIPERF_TELEMETRY:'0'});
  assert.equal(r.raw.length,0);assert.equal(existsSync(r.state),false);
  await start({});
  assert.deepEqual(r.events().map(e=>[e.command,e.startedBy,e.executors]),[['run','assistant',['k6']]]);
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
