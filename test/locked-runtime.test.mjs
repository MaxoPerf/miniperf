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

test('offline runtime installs the packed CLI and SDK with only pinned production dependencies',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'locked-runtime-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const target=join(dir,'private worker');
  const install=()=>run(process.execPath,[script,target],{env:{...process.env,npm_config_registry:'http://127.0.0.1:9'}});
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
    else if(!pkg.optional) assert.equal(installed.packages[path].integrity,pkg.integrity,path);
  }
  for(const key of ['@maxoperf/miniperf','@maxoperf/miniperf-sdk']){
    const {file,integrity}=receipt.packages[key];
    assert.equal('sha512-'+createHash('sha512').update(await readFile(join(target,file))).digest('base64'),integrity);
    assert.equal(installed.packages['node_modules/'+key].integrity,integrity);
  }
  await run(process.execPath,['node_modules/@maxoperf/miniperf/dist/cli.js','--help'],{cwd:target});
  await writeFile(join(target,'keep'),'unrelated');
  await assert.rejects(install(),/EEXIST/);
  assert.equal(await readFile(join(target,'keep'),'utf8'),'unrelated');
});
