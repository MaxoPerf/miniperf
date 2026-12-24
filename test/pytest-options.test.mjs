// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {compileConfig} from '../dist/config.js';

test('local and remote pytest plans cap fixed workers and retain automatic scheduling',async()=>{
  const {pytestArgs}=await import('../dist/executors/functional/pytest-options.js');
  const args=(workers,value)=>pytestArgs(workers,value,2);
  assert.deepEqual(args(8,'-k "checkout and small"'),['-n','2','--dist=loadscope','-k','checkout and small']);
  assert.deepEqual(args({local:8},'-m \'slow or network\''),['-n','2','--dist=loadscope','-m','slow or network']);
  assert.deepEqual(args('AUTO'),['-n','auto','--dist=loadscope']);
  assert.deepEqual(args(1),[]);
  assert.deepEqual(args(undefined,'-k foo -m "not slow"'),['-k','foo','-m','not slow']);
  for(const workers of [0,-1,'bad',true,1.3,{},'999999999999999999'])
    assert.throws(()=>args(workers),/unsupported.*concurrency/i);
  for(const option of ['-k','-n 4','--junitxml=override.xml','-k "broken','-k foo ; exit','-m @args','-k -x'])
    assert.throws(()=>args(2,option),/pytest/i);
});

// integration feature: executors/remote-junit
test('bridge modules and pytest selection accept both spellings and reject alias conflicts',async()=>{
  const config=value=>compileConfig(['case.yaml'],{readSource:async()=>({path:'case.yaml',content:JSON.stringify(value)})});
  for(const id of ['remote-pytest','remote-playwright','remote-selenium','remote-jmeter','remote-junit']){
    const source=(module,key)=>({modules:{[id]:module},scenarios:{tests:{script:'test.py',[key]:'-k selected'}}});
    const camel=await config(source({bridgeUrl:'https://example.test',bridgeToken:'example',remoteOs:'linux'},'additionalArgs'));
    const kebab=await config(source({'bridge-url':'https://example.test','bridge-token':'example','remote-os':'linux'},'additional-args'));
    assert.deepEqual(camel.config.modules[id],kebab.config.modules[id]);
    assert.deepEqual(camel.config.scenarios,kebab.config.scenarios);
    await assert.rejects(config(source({bridgeUrl:'same','bridge-url':'same'},'additionalArgs')),/bridge-url.*bridgeUrl/);
  }
});

// feature: executors/pytest
test('local pytest CLI runs only the selected keyword and marker across automatic workers',
  {skip:!process.env.MINIPERF_TEST_PYTEST,timeout:30000},async t=>{
    const {mkdtemp,readFile,rm,writeFile}=await import('node:fs/promises');
    const {execFile}=await import('node:child_process');
    const {promisify}=await import('node:util');
    const {join,resolve}=await import('node:path');
    const {tmpdir}=await import('node:os');
    const dir=await mkdtemp(join(tmpdir(),'pytest-options-'));
    t.after(()=>rm(dir,{recursive:true,force:true}));
    for(const name of ['orders','cart'])await writeFile(join(dir,'test_'+name+'.py'),`import os, pytest
@pytest.mark.small
def test_selected_${name}():
    with open("selected.txt","a") as out:
        out.write(os.environ["PYTEST_XDIST_WORKER"]+"\\n")
@pytest.mark.small
def test_filtered_out(): assert False
def test_selected_large(): assert False
`);
    await writeFile(join(dir,'load.yaml'),`execution:
  - executor: pytest
    concurrency: auto
    scenario: smoke
scenarios:
  smoke:
    script: .
    additionalArgs: '-k "selected and not filtered" -m small'
modules:
  pytest:
    command: ${JSON.stringify(process.env.MINIPERF_TEST_PYTEST)}
settings:
  artifactsDir: out
`);
    await promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'-n','load.yaml'],{
      cwd:dir,signal:t.signal,env:{...process.env,HOME:dir,PYTEST_XDIST_AUTO_NUM_WORKERS:'2'}});
    assert.deepEqual((await readFile(join(dir,'selected.txt'),'utf8')).trim().split('\n').sort(),['gw0','gw1']);
  });
