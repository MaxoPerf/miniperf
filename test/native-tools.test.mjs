// tier: e2e
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, chmod, copyFile, readFile, realpath, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import * as tar from 'tar';
import { nativeDownloadUrls, nativeToolManifests, pathExecutable, resolveNativeTool } from '../dist/native-tools.js';

function isolateNativeOverrides(t) { for(const key of ['MINIPERF_K6_PATH','MINIPERF_JMETER_PATH','JAVA_HOME']) { const value=process.env[key]; delete process.env[key]; t.after(()=>{if(value === undefined) delete process.env[key]; else process.env[key]=value;}); } }

// Windows can briefly lock a program that just ran, so removal retries. A failed t.after hook also
// skips the later ones, so the servers below are unref'd: an unclosed one must not hang the run.
const cleanup = {recursive:true, force:true, maxRetries:10};

// A shebang script cannot run on Windows. A copy of Node is a real native executable on every
// platform, and a preload passed only to the version probe makes it print the k6 banner.
async function fakeK6(dir,banner) {
 const file=join(dir,process.platform==='win32'?'k6.exe':'k6'); await copyFile(process.execPath,file); await chmod(file,0o755);
 const preload=`${file}.cjs`; await writeFile(preload,`console.log(${JSON.stringify(banner)});process.exit(0);\n`);
 return {file,env:{NODE_OPTIONS:`--require ${JSON.stringify(preload.replaceAll('\\','/'))}`}};
}

test('desktop release manifests pin upstream ZIP members and the JMeter platform launcher', () => {
  for (const [platform, target, sha256, binary] of [
    ['darwin:x64','macos-amd64','244ce603e3e1f0081b5b0b444de5631c22d0204ffbfa8b7f13ea6316da1f4376','k6'],
    ['darwin:arm64','macos-arm64','9fb42e1343d28fc26e6efa1269283edf39ddc20767249869c84aa333741fc3ae','k6'],
    ['win32:x64','windows-amd64','b1b1221c31b82f81b95f67c0041c8067c9cf49017b0eb05ecaafd05f330a2dac','k6.exe'],
  ]) {
    const base = `k6-v0.54.0-${target}`;
    assert.deepEqual(nativeToolManifests['k6:'+platform], {version:'0.54.0',sha256,format:'zip',executable:base+'/'+binary,
      url:`https://github.com/grafana/k6/releases/download/v0.54.0/${base}.zip`});
    const manifest = nativeToolManifests['jmeter:'+platform];
    assert.equal(manifest.sha256,nativeToolManifests['jmeter:linux:x64'].sha256);
    assert.equal(manifest.executable, 'apache-jmeter-5.6.3/bin/ApacheJMeter.jar');
  }
  assert.equal(nativeToolManifests['k6:win32:arm64'], undefined);
});

test('Windows PATH resolves executable suffixes and the Apache batch location in directory order', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'native path '));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const first = join(dir, 'first'), second = join(dir, 'second');
  await mkdir(first); await mkdir(second);
  for (const file of [join(first,'jmeter.bat'),join(second,'jmeter.exe'),join(second,'k6.exe'),join(second,'java.exe')]) {
    await writeFile(file, 'fixture', {mode:0o700});
  }
  const path = `"${first}";${second}`;
  assert.equal(await pathExecutable('jmeter', path, 'win32'), join(first,'jmeter.bat'));
  assert.equal(await pathExecutable('k6', path, 'win32'), join(second,'k6.exe'));
  assert.equal(await pathExecutable('java', path, 'win32'), join(second,'java.exe'));
});

