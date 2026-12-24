// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createHash,X509Certificate} from 'node:crypto';
import {once} from 'node:events';
import {chmod,link,mkdtemp,readFile,rm,symlink,writeFile} from 'node:fs/promises';
import {createConnection} from 'node:net';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {promisify} from 'node:util';
import {startJourneyTlsCoordinator} from '@maxoperf/miniperf';
import {readTlsBinding} from '../dist/journey/shared-tls.js';
import {connectShared} from '../dist/journey/coordinator.js';

const exec=promisify(execFile);
const linux={skip:process.platform!=='linux',timeout:30000};
const host='127.0.0.1',serverName='hub.test';
const runId='demo',runnerIds=['west','east'];
const fingerprint=cert=>createHash('sha256').update(new X509Certificate(cert).raw).digest('hex');

async function certificates(signal,westIssuer){
  const root=await mkdtemp(resolve('.coordinator-tls-'));
  const read=file=>readFile(join(root,file),'utf8');
  const openssl=(...args)=>exec('openssl',args,{cwd:root,timeout:5000,killSignal:'SIGKILL',signal});
  const newKey=['-newkey','ec','-pkeyopt','ec_paramgen_curve:prime256v1','-nodes'];
  async function authority(name){
    await openssl('req','-x509',...newKey,'-days','1','-subj','/CN='+name,
      '-addext','basicConstraints=critical,CA:TRUE','-keyout',name+'.key','-out',name+'.pem');
    return read(name+'.pem');
  }
  async function issue(name,serial,issuer='root'){
    await openssl('req','-new',...newKey,'-subj','/CN='+name,'-keyout',name+'.key','-out',name+'.csr');
    const usage=name===serverName?'serverAuth':'clientAuth';
    await writeFile(join(root,'extensions'),'basicConstraints=critical,CA:FALSE\nsubjectAltName=DNS:'+name+'\nextendedKeyUsage='+usage+'\n');
    await openssl('x509','-req','-in',name+'.csr','-CA',issuer+'.pem','-CAkey',issuer+'.key',
      '-set_serial',String(serial),'-days','1','-extfile','extensions','-out',name+'.pem');
    return {key:await read(name+'.key'),cert:await read(name+'.pem')};
  }
  try{
    const ca=await authority('root'),otherCa=await authority('other');
    const server=await issue(serverName,1);
    const clients=[await issue('west.test',2,westIssuer),await issue('east.test',3)];
    return {ca,otherCa,server,clients};
  }finally{await rm(root,{recursive:true,force:true});}
}

async function fixture(t,westIssuer,authorize){
  const {ca,otherCa,server,clients}=await certificates(t.signal,westIssuer);
  const clientSha256=clients.map(client=>fingerprint(client.cert));
  assert.notEqual(clientSha256[0],clientSha256[1]);
  const hub=await startJourneyTlsCoordinator({runId,runnerIds,host,port:0,...server,ca,clientSha256,authorize});
  t.after(()=>hub.close());
  const worker=(index,patch={},signal=t.signal)=>connectShared({
    tls:{host,port:hub.port,serverName,ca,...clients[index],...patch},token:hub.tokens[index],
  },{runId,runnerId:runnerIds[index],partition:{index,count:2}},'a'.repeat(64),{tickets:40},signal);
  return {hub,worker,otherCa,clients,ca};
}

test('mutual TLS binds each token to its client certificate and verifies the server',linux,async t=>{
  const {worker,otherCa,clients}=await fixture(t);
  // Keep the correct token, run and partition for each failed handshake. A bad
  // credential must fail before the full roster admission timeout.
  for(const patch of [{serverName:'other.test'},{ca:otherCa},clients[1]]){
    const limit=AbortSignal.timeout(5000);
    await assert.rejects(worker(0,patch,AbortSignal.any([limit,t.signal])),/coordinator/i);
    assert.equal(limit.aborted,false);
  }
  const peers=await Promise.all([worker(0),worker(1)]);
  const tickets=await Promise.all(peers.map(peer=>peer.apply({action:'increment',name:'tickets',by:1})));
  assert.deepEqual(tickets.sort(),[41,42]);
  await Promise.all(peers.map(peer=>peer.apply({action:'barrier',name:'ready',count:2,timeoutMs:5000})));
  assert.deepEqual(await peers[0].apply({action:'snapshot'}),{tickets:42});
  await peers[0].apply({action:'push',name:'jobs',value:{id:42}});
  assert.deepEqual(await peers[1].apply({action:'pop',name:'jobs',timeoutMs:5000}),{id:42});
  await Promise.all(peers.map(peer=>peer.finish()));
});

