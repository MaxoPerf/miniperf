// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const cli = fileURLToPath(new URL('../dist/cli.js',import.meta.url));
const fixtures = fileURLToPath(new URL('./fixtures/pip-install',import.meta.url));
const python = process.platform === 'win32' ? 'python' : 'python3';
const hasPip = spawnSync(python,['-m','pip','--version']).status === 0;

// feature: modules/pip-install
test('pip-install checks installed distributions and delegates remaining literal arguments to real offline pip', {
  skip:!hasPip,timeout:180000,
}, async t => {
  const dir = await mkdtemp(join(tmpdir(),'pip-requirements-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const home=join(dir,'home'), trace=join(dir,'trace'), wheels=join(dir,'wheel house'), calls=join(dir,'calls.jsonl');
  await Promise.all([mkdir(home),mkdir(trace)]);
  await copyFile(join(fixtures,'sitecustomize-invocations.py'), join(trace,'sitecustomize.py'));
  await writeFile(join(dir,'input.jtl'),'timeStamp,elapsed,label,responseCode,success\n1000,12,probe,200,true\n');
  const env = {...process.env,HOME:home,USERPROFILE:home,PYTHONPATH:trace,PIP_FIXTURE_CALLS:calls,
    PIP_NO_INDEX:'1',PIP_FIND_LINKS:pathToFileURL(wheels).href,PIP_DISABLE_PIP_VERSION_CHECK:'1',
    PIP_CONFIG_FILE:process.platform==='win32' ? 'nul' : '/dev/null'};
  const setup=spawnSync(python,[join(fixtures,'make_wheel.py'),wheels,'1.5rc1'],{cwd:dir,env,encoding:'utf8'});
  assert.equal(setup.status,0,setup.stderr);
  const wheel=join(wheels,'miniperf_pip_fixture-1.5rc1-py3-none-any.whl');

  async function run(requirement) {
    await writeFile(calls,'');
    await writeFile(join(dir,'plan.json'),JSON.stringify({
      settings:{'artifacts-dir':'out','check-interval':'20ms'},
      services:[{module:'pip-install',temp:false,packages:[requirement]}],
      execution:[{executor:'external-results-loader','data-file':'input.jtl'}],
    }));
    const result=spawnSync(process.execPath,[cli,'-n','plan.json'],{cwd:dir,env,encoding:'utf8',timeout:30000});
    assert.equal(result.status,0,result.stderr+result.stdout);
    const recorded=(await readFile(calls,'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse);
    return {arguments:recorded.map(argv=>argv.slice(argv.indexOf('--')+1)), output:result.stdout+result.stderr};
  }

  assert.deepEqual((await run(wheel)).arguments,[[wheel]]);
  const version=spawnSync(python,['-c','import sys; print(sys.version.split()[0])'],{env,encoding:'utf8'}).stdout.trim();
  assert.match(await readFile(join(home,'.miniperf','python-packages',version,'miniperf_pip_fixture.py'),'utf8'),/1\.5rc1/);
  const cases=JSON.parse(await readFile(join(fixtures,'requirements.json'),'utf8'));
  for (const item of cases) {
    const req=typeof item.requirement==='string' ? item.requirement.replace('WHEEL_URI',pathToFileURL(wheel).href) : item.requirement;
    const argument=typeof req==='string' ? req : req.name+'=='+req.version;
    const result=await run(req);
    assert.deepEqual(result.arguments,item.install ? [[argument]] : [],item.case);
    if (item.install) assert.equal(result.output.includes('pip install failed'),!item.pipSucceeds,item.case);
  }
});
