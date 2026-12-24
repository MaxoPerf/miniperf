// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http2';
import { createServer as createHttpServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { once } from 'node:events';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { stringify } from 'yaml';
import { prepareJmeterProtocolPlugins } from '../dist/executors/load/jmeter-protocol-plugins.js';
import { jmeterHandlerNames, jmeterRequestTree } from '../dist/executors/jmeter-dsl.js';
import { grpcCompilerBundled } from '../dist/executors/load/jmeter-grpc.js';
import { JmeterXmlReader } from '../dist/executors/load/jmeter-xml.js';

const exec=promisify(execFile), cli=resolve('dist/cli.js');
const nativeJar=process.env.MINIPERF_TEST_JMETER_GRPC_JAR, protocolCache=process.env.MINIPERF_TEST_JMETER_PROTOCOL_CACHE;
const pluginHash='3bdd71cfb13634d29379e9d73f21912330f0416e02386e853f513ece679aafae';

test('gRPC scenario honors request overrides, library and schema paths, client limits and TLS properties',()=>{
  const scenario={protocol:'grpc','grpc-proto-folder':'schemas','grpc-lib-folder':resolve('/work/imports'),timeout:'2s',
    'grpc-max-inbound-message-size':42,'tls-disable-verification':true,
    requests:[{url:'https://example.test:443/fixture.Echo/Send',timeout:'125ms','grpc-max-inbound-metadata-size':123,
      metadata:{tag:'a&b'},body:{text:'<value>'}}]};
  const xml=jmeterRequestTree(scenario,{}, {artifactsDir:'/work'});
  for(const [key,value] of Object.entries({protoFolder:resolve('/work/schemas'),libFolder:resolve('/work/imports'),
    host:'example.test',port:'443',fullMethod:'fixture.Echo/Send',deadline:'125',channelAwaitTermination:'125',maxInboundMessageSize:'42',
    maxInboundMetadataSize:'123',tls:'true',tlsDisableVerification:'true'})) {
    assert.ok(xml.includes(`name="GRPCSampler.${key}">${value}<`),key);
  }
  assert.ok(xml.includes('a&amp;b') && xml.includes('&lt;value&gt;'));
  assert.throws(()=>jmeterRequestTree({...scenario,'grpc-proto-folder':null}),/grpc-proto-folder/);
});

// integration feature: stepActions/grpc
test('a gRPC leaf requires a registered gRPC handler in an inline class alias',()=>{
  const scenario={protocol:'grpc','grpc-proto-folder':'fixture',requests:['http://localhost:5000/example.Echo/Send']};
  const http=jmeterHandlerNames({http:'vendor.jmx.http.HTTPProtocolHandler'});
  assert.throws(()=>jmeterRequestTree(scenario,{},{protocolHandlers:http}),/requires protocol-handlers.grpc/);
  const grpc=jmeterHandlerNames({grpc:'vendor.jmx.grpc.GRPCProtocolHandler'});
  assert.match(jmeterRequestTree(scenario,{},{protocolHandlers:grpc}),/vn.zalopay.benchmark.GRPCSampler/);
  assert.equal(grpcCompilerBundled('linux','arm64'),false);assert.equal(grpcCompilerBundled('darwin','arm64'),true);
  assert.throws(()=>jmeterRequestTree(scenario,{},{requireGrpcDescriptor:true}),/compiled .bin descriptor/);
  assert.match(jmeterRequestTree({...scenario,'grpc-proto-folder':'service.bin'},{},{requireGrpcDescriptor:true}),/service.bin/);
});

test('generated gRPC stages a verified jar and rejects missing and corrupt offline plugins',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'grpc-cache-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const settings={'cache-dir':dir,'downloads-disabled':true};
  const stage=(tree,extra={})=>prepareJmeterProtocolPlugins(join(dir,'staged'),tree,{...settings,...extra},{},t.signal);
  const tree='<vn.zalopay.benchmark.GRPCSampler guiclass="sampler"/>';
  assert.equal(await stage('<HTTPSamplerProxy/>'),false);
  await assert.rejects(stage(tree),/missing or corrupt/);
  const cache=join(dir,'jmeter-plugins',pluginHash);
  await mkdir(cache,{recursive:true});await writeFile(join(cache,'jmeter-grpc-request.jar'),'invalid jar');
  await assert.rejects(stage(tree),/missing or corrupt/);
  await assert.rejects(stage('',{plugins:['jmeter-grpc-request=0']}),/Unsupported JMeter plugin or version/);
});

