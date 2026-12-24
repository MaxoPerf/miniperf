import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, delimiter } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const entries = [process.env.MINIPERF_TEST_SELENIUM_PYTEST, process.env.MINIPERF_TEST_APIRITIF_PYTEST];
test('native Python deployments import their matching packages and preserve customer PYTHONPATH', {skip:!entries.every(Boolean)&&'Set MINIPERF_TEST_SELENIUM_PYTEST and MINIPERF_TEST_APIRITIF_PYTEST'}, async t => {
  const versions = await Promise.all(entries.map(async launcher => (await exec(join(dirname(launcher),'python'),
    ['-I','-c','import sys; print(sys.version.split()[0])'])).stdout.trim()));
  const host = (await exec('python3',['-I','-c','import sys; print(sys.version.split()[0])'])).stdout.trim();
  if (new Set([host,...versions]).size !== 3) { t.skip('Needs three Python versions: python3 on PATH and one beside each pytest'); return; }
  const cwd = await mkdtemp(join(tmpdir(),'miniperf-native-py-'));
  t.after(() => rm(cwd,{recursive:true,force:true}));
  const home=join(cwd,'home'), out=join(cwd,'out'), shared=join(home,'.miniperf','python-packages');
  for (const version of [host,...versions]) {
    const dir=join(shared,version); await mkdir(dir,{recursive:true});
    await writeFile(join(dir,'managed_fixture.py'),'version = '+JSON.stringify(version)+'\n');
    const local=join(out,'python-packages',version); await mkdir(local,{recursive:true});
    await writeFile(join(local,'temporary_fixture.py'),'version = '+JSON.stringify(version)+'\n');
  }
  const customer=join(cwd,'customer','python-packages',host);
  await mkdir(customer,{recursive:true}); await writeFile(join(customer,'customer_fixture.py'),'value = 42\n');
  const hits=[], pending=[];
  let overlapped=false;
  const server=createServer((req,res)=>{
    hits.push(req.url);
    const timer=setTimeout(()=>res.writeHead(504).end(),10000);
    res.once('close',()=>clearTimeout(timer));
    pending.push(res);
    if(pending.length===2 && pending.every(response=>!response.writableEnded)){
      overlapped=true;
      for(const response of pending) response.end('ok');
    }
  });
  server.listen(0,'127.0.0.1'); await once(server,'listening'); t.after(()=>new Promise(r=>server.close(r)));
  await writeFile(join(cwd,'test_lane.py'),`import os, sys, pathlib, urllib.request
import customer_fixture, managed_fixture, temporary_fixture

def test_child():
    version = sys.version.split()[0]
    assert managed_fixture.version == temporary_fixture.version == version
    assert customer_fixture.value == 42
    roots = [p for p in os.environ['PYTHONPATH'].split(os.pathsep) if str(pathlib.Path(p).parent) == ${JSON.stringify(shared)}]
    assert roots == [str(pathlib.Path(${JSON.stringify(shared)}) / version)]
    urllib.request.urlopen('http://127.0.0.1:${server.address().port}/' + version).read()
`);
  // Without a runner, a Selenium suite in Python takes the command of modules.apiritif.
  const config={settings:{'artifacts-dir':out,'check-interval':'25ms'},execution:[
    {executor:'selenium',scenario:'a',runner:'pytest'},{executor:'apiritif',scenario:'b'}],
    modules:{selenium:{command:entries[0],caseIsolation:true},apiritif:{command:entries[1]}},
    scenarios:{a:{script:'test_lane.py'},b:{script:'test_lane.py'}}};
  await writeFile(join(cwd,'run.json'),JSON.stringify(config));
  await exec(process.execPath,[resolve('dist/cli.js'),'-n','run.json'],{cwd,timeout:60000,
    env:{...process.env,HOME:home,USERPROFILE:home,PYTHONPATH:[customer,join(cwd,'unrelated')].join(delimiter),PYTEST_DISABLE_PLUGIN_AUTOLOAD:'1'}});
  assert.equal(overlapped,true);
  assert.deepEqual(hits.sort(),versions.map(v=>'/'+v).sort());
  const rows=(await readFile(join(out,'maxoperf-kpis.ldjson'),'utf8')).trim().split('\n').map(JSON.parse);
  assert.deepEqual([...new Set(rows.filter(r=>r.outcome==='passed').map(r=>r.executor))].sort(),['apiritif','selenium']);
});

// feature: toolKeys/python
test('concurrent Python sessions cannot import the neighboring artifact packages', async t=>{
  const python=process.platform==='win32'?'python':'python3';
  let version;
  try { version=(await exec(python,['-I','-c','import sys; print(sys.version.split()[0])'])).stdout.trim(); }
  catch(e) { if(e.code==='ENOENT'){ t.skip('requires Python 3'); return; } throw e; }
  const {registerPythonTarget,withPythonPackageScope,pythonChildEnvironment}=await import('../dist/prerequisites/python-environment.js');
  const dir=await mkdtemp(join(tmpdir(),'miniperf-simultaneous-python-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const runs=[join(dir,'a'),join(dir,'b')];
  const targets=runs.map(run=>join(run,'python-packages',version));
  for (const [i,path] of targets.entries()) {
    await mkdir(path,{recursive:true});
    await writeFile(join(path,'session_fixture.py'),'owner = '+i+'\n');
    t.after(registerPythonTarget(path));
  }
  const customer=join(dir,'custom','python-packages','9.0.0');
  await Promise.all(runs.map((run,i)=>withPythonPackageScope(run,async()=>{
    const env=await pythonChildEnvironment(python,dir,{...process.env,PYTHONPATH:[customer,...targets].join(delimiter)});
    assert.equal(env.PYTHONPATH,[customer,targets[i]].join(delimiter));
    const {stdout}=await exec(python,['-c','import session_fixture; print(session_fixture.owner)'],{env,cwd:dir});
    assert.equal(stdout.trim(),String(i));
  })));
});