test('a pinned fingerprint cannot substitute for a trusted client issuer',linux,async t=>{
  const {worker}=await fixture(t,'other');
  const limit=AbortSignal.timeout(5000);
  await assert.rejects(worker(0,{},AbortSignal.any([limit,t.signal])),/coordinator/i);
  assert.equal(limit.aborted,false);
});

test('losing an authenticated TLS worker cancels its peer and prevents rejoining',linux,async t=>{
  const {worker}=await fixture(t);
  const [west,east]=await Promise.all([worker(0),worker(1)]);
  const waiting=assert.rejects(east.apply({action:'pop',name:'jobs',timeoutMs:60000}),/coordinator/i);
  await east.apply({action:'snapshot'});
  west.disconnect();
  await waiting;
  assert.ok(west.signal.aborted&&east.signal.aborted);
  await assert.rejects(worker(0),/coordinator/i);
});

test('closing the TLS coordinator revokes active sessions and unfinished handshakes',linux,async t=>{
  const {hub,worker}=await fixture(t);
  const [west,east]=await Promise.all([worker(0),worker(1)]);
  const stalled=createConnection({host,port:hub.port,signal:t.signal});
  stalled.on('error',()=>stalled.destroy());
  const closed=new Promise(resolve=>stalled.once('close',resolve));
  let expiry;
  try{
    await once(stalled,'connect');
    const waiting=assert.rejects(west.apply({action:'await',name:'release',timeoutMs:60000}),/coordinator/i);
    await west.apply({action:'snapshot'});
    const lost=once(east.signal,'abort');
    // Expiring the normal handshake timeout is too late for run revocation.
    let expired=false;
    expiry=setTimeout(()=>{expired=true;stalled.destroy();},5000);
    await Promise.all([hub.close(),closed,lost,waiting]);
    assert.equal(expired,false);
    assert.ok(west.signal.aborted&&east.signal.aborted);
    await assert.rejects(worker(1),/coordinator/i);
  }finally{clearTimeout(expiry);stalled.destroy();}
});