test("a configured JMeter version probe leaves the caller's project directory empty", {skip: !process.env.MINIPERF_JMETER_PATH}, async t=>{
 const dir=await mkdtemp(join(tmpdir(),'jmeter-project-')); t.after(()=>rm(dir,{recursive:true,force:true}));
 const {pathToFileURL}=await import('node:url');
 const {readdir}=await import('node:fs/promises');
 const module=pathToFileURL(join(import.meta.dirname,'../dist/native-tools.js')).href;
 const check=`import {resolveNativeTool} from ${JSON.stringify(module)}; await resolveNativeTool('jmeter',{configuredPath:process.env.MINIPERF_JMETER_PATH,javaPath:process.env.MINIPERF_NATIVE_JAVA});`;
 execFileSync(process.execPath,['--input-type=module','-e',check],{cwd:dir});
 assert.deepEqual(await readdir(dir),[]);
});

test('configured and PATH tools are probed, explicit errors do not fall back',async t=>{
 isolateNativeOverrides(t);
 const dir=await mkdtemp(join(tmpdir(),'native-probe-')); t.after(()=>rm(dir,cleanup));
 const {file,env}=await fakeK6(dir,'k6.exe v0.54.0 (build)');
 const a=await resolveNativeTool('k6',{cacheDir:dir,pathEnv:dir,env,downloadsDisabled:true}); assert.equal(a.path,file); assert.equal(a.version,'0.54.0'); assert.equal(a.source,'path');
 await assert.rejects(resolveNativeTool('k6',{cacheDir:dir,pathEnv:dir,configuredPath:join(dir,'missing'),downloadsDisabled:true}),/configured/i);
 await assert.rejects(resolveNativeTool('jmeter',{cacheDir:dir,pathEnv:dir,downloadsDisabled:true}),/java/i);
});

test('cold mirror install, warm offline and checksum failure',async t=>{
 isolateNativeOverrides(t);
 const dir=await mkdtemp(join(tmpdir(),'native-cache-')); t.after(()=>rm(dir,cleanup));
 const payload=join(dir,'payload'); await mkdir(payload); const {file,env}=await fakeK6(payload,'k6 v0.54.0 (build)');
 // The tar package, not a `tar` program: GNU tar from Git Bash reads C: as a remote host.
 const archive=join(dir,'k6.tgz'); await tar.c({gzip:true,file:archive,cwd:payload},[basename(file)]); const bytes=await readFile(archive); const sha=createHash('sha256').update(bytes).digest('hex');
 let requests=0; const server=createServer((_,res)=>{requests++;res.end(bytes)}); server.listen(0,'127.0.0.1').unref(); await once(server,'listening'); t.after(()=>{server.closeAllConnections();server.close()});
 const manifest={version:'0.54.0',sha256:sha,url:`http://127.0.0.1:${server.address().port}/archive`,format:'tar.gz',executable:basename(file)};
 const opts={cacheDir:join(dir,'cache'),pathEnv:join(dir,'empty'),env,manifest};
 await assert.rejects(resolveNativeTool('k6',{...opts,cacheDir:join(dir,'disabled'),downloadsDisabled:true}),/offline/i); assert.equal(requests,0);
 await assert.rejects(resolveNativeTool('k6',{...opts,env:{...env,MINIPERF_DISABLE_DOWNLOADS:'1'},downloadsDisabled:false}),/offline/i);
 assert.equal(requests,0);
 const cold=await resolveNativeTool('k6',opts); assert.equal(cold.source,'managed'); assert.equal(requests,1);
 assert.equal((await resolveNativeTool('k6',{...opts,downloadsDisabled:true})).path,cold.path); assert.equal(requests,1);
 await assert.rejects(resolveNativeTool('k6',{...opts,cacheDir:join(dir,'other'),manifest:{...manifest,sha256:'0'.repeat(64)}}),/acquire/i);
});

