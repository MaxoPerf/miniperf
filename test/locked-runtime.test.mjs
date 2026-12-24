// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createHash} from 'node:crypto';

const run=promisify(execFile);
const json=async path=>JSON.parse(await readFile(path,'utf8'));
const script=resolve('scripts/locked-runtime.mjs');

// The registry is deliberately unreachable: the workflow-level npm fetch retries would turn a refused connection into minutes of backoff.
const deadRegistry=()=>{const env={...process.env};for(const key of Object.keys(env))if(/^npm_config_fetch_retr/i.test(key))delete env[key];return {...env,npm_config_registry:'http://127.0.0.1:9',npm_config_fetch_retries:'0'};};
test('offline runtime installs the packed CLI and SDK with only pinned production dependencies',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'locked-runtime-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const target=join(dir,'private worker');
  const install=()=>run(process.execPath,[script,target],{env:deadRegistry()});
  await install();
  if(process.platform!=='win32') {
    const {stat}=await import('node:fs/promises');
    for(const file of ['runtime.json','package-lock.json','node_modules/@maxoperf/miniperf/dist/cli.js'])
      assert.equal((await stat(join(target,file))).mode & 0o022,0,file);
  }
  const receipt=await json(join(target,'runtime.json'));
  const source=await json('package-lock.json');
  const installed=await json(join(target,'node_modules','.package-lock.json'));
  for(const [path,pkg] of Object.entries(source.packages)){
    if(!path.startsWith('node_modules/') || pkg.link) continue;
    if(pkg.dev) assert.equal(installed.packages[path],undefined,path);
    else if(!pkg.optional){
      const nested=installed.packages['node_modules/@maxoperf/miniperf/'+path];
      if(!installed.packages[path] && nested?.inBundle) assert.equal(nested.version,pkg.version,path);
      else assert.equal(installed.packages[path].integrity,pkg.integrity,path);
    }
  }
  assert.deepEqual(Object.keys(receipt.packages),['@maxoperf/miniperf']);
  const cli='node_modules/@maxoperf/miniperf';
  const sdk=cli+'/node_modules/@maxoperf/miniperf-sdk';
  assert.equal(installed.packages[sdk].inBundle,true);
  assert.equal(installed.packages[sdk].version,source.packages['packages/sdk'].version);
  assert.equal(installed.packages['node_modules/@maxoperf/miniperf-sdk'],undefined);
  await run(process.execPath,['--input-type=module','-e',"import {SDK_VERSION} from '@maxoperf/miniperf/sdk'; if(!SDK_VERSION) process.exit(1)"],{cwd:target});
  for(const key of Object.keys(receipt.packages)){
    const {file,integrity,sha256}=receipt.packages[key];
    assert.equal(createHash("sha256").update(await readFile(join(target,file))).digest("hex"),sha256);
    assert.equal('sha512-'+createHash('sha512').update(await readFile(join(target,file))).digest('base64'),integrity);
    assert.equal(installed.packages['node_modules/'+key].integrity,integrity);
  }
  await run(process.execPath,['node_modules/@maxoperf/miniperf/dist/cli.js','--help'],{cwd:target});
  // Check the same installed package boundary as the desktop release gate.
  // A separately installed SDK must never make this proof pass.
  const check=()=>run(process.execPath,[resolve('scripts/ci/desktop-bundle.mjs'),
    receipt.packages['@maxoperf/miniperf'].file],{cwd:target});
  await check();
  const lock=join(target,'package-lock.json');
  const altered=await json(lock);
  altered.packages[cli].integrity='sha512-invalid';
  await writeFile(lock,JSON.stringify(altered));
  await assert.rejects(check(),error=>/different CLI archive/.test(error.stderr));
  altered.packages[cli].integrity=receipt.packages['@maxoperf/miniperf'].integrity;
  altered.packages['node_modules/@maxoperf/miniperf-sdk']=altered.packages[sdk];
  await writeFile(lock,JSON.stringify(altered));
  await assert.rejects(check(),error=>/separate SDK/.test(error.stderr));
  delete altered.packages['node_modules/@maxoperf/miniperf-sdk'];
  delete altered.packages[sdk].inBundle;
  await writeFile(lock,JSON.stringify(altered));
  await assert.rejects(check(),error=>/SDK is not bundled/.test(error.stderr));
  await writeFile(join(target,'keep'),'unrelated');
  await assert.rejects(install(),/EEXIST/);
  assert.equal(await readFile(join(target,'keep'),'utf8'),'unrelated');
});
