// tier: e2e
import {createReadStream} from 'node:fs';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {nativeToolManifests} from '../dist/native-tools.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, lstat, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { execFile, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
const exec=promisify(execFile);
const script=resolve('scripts/offline-bundle.mjs');
// The registry is deliberately unreachable: the workflow-level npm fetch retries would turn a refused connection into minutes of backoff.
const deadRegistry=()=>{const env={...process.env};for(const key of Object.keys(env))if(/^npm_config_fetch_retr/i.test(key))delete env[key];return {...env,npm_config_registry:'http://127.0.0.1:9',npm_config_fetch_retries:'0'};};
test('creates verified offline package bundle and installs in a clean project', {skip:!((process.platform === 'win32' && process.arch === 'x64') || (['linux','darwin'].includes(process.platform) && ['x64','arm64'].includes(process.arch))) && 'Unsupported offline bundle platform'}, async t=>{
 async function phase(name,args,options) {
  const started=performance.now();
  console.log(`Starting ${name}`);
  try {
   return await exec(process.execPath,args,{timeout:180000,signal:t.signal,encoding:'utf8',...options});
  } catch(error) {
   console.error(`${name} failed: ${error.message.slice(0,400)}\n${String(error.stderr || error.stdout || '').slice(-3000)}`);
   throw error;
  } finally {
   console.log(`${name} elapsed ${Math.round(performance.now()-started)} ms`);
  }
 }
 const dir=await mkdtemp(join(tmpdir(),'offline-bundle-'));// Windows can briefly lock a program that just ran. A failed hook also skips the later ones,
 // so the server below is unref'd: an unclosed one must not hang the run.
 t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:10}));
 const bundle=join(dir,'bundle'),project=join(dir,'restored project & sdk'),sourceTools=join(dir,'source-tools'),restoredTools=join(dir,'restored-tools');await mkdir(project);await mkdir(sourceTools);await writeFile(join(sourceTools,'cache-entry'),'cached bytes');
 await writeFile(join(project,'package.json'),JSON.stringify({name:'offline-consumer',version:'1.0.0',private:true}));
 const tools=[
   {id:'k6',archive:process.env.MINIPERF_NATIVE_K6_ARCHIVE,load:{iterations:1},version:'0.54.0'},
   {id:'vegeta',archive:process.env.MINIPERF_NATIVE_VEGETA_ARCHIVE,load:{throughput:1,holdFor:'1s'},version:'12.13.0'},
 ].filter(tool=>tool.archive);
 const env={...process.env,K6_NO_USAGE_REPORT:'true'};
 for(const key of Object.keys(env)) if(/^(path|miniperf_(k6|vegeta)_path)$/i.test(key)) delete env[key];
 env.PATH=join(dir,'no-tools');
 const archives=new Map();
 for(const tool of tools){
   assert.ok((await lstat(tool.archive)).isFile(),'Missing native '+tool.id+' archive');
   tool.manifest=nativeToolManifests[`${tool.id}:${process.platform}:${process.arch}`];
   assert.equal(tool.manifest.version,tool.version);
   tool.route='/'+basename(new URL(tool.manifest.url).pathname);
   archives.set(tool.route,tool.archive);
 }
 const downloads=[],hits=[];
 const server=createServer((req,res)=>{
   if(req.url.startsWith('/work/')){hits.push(req.url);res.end('ok');return;}
   downloads.push(req.url);
   const archive=archives.get(req.url);
   if(archive){
     createReadStream(archive).on('error',error=>res.destroy(error)).pipe(res);
   }else{res.writeHead(404);res.end();}
 });
 server.listen(0,'127.0.0.1').unref();await once(server,'listening');
 t.after(()=>{server.closeAllConnections();server.close()});
 const mirror='http://127.0.0.1:'+server.address().port;
 const config=join(project,'offline.json');
 const configure=async ({id,load},name,cache,offline)=>writeFile(config,JSON.stringify({
   settings:{artifactsDir:join(project,id+'-'+name)},modules:{
     [id]:offline?{cacheDir:cache,mirror,downloadsDisabled:true}:{'cache-dir':cache,mirror,'downloads-disabled':false},
     'install-checker':{include:[id,'missing-check'],exclude:'missing-check',offline}},
   execution:{executor:id,scenario:'sample',...load},scenarios:{sample:{requests:[mirror+'/work/'+id]}}
 }));
 for(const tool of tools){
   await configure(tool,'prewarm',sourceTools,false);
   const cold=await phase('prewarm '+tool.id,[resolve('dist/cli.js'),'-install-tools',config],{cwd:project,env});
   assert.ok((cold.stdout+cold.stderr).includes(tool.id+': '+tool.version+' (managed)'));
 }
 assert.deepEqual(downloads,tools.map(tool=>tool.route));assert.equal(hits.length,0);
 await phase('create bundle',[script,'create',bundle,'--tool-cache',sourceTools],{cwd:resolve('.')});
 await rm(sourceTools,{force:true,recursive:true});
 // An unrelated project dependency missing from the offline bundle must not strand the tool cache.
 const original=await readFile(join(project,'package.json'));
 await writeFile(join(project,'package.json'),JSON.stringify({name:'offline-consumer',dependencies:{'missing-offline-fixture':'1.0.0'}}));
 await assert.rejects(phase('missing npm dependency',[join(bundle,'install.mjs'),'install',bundle,project,'--tool-cache',restoredTools],{cwd:dir}),
   error=>error.code===1 && /ENOTCACHED|only-if-cached/i.test(error.stderr));
 await assert.rejects(lstat(restoredTools),{code:'ENOENT'});
 assert.deepEqual((await readdir(dir)).filter(name=>name.startsWith('.miniperf-tools-')),[]);
 await writeFile(join(project,'package.json'),original);
 await phase('restore offline',[join(bundle,'install.mjs'),'install',bundle,project,'--tool-cache',restoredTools],{cwd:dir,env:deadRegistry()});
 const result=await phase('installed CLI version',[join(project,'node_modules/@maxoperf/miniperf/dist/cli.js'),'--version'],{cwd:project});
 assert.ok(result.stdout.includes('miniperf '+JSON.parse(await readFile('package.json','utf8')).version));
 assert.equal(await readFile(join(restoredTools,'cache-entry'),'utf8'),'cached bytes');
 const expectedHits=[];
 for(const tool of tools){
   const {id,manifest}=tool;
   const cli=join(project,'node_modules/@maxoperf/miniperf/dist/cli.js');
   await configure(tool,'offline-check',restoredTools,true);
   const warm=await phase('verify restored '+id,[cli,'-install-tools',config],{cwd:project,env});
   assert.ok((warm.stdout+warm.stderr).includes(id+': '+tool.version+' (managed)'));
   assert.deepEqual(hits,expectedHits);
   await configure(tool,'artifacts',restoredTools,true);
   await phase('native '+id+' loopback',[cli,'-n',config],{cwd:project,env});
   expectedHits.push('/work/'+id);
   assert.deepEqual(hits,expectedHits);
   const cached=join(restoredTools,id,process.platform+'-'+process.arch,manifest.version,manifest.sha256);
   await writeFile(join(cached,'archive'),'damaged');
   await configure(tool,'corrupt',restoredTools,true);
   await assert.rejects(phase('reject corrupt '+id+' cache',[cli,'-n',config],{cwd:project,env}),
     error=>new RegExp(id+' is missing or corrupt in offline cache','i').test(error.stdout+error.stderr));
   assert.deepEqual(hits,expectedHits);assert.deepEqual(downloads,tools.map(tool=>tool.route));
 }

 const manifest=JSON.parse(await readFile(join(bundle,'manifest.json'),'utf8'));
 assert.ok(manifest.files.some(file=>file.path.endsWith('.tgz')));
 const file=manifest.files.find(file=>file.path.endsWith('.tgz'));await writeFile(join(bundle,file.path),'corrupt');
 await assert.rejects(phase('reject corrupt bundle',[join(bundle,'install.mjs'),'install',bundle,project],{cwd:dir}),
  error=>error.code===1 && /digest|integrity/i.test(error.stderr));
});

test('native qualification fails when required fixture paths are absent',()=>{
 const env={...process.env};for(const key of Object.keys(env))if(key.startsWith('MINIPERF_') || key==='NODE_PATH')delete env[key];
 const result=spawnSync(process.execPath,[resolve('scripts/qualify-native.mjs')],{cwd:resolve('.'),env,encoding:'utf8'});
 assert.notEqual(result.status,0);assert.match(result.stderr,/Required native qualification variable|currently supports Linux/);
});
