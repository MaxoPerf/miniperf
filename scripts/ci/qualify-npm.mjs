// Exercise normal npm package resolution before the first public release.
import {createServer} from 'node:http';
import {createHash} from 'node:crypto';
import {execFile,execFileSync} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {tmpdir} from 'node:os';
import assert from 'node:assert/strict';

const {version}=JSON.parse(readFileSync('package.json'));
const tarball=readFileSync('release/miniperf-'+version+'.tgz');
const manifest=JSON.parse(execFileSync('tar',['-xzOf','-','package/package.json'],{input:tarball}));
assert.equal(manifest.name,'miniperf');
assert.equal(manifest.version,version);
const integrity='sha512-'+createHash('sha512').update(tarball).digest('base64');
const example=resolve('examples/journey/miniperf.yaml');
const cwd=mkdtempSync(join(tmpdir(),'mini-npm-'));
let registry;
const server=createServer((req,res)=>{
  if(req.url==='/miniperf'){
    res.setHeader('content-type','application/json');
    res.end(JSON.stringify({name:'miniperf','dist-tags':{latest:version},versions:{
      [version]:{...manifest,dist:{tarball:registry+'/cli.tgz',integrity}},
    }}));
  } else if(req.url==='/cli.tgz') res.end(tarball);
  else if(req.url.toLowerCase().includes('miniperf-sdk')) res.writeHead(404).end();
  else res.writeHead(302,{location:'https://registry.npmjs.org'+req.url}).end();
});
try{
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  registry='http://127.0.0.1:'+server.address().port;
  const env={...process.env,npm_config_registry:registry,npm_config_cache:join(cwd,'cache'),
    npm_config_audit:'false',npm_config_fund:'false',npm_config_fetch_retries:'1',npm_config_yes:'true'};
  const run=async(cmd,...args)=>(await promisify(execFile)(cmd,args,{cwd,env,timeout:120000})).stdout.trim();
  assert.equal(await run('npx','miniperf','--version'),'miniperf '+version);
  assert.match(await run('npx','miniperf','plan',example,'--json'),/reserve/);
  const prefix=join(cwd,'prefix');
  await run('npm','install','-g','--prefix',prefix,'miniperf');
  env.PATH=join(prefix,'bin')+':'+env.PATH;
  assert.equal(await run('miniperf','--version'),'miniperf '+version);
  assert.match(await run('miniperf','plan',example,'--json'),/reserve/);
  console.log('Passed npx, global install and offline plan for miniperf '+version);
}finally{
  server.close();
  server.closeAllConnections();
  rmSync(cwd,{recursive:true,force:true});
}
