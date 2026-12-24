// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { copyFile, mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { robotCommandLine } from '../dist/executors/functional/robot-iterations.js';
import { readRobotCases } from '../dist/executors/functional/robot-results.js';

const exec = promisify(execFile), cli = resolve('dist/cli.js');
test('Robot wrapper cmdline parses literal option pairs',()=>{
  const parsed = value => ({...robotCommandLine(value)});
  assert.deepEqual(parsed('--name One --name=Two-Parts trailing'),{name:'TwoParts'});
  assert.deepEqual(parsed('--name  spaced'),{name:''});
  assert.deepEqual(parsed('--name=a=b'),{name:'a'});
  assert.throws(()=>parsed(['--name','A']),/cmdline/);
});

test('native Robot wrapper options preserve interpreter selection, native files and every executed case', {
  skip:!process.env.MINIPERF_TEST_ROBOT && 'Set MINIPERF_TEST_ROBOT to run native Robot',
  timeout:180000,
}, async t=>{
  const root=await mkdtemp(join(tmpdir(),'robot-options-')), results=[];
  t.after(()=>rm(root,{recursive:true,force:true}));
  // A selected Python wrapper records invocations before executing the real interpreter.
  const python=process.env.MINIPERF_TEST_ROBOT_PYTHON ?? join(dirname(process.env.MINIPERF_TEST_ROBOT),'python');
  for (const name of ['defaults','custom','none','invalid','missing-interpreter','concurrency','unwritable','listener']) {
    const dir=join(root,name), artifacts=join(dir,'artifacts');
    await mkdir(artifacts,{recursive:true});
    await writeFile(join(dir,'Counter.py'), `import os
from pathlib import Path
sequence = 0

def track():
    global sequence
    sequence += 1
    with Path(__file__).with_name('calls').open('a') as out:
        out.write(f'{os.getpid()} {sequence}\\n')
    return sequence
`);
    await writeFile(join(dir,'suite.robot'), '*** Settings ***\nLibrary    Counter.py\n*** Test Cases ***\nSelected\n    ${sequence}=    Track\n    Log    invisible-INFO-marker\n    Fail    intended-${sequence}\n');
    const interpreter=join(dir,'choseninterpreter');
    await writeFile(interpreter,`#!${process.execPath}
require('node:fs').appendFileSync('invoked','1\\n');
const result=require('node:child_process').spawnSync(${JSON.stringify(python)},process.argv.slice(2),{stdio:'inherit'});
if(result.error) throw result.error;
process.exit(result.status ?? 1);
`,{mode:0o700});
    if(name==='unwritable') await writeFile(join(dir,'block'),'not a directory');
    if(name==='listener') await writeFile(join(dir,'Listener.py'), `from pathlib import Path
class Listener:
    ROBOT_LISTENER_API_VERSION = 3
    def end_test(self, data, result):
        with Path(__file__).with_name('listenercalls').open('a') as out:
            out.write(result.name + '\\n')
`);
    const options={
      custom:'--name=Ignored --name=Chosen-Name --outputdir=published --output=wrong.xml --output=native-output.xml --log=native-log.html --report=summary.html --loglevel=WARN --logtitle=OperatorLog --reporttitle=OperatorReport trailing',
      none:'--output=NONE --log=NONE --report=NONE', invalid:'--unknownoption=hello',
      unwritable:'--log=block/log.html --report=summary.html', listener:'--listener=Listener.py',
    };
    const plan={executor:'robot',scenario:'suite'};
    if(name==='defaults') for (const file of ['output.xml','log.html']) await writeFile(join(artifacts,file),'existing');
    if(name==='custom') plan.iterations=2;
    if(name==='concurrency') Object.assign(plan,{iterations:3,concurrency:4});
    const config={settings:{'artifacts-dir':artifacts,'check-interval':'100ms'},
      modules:{robot:{interpreter:name==='missing-interpreter' ? join(dir,'missing') : interpreter,cmdline:options[name]}},
      execution:name==='defaults' ? [plan,{...plan,'scenario-id':'other'}] : [plan],scenarios:{suite:{script:'suite.robot'}}};
    await writeFile(join(dir,'config.json'),JSON.stringify(config));
    let exit=0, diagnostics='';
    try { await exec(process.execPath,[cli,'-n','--quiet','config.json'],{cwd:dir,signal:t.signal,timeout:40000}); }
    catch(error) {
      exit=error.code;
      diagnostics=[
        `Robot fixture ${name} (code=${error.code}, signal=${error.signal}, killed=${error.killed})`,
        error.message, error.stdout, error.stderr,
      ].filter(Boolean).join('\n');
    }
    const failed=name==='invalid'|| name==='missing-interpreter';
    assert.equal(exit,failed || name==='listener' ? 1 : 0,diagnostics);
    const lines=async file=>(await readFile(join(dir,file),'utf8').catch(error=>{
      if(error.code!=='ENOENT') throw error;
      return '';
    })).trim().split('\n').filter(Boolean);
    const calls=(await lines('calls')).map(s=>s.split(' ').map(Number));
    const sequence=calls.map(row=>row[1]), workers=new Set(calls.map(row=>row[0])).size;
    const invoked=(await lines('invoked')).length;
    assert.deepEqual(sequence,failed ? [] : name==='defaults' ? [1,1] : name==='custom' ? [1,2] : name==='concurrency' ? [1,2,3] : [1],name);
    assert.equal(workers,failed ? 0 : name==='defaults' ? 2 : 1);
    assert.equal(invoked,name==='missing-interpreter' ? 0 : name==='defaults' ? 2 : 1);
    const inspect=JSON.parse((await exec(process.execPath,[cli,'inspect',artifacts],{signal:t.signal})).stdout);
    assert.equal(inspect.summary.count,sequence.length);
    assert.equal(inspect.summary.knownFailures,sequence.length);
    assert.equal(inspect.summary.outcomes.failed_assertion,sequence.length);
    const files={};
    for (const folder of ['','artifacts','published']) {
      const path=join(dir,folder);
      const names=await readdir(path).catch(error=>{if(error.code!=='ENOENT') throw error;return [];});
      for (const file of names.filter(n=>/\.(xml|html)$/.test(n)).sort()) {
        const content=await readFile(join(path,file),'utf8');
        const key=folder ? folder+'/'+file : file;
        if(process.env.MINIPERF_ROBOT_OPTIONS_ARTIFACTS) {
          const destination=join(process.env.MINIPERF_ROBOT_OPTIONS_ARTIFACTS,name,folder);
          await mkdir(destination,{recursive:true});
          await copyFile(join(path,file),join(destination,file));
        }
        if(content==='existing') files[key]='preserved';
        else if(file.endsWith('.xml')) {
          const cases=readRobotCases(content);
          files[key]={name:cases[0].label.split('::')[0],messages:cases.map(c=>c.message),
            info:/<msg[^>]+level="INFO"[^>]*>invisible-INFO-marker<\/msg>/.test(content)};
        } else files[key]={html:/^<!doctype html>/i.test(content.trimStart()),operator_log:content.includes('OperatorLog'),operator_report:content.includes('OperatorReport')};
      }
    }
    const html={html:true,operator_log:false,operator_report:false};
    const xml=(n,name='Suite',info=true)=>({name,messages:['intended-'+n],info});
    const expected=name==='custom' ? {'published/nativeoutput.xml':xml(2,'ChosenName',false),
      'published/nativelog.html':{...html,operator_log:true},'published/summary.html':{...html,operator_report:true}}
      : name==='defaults' ? {'artifacts/output.xml':'preserved','artifacts/log.html':'preserved',
        'artifacts/output-1.xml':xml(1),'artifacts/output-2.xml':xml(1),'artifacts/log-1.html':html,'artifacts/log-2.html':html}
      : name==='unwritable' ? {'artifacts/output.xml':xml(1),'summary.html':html}
      : name==='concurrency' || name==='listener' ? {'artifacts/output.xml':xml(sequence.at(-1)),'artifacts/log.html':html} : {};
    assert.deepEqual(files,expected,name);
    if(name==='listener') assert.deepEqual(await lines('listenercalls'),['Selected']);
    results.push({case:name,exit,workerCount:workers,sequence,interpreterInvocations:invoked,files,failedCases:inspect.summary.knownFailures});
  }
  if(process.env.MINIPERF_ROBOT_OPTIONS_RECEIPT) await writeFile(process.env.MINIPERF_ROBOT_OPTIONS_RECEIPT,JSON.stringify(results,null,2)+'\n');
});
