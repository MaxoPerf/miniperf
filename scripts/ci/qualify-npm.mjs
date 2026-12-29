// Exercise normal npm package resolution before staging a public release.
import {parseArgs} from 'node:util';
import {checkRegistryRelease} from './registry-release.mjs';
import {createServer} from 'node:http';
import {createHash} from 'node:crypto';
import {execFile,execFileSync} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {tmpdir} from 'node:os';
import assert from 'node:assert/strict';
import {verifyRuntimeParity} from './runtime-parity.mjs';
import {checkHandoff} from './handoff-check.mjs';

const {version}=JSON.parse(readFileSync('package.json'));
const {values:flags}=parseArgs({options:{
  scoped:{type:'boolean'},candidate:{type:'boolean'},'public-tag':{type:'string'},sha256:{type:'string'},
}});
const scoped=flags.scoped;
const publicTag=flags['public-tag'];
if(publicTag!==undefined){
  assert.ok(scoped&&!flags.candidate&&['candidate','latest'].includes(publicTag),'Use --scoped --public-tag=candidate or latest');
  assert.match(flags.sha256??'',/^[a-f0-9]{64}$/,'Supply the independently reviewed --sha256');
}else{
  assert.ok(flags.sha256===undefined&&(!flags.candidate||scoped),'Expected a scoped candidate or an ordinary local check');
}
const tag=publicTag??(flags.candidate?'candidate':'latest');
const name=scoped?'@maxoperf/miniperf':'miniperf';
const tarball=readFileSync('release/'+(scoped?'maxoperf-':'')+'miniperf-'+version+'.tgz');
const sha256=createHash('sha256').update(tarball).digest('hex');
if(publicTag)assert.equal(sha256,flags.sha256,'Local package differs from the reviewed archive');
const manifest=JSON.parse(execFileSync('tar',['-xzOf','-','package/package.json'],{input:tarball}));
assert.equal(manifest.name,name);
assert.equal(manifest.version,version);
const integrity='sha512-'+createHash('sha512').update(tarball).digest('base64');
const spec=tag==='latest'?name:name+'@candidate';
const archivePath='/'+name+'/-/'+name.split('/').at(-1)+'-'+version+'.tgz';
const example=resolve('examples/api/journey/miniperf.yaml');
const cwd=mkdtempSync(join(tmpdir(),'mini-npm-'));
let registry;
// The consumer below has an environment of its own, so our CI's download cache is named here.
const upstream=process.env.CI_CACHE_LOCAL?process.env.CI_CACHE_LOCAL+'/registry.npmjs.org':'https://registry.npmjs.org';
const hits=[];
const target=createServer((req,res)=>{
  hits.push([req.method,req.url,req.headers['x-fixture']]);
  res.writeHead(req.url==='/item/42'?204:200,{'content-type':'application/json'});
  res.end(JSON.stringify({id:'42'}));
});
const server=createServer((req,res)=>{
  if(decodeURIComponent(req.url)==='/'+name){
    res.setHeader('content-type','application/json');
    res.end(JSON.stringify({name,'dist-tags':{[tag]:version},versions:{
      [version]:{...manifest,dist:{tarball:registry+archivePath,integrity}},
    }}));
  } else if(decodeURIComponent(req.url)===archivePath) res.end(tarball);
  else if(req.url.toLowerCase().includes('miniperf-sdk')) res.writeHead(404).end();
  else res.writeHead(302,{location:upstream+req.url}).end();
});
try{
  if(publicTag) registry='https://registry.npmjs.org';
  else{
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    registry='http://127.0.0.1:'+server.address().port;
  }
  async function verifyTag(){
    const read=async path=>{
      const response=await fetch(path,{redirect:'error',signal:AbortSignal.timeout(30000)});
      assert.equal(response.status,200,'Expected anonymous registry access');
      return response;
    };
    const metadata=await (await read(registry+'/'+name.replace('/','%2f'))).json();
    const url=checkRegistryRelease(metadata,{tag,name,version,integrity,registry});
    const bytes=await (await read(url)).arrayBuffer();
    assert.equal(createHash('sha256').update(Buffer.from(bytes)).digest('hex'),sha256,'Downloaded bytes differ from review');
  }
  await verifyTag();
  // Consumer installs get no publisher credentials, workspace links or user npm settings.
  const env={PATH:process.env.PATH,HOME:cwd,TMPDIR:cwd,MINIPERF_TELEMETRY:'0',npm_config_userconfig:join(cwd,'empty.npmrc'),
    npm_config_registry:registry,npm_config_globalconfig:join(cwd,'empty-global.npmrc'),npm_config_cache:join(cwd,'cache'),
    npm_config_audit:'false',npm_config_fund:'false',npm_config_fetch_retries:'1',npm_config_yes:'true'};
  const run=async(cmd,...args)=>(await promisify(execFile)(cmd,args,{cwd,env,timeout:120000})).stdout.trim();
  assert.equal(await run('npx',spec,'--version'),'miniperf '+version);
  assert.match(await run('npx',spec,'plan',example,'--json'),/reserve/);
  const prefix=join(cwd,'prefix');
  await run('npm','install','-g','--prefix',prefix,spec);
  if(scoped){
    const worker=join(cwd,'worker');
    // Build offline from npm ci's cache, outside the consumer registry and cache.
    await promisify(execFile)(process.execPath,['scripts/locked-runtime.mjs',worker],{timeout:120000});
    const receipt=JSON.parse(readFileSync(join(worker,'runtime.json')));
    assert.equal(receipt.packages[name].integrity,integrity,'Worker installed a different archive');
    assert.equal(receipt.packages[name].sha256,sha256,'Worker archive differs from npm review');
    const parity=verifyRuntimeParity(join(prefix,'lib/node_modules',name),join(worker,'node_modules',name));
    console.log(JSON.stringify({integrity,firstPartySha256:parity}));
  }
  env.PATH=join(prefix,'bin')+':'+env.PATH;
  assert.equal(await run('miniperf','--version'),'miniperf '+version);
  assert.match(await run('miniperf','plan',example,'--json'),/reserve/);
  await new Promise(resolve=>target.listen(0,'127.0.0.1',resolve));
  const origin='http://127.0.0.1:'+target.address().port;
  writeFileSync(join(cwd,'consumer.yaml'),`version: 1
headers:
  X-Fixture: installed
scenarios:
  consumer:
    steps:
      - request:
          url: ${origin}/list
          status: 200
          extract: {item: "$.id"}
      - request:
          url: ${origin}/item/\${item}
          status: 204
`);
  await run('miniperf','run','consumer.yaml','--output','results','--json');
  assert.deepEqual(hits,[['GET','/list','installed'],['GET','/item/42','installed']]);
  await checkHandoff(env);
  if(scoped){
    await run('npm','install','--prefix',cwd,spec);
    const installed=JSON.parse(readFileSync(join(cwd,'package-lock.json'))).packages['node_modules/'+name];
    assert.equal(installed.version,version,'Consumer resolved another version');
    assert.equal(installed.integrity,integrity,'Consumer resolved different package bytes');
    assert.equal(installed.resolved,registry+archivePath,'Consumer resolved a different registry archive');
    await run(process.execPath,'--input-type=module','-e',`
      import '@maxoperf/miniperf';
      import '@maxoperf/miniperf/schemas';
      import {SDK_VERSION} from '@maxoperf/miniperf/sdk';
      if(SDK_VERSION!==${JSON.stringify(manifest.dependencies['@maxoperf/miniperf-sdk'])})throw Error('Incorrect bundled SDK');
    `);
    for(const typescript of [false,true]){
      const plugin=typescript?'measured-plugin':'hello-extension';
      await run('miniperf','sdk','scaffold',plugin,...(typescript?['--typescript']:[]));
      const dir=join(cwd,plugin);
      const pkg=JSON.parse(readFileSync(join(dir,'package.json')));
      assert.deepEqual(Object.keys(pkg.peerDependencies),[name]);
      const inPlugin=async(cmd,...args)=>(await promisify(execFile)(cmd,args,{cwd:dir,env,timeout:120000})).stdout;
      await inPlugin('npm','install','--ignore-scripts');
      if(typescript)await inPlugin('npm','run','build');
      assert.match(await inPlugin('miniperf','sdk','check',typescript?'dist/index.js':'index.js'),/Conformance passed/);
      if(typescript){
        const archive=await inPlugin('npm','pack','--silent','--ignore-scripts');
        await run('npm','install','--prefix',cwd,'--ignore-scripts',join(dir,archive.trim()));
        assert.match(await run('miniperf','sdk','check','node_modules/measured-plugin/dist/index.js'),/Conformance passed/);
        writeFileSync(join(cwd,'hooks.yaml'),readFileSync(resolve('examples/api/journey/sdk-hooks.yaml')));
        await run('miniperf','compile','hooks.yaml');
        const result=await run('miniperf','run','hooks.yaml','--trust-tools','--frozen','--output','plugin-results','--json');
        assert.equal(JSON.parse(result).completed,1);
      }
      console.log('Passed single-package SDK scaffold and check for '+plugin);
    }
  }
  await verifyTag();
  console.log(JSON.stringify({source:publicTag?'public':'loopback',name,tag,version,sha256,integrity}));
  console.log('Passed npx, global install, offline plan and native HTTP replay for '+name+' '+version);
}finally{
  target.close();
  target.closeAllConnections();
  server.close();
  server.closeAllConnections();
  rmSync(cwd,{recursive:true,force:true});
}
