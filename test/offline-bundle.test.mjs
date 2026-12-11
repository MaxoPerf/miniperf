import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFile, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
const exec=promisify(execFile);
const script=resolve('scripts/offline-bundle.mjs');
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
 const dir=await mkdtemp(join(tmpdir(),'offline-bundle-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const bundle=join(dir,'bundle'),project=join(dir,'restored project & sdk'),sourceTools=join(dir,'source-tools'),restoredTools=join(dir,'restored-tools');await mkdir(project);await mkdir(sourceTools);await writeFile(join(sourceTools,'cache-entry'),'cached bytes');
 await writeFile(join(project,'package.json'),JSON.stringify({name:'offline-consumer',version:'1.0.0',private:true}));
 await phase('create bundle',[script,'create',bundle,'--tool-cache',sourceTools],{cwd:resolve('.')});
 await phase('restore offline',[join(bundle,'install.mjs'),'install',bundle,project,'--tool-cache',restoredTools],{cwd:dir,env:{...process.env,npm_config_registry:'http://127.0.0.1:9'}});
 const result=await phase('installed CLI version',[join(project,'node_modules/@maxoperf/miniperf/dist/cli.js'),'--version'],{cwd:project});
 assert.match(result.stdout,/miniperf 0\.1\.0/);
 assert.equal(await readFile(join(restoredTools,'cache-entry'),'utf8'),'cached bytes');
 if(process.env.MINIPERF_NATIVE_K6_BINARY) {
  const {createServer}=await import('node:http');const {once}=await import('node:events');let count=0;
  const server=createServer((_,response)=>{count++;response.end('ok')});server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>{server.closeAllConnections();server.close()});
  const config=join(project,'offline.json');await writeFile(config,JSON.stringify({settings:{'artifacts-dir':join(project,'artifacts')},modules:{k6:{'downloads-disabled':true}},execution:{executor:'k6',scenario:'sample',iterations:1},scenarios:{sample:{requests:[`http://127.0.0.1:${server.address().port}/`]}}}));
  await phase('native k6 loopback',[join(project,'node_modules/@maxoperf/miniperf/dist/cli.js'),'-n',config],{
   cwd:project,env:{...process.env,MINIPERF_K6_PATH:process.env.MINIPERF_NATIVE_K6_BINARY},
  });
  assert.equal(count,1);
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