// The fixture's sole protobuf field is a short string. Parse the actual gRPC frame and echo its payload.
function serverFixture(t) {
  const calls=[], server=createServer(), sessions=new Set();
  server.on('session',session=>{sessions.add(session);session.on('close',()=>sessions.delete(session));});
  server.on('stream',(stream,headers)=>{
    const chunks=[];
    stream.on('data',chunk=>chunks.push(chunk));
    stream.on('end',()=>{
      const frame=Buffer.concat(chunks), payload=frame.subarray(5);
      const valid=frame.length>=7 && frame[0]===0 && frame.readUInt32BE(1)===payload.length && payload[0]===10 && payload[1]===payload.length-2;
      const text=valid ? payload.subarray(2).toString('utf8') : null;
      const status=text==='from disk' ? '7' : valid ? '0' : '13';
      calls.push({path:headers[':path'],token:headers['x-witness'],text,status});
      stream.respond({':status':200,'content-type':'application/grpc'},{waitForTrailers:true});
      stream.on('wantTrailers',()=>stream.sendTrailers({'grpc-status':status,...(status==='7' && {'grpc-message':'fixture denied'})}));
      stream.end(status==='0' ? frame : undefined);
    });
  });
  t.after(()=>new Promise(resolve=>{for(const session of sessions) session.destroy();server.close(resolve);}));
  return {server,calls};
}

test('native JMeter gRPC sends real protobuf calls and preserves sampler and RPC status', {
  timeout:260000,skip:!process.env.MINIPERF_JMETER_PATH||(!nativeJar && !protocolCache),
},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'jmeter-grpc-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const {server,calls}=serverFixture(t);
  server.listen(0,'127.0.0.1');await once(server,'listening');
  await cp(resolve('test/fixtures/jmeter-grpc'),join(dir,'fixture'),{recursive:true});
  const cache=nativeJar ? join(dir,'cache') : resolve(protocolCache),jar=join(cache,'jmeter-plugins',pluginHash,'jmeter-grpc-request.jar');
  if(nativeJar) {await mkdir(dirname(jar),{recursive:true});await cp(nativeJar,jar);}
  const embeddedCompiler=grpcCompilerBundled();
  const url='http://127.0.0.1:'+server.address().port+'/fixture.Echo/Send';
  const config={modules:{jmeter:{plugins:['jmeter-grpc-request=1.2.6'],'cache-dir':cache,'downloads-disabled':true}},
    settings:{'artifacts-dir':join(dir,'artifacts'),captureErrorBodies:true},execution:[{executor:'jmeter',iterations:1,scenario:'echo'}],
    scenarios:{echo:{protocol:'grpc','grpc-proto-folder':embeddedCompiler ? '../fixture' : 'fixture/service.bin',timeout:'5s',requests:[
      {label:'echo',url,body:{text:'typed body'},metadata:{'x-witness':'first'}},
      {label:'denied',url,'body-file':'fixture/body.json',metadata:'{"x-witness":"second"}'},
    ]}},reporting:[{module:'passfail',criteria:['fail>0%']}]};
  await writeFile(join(dir,'run.yml'),stringify(config));
  let exit=0,diagnostic='';
  try {await exec(process.execPath,[cli,'-n','run.yml'],{cwd:dir,timeout:85000});}
  catch(error) {exit=error.code;diagnostic=error.stdout+error.stderr;}
  const artifacts=join(dir,'artifacts'),subdir=(await readdir(artifacts)).find(n=>n.startsWith('jmeter-'));
  const native=join(artifacts,subdir);
  const originals=process.env.MINIPERF_JMETER_GRPC_ARTIFACTS;
  if(originals) {
    await mkdir(originals,{recursive:true});
    for(const f of ['generated.jmx','samples.jtl','jmeter.log','stdout.log','stderr.log']) await cp(join(native,f),join(originals,f)).catch(e=>{if(e.code!=='ENOENT')throw e;});
  }
  assert.equal(exit,3,diagnostic);
  assert.deepEqual(calls,[
    {path:'/fixture.Echo/Send',token:'first',text:'typed body',status:'0'},
    {path:'/fixture.Echo/Send',token:'second',text:'from disk',status:'7'},
  ],(await readFile(join(native,'jmeter.log'),'utf8')).slice(-2500));
  const result=new JmeterXmlReader().write(await readFile(join(native,'samples.jtl'),'utf8'),true);
  assert.deepEqual(result.map(s=>[s.label,s.success,s.code.trim(),s.message.trim()]),[
    ['echo',true,'200','success'],['denied',false,'500','7 PERMISSION_DENIED'],
  ]);
  assert.ok(result.every(row=>!row.httpSample && row.elapsedMs>=0));
  const inspection=JSON.parse((await exec(process.execPath,[cli,'inspect',artifacts,'--show-evidence'])).stdout);
  assert.equal(inspection.summary.count,2);assert.equal(inspection.summary.outcomes.passed,1);
  assert.equal(inspection.summary.outcomes.failed_error_code,1);assert.deepEqual(inspection.evidence,[]);
  if(process.env.MINIPERF_JMETER_GRPC_RECEIPT) await writeFile(process.env.MINIPERF_JMETER_GRPC_RECEIPT,
    JSON.stringify({exit,calls,jtl:result.map(s=>({label:s.label,elapsedMs:s.elapsedMs,code:s.code,message:s.message,success:s.success})),
      outcomes:inspection.summary.outcomes,httpEvidenceCount:inspection.evidence.length},null,2)+'\n');
  // The original jar accepts a compiled descriptor on hosts without its bundled protoc.
  if(embeddedCompiler) {
    const descriptors=join(dir,'descriptors');
    config.settings['artifacts-dir']=descriptors;
    config.scenarios.echo['grpc-proto-folder']='fixture/service.bin';
    await writeFile(join(dir,'descriptors.yml'),stringify(config));
    await assert.rejects(exec(process.execPath,[cli,'-n','descriptors.yml'],{cwd:dir,timeout:85000}),{code:3});
    assert.deepEqual(calls.slice(2),calls.slice(0,2));
    const descriptorRun=(await readdir(descriptors)).find(n=>n.startsWith('jmeter-'));
    const descriptorJtl=await readFile(join(descriptors,descriptorRun,'samples.jtl'),'utf8');
    assert.deepEqual(new JmeterXmlReader().write(descriptorJtl,true).map(s=>s.success),[true,false]);
    if(originals) await writeFile(join(originals,'descriptors.jtl'),descriptorJtl);
  }
  const priorCalls=calls.length;
  // The native plugin resolves its schema directory beside the generated JMX.
  // This directory exists only alongside the YAML, while body-file still resolves there.
  const missing=join(dir,'missing');
  config.settings['artifacts-dir']=missing;
  config.scenarios.echo['grpc-proto-folder']='fixture';
  await writeFile(join(dir,'missing.yml'),stringify(config));
  if(!embeddedCompiler) {
    await assert.rejects(exec(process.execPath,[cli,'-n','missing.yml'],{cwd:dir,timeout:85000}),
      error=>error.code===1 && /compiled .bin descriptor/.test(error.stdout+error.stderr));
    assert.equal(calls.length,priorCalls);
    return;
  }
  await assert.rejects(exec(process.execPath,[cli,'-n','missing.yml'],{cwd:dir,timeout:85000}),{code:3});
  const missingRun=(await readdir(missing)).find(n=>n.startsWith('jmeter-'));
  const failureRows=new JmeterXmlReader().write(await readFile(join(missing,missingRun,'samples.jtl'),'utf8'),true);
  assert.deepEqual(failureRows.map(s=>[s.label,s.code.trim(),s.success]),[['echo','400',false],['denied','400',false]]);
  assert.equal(calls.length,priorCalls);
  if(originals) await cp(join(missing,missingRun,'samples.jtl'),join(originals,'missing-schema.jtl'));

});

