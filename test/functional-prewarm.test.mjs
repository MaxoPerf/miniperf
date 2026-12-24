// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { access, chmod, copyFile, mkdir, mkdtemp, readFile, rm, writeFile, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, relative, resolve } from 'node:path';
import { promisify } from 'node:util';
import { resolveFunctionalTool } from '../dist/prerequisites/functional.js';
import { pythonChildEnvironment, registerPythonTarget, withPythonPackageScope } from '../dist/prerequisites/python-environment.js';

const exec = promisify(execFile);
const cli = resolve('dist/cli.js');
async function workspace(t) {
  const dir = await mkdtemp(join(tmpdir(), 'functional-prewarm-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  return dir;
}

// integration feature: toolKeys/interpreter
test('Robot prewarm cannot silently substitute another tool or accept conflicting launch settings', async t => {
  const dir = await workspace(t);
  const missing = join(dir, 'missing-python');
  const check = options => resolveFunctionalTool('robot', {'downloads-disabled':true, ...options}, dir, t.signal, dir);
  await assert.rejects(check({ interpreter: missing }), /verify the robot executable/);
  for (const option of [{ command:'robot' }, { path:join(dir,'robot') }]) {
    await assert.rejects(check({ interpreter:missing, ...option }), /interpreter, command or path/);
  }
  for (const interpreter of [false, '', '  ']) await assert.rejects(check({interpreter}), /interpreter/);
});

const windows = process.platform === 'win32';
const hostPython = process.env.MINIPERF_TEST_ROBOT_PYTHON ?? (windows ? 'python' : 'python3');
const scripts = windows ? 'Scripts' : 'bin';
const exe = windows ? '.exe' : '';

test('configured Python launcher probes run from the project with the same relative imports as execution', {
  timeout: 60000,
}, async t => {
  const dir = await realpath(await workspace(t));
  const work = join(dir,'scratch');
  await mkdir(work);
  // A pip console launcher is a real program on every platform (an .exe on Windows) and, like the
  // Robot launcher, starts its interpreter with site imports. Python finds sitecustomize only
  // through the relative PYTHONPATH entry, so it loads only when the probe runs from the project.
  await exec(hostPython,['-m','venv',join(dir,'venv')]);
  const command = 'configured' + exe;
  await copyFile(join(dir,'venv',scripts,'pip'+exe), join(dir,command));
  await chmod(join(dir,command), 0o700);
  await writeFile(join(dir,'version.txt'), 'Robot Framework 7.3 (Python 3.11)\n');
  await writeFile(join(dir,'sitecustomize.py'), `import os, sys
if sys.argv[1:] != ['--version']: raise SystemExit('unexpected invocation')
sys.stdout.write(open('version.txt').read())
sys.stdout.flush()
os._exit(251)
`);
  const previous = process.env.PYTHONPATH;
  t.after(() => { if (previous === undefined) delete process.env.PYTHONPATH; else process.env.PYTHONPATH = previous; });
  process.env.PYTHONPATH = '.';
  const result = await resolveFunctionalTool('robot', {command:'./'+command,'downloads-disabled':true}, work, t.signal, dir);
  assert.deepEqual(result, {source:'configured', path:join(dir,command), version:'7.3'});
});

test('Python wrappers with opaque launchers cannot inherit another run’s temporary packages', async t => {
  const dir = await workspace(t);
  const wrapper = join(dir, 'wrapper');
  await writeFile(wrapper, '#!/bin/sh\nexec python3 "$@"\n');
  const runs = [join(dir,'first'), join(dir,'second')];
  const packages = runs.map(run => join(run,'python-packages','3.12.3'));
  for (const path of packages) t.after(registerPythonTarget(path));
  const customer = join(dir,'custom','python-packages','3.12.3');
  const env = {PYTHONPATH:[customer, ...packages].join(delimiter)};
  await Promise.all(runs.map((run,i) => withPythonPackageScope(run, async () => {
    const child = await pythonChildEnvironment(wrapper, dir, env, t.signal);
    assert.equal(child.PYTHONPATH, [customer,packages[i]].join(delimiter));
  })));
  assert.equal(env.PYTHONPATH,[customer,...packages].join(delimiter));
});

// Windows finds a pip console launcher's python.exe beside it, POSIX reads the shebang. A POSIX
// host also checks the Windows layout with a script standing in for python.exe.
test('a launcher finds its interpreter through a PATH entry relative to the child directory', {
  timeout: 60000,
}, async t => {
  for (const layout of windows ? ['pip console launcher'] : ['shebang launcher', 'pip console launcher']) {
    await t.test(layout, async t => {
      const dir = await realpath(await workspace(t));
      const bin = join('venv',scripts);
      let version = '3.11.0';
      if (windows) {
        await exec(hostPython,['-m','venv','--without-pip',join(dir,'venv')]);
        version = (await exec(join(dir,bin,'python.exe'),['-c','import sys; print(sys.version.split()[0])'])).stdout.trim();
        await copyFile(join(dir,bin,'python.exe'), join(dir,bin,'launcher.exe'));
      } else {
        await mkdir(join(dir,bin),{recursive:true});
        const pip = layout === 'pip console launcher';
        if (pip) {
          const platform = Object.getOwnPropertyDescriptor(process,'platform');
          Object.defineProperty(process,'platform',{...platform,value:'win32'});
          t.after(() => Object.defineProperty(process,'platform',platform));
        }
        await writeFile(join(dir,bin,pip ? 'python.exe' : 'python3'), '#!/bin/sh\necho 3.11.0\n', {mode:0o700});
        await writeFile(join(dir,bin,pip ? 'launcher.exe' : 'launcher'), pip ? 'MZ' : '#!/usr/bin/env python3\n', {mode:0o700});
      }
      const packages = [version,'3.0.0'].map(name => join(dir,name));
      for (const path of packages) t.after(registerPythonTarget(path));
      const env = {PATH:bin, PYTHONPATH:packages.join(delimiter)};
      const child = await pythonChildEnvironment('launcher', dir, env, t.signal);
      assert.equal(child.PYTHONPATH, packages[0]);
    });
  }
});

const robot = process.env.MINIPERF_TEST_ROBOT;
test('offline CLI prewarms the selected Robot interpreter without running cases and uses it for the suite', {
  skip: !robot, timeout: 60000,
}, async t => {
  // macOS tmp is a symlink (/var -> /private/var): a relative interpreter only resolves from the real path.
  const dir = await realpath(await workspace(t));
  const python = process.env.MINIPERF_TEST_ROBOT_PYTHON ?? join(dirname(robot),'python');
  const interpreter = relative(dir, resolve(python));
  const env = {...process.env, HOME:dir, USERPROFILE:dir, MINIPERF_DISABLE_DOWNLOADS:'1',
    MINIPERF_ROBOT_PATH:join(dir,'missing-robot')};
  const {stdout} = await exec(python,['-c','import robot; print(robot.__version__)'],{env});
  const config = {
    settings:{artifactsDir:'results',checkInterval:'50ms'},
    modules:{robot:{interpreter},'install-checker':{include:['robot'],offline:true}},
    execution:[{executor:'robot',scenario:'example'}],scenarios:{example:{script:'suite.robot'}},
  };
  await writeFile(join(dir,'suite.robot'),'*** Settings ***\nLibrary    OperatingSystem\n*** Test Cases ***\nMarker\n    Create File    executed    yes\n');
  await writeFile(join(dir,'run.json'),JSON.stringify(config));
  const run = args => exec(process.execPath,[cli,...args,'run.json'],{cwd:dir,env,signal:t.signal,timeout:25000});
  // A project file must not shadow the installed Robot module for the -c probe.
  await writeFile(join(dir,'robot.py'), 'raise ImportError("private-import-marker")');
  const checked = await run(['-install-tools']);
  assert.ok((checked.stdout + checked.stderr).includes('robot: '+stdout.trim()+' (configured)'));
  await assert.rejects(access(join(dir,'executed')), {code:'ENOENT'});
  // Deliberately putting it on PYTHONPATH should instead fail the interpreter
  // check without falling back to an otherwise working robot executable.
  env.MINIPERF_ROBOT_PATH = robot;
  env.PYTHONPATH = dir;
  await assert.rejects(run(['-install-tools']), error => {
    assert.match(error.stdout + error.stderr, /Could not verify the robot executable/);
    // The failure names the chosen interpreter. Its stderr can quote project code, so none of it is shown.
    assert.ok((error.stdout + error.stderr).includes(interpreter.replace(/^(\.\.[\\/])+/, '')));
    assert.doesNotMatch(error.stdout + error.stderr, /private-import-marker|Traceback/);
    return error.code === 1;
  });
  if (process.env.PYTHONPATH === undefined) delete env.PYTHONPATH;
  else env.PYTHONPATH = process.env.PYTHONPATH;
  await run(['-n']);
  assert.equal(await readFile(join(dir,'executed'),'utf8'),'yes');
});
