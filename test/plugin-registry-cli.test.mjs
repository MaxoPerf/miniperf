// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {generateKeyPairSync,sign} from 'node:crypto';
import {execFileSync,spawnSync} from 'node:child_process';
import {pluginDigest,pluginSignatureFile,pluginTrustEnv} from '../dist/plugin-trust.js';

const cli=resolve('dist/cli.js');
const run=(args,cwd,env={})=>spawnSync(process.execPath,[cli,'plugin',...args],{cwd,encoding:'utf8',
  env:{...process.env,MINIPERF_ALLOW_UNSIGNED_PLUGINS:'1',...env}});
const index={schemaVersion:'1.0.0',generated:'2026-12-20T00:00:00Z',plugins:[
  {name:'checkout-asserts',package:'@acme/checkout-asserts',publisher:'acme',summary:'Assertion hooks for checkout.',kinds:['hooks'],capabilities:[],compatible:'^0.1.0',deprecated:false},
  {name:'grid-reporter',package:'grid-reporter',publisher:'acme',summary:'Reporter for grids.',kinds:['reporters'],capabilities:[],compatible:'^0.1.0',deprecated:false}]};
async function env(t){
  const dir=await mkdtemp(join(tmpdir(),'plugin-cli-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const {publicKey,privateKey}=generateKeyPairSync('ed25519');
  const keyFile=join(dir,'key.pem');await writeFile(keyFile,publicKey.export({type:'spki',format:'pem'}));
  const cache=join(dir,'cache');
  return {dir,privateKey,cache,vars:{XDG_CACHE_HOME:cache,[pluginTrustEnv]:keyFile}};
}
async function pkg(root,name,{key,tamper}={}){
  const d=join(root,name);await mkdir(d,{recursive:true});
  await writeFile(join(d,'package.json'),JSON.stringify({name,version:'1.2.3',keywords:['miniperf-plugin'],peerDependencies:{'@maxoperf/miniperf-sdk':'^0.1.0'}}));
  await writeFile(join(d,'index.js'),'export default {};\n');
  if(key)await writeFile(join(d,pluginSignatureFile),JSON.stringify({signature:sign(null,await pluginDigest(d),key).toString('base64')}));
  if(tamper)await writeFile(join(d,'index.js'),'export default {tampered:1};\n');
  return d;
}
const seedCache=async e=>{await mkdir(join(e.cache,'miniperf','plugin-registry'),{recursive:true});
  await writeFile(join(e.cache,'miniperf','plugin-registry','index.json'),JSON.stringify(index));};

// feature: commands/plugin
test('search matches name and summary case-insensitively, and --kind filters',async t=>{
  const e=await env(t);await seedCache(e);
  const r=run(['search','CHECKOUT','--offline'],e.dir,e.vars);
  assert.equal(r.status,0,r.stderr);assert.match(r.stdout,/checkout-asserts/);assert.doesNotMatch(r.stdout,/grid-reporter/);
  const k=JSON.parse(run(['search','','--kind','reporters','--offline','--json'],e.dir,e.vars).stdout);
  assert.deepEqual(k.map(p=>p.name),['grid-reporter']);
});
test('search --offline with no cache fails clearly',async t=>{
  const e=await env(t);
  const r=run(['search','x','--offline'],e.dir,e.vars);
  assert.notEqual(r.status,0);assert.match(r.stderr,/no cached plugin registry/i);
});
test('list with no plugins prints a notice, --json prints []',async t=>{
  const e=await env(t);
  const r=run(['list'],e.dir,e.vars);assert.equal(r.status,0);assert.match(r.stdout,/No plugins installed/);
  assert.deepEqual(JSON.parse(run(['list','--json'],e.dir,e.vars).stdout),[]);
});
test('list reports signed and unsigned installed plugins',async t=>{
  const e=await env(t),nm=join(e.dir,'node_modules');
  await pkg(nm,'signed-one',{key:e.privateKey});await pkg(nm,'unsigned-one');
  await mkdir(join(nm,'plain'),{recursive:true});await writeFile(join(nm,'plain','package.json'),'{"name":"plain","version":"1.0.0"}');
  const out=JSON.parse(run(['list','--json'],e.dir,e.vars).stdout);
  assert.deepEqual(out.map(p=>[p.name,p.version,p.sdkVersion,p.signed]),[['signed-one','1.2.3','^0.1.0',true],['unsigned-one','1.2.3','^0.1.0',false]]);
});
test('verify accepts a signed directory and tarball',async t=>{
  const e=await env(t),d=await pkg(join(e.dir,'src'),'package',{key:e.privateKey});
  assert.equal(run(['verify',d],e.dir,e.vars).status,0);
  const tgz=join(e.dir,'p.tgz');execFileSync('tar',['-czf',tgz,'-C',join(e.dir,'src'),'package']);
  const r=run(['verify',tgz],e.dir,e.vars);assert.equal(r.status,0,r.stderr);
});
test('verify rejects unsigned and tampered packages with the trust message',async t=>{
  const e=await env(t);
  const u=await pkg(join(e.dir,'u'),'package');
  const ru=run(['verify',u],e.dir,e.vars);assert.notEqual(ru.status,0);assert.match(ru.stderr,/is unsigned/);
  const x=await pkg(join(e.dir,'x'),'package',{key:e.privateKey,tamper:true});
  const rx=run(['verify',x],e.dir,e.vars);assert.notEqual(rx.status,0);assert.match(rx.stderr,/does not match any trusted key or its contents changed/);
});
