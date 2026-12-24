// tier: unit
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {defaultConfigLayers} from '../dist/arguments.js';
import {compileConfig,packageDefaultsIndex} from '../dist/index.js';

async function fixture(t) {
  const root=await mkdtemp(join(tmpdir(),'miniperf-defaults-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const projectDir=join(root,'project'), systemDir=join(root,'system');
  await mkdir(projectDir); await mkdir(systemDir);
  return {root,projectDir,systemDir,homeDir:root};
}

async function pkg(directory, members) {
  await mkdir(directory,{recursive:true});
  await writeFile(join(directory,'package.json'),'{"name":"provider","version":"1.0.0","main":"index.js"}');
  await writeFile(join(directory,'index.js'),"throw new Error('Package entrypoint must not run');");
  await writeFile(join(directory,packageDefaultsIndex),JSON.stringify(members));
  return directory;
}

test('discovered documents merge by basename on either side of the bundled defaults',async t=>{
  const opts=await fixture(t);
  const local=await pkg(join(opts.root,'workspace'),['nested/30-team.yml','02-early.yml','10-base-config.yml']);
  await mkdir(join(local,'nested'));
  await writeFile(join(local,'02-early.yml'),'order: [early]\nlevel: early\n');
  await writeFile(join(local,'10-base-config.yml'),'order: [package-tie]\n');
  await writeFile(join(local,'nested/30-team.yml'),'order: [late]\n');
  await writeFile(join(opts.systemDir,'10-base-config.yml'),'order: [system-tie]\n');
  const scope=join(opts.projectDir,'node_modules','@company');
  await mkdir(scope,{recursive:true});
  await symlink(local,join(scope,'defaults'),'junction');
  const {before,after}=defaultConfigLayers(opts);
  const result=await compileConfig([],{defaults:{order:['bundled'],level:'bundled'},baseFilesBeforeDefaults:before,baseFiles:after});
  assert.deepEqual(result.config.order,['early','system-tie','bundled','package-tie','late']);
  assert.equal(result.config.level,'bundled');
  assert.equal(result.merged.order,undefined);
});

test('nearest package shadows older installs and malformed indexes contribute no defaults',async t=>{
  const opts=await fixture(t);
  await pkg(join(opts.root,'node_modules','provider'),['missing.yml']);
  const local=await pkg(join(opts.projectDir,'node_modules','provider'),[]);
  for (const invalid of ['[','{}','null']) {
    await writeFile(join(local,packageDefaultsIndex),invalid);
    assert.deepEqual(defaultConfigLayers(opts),{before:[],after:[],personal:null});
  }
  await writeFile(join(local,'20-first.yml'),'marker: yes\n');
  await writeFile(join(local,packageDefaultsIndex),JSON.stringify(['20-first.yml',null,'missing.yml']));
  assert.deepEqual(defaultConfigLayers(opts).after,[join(local,'20-first.yml')]);
  await writeFile(join(local,packageDefaultsIndex),JSON.stringify(['missing.yml']));
  assert.throws(()=>defaultConfigLayers(opts),/missing\.yml/);
  assert.deepEqual(defaultConfigLayers({...opts,noSystemConfigs:true}),{before:[],after:[],personal:null});
});

test('package defaults cannot select an external configuration file',async t=>{
  const opts=await fixture(t);
  const local=await pkg(join(opts.projectDir,'node_modules','provider'),['../outside.yml']);
  assert.throws(()=>defaultConfigLayers(opts),/within its package/);
  await writeFile(join(opts.root,'external.yml'),'external: true\n');
  await symlink(join(opts.root,'external.yml'),join(local,'linked.yml'),'file');
  await writeFile(join(local,packageDefaultsIndex),JSON.stringify(['linked.yml']));
  assert.throws(()=>defaultConfigLayers(opts),/within its package/);
});