test('native JMeter gRPC install checker cold acquisition and offline verification use the same pinned cache', {
  timeout:90000,skip:!process.env.MINIPERF_JMETER_PATH||(!nativeJar && !protocolCache),
},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'grpc-installer-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const jar=nativeJar ?? join(protocolCache,'jmeter-plugins',pluginHash,'jmeter-grpc-request.jar'), hits=[];
  const mirror=createHttpServer((req,res)=>{hits.push(req.url);createReadStream(jar).pipe(res);});
  mirror.listen(0,'127.0.0.1');await once(mirror,'listening');
  t.after(()=>new Promise(resolve=>{mirror.closeAllConnections();mirror.close(resolve);}));
  const settings={plugins:['jmeter-grpc-request=1.2.6'],'cache-dir':join(dir,'cache'),
    path:process.env.MINIPERF_JMETER_PATH,mirror:'http://127.0.0.1:'+mirror.address().port+'/'};
  const config={modules:{jmeter:settings,'install-checker':{include:['jmeter'],offline:true}},
    services:['install-checker'],settings:{'artifacts-dir':join(dir,'artifacts')}};
  const run=async()=>{
    await writeFile(join(dir,'tools.yml'),stringify(config));
    return exec(process.execPath,[cli,'-n','tools.yml'],{cwd:dir,timeout:30000});
  };
  await assert.rejects(run(),error=>error.code===1 && /missing or corrupt/.test(error.stdout+error.stderr));
  assert.deepEqual(hits,[]);
  config.modules['install-checker'].offline=false;
  await run();
  assert.deepEqual(hits,['/jmeter-grpc-request.jar']);
  config.modules['install-checker'].offline=true;
  await run();
  assert.deepEqual(hits,['/jmeter-grpc-request.jar']);
});
