// Exercise normal npm package resolution before staging a public release.
import {createServer} from 'node:http';
import {createHash} from 'node:crypto';
import {execFile,execFileSync} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {tmpdir} from 'node:os';
import assert from 'node:assert/strict';
import {verifyRuntimeParity} from './runtime-parity.mjs';

const {version}=JSON.parse(readFileSync('package.json'));
const scoped=process.argv.includes('--scoped');
const name=scoped?'@maxoperf/miniperf':'miniperf';
const tarball=readFileSync('release/'+(scoped?'maxoperf-':'')+'miniperf-'+version+'.tgz');
const manifest=JSON.parse(execFileSync('tar',['-xzOf','-','package/package.json'],{input:tarball}));
assert.equal(manifest.name,name);
assert.equal(manifest.version,version);
const integrity='sha512-'+createHash('sha512').update(tarball).digest('base64');
const example=resolve('examples/journey/miniperf.yaml');
const cwd=mkdtempSync(join(tmpdir(),'mini-npm-'));
let registry;
const hits=[];
const target=createServer((req,res)=>{
  hits.push([req.method,req.url,req.headers['x-fixture']]);
  res.writeHead(req.url==='/item/42'?204:200,{'content-type':'application/json'});
  res.end(JSON.stringify({id:'42'}));
});
const server=createServer((req,res)=>{
  if(decodeURIComponent(req.url)==='/'+name){
    res.setHeader('content-type','application/json');
    res.end(JSON.stringify({name,'dist-tags':{latest:version},versions:{
      [version]:{...manifest,dist:{tarball:registry+'/cli.tgz',integrity}},
    }}));
  } else if(req.url==='/cli.tgz') res.end(tarball);
  else if(req.url.toLowerCase().includes('miniperf-sdk')) res.writeHead(404).end();
  else res.writeHead(302,{location:'https://registry.npmjs.org'+req.url}).end();
});
try{
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  registry='http://127.0.0.1:'+server.address().port;
  // Consumer installs get no publisher credentials, workspace links or user npm settings.
  const env={PATH:process.env.PATH,HOME:cwd,TMPDIR:cwd,npm_config_userconfig:join(cwd,'empty.npmrc'),
    npm_config_registry:registry,npm_config_cache:join(cwd,'cache'),
    npm_config_audit:'false',npm_config_fund:'false',npm_config_fetch_retries:'1',npm_config_yes:'true'};
  const run=async(cmd,...args)=>(await promisify(execFile)(cmd,args,{cwd,env,timeout:120000})).stdout.trim();
  assert.equal(await run('npx',name,'--version'),'miniperf '+version);
  assert.match(await run('npx',name,'plan',example,'--json'),/reserve/);
  const prefix=join(cwd,'prefix');
  await run('npm','install','-g','--prefix',prefix,name);
  if(scoped){
    const worker=join(cwd,'worker');
    // Build offline from npm ci's cache, outside the consumer registry and cache.
    await promisify(execFile)(process.execPath,['scripts/locked-runtime.mjs',worker],{timeout:120000});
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
  if(scoped){
    await run('npm','install','--prefix',cwd,name);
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
        writeFileSync(join(cwd,'hooks.yaml'),readFileSync(resolve('examples/journey/sdk-hooks.yaml')));
        await run('miniperf','compile','hooks.yaml');
        const result=await run('miniperf','run','hooks.yaml','--trust-tools','--frozen','--output','plugin-results','--json');
        assert.equal(JSON.parse(result).completed,1);
      }
      console.log('Passed single-package SDK scaffold and check for '+plugin);
    }
  }
  console.log('Passed npx, global install, offline plan and native HTTP replay for '+name+' '+version);
}finally{
  target.close();
  target.closeAllConnections();
  server.close();
  server.closeAllConnections();
  rmSync(cwd,{recursive:true,force:true});
}
