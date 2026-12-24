// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {generateKeyPairSync,sign} from 'node:crypto';
import {loadPlugins} from '../dist/plugins.js';
import {allowUnsignedEnv,builtinRootKeys,pluginDigest,pluginSignatureFile,pluginTrustEnv,resolvePluginTrust} from '../dist/plugin-trust.js';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

// The suite exercises the default policy: unsigned plugins are refused unless a test opts in.
delete process.env[allowUnsignedEnv];

const source=marker=>`import {writeFileSync} from 'node:fs';
writeFileSync(${JSON.stringify(marker)},'executed');
export default {manifest:{id:'sg',packageVersion:'1.0.0',sdkVersion:'^0.1.0',configSchema:{type:'object'},hooks:[],sampleKinds:[],controls:[],capabilities:[]},
contributions:{hooks:{h:{events:['beforeRun'],run(){}}}}};`;
async function plugin(t){
  const dir=await mkdtemp(join(tmpdir(),'miniperf-signing-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const pkg=join(dir,'node_modules','signed-plugin'),marker=join(dir,'marker');
  await mkdir(pkg,{recursive:true});
  await writeFile(join(pkg,'package.json'),JSON.stringify({name:'signed-plugin',version:'1.0.0',type:'module',exports:'./index.js'}));
  await writeFile(join(pkg,'index.js'),source(marker));
  return {dir,pkg,marker};
}
const keys=()=>{const {publicKey,privateKey}=generateKeyPairSync('ed25519');return {publicKey,privateKey,pem:publicKey.export({type:'spki',format:'pem'})};};
const signPackage=async(pkg,privateKey)=>writeFile(join(pkg,pluginSignatureFile),JSON.stringify({signature:sign(null,await pluginDigest(pkg),privateKey).toString('base64')}));
const load=(dir,trust)=>loadPlugins({projectDir:dir,packages:['signed-plugin'],capabilities:[],trust});
const executed=marker=>readFile(marker,'utf8').then(()=>true,()=>false);

test('a plugin signed by a trusted key loads',async t=>{
  const {dir,pkg}=await plugin(t),k=keys();
  await signPackage(pkg,k.privateKey);
  const {resolved,registry}=await load(dir,{publicKeys:[k.pem]});
  assert.equal(resolved[0].id,'sg');assert.ok(registry.hooks.has('sg:h'));
});
test('a missing signature is rejected before any plugin code runs',async t=>{
  const {dir,marker}=await plugin(t);
  await assert.rejects(load(dir,{publicKeys:[keys().pem]}),/unsigned/);
  assert.equal(await executed(marker),false);
});
test('a signature from an untrusted key is rejected',async t=>{
  const {dir,pkg,marker}=await plugin(t);
  await signPackage(pkg,keys().privateKey);
  await assert.rejects(load(dir,{publicKeys:[keys().pem]}),/does not match any trusted key/);
  assert.equal(await executed(marker),false);
});
test('a package changed after signing is rejected',async t=>{
  const {dir,pkg,marker}=await plugin(t),k=keys();
  await signPackage(pkg,k.privateKey);
  await writeFile(join(pkg,'index.js'),source(marker)+'\n// tampered');
  await assert.rejects(load(dir,{publicKeys:[k.pem]}),/does not match any trusted key/);
  assert.equal(await executed(marker),false);
});
test('a malformed signature file is rejected',async t=>{
  const {dir,pkg}=await plugin(t);
  await writeFile(join(pkg,pluginSignatureFile),'not json');
  await assert.rejects(load(dir,{publicKeys:[keys().pem]}),/malformed/);
});
// covers: plugin signing trust policy
test('an unsigned plugin is refused by default and before any plugin code runs',async t=>{
  const {dir,marker}=await plugin(t);
  await assert.rejects(load(dir),/unsigned.*--allow-unsigned-plugin/);
  assert.equal(await executed(marker),false);
});
test('explicit opt-in allows an unsigned plugin (option, config and environment)',async t=>{
  const {dir}=await plugin(t);
  assert.equal((await load(dir,{publicKeys:[],allowUnsigned:true})).resolved.length,1);
  const viaConfig=await loadPlugins({projectDir:dir,packages:['signed-plugin'],capabilities:[],settings:{pluginTrust:{allowUnsigned:true}}});
  assert.equal(viaConfig.resolved.length,1);
  process.env[allowUnsignedEnv]='1';
  t.after(()=>{delete process.env[allowUnsignedEnv];});
  assert.equal((await load(dir)).resolved.length,1);
});
test('user keys from config (inline PEM or file) and the environment verify signed plugins',async t=>{
  const {dir,pkg}=await plugin(t),k=keys();
  await signPackage(pkg,k.privateKey);
  const inline=await loadPlugins({projectDir:dir,packages:['signed-plugin'],capabilities:[],settings:{pluginTrust:{keys:[k.pem]}}});
  assert.equal(inline.resolved.length,1);
  await writeFile(join(dir,'trusted.pem'),k.pem);
  const byFile=await resolvePluginTrust({pluginTrust:{keys:[join(dir,'trusted.pem')]}},{},[]);
  assert.deepEqual(byFile.publicKeys,[k.pem]);
  const byEnv=await resolvePluginTrust(undefined,{[pluginTrustEnv]:join(dir,'trusted.pem')},[]);
  assert.deepEqual(byEnv.publicKeys,[k.pem]);
  await assert.rejects(resolvePluginTrust({pluginTrust:{keys:'x'}}),/pluginTrust\.keys/);
});
test('a tampered signed plugin is still rejected when unsigned plugins are allowed',async t=>{
  const {dir,pkg,marker}=await plugin(t),k=keys();
  await signPackage(pkg,k.privateKey);
  await writeFile(join(pkg,'index.js'),source(marker)+'\n// tampered');
  await assert.rejects(load(dir,{publicKeys:[k.pem],allowUnsigned:true}),/does not match any trusted key/);
  assert.equal(await executed(marker),false);
});
test('the built-in public key loads from the package and missing files install no trust',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'miniperf-root-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  assert.deepEqual(builtinRootKeys(),[await readFile('keys/maxoperf-plugin-root.pub.pem','utf8')]);
  assert.deepEqual(builtinRootKeys(join(dir,'missing.pem')),[]);
  const k=keys();await writeFile(join(dir,'root.pem'),k.pem);
  assert.deepEqual(builtinRootKeys(join(dir,'root.pem')),[k.pem]);
  const {pkg,dir:project}=await plugin(t);
  await signPackage(pkg,k.privateKey);
  assert.equal((await load(project,{publicKeys:builtinRootKeys(join(dir,'root.pem'))})).resolved.length,1);
});
test('the key generator writes only the public key into the repo and refuses a private key inside it',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'miniperf-keygen-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const script=join(process.cwd(),'scripts','generate-plugin-root-key.mjs');
  await assert.rejects(promisify(execFile)(process.execPath,[script,join(process.cwd(),'inside.key')]),/inside the repository/);
  // Run a copy so its "repository" is the scratch directory.
  const fake=join(dir,'repo','scripts');await mkdir(fake,{recursive:true});
  await writeFile(join(fake,'g.mjs'),await readFile(script));
  const privatePath=join(dir,'private.key');
  await promisify(execFile)(process.execPath,[join(fake,'g.mjs'),privatePath]);
  const pub=await readFile(join(dir,'repo','keys','maxoperf-plugin-root.pub.pem'),'utf8');
  assert.match(pub,/BEGIN PUBLIC KEY/);
  assert.match(await readFile(privatePath,'utf8'),/BEGIN PRIVATE KEY/);
  await assert.rejects(promisify(execFile)(process.execPath,[join(fake,'g.mjs'),join(dir,'again.key')]),/already exists/);
});
