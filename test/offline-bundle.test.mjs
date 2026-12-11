import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync, spawnSync, spawn } from 'node:child_process';
const script=resolve('scripts/offline-bundle.mjs');
test('creates verified offline package bundle and installs in a clean project', {timeout:180000, skip:!((process.platform === 'win32' && process.arch === 'x64') || (['linux','darwin'].includes(process.platform) && ['x64','arm64'].includes(process.arch))) && 'Unsupported offline bundle platform'}, async t=>{
 const dir=await mkdtemp(join(tmpdir(),'offline-bundle-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const bundle=join(dir,'bundle'),project=join(dir,'restored project & sdk'),sourceTools=join(dir,'source-tools'),restoredTools=join(dir,'restored-tools');await mkdir(project);await mkdir(sourceTools);await writeFile(join(sourceTools,'cache-entry'),'cached bytes');
 await writeFile(join(project,'package.json'),JSON.stringify({name:'offline-consumer',version:'1.0.0',private:true}));
 execFileSync(process.execPath,[script,'create',bundle,'--tool-cache',sourceTools],{cwd:resolve('.'),stdio:'pipe'});
 execFileSync(process.execPath,[join(bundle,'install.mjs'),'install',bundle,project,'--tool-cache',restoredTools],{cwd:dir,stdio:'pipe',env:{...process.env,npm_config_registry:'http://127.0.0.1:9'}});
 const result=execFileSync(process.execPath,[join(project,'node_modules/@maxoperf/miniperf/dist/cli.js'),'--version'],{cwd:project,encoding:'utf8'});
 assert.match(result,/miniperf 0\.1\.0/);
 assert.equal(await readFile(join(restoredTools,'cache-entry'),'utf8'),'cached bytes');
 if(process.env.MINIPERF_NATIVE_K6_BINARY) {
  const {createServer}=await import('node:http');const {once}=await import('node:events');let count=0;
  const server=createServer((_,response)=>{count++;response.end('ok')});server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>{server.closeAllConnections();server.close()});
  const config=join(project,'offline.json');await writeFile(config,JSON.stringify({settings:{'artifacts-dir':join(project,'artifacts')},modules:{k6:{'downloads-disabled':true}},execution:{executor:'k6',scenario:'sample',iterations:1},scenarios:{sample:{requests:[`http://127.0.0.1:${server.address().port}/`]}}}));
  const child=spawn(process.execPath,[join(project,'node_modules/@maxoperf/miniperf/dist/cli.js'),'-n',config],{cwd:project,env:{...process.env,MINIPERF_K6_PATH:process.env.MINIPERF_NATIVE_K6_BINARY},stdio:['ignore','pipe','pipe']});
  let output='';child.stdout.on('data',data=>{output+=data});child.stderr.on('data',data=>{output+=data});const [code]=await once(child,'close');assert.equal(code,0,output);assert.equal(count,1);
 }

 const manifest=JSON.parse(await readFile(join(bundle,'manifest.json'),'utf8'));
 assert.ok(manifest.files.some(file=>file.path.endsWith('.tgz')));
 const file=manifest.files.find(file=>file.path.endsWith('.tgz'));await writeFile(join(bundle,file.path),'corrupt');
 const second=spawnSync(process.execPath,[join(bundle,'install.mjs'),'install',bundle,project],{cwd:dir,encoding:'utf8'});
 assert.notEqual(second.status,0);assert.match(second.stderr,/digest|integrity/i);
});

test('native qualification fails when required fixture paths are absent',()=>{
 const env={...process.env};for(const key of Object.keys(env))if(key.startsWith('MINIPERF_') || key==='NODE_PATH')delete env[key];
 const result=spawnSync(process.execPath,[resolve('scripts/qualify-native.mjs')],{cwd:resolve('.'),env,encoding:'utf8'});
 assert.notEqual(result.status,0);assert.match(result.stderr,/Required native qualification variable|currently supports Linux/);
});