test('only private regular worker files are accepted and invalid input never prints bindings',linux,async t=>{
  const root=await mkdtemp(join(tmpdir(),'mp-cred-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'binding.json');
  const spec={tls:{key:'private-key-marker',ca:'ca',cert:'cert',host,serverName,port:12345},token:'a'.repeat(64)};
  const write=body=>writeFile(file,body,{mode:0o600});
  const bad=path=>assert.throws(()=>readTlsBinding(path),{message:'Invalid shared coordinator TLS configuration'});
  await write(JSON.stringify(spec));
  assert.deepEqual(readTlsBinding(file),spec);
  bad('binding.json');
  bad(root);
  await symlink(file,file+'.symlink');
  bad(file+'.symlink');
  await chmod(file,0o644);
  bad(file);
  await chmod(file,0o600);
  for(const body of ['{"private-key-marker":','a'.repeat(256*1024+1),
    JSON.stringify({...spec,tls:{...spec.tls,rejectUnauthorized:false}}),
    JSON.stringify({...spec,path:'/socket'}),
    JSON.stringify({...spec,tls:{...spec.tls,serverName:''}})]){
    await write(body);
    bad(file);
  }
  await write(JSON.stringify(spec));
  await link(file,file+'.alias');
  bad(file);
});

test('two frozen CLI workers read separate TLS files and reject ambiguous assignments',linux,async t=>{
  const root=await mkdtemp(join(tmpdir(),'mp-tls-worker-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const {hub,ca,clients}=await fixture(t);
  const manifest=join(root,'manifest.json');
  await writeFile(manifest,JSON.stringify({version:1,scenarios:[
    {executor:'journey',scenarioRef:'handoff',executionIndex:0,scenarioId:'scn-0000000001',artifactStem:'00-scn-0000000001'},
  ]}));
  for(const [index,client] of clients.entries()){
    await writeFile(join(root,index+'.json'),JSON.stringify({
      tls:{host,port:hub.port,serverName,ca,...client},token:hub.tokens[index],
    }),{mode:0o600});
  }
  const run=(index,extra={})=>exec(process.execPath,[resolve('dist/cli.js'),'run',resolve('examples/api/journey/shared-workers.yaml'),
    '--json','--frozen','--worker-partition',index+'/2','--output',join(root,'out-'+index)],{
    cwd:root,signal:t.signal,timeout:18000,killSignal:'SIGKILL',
    env:{PATH:process.env.PATH,HOME:root,MAXOPERF_RUN_ID:runId,MAXOPERF_RUNNER_ID:runnerIds[index],
      MAXOPERF_SCENARIO_MANIFEST:manifest,MAXOPERF_SHARED_TLS_FILE:join(root,index+'.json'),...extra},
  });
  await assert.rejects(run(0,{MAXOPERF_SHARED_TOKEN:hub.tokens[0]}),error=>{
    assert.equal(error.code,1);
    assert.match(error.stderr,/Conflicting shared coordinator bindings/);
    assert.ok(!error.stderr.includes(hub.tokens[0]));
    return true;
  });
  const results=await Promise.allSettled([run(0),run(1)]);
  for(const item of results){
    if(item.status==='rejected')throw item.reason;
    const {stdout,stderr}=item.value;
    for(const token of hub.tokens)assert.ok(!(stdout+stderr).includes(token));
    assert.doesNotMatch(stdout+stderr,/PRIVATE KEY/);
    assert.equal(JSON.parse(stdout).completed,1);
  }
});

test('no grant or initial values reach a server with the wrong identity',linux,async t=>{
  const {createServer}=await import('node:tls');
  const {ca,server,clients}=await certificates(t.signal);
  let bytes=0;
  const endpoint=createServer({...server,ca,requestCert:true,rejectUnauthorized:true},socket=>{
    socket.on('error',()=>socket.destroy());
    socket.on('data',chunk=>{bytes+=chunk.length;socket.destroy();});
  });
  endpoint.listen(0,host);
  await once(endpoint,'listening');
  try{
    await assert.rejects(connectShared({
      tls:{host,port:endpoint.address().port,serverName:'wrong.test',ca,...clients[0]},token:'a'.repeat(64),
    },{runId,runnerId:runnerIds[0],partition:{index:0,count:2}},'b'.repeat(64),{initial:'private'},t.signal),
    /coordinator/i);
  }finally{await new Promise(done=>endpoint.close(done));}
  assert.equal(bytes,0);
});

test('supervisor relays isolated CLI sockets and refuses a different runner before joining',linux,async t=>{
  const {relayJourneyWorker}=await import('@maxoperf/miniperf');
  assert.equal(typeof relayJourneyWorker,'function');
  const {spawn}=await import('node:child_process');
  const root=await mkdtemp(join(tmpdir(),'mp-relay-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const {hub,ca,clients}=await fixture(t);
  const manifest=join(root,'manifest.json');
  await writeFile(manifest,JSON.stringify({version:1,scenarios:[
    {executor:'journey',scenarioRef:'handoff',executionIndex:0,scenarioId:'scn-0000000001',artifactStem:'00-scn-0000000001'},
  ]}));
  async function run(index,override={}){
    const runnerId=runnerIds[index];
    const child=spawn(process.execPath,[resolve('dist/cli.js'),'run',resolve('examples/api/journey/shared-workers.yaml'),
      '--json','--frozen','--worker-partition',index+'/2','--output',join(root,'out-'+index)],{
      cwd:root,signal:t.signal,timeout:14000,killSignal:'SIGKILL',stdio:['ignore','pipe','pipe','ignore','pipe'],
      env:{PATH:process.env.PATH,HOME:root,MAXOPERF_RUN_ID:runId,MAXOPERF_RUNNER_ID:runnerId,
        MAXOPERF_SCENARIO_MANIFEST:manifest,MAXOPERF_SHARED_FD:'4',...override}
    });
    let stdout='',stderr='';
    child.stdout.on('data',chunk=>{stdout+=chunk;});
    child.stderr.on('data',chunk=>{stderr+=chunk;});
    const relay=relayJourneyWorker(child.stdio[4],{tls:{host,port:hub.port,serverName,ca,...clients[index]},
      token:hub.tokens[index]},{runId,runnerId,partition:{index,count:2}},t.signal);
    try {
      const [code]=await once(child,'close');
      assert.doesNotMatch(stdout+stderr,/PRIVATE KEY/);
      for(const token of hub.tokens)assert.ok(!(stdout+stderr).includes(token));
      return {code,stdout,stderr};
    }finally{relay.close();}
  }
  for(const override of [{MAXOPERF_RUNNER_ID:'east'},{MAXOPERF_SHARED_FD:'3'},{MAXOPERF_SHARED_SOCKET:'/unused'}]){
    const rejected=await run(0,override);
    assert.equal(rejected.code,1,rejected.stderr);
    assert.match(rejected.stderr,/shared coordinator/i);
  }
  const results=await Promise.all([run(0),run(1)]);
  for(const {code,stdout,stderr} of results){
    assert.equal(code,0,stderr);
    assert.equal(JSON.parse(stdout).completed,1);
  }
});

test('revoking a supervisor relay breaks the roster and interrupts a remote wait',linux,async t=>{
  const {relayJourneyWorker}=await import('@maxoperf/miniperf');
  const {createServer}=await import('node:net');
  const {hub,ca,clients,worker}=await fixture(t);
  const controller=new AbortController();
  const identity={runId,runnerId:runnerIds[0],partition:{index:0,count:2}};
  const server=createServer(socket=>relayJourneyWorker(socket,{
    tls:{host,port:hub.port,serverName,ca,...clients[0]},token:hub.tokens[0],
  },identity,controller.signal));
  server.listen(0,host);
  await once(server,'listening');
  t.after(()=>{controller.abort();server.close();});
  const peer=createConnection(server.address().port,host);
  peer.on('error',()=>peer.destroy());
  t.after(()=>peer.destroy());
  const hello=Buffer.from(JSON.stringify({runId,runnerId:runnerIds[0],index:0,count:2,
    digest:'a'.repeat(64),initial:{tickets:40},id:0})+'\n');
  peer.write(hello.subarray(0,20));
  peer.write(hello.subarray(20));
  const [other]=await Promise.all([worker(1),once(peer,'data')]);
  const pending=assert.rejects(other.apply({action:'pop',name:'empty',timeoutMs:60000}),/coordinator/);
  await other.apply({action:'snapshot'});
  const closed=once(peer,'close');
  controller.abort();
  await Promise.all([pending,closed]);
  assert.ok(other.signal.aborted);
});

test('the SDK launcher example completes both frozen partitions with private descriptors',linux,async t=>{
  const {launchPartition}=await import('../examples/api/journey/shared-relay.mjs');
  const {hub,ca,clients}=await fixture(t);
  const root=await mkdtemp(join(tmpdir(),'mp-relay-example-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const manifestPath=join(root,'manifest.json');
  await writeFile(manifestPath,JSON.stringify({version:1,scenarios:[
    {executor:'journey',scenarioRef:'handoff',executionIndex:0,scenarioId:'scn-0000000001',artifactStem:'00-scn-0000000001'},
  ]}));
  const results=await Promise.allSettled(runnerIds.map((runnerId,index)=>launchPartition({
    cli:resolve('dist/cli.js'),file:resolve('examples/api/journey/shared-workers.yaml'),
    manifestPath,output:join(root,runnerId),signal:t.signal,
    identity:{runId,runnerId,partition:{index,count:2}},
    shared:{tls:{host,port:hub.port,serverName,ca,...clients[index]},token:hub.tokens[index]}
  })));
  for(const item of results)if(item.status==='rejected')throw item.reason;
  for(const id of runnerIds){
    const rows=(await readFile(join(root,id,'maxoperf-kpis.ldjson'),'utf8')).trim().split('\n').map(line=>JSON.parse(line));
    assert.ok(rows.some(row=>row.sample_kind==='transaction'&&row.label==='handoff'&&row.outcome==='passed'&&row.count===1));
  }
});

const denied={message:'Shared coordinator unavailable or assignment rejected'};

test('denied or throwing join authorization fails before roster admission',linux,async t=>{
  for(const throws of [false,true]){
    const calls=[];
    const {worker}=await fixture(t,undefined,async (request,signal)=>{
      calls.push({request,active:signal instanceof AbortSignal&&!signal.aborted});
      if(request.runnerId==='east')return true;
      if(throws)throw Error('private authorization details');
      return false;
    });
    const limit=AbortSignal.timeout(5000);
    const signal=AbortSignal.any([limit,t.signal]);
    await Promise.all([assert.rejects(worker(0,{},signal),denied),assert.rejects(worker(1,{},signal),denied)]);
    assert.equal(limit.aborted,false);
    assert.deepEqual(calls.sort((a,b)=>a.request.partition.index-b.request.partition.index),
      runnerIds.map((runnerId,index)=>({active:true,request:{
        runId,runnerId,partition:{index,count:2},digest:'a'.repeat(64),phase:'join',
      }})));
  }
});

test('denied dispatch prevents a snapshot from reaching the worker',linux,async t=>{
  const phases=[];
  const {worker}=await fixture(t,undefined,async ({runnerId,phase})=>{
    if(runnerId==='west')phases.push(phase);
    return phase!=='dispatch';
  });
  const [west,east]=await Promise.all([worker(0),worker(1)]);
  await Promise.all([
    once(east.signal,'abort',{signal:t.signal}),
    assert.rejects(west.apply({action:'snapshot'}),denied),
  ]);
  assert.deepEqual(phases,['join','dispatch']);
});

test('revocation while a worker waits suppresses its result and cancels both sessions',linux,async t=>{
  let revoked=false;
  const rejected=[];
  const {worker}=await fixture(t,undefined,async request=>{
    if(!revoked||request.runnerId!=='west')return true;
    rejected.push(request);
    return false;
  });
  const [west,east]=await Promise.all([worker(0),worker(1)]);
  const waiting=assert.rejects(west.apply({action:'pop',name:'orders',timeoutMs:10000}),denied);
  // A later response on this stream proves the pop is already in flight.
  assert.deepEqual(await west.apply({action:'snapshot'}),{tickets:40});
  const stopped=Promise.all([west,east].map(peer=>once(peer.signal,'abort',{signal:t.signal})));
  revoked=true;
  // The writer's acknowledgment can race the group shutdown.
  const sent=east.apply({action:'push',name:'orders',value:'private-order-details'})
    .catch(error=>assert.equal(error.message,denied.message));
  await Promise.all([waiting,stopped,sent]);
  assert.deepEqual(rejected,[{
    runId,runnerId:'west',partition:{index:0,count:2},digest:'a'.repeat(64),phase:'reply',
  }]);
  await assert.rejects(worker(0),denied);
});

test('async dispatch preserves coalesced frame order and lets a later push satisfy a wait',linux,async t=>{
  const {connect}=await import('node:tls');
  const {createInterface}=await import('node:readline');
  let dispatches=0;
  const {hub,ca,clients,worker}=await fixture(t,undefined,async ({phase})=>{
    if(phase==='dispatch'&&++dispatches===1)await new Promise(setImmediate);
    return true;
  });
  const socket=connect({host,port:hub.port,servername:serverName,ca,...clients[0],signal:t.signal});
  t.after(()=>socket.destroy());
  await once(socket,'secureConnect');
  const lines=createInterface({input:socket})[Symbol.asyncIterator]();
  const encode=frame=>JSON.stringify(frame)+'\n';
  socket.write(encode({id:0,runId,runnerId:'west',index:0,count:2,
    token:hub.tokens[0],digest:'a'.repeat(64),initial:{tickets:40}}));
  const [east,hello]=await Promise.all([worker(1),lines.next()]);
  assert.deepEqual(JSON.parse(hello.value),{id:0,result:null});
  const operations=[
    {action:'increment',name:'tickets',by:1},
    {action:'increment',name:'tickets',by:2},
    {action:'snapshot'},
    {action:'pop',name:'orders',timeoutMs:5000},
    {action:'push',name:'orders',value:{id:43}},
  ];
  socket.write(operations.map((operation,i)=>encode({id:i+1,operation})).join(''));
  const replies=[];
  while(replies.length<operations.length)replies.push(JSON.parse((await lines.next()).value));
  assert.equal(dispatches,operations.length);
  assert.deepEqual(replies.sort((a,b)=>a.id-b.id),[
    {id:1,result:41},{id:2,result:43},{id:3,result:{tickets:43}},
    {id:4,result:{id:43}},{id:5,result:null},
  ]);
  socket.write(encode({id:6,done:true}));
  assert.deepEqual(JSON.parse((await lines.next()).value),{id:6,result:null});
  await east.finish();
});
