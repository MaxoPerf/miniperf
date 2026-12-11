import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {seleniumScenario} from '../dist/executors/functional/selenium-actions.js';

const exec = promisify(execFile);
const cli = fileURLToPath(new URL('../dist/cli.js',import.meta.url));
const {MINIPERF_TEST_SELENIUM_PYTEST:pytest, MINIPERF_TEST_APIRITIF_PYTEST:apiritif, MINIPERF_TEST_CHROME:chrome, MINIPERF_TEST_CHROMEDRIVER:driver} = process.env;

test('Selenium uses scenario flow marker selection ahead of the module setting',()=>{
  const base = {requests:['http://127.0.0.1/']};
  assert.equal(seleniumScenario(base).markers,false);
  assert.equal(seleniumScenario(base,undefined,true).markers,true);
  assert.equal(seleniumScenario({...base,'generate-flow-markers':false},undefined,true).markers,false);
  assert.throws(()=>seleniumScenario({...base,'generate-flow-markers':17}),/boolean/);
});

test('native Selenium reports skipped cases to thread-local handlers without sending browser markers or recording hits',{
  skip:!(pytest && apiritif && chrome && driver) && 'requires matched Chrome, driver, Selenium and Apiritif',
  timeout:90000,
},async t=>{
  const dir = await mkdtemp(join(tmpdir(),'miniperf-flow-markers-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const visits = [];
  const server = createServer((req,res)=>{
    if (req.url!='/favicon.ico') visits.push(req.url);
    res.writeHead(200,{'content-type':'text/html'}).end('<title>available</title>');
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const origin='http://127.0.0.1:'+server.address().port;
  const project={execution:[{executor:'selenium',scenario:'checkout'}],settings:{'artifacts-dir':join(dir,'out'),captureErrorBodies:false},
    modules:{selenium:{command:apiritif,headless:true,noSandbox:true,chromeBinary:chrome,driverPath:driver,'generate-flow-markers':true}},
    scenarios:{checkout:{'skip-on-failure':true,requests:[{label:'Good',url:origin+'/good'},{label:'Check',url:origin+'/check',actions:['assertTitle(other)']},{label:'Finish',url:origin+'/finish'}]}}};
  await writeFile(join(dir,'run.json'),JSON.stringify(project));
  const moduleDir=(await exec(join(dirname(pytest),'python'),['-c','import selenium, pathlib; print(pathlib.Path(selenium.__file__).resolve().parent.parent)'])).stdout.trim();
  await writeFile(join(dir,'flow_witness.py'),`import json, os, sys
sys.path.append(os.environ['SELENIUM_TEST_IMPORT'])
from apiritif import put_into_thread_store
from apiritif.thread import set_iteration
from selenium.webdriver.remote.webdriver import WebDriver

def record(lane, session, event, fields):
    with open(os.environ['FLOW_WITNESS'], 'a', encoding='utf-8') as stream:
        stream.write(json.dumps([lane, session, event, fields]) + '\\n')

class Observer:
    def handle(self, session, event, fields):
        record('handler', session, event, fields)

class FailingObserver:
    def handle(self, session, event, fields):
        if fields.get('testCaseName') == 'Finish':
            raise RuntimeError('callback failure')

def pytest_runtest_setup(item):
    put_into_thread_store(scenario_name='stored checkout', data_sources=['fixture'], action_handlers=[FailingObserver(), Observer()])
    set_iteration(0)
    original = WebDriver.execute_script
    def observe(self, script, *args):
        if script.startswith('/* FLOW_MARKER'):
            record('driver', self.session_id, script, args[0])
        return original(self, script, *args)
    WebDriver.execute_script = observe
`);
  let status=0, diagnostic;
  try {
    await exec(process.execPath,[cli,'-n',join(dir,'run.json')],{cwd:dir,env:{...process.env,HOME:dir,PYTHONPATH:dir,PYTEST_PLUGINS:'flow_witness',SELENIUM_TEST_IMPORT:moduleDir,FLOW_WITNESS:join(dir,'witness.jsonl')},timeout:60000});
  } catch (error) {
    status=error.code; diagnostic=(String(error.stderr) + String(error.stdout)).slice(-1800);
    assert.equal(status,1,error.stderr);
  }
  assert.equal(status,1);
  assert.deepEqual(visits,['/good','/check'],diagnostic);
  const events=(await readFile(join(dir,'witness.jsonl'),'utf8')).trim().split('\n').map(line=>JSON.parse(line));
  assert.equal(new Set(events.map(e=>e[1])).size,1);
  assert.ok(events[0][1].length>0);
  const callbacks=events.filter(e=>e[0]==='handler');
  assert.deepEqual(callbacks.map(e=>[e[2],e[3].testCaseName ?? e[3].status]),[
    ['test_case_start','Good'],['test_case_stop','passed'],['test_case_start','Check'],['test_case_stop','failed'],['test_case_start','Finish'],['test_case_stop','skipped']]);
  assert.deepEqual(callbacks[4][3],{testCaseName:'Finish',testSuiteName:'stored checkout',testDataIterationId:0});
  assert.deepEqual(callbacks[5][3],{status:'skipped',message:''});
  const markers=events.filter(e=>e[0]==='driver');
  assert.deepEqual(markers.map(e=>e[2]),['/* FLOW_MARKER test-case-start */','/* FLOW_MARKER test-case-stop */','/* FLOW_MARKER test-case-start */','/* FLOW_MARKER test-case-stop */']);
  const out=join(dir,'out');
  const kpis=(await readdir(out)).find(name=>name.startsWith('maxoperf-kpis'));
  const rows=(await readFile(join(out,kpis),'utf8')).trim().split('\n').map(line=>JSON.parse(line));
  assert.equal(rows.some(row=>row.label==='Finish'),false);
  assert.equal(rows.filter(row=>row.label==='COMBINED'&&row.outcome==='all').reduce((total,row)=>total+row.count,0),2);
  if (process.env.MINIPERF_SELENIUM_MARKER_RECEIPT) {
    await writeFile(process.env.MINIPERF_SELENIUM_MARKER_RECEIPT,JSON.stringify({visits,exit:status,events,
      executed:rows.filter(row=>row.label!=='COMBINED'&&row.outcome==='all').map(row=>({label:row.label,count:row.count,fail:row.fail}))},null,2)+'\n');
  }
});
