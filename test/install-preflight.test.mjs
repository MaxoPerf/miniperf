// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const exec = promisify(execFile);
const check = { include:['probe:helper'], offline:true };
const shell = {
  module:'shellexec', prepare:'echo prepare >> calls', startup:'echo startup >> calls',
  shutdown:'echo shutdown >> calls', 'post-process':'echo finalizer >> calls',
};

async function exercise(t, args, patch, expectedExit, expectedCalls) {
  const dir = await mkdtemp(join(tmpdir(), 'install-preflight-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const pkg = join(dir, 'node_modules', 'preflight-probe');
  await mkdir(pkg, {recursive:true});
  await writeFile(join(pkg, 'package.json'), JSON.stringify({name:'preflight-probe', version:'1.0.0', type:'module'}));
  await writeFile(join(pkg, 'index.js'), `import { appendFileSync } from 'node:fs';
const record = value => appendFileSync('calls', value + '\\n');
const moduleFor = kind => ({ create() {
  record('create-' + kind);
  return { prepare(){record('prepare-' + kind);}, startup(){record('start-' + kind);}, check(){return true;} };
}});
export default {
  manifest:{id:'probe', packageVersion:'1.0.0', sdkVersion:'^0.1.0', configSchema:{type:'object'},
    hooks:[], sampleKinds:[], controls:[], capabilities:[]},
  contributions:{
    installers:{
      helper:{install(_config, ctx){record('installer-' + ctx.offline);}},
      fail:{install(){record('failed-installer'); throw Error('missing fixture');}},
    },
    services:{setup:moduleFor('service')},
    executors:{test:moduleFor('executor')},
    provisioners:{host:moduleFor('provider')},
    reporters:{report:{flush(){record('flush');}}},
  },
};`);
  await writeFile(join(dir, 'calls'), '');
  await writeFile(join(dir, 'project.json'), JSON.stringify({
    settings:{artifactsDir:'out', plugins:['preflight-probe'],pluginTrust:{allowUnsigned:true}},
    modules:{'install-checker':check},
    execution:[{executor:'probe:test', scenario:{script:'test.file'}}],
    services:[shell,'probe:setup'], reporting:['probe:report'],
    ...patch,
  }));
  const result = await exec(process.execPath, [cli, ...args, 'project.json'], {
    cwd:dir, timeout:15000, signal:t.signal, env:{...process.env, HOME:dir, USERPROFILE:dir},
  }).then(output => ({...output,code:0}), error => error);
  const logs = result.stdout + result.stderr;
  const calls = (await readFile(join(dir, 'calls'), 'utf8')).split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  assert.deepEqual(calls, expectedCalls, logs);
  assert.equal(result.code, expectedExit, logs);
  return logs;
}

// feature: modules/install-checker
test('--install-tools runs only the installer even after shell and plugin services', async t => {
  await exercise(t, ['--install-tools'], {}, 0, ['installer-true']);
});

// feature: modules/install-checker
test('install-checker class aliases run once per active alias and stop on failed checks', async t => {
  const alias = {class:'vendor.modules.services.InstallChecker', ...check};
  const logs = await exercise(t, ['-n'], {
    modules:{verify:alias, broken:{...alias, include:['probe:fail']}},
    services:['verify', shell, 'verify', 'broken'], provisioning:'probe:host',
  }, 1, ['installer-true','failed-installer']);
  assert.match(logs, /missing fixture/);
});

// feature: modules/install-checker pluginContributions/installers
test('a failed tool check skips service preparation, reporters and workload creation', async t => {
  const logs = await exercise(t, ['-install-tools'], {
    modules:{'install-checker':{...check, include:['probe:fail']}},
  }, 1, ['failed-installer']);
  assert.match(logs, /missing fixture/);
});

test('lint with install-tools runs neither the workload nor the installer', async t => {
  await exercise(t, ['--install-tools','--lint'], {}, 0, []);
});

test('an override cannot turn --install-tools into a workload launch', async t => {
  const logs = await exercise(t, ['--install-tools','-o','services=[]'], {}, 1, []);
  assert.match(logs, /install-tools requires an active install-checker/);
});

test('an excluded checker cannot turn -install-tools into a workload launch', async t => {
  const logs = await exercise(t, ['-install-tools'], {
    services:[shell, {module:'install-checker', runAt:'cloud'}],
  }, 1, []);
  assert.match(logs, /install-tools requires an active install-checker/);
});

test('a shadowed install-checker cannot redirect --install-tools into shell hooks', async t => {
  const logs = await exercise(t, ['--install-tools'], {
    modules:{'install-checker':{class:'vendor.modules.shellexec.ShellExecutor'}},
  }, 1, []);
  assert.match(logs, /install-tools requires an active install-checker/);
});

test('ordinary runs still start the workload when a checker belongs to another placement', async t => {
  await exercise(t, ['-n'], {
    services:[{module:'install-checker', runAt:'cloud'}], reporting:[],
  }, 0, ['create-executor','prepare-executor','start-executor']);
});
