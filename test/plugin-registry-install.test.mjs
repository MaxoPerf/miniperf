// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,rm,writeFile,readFile,access} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {generateKeyPairSync,sign} from 'node:crypto';
import {execFileSync,spawn} from 'node:child_process';
import {pluginDigest,pluginSignatureFile,pluginTrustEnv} from '../dist/plugin-trust.js';

const cli=resolve('dist/cli.js');
const exists=p=>access(p).then(()=>true,()=>false);
const sdk=resolve('packages/sdk');
// Async spawn: the local npm registry lives in this process, so a sync child would deadlock it.
const run=(args,cwd,env,input)=>new Promise(res=>{
  const p=spawn(process.execPath,[cli,'plugin',...args],{cwd,env:{...process.env,MINIPERF_ALLOW_UNSIGNED_PLUGINS:'',...env}});
  let stdout='',stderr='';p.stdout.on('data',d=>stdout+=d);p.stderr.on('data',d=>stderr+=d);
  p.on('close',status=>res({status,stdout,stderr}));p.stdin.end(input??'');
});
async function world(t){
  const dir=await mkdtemp(join(tmpdir(),'plugin-install-'));
  const {publicKey,privateKey}=generateKeyPairSync('ed25519');
  const keyFile=join(dir,'key.pem');await writeFile(keyFile,publicKey.export({type:'spki',format:'pem'}));
  const project=join(dir,'project');await mkdir(project);
  await writeFile(join(project,'package.json'),'{"name":"consumer","version":"1.0.0","private":true}');
  const tarballs=new Map(); // `${name}@${version}` -> file; name -> latest version
  const latest=new Map();
  const server=createServer(async(req,res)=>{
    const url=decodeURIComponent(req.url);
    const pk=url.slice(1);
    if(latest.has(pk)){
      const versions={};
      for(const [k,f] of tarballs)if(k.startsWith(pk+'@'))versions[k.slice(pk.length+1)]={name:pk,version:k.slice(pk.length+1),dist:{tarball:`http://127.0.0.1:${server.address().port}/tb/${encodeURIComponent(k)}`}};
      res.setHeader('content-type','application/json');return res.end(JSON.stringify({name:pk,'dist-tags':{latest:latest.get(pk)},versions}));
    }
    if(url.startsWith('/tb/')&&tarballs.has(url.slice(4)))return res.end(await readFile(tarballs.get(url.slice(4))));
    res.statusCode=404;res.end('{}');
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(async()=>{server.close();await rm(dir,{recursive:true,force:true});});
  const marker=join(dir,'postinstall-ran');
  const w={dir,project,marker,privateKey,
    vars:{[pluginTrustEnv]:keyFile,XDG_CACHE_HOME:join(dir,'cache'),npm_config_registry:`http://127.0.0.1:${server.address().port}`,
      npm_config_cache:join(dir,'npmcache'),MINIPERF_PLUGIN_REGISTRY_URL:'http://127.0.0.1:1/index.json',npm_config_fund:'false',npm_config_audit:'false'},
    async publish(name,version,{caps=[],sign:doSign=true,tamper=false,spec}={}){
      const d=join(dir,'src',`${name}-${version}`.replace('/','_'),'package');await mkdir(d,{recursive:true});
      await writeFile(join(d,'package.json'),JSON.stringify({name,version,main:'index.js',keywords:['miniperf-plugin'],
        scripts:{postinstall:`node -e "require('fs').writeFileSync(${JSON.stringify(marker)},'x')"`},
        miniperfPlugin:{capabilities:caps,optionalCapabilities:[],kinds:['hooks']}}));
      await writeFile(join(d,'index.js'),'export default {};\n');
      if(doSign)await writeFile(join(d,pluginSignatureFile),JSON.stringify({signature:sign(null,await pluginDigest(d),privateKey).toString('base64')}));
      if(tamper)await writeFile(join(d,'index.js'),'export default {tampered:1};\n');
      const out=JSON.parse(execFileSync('npm',['pack','--json','--ignore-scripts','--pack-destination',dir],{cwd:d,encoding:'utf8'}))[0].filename;
      tarballs.set(`${name}@${version}`,join(dir,out));latest.set(name,version);return join(dir,out);
    },
    async seed(...plugins){
      await mkdir(join(dir,'cache','miniperf','plugin-registry'),{recursive:true});
      await writeFile(join(dir,'cache','miniperf','plugin-registry','index.json'),JSON.stringify({schemaVersion:'1.0.0',generated:'2026-12-20T00:00:00Z',plugins}));
    },
    installed:name=>exists(join(project,'node_modules',name,'package.json')),
    version:async name=>JSON.parse(await readFile(join(project,'node_modules',name,'package.json'),'utf8')).version,
  };
  return w;
}
const entry=(o={})=>({name:'chk',package:'chk-plugin',publisher:'acme',summary:'x',kinds:['hooks'],capabilities:[],compatible:'*',deprecated:false,...o});

test('install without --yes (non-interactive) previews, exits 1, runs no lifecycle script, leaves nothing installed',async t=>{
  const w=await world(t);await w.publish('chk-plugin','1.0.0',{caps:['results:read']});await w.seed(entry());
  const r=await run(['install','chk'],w.project,w.vars);
  assert.equal(r.status,1);assert.match(r.stdout,/chk-plugin@1\.0\.0/);assert.match(r.stdout,/results:read/);assert.match(r.stdout,/Would be installed.*--yes/);
  assert.equal(await w.installed('chk-plugin'),false);assert.equal(await exists(w.marker),false);
});
test('install --yes installs a signed plugin, prints preview and settings hint, never runs postinstall',async t=>{
  const w=await world(t);await w.publish('chk-plugin','1.0.0',{caps:['results:read']});await w.seed(entry());
  const r=await run(['install','chk','--yes'],w.project,w.vars);
  assert.equal(r.status,0,r.stderr);assert.match(r.stdout,/results:read/);assert.match(r.stdout,/settings\.plugins/);assert.match(r.stdout,/- chk-plugin/);
  assert.equal(await w.version('chk-plugin'),'1.0.0');assert.equal(await exists(w.marker),false);
});
test('install --yes of an unsigned or tampered package fails, leaves nothing installed and no marker',async t=>{
  const w=await world(t);await w.publish('unsigned-p','1.0.0',{sign:false});await w.publish('tampered-p','1.0.0',{tamper:true});
  for(const name of ['unsigned-p','tampered-p']){
    const r=await run(['install',name,'--yes'],w.project,w.vars);
    assert.notEqual(r.status,0);assert.match(r.stderr,/unsigned|signature/i);
    assert.equal(await w.installed(name),false);
  }
  assert.equal(await exists(w.marker),false);
});
test('install is refused before any npm call when the compatible range fails or the entry is superseded',async t=>{
  const w=await world(t);await w.publish('chk-plugin','1.0.0');
  await w.seed(entry({compatible:'^99.0.0'}),entry({name:'old',package:'old-plugin',supersededBy:'chk'}));
  let r=await run(['install','chk','--yes'],w.project,w.vars);
  assert.notEqual(r.status,0);assert.match(r.stderr,/requires SDK \^99/);assert.equal(await w.installed('chk-plugin'),false);
  r=await run(['install','old','--yes'],w.project,w.vars);
  assert.notEqual(r.status,0);assert.match(r.stderr,/superseded by chk/);
});
test('deprecated-only entry warns but installs',async t=>{
  const w=await world(t);await w.publish('chk-plugin','1.0.0');await w.seed(entry({deprecated:true}));
  const r=await run(['install','chk','--yes'],w.project,w.vars);
  assert.equal(r.status,0,r.stderr);assert.match(r.stderr,/deprecated/i);assert.equal(await w.installed('chk-plugin'),true);
});
test('install --file previews and installs a local tarball',async t=>{
  const w=await world(t);const file=await w.publish('local-p','2.0.0',{caps:['mcp:read']});
  const r=await run(['install','--file',file,'--yes'],w.project,w.vars);
  assert.equal(r.status,0,r.stderr);assert.match(r.stdout,/mcp:read/);assert.equal(await w.version('local-p'),'2.0.0');
});
test('update: same capabilities needs no consent; added capability declines without --yes and keeps the old version',async t=>{
  const w=await world(t);await w.publish('chk-plugin','1.0.0',{caps:['results:read']});await w.seed(entry());
  assert.equal((await run(['install','chk','--yes'],w.project,w.vars)).status,0);
  await w.publish('chk-plugin','1.1.0',{caps:['results:read']});
  let r=await run(['update','chk'],w.project,w.vars);
  assert.equal(r.status,0,r.stderr);assert.equal(await w.version('chk-plugin'),'1.1.0');
  await w.publish('chk-plugin','2.0.0',{caps:['results:read','mcp:read']});
  r=await run(['update','chk'],w.project,w.vars);
  assert.equal(r.status,1);assert.match(r.stdout+r.stderr,/mcp:read/);assert.equal(await w.version('chk-plugin'),'1.1.0');
  r=await run(['update','chk','--yes'],w.project,w.vars);
  assert.equal(r.status,0,r.stderr);assert.equal(await w.version('chk-plugin'),'2.0.0');assert.equal(await exists(w.marker),false);
});
test('update to an unsigned release rolls back to the exact previous version',async t=>{
  const w=await world(t);await w.publish('chk-plugin','1.0.0');await w.seed(entry());
  await run(['install','chk','--yes'],w.project,w.vars);
  await w.publish('chk-plugin','1.5.0',{sign:false});
  const r=await run(['update','chk','--yes'],w.project,w.vars);
  assert.notEqual(r.status,0);assert.equal(await w.version('chk-plugin'),'1.0.0');
});
test('remove uninstalls and reminds about dangling settings.plugins',async t=>{
  const w=await world(t);await w.publish('chk-plugin','1.0.0');await w.seed(entry());
  await run(['install','chk','--yes'],w.project,w.vars);
  const r=await run(['remove','chk'],w.project,w.vars);
  assert.equal(r.status,0,r.stderr);assert.match(r.stdout,/settings\.plugins/);assert.match(r.stdout,/chk-plugin/);
  assert.equal(await w.installed('chk-plugin'),false);
});
test('every npm install/uninstall issued by the implementation carries --ignore-scripts',async()=>{
  const src=await readFile('src/plugin-registry.ts','utf8');
  const calls=[...src.matchAll(/npm\(\[\s*'(install|uninstall)'[^\]]*\]/g)].map(m=>m[0]);
  assert.ok(calls.length>=3);for(const c of calls)assert.match(c,/--ignore-scripts/);
});