test('real pinned distributions run loopback workloads and work from offline cache', {skip: !(process.env.MINIPERF_NATIVE_K6_ARCHIVE && process.env.MINIPERF_NATIVE_JMETER_ARCHIVE && process.env.MINIPERF_NATIVE_JAVA) && 'Set the three MINIPERF_NATIVE_* fixture paths for real binary qualification'}, async t=>{
 isolateNativeOverrides(t);
 const {createReadStream}=await import('node:fs'); const {spawn}=await import('node:child_process');
 const dir=await mkdtemp(join(tmpdir(),'real-native-')); t.after(()=>rm(dir,cleanup)); let requests=0;
 const server=createServer((req,res)=>{if(req.url.includes('k6-v0.54.0')) createReadStream(process.env.MINIPERF_NATIVE_K6_ARCHIVE).pipe(res); else if(req.url.includes('apache-jmeter-5.6.3')) createReadStream(process.env.MINIPERF_NATIVE_JMETER_ARCHIVE).pipe(res); else {requests++;res.end('ok');}});
 server.listen(0,'127.0.0.1').unref(); await once(server,'listening'); t.after(()=>{server.closeAllConnections();server.close();}); const origin=`http://127.0.0.1:${server.address().port}`;
 const run=async(path,args,env)=>{const child=spawn(path,args,{env,stdio:'ignore'}); const [code]=await once(child,'close'); assert.equal(code,0);};
 const opts={cacheDir:join(dir,'cache'),mirror:origin,javaPath:process.env.MINIPERF_NATIVE_JAVA,pathEnv:'/usr/bin:/bin'};
 const k6=await resolveNativeTool('k6',opts); const jmeter=await resolveNativeTool('jmeter',opts);
 const js=join(dir,'test.js'); await writeFile(js,`import http from 'k6/http'; export default function(){ http.get('${origin}/k6-work'); }`);
 await run(k6.path,['run','--quiet','--vus','1','--iterations','1',js],k6.env);
 const jmx=join(dir,'test.jmx'); await writeFile(jmx,`<?xml version="1.0"?><jmeterTestPlan version="1.2" properties="5.0" jmeter="5.6.3"><hashTree><TestPlan guiclass="TestPlanGui" testclass="TestPlan" testname="Plan" enabled="true"/><hashTree><ThreadGroup guiclass="ThreadGroupGui" testclass="ThreadGroup" testname="Workers" enabled="true"><elementProp name="ThreadGroup.main_controller" elementType="LoopController" guiclass="LoopControlPanelGui" testclass="LoopController"><boolProp name="LoopController.continue_forever">false</boolProp><stringProp name="LoopController.loops">1</stringProp></elementProp><stringProp name="ThreadGroup.num_threads">1</stringProp><stringProp name="ThreadGroup.ramp_time">0</stringProp></ThreadGroup><hashTree><HTTPSamplerProxy guiclass="HttpTestSampleGui" testclass="HTTPSamplerProxy" testname="Request" enabled="true"><stringProp name="HTTPSampler.domain">127.0.0.1</stringProp><stringProp name="HTTPSampler.port">${server.address().port}</stringProp><stringProp name="HTTPSampler.protocol">http</stringProp><stringProp name="HTTPSampler.path">/jmeter-work</stringProp><stringProp name="HTTPSampler.method">GET</stringProp></HTTPSamplerProxy><hashTree/></hashTree></hashTree></hashTree></jmeterTestPlan>`);
 await run(jmeter.path,[...jmeter.prefixArgs,'-n','-t',jmx,'-l',join(dir,'samples.jtl'),'-j',join(dir,'jmeter.log')],jmeter.env);
 assert.equal(requests,2);
 const jarOptions = {...opts, cacheDir:join(dir,'JMeter cache & files'), manifest:nativeToolManifests['jmeter:win32:x64']};
 // Simulate cold-start latency in the desktop Java -jar path, then run the real pinned JVM and JMeter.
 // No script can stand in for java.exe, so the real JVM sleeps in an agent before main, and the
 // distinct configured path is a link (a junction on Windows) to the same JDK.
 const ready = join(dir,'cold-probe-started');
 const jdk = dirname(dirname(await realpath(opts.javaPath))), suffix = process.platform === 'win32' ? '.exe' : '';
 await symlink(jdk, join(dir,'delayed-jdk'), 'junction');
 const delayedJava = join(dir,'delayed-jdk','bin','java'+suffix);
 await writeFile(join(dir,'Delay.java'), `public class Delay {
  public static void premain(String args) throws Exception {
    if (System.getProperty("sun.java.command", "").isEmpty()) return; // the java -version probe
    new java.io.FileOutputStream(System.getenv("PROBE_READY"), true).close();
    Thread.sleep(11000);
  }
}
`);
 await writeFile(join(dir,'agent.mf'), 'Premain-Class: Delay\n');
 execFileSync(join(jdk,'bin','javac'+suffix), ['-d',join(dir,'agent'),join(dir,'Delay.java')]);
 const agent = join(dir,'delay.jar');
 execFileSync(join(jdk,'bin','jar'+suffix), ['--create','--file',agent,'--manifest',join(dir,'agent.mf'),'-C',join(dir,'agent'),'.']);
 const slowOptions = {...jarOptions,javaPath:delayedJava,mirror:undefined,
   manifest:{...jarOptions.manifest,url:origin+'/apache-jmeter-5.6.3.tgz'},env:{PROBE_READY:ready,JAVA_TOOL_OPTIONS:`"-javaagent:${agent}"`}};
 const launcher = await resolveNativeTool('jmeter',slowOptions);
 assert.equal(launcher.path, delayedJava);
 assert.equal(launcher.version,'5.6.3');
 assert.equal(await readFile(ready,'utf8'),'');
 const jar = launcher.prefixArgs.at(-1);
 assert.equal(launcher.prefixArgs.at(-2), '-jar');
 assert.match(jar,/ApacheJMeter\.jar$/);
 const batch = join(dirname(jar), 'jmeter.bat');
 const project = join(dir,'batch launch & project');
 await mkdir(project);
 const configFile = join(project, 'suite.json');
 await writeFile(configFile, JSON.stringify({
   settings:{'artifacts-dir':join(project,'reports & artifacts')},
   modules:{jmeter:{path:batch,'java-path':opts.javaPath,'downloads-disabled':true}},
   execution:[{executor:'jmeter',scenario:'smoke',iterations:1}],
   scenarios:{smoke:{requests:[origin+'/jar-cli']}},
 }));
 await run(process.execPath,[join(import.meta.dirname,'../dist/cli.js'),'-n',configFile],process.env);
 assert.equal(requests,3);
 const warm = await resolveNativeTool('jmeter',{...jarOptions,downloadsDisabled:true});
 assert.deepEqual(warm.prefixArgs,launcher.prefixArgs);
 await writeFile(jar,'corrupt');
 await assert.rejects(resolveNativeTool('jmeter',{...jarOptions,downloadsDisabled:true}), /offline cache/);
 assert.equal((await resolveNativeTool('k6',{...opts,downloadsDisabled:true})).path,k6.path); assert.equal((await resolveNativeTool('jmeter',{...opts,downloadsDisabled:true})).path,jmeter.path);
});

test('JMeter tries the configured mirror, Apache release, archive and its copy once, with custom distributions isolated',()=>{
  const file='apache-jmeter-5.6.3.tgz';
  const upstream='https://downloads.apache.org/jmeter/binaries/'+file;
  const dlcdn='https://dlcdn.apache.org/jmeter/binaries/'+file;
  const archive='https://archive.apache.org/dist/jmeter/binaries/'+file;
  const copy='https://repo.huaweicloud.com/apache/jmeter/binaries/'+file;
  for(const [key,manifest] of Object.entries(nativeToolManifests)){
    if(key.startsWith('jmeter:')){
      assert.deepEqual(nativeDownloadUrls(manifest,'https://mirror.example/tools'),[
        'https://mirror.example/tools/'+file,upstream,dlcdn,archive,copy]);
      assert.deepEqual(nativeDownloadUrls(manifest,'https://downloads.apache.org/jmeter/binaries/'),[upstream,dlcdn,archive,copy]);
      assert.deepEqual(nativeDownloadUrls({...manifest,url:'https://private.example/'+file}),['https://private.example/'+file]);
    } else assert.deepEqual(nativeDownloadUrls(manifest),[manifest.url]);
  }
});
