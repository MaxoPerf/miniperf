// tier: e2e
import assert from 'node:assert/strict';
import {execFile,spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {createInterface} from 'node:readline';
import test from 'node:test';
import {promisify} from 'node:util';
import {rampGoals} from '../dist/services/jmx-rampup.js';
import {readRampChange} from '../dist/services/jmx-rampup-peer.js';

test('a zero-concurrency command replaces a ramp with no goals while an idle peer leaves it alone',()=>{
  // Protocol 4 frames from Python multiprocessing: None, then a complete control dictionary.
  assert.equal(readRampChange(Buffer.from('80044e2e','hex')),null);
  const zero=readRampChange(Buffer.from('8004953b000000000000007d94288c0b636f6e63757272656e6379944b008c1072616d705f75705f6475726174696f6e944b008c0d72616d705f75705f7374657073944e752e','hex'));
  assert.deepEqual(zero,{concurrency:0,ramp_up_duration:0,ramp_up_steps:0});
  assert.deepEqual([...rampGoals(3,zero,12.5)],[]);
});

test('a half-second clock rounds to even and duplicate targets retain the original step spacing',()=>{
  const plan=(from,to,now,steps=0)=>[...rampGoals(from,{concurrency:to,ramp_up_steps:steps,ramp_up_duration:0.5},now)];
  assert.deepEqual(plan(3,6,12.5),[{target:4,at:12},{target:5,at:22},{target:6,at:32}]);
  assert.deepEqual(plan(6,3,13.5),[{target:5,at:14},{target:4,at:24},{target:3,at:34}]);
  assert.deepEqual(plan(5,3,13.5,6),[{target:4,at:19},{target:3,at:34}]);
});

// Send the cancellation only after the actual HTTP sampler observes the intermediate value.
const peer = `from multiprocessing.connection import Listener
from pathlib import Path
with Listener(('127.0.0.1',0), authkey=b'fixture') as listener:
    print(listener.address[1], flush=True)
    state = 0
    while True:
        with listener.accept() as connection:
            if state == 0 and Path('started').exists():
                connection.send(dict(concurrency=5, ramp_up_duration=0.1, ramp_up_steps=2))
                state = 1
            elif state == 1 and Path('changed').exists():
                connection.send(dict(concurrency=0, ramp_up_duration=0, ramp_up_steps=None))
                print('cancelled', flush=True)
                state = 2
            else:
                connection.send(None)
`;

test('native JMX keeps the last delivered target when zero cancels pending steps', {
  timeout:60000, skip:!process.env.MINIPERF_JMETER_PATH,
},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'jmx-ramp-cancel-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const child=spawn('python3',['-c',peer],{cwd:dir,stdio:['ignore','pipe','inherit']});
  const done=once(child,'close');
  t.after(async()=>{child.kill();await done;});
  let cancelled;
  const lines=createInterface({input:child.stdout});
  lines.on('line',line=>{if(line==='cancelled')cancelled=performance.now();});
  const [port]=await once(lines,'line',{signal:AbortSignal.timeout(5000)});
  const visits=[];
  const server=createServer(async(req,res)=>{
    if (!visits.length) await writeFile(join(dir,'started'),'');
    if (req.url==='/3/1' && visits.at(-1)?.path!==req.url) await writeFile(join(dir,'changed'),'');
    visits.push({path:req.url,at:performance.now()});
    res.end('ok');
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.closeAllConnections();return new Promise(done=>server.close(done));});
  // A fixed group can observe both BM_CTG properties without a plugin or extra threads.
  await writeFile(join(dir,'probe.jmx'),`<jmeterTestPlan version="1.2" properties="5.0" jmeter="5.6.3"><hashTree>
  <TestPlan testname="Observe properties" testclass="TestPlan" guiclass="TestPlanGui">
    <elementProp name="TestPlan.user_defined_variables" elementType="Arguments"><collectionProp name="Arguments.arguments"/></elementProp>
  </TestPlan><hashTree>
    <ThreadGroup testname="One observer" testclass="ThreadGroup" guiclass="ThreadGroupGui">
      <elementProp name="ThreadGroup.main_controller" elementType="LoopController">
        <boolProp name="LoopController.continue_forever">false</boolProp>
        <stringProp name="LoopController.loops">40</stringProp>
      </elementProp>
      <stringProp name="ThreadGroup.num_threads">1</stringProp>
    </ThreadGroup><hashTree>
      <HTTPSamplerProxy testname="Observe" testclass="HTTPSamplerProxy" guiclass="HttpTestSampleGui">
        <elementProp name="HTTPsampler.Arguments" elementType="Arguments"><collectionProp name="Arguments.arguments"/></elementProp>
        <stringProp name="HTTPSampler.domain">127.0.0.1</stringProp>
        <stringProp name="HTTPSampler.port">${server.address().port}</stringProp>
        <stringProp name="HTTPSampler.protocol">http</stringProp>
        <stringProp name="HTTPSampler.path">/\${__P(BM_CTG_TargetLevel,1)}/\${__P(BM_CTG_Steps,0)}</stringProp>
        <stringProp name="HTTPSampler.method">GET</stringProp>
      </HTTPSamplerProxy><hashTree>
        <ConstantTimer testname="Wait" testclass="ConstantTimer" guiclass="ConstantTimerGui">
          <stringProp name="ConstantTimer.delay">200</stringProp>
        </ConstantTimer><hashTree/>
      </hashTree>
    </hashTree>
  </hashTree>
</hashTree></jmeterTestPlan>`);
  const out=join(dir,'out');
  await writeFile(join(dir,'run.json'),JSON.stringify({
    settings:{artifactsDir:out,checkInterval:'100ms'},
    modules:{jmeter:{downloadsDisabled:true},'jmx-rampup':{enabled:true,rampup_port:Number(port),rampup_pass:'fixture'}},
    services:['jmx-rampup'],execution:[{executor:'jmeter',scenario:{script:'probe.jmx'}}],
  }));
  await promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'-n','run.json'],{
    cwd:dir,env:{...process.env,HOME:dir},timeout:50000,signal:t.signal,
  });
  assert.equal(visits.length,40);
  assert.ok(visits.at(-1).at-cancelled>3000,'observe for longer than the interval between planned steps after cancellation');
  assert.deepEqual([...new Set(visits.map(v=>v.path))],['/1/0','/3/1']);
  const log=await readFile(join(out,'rampup.out'),'utf8');
  assert.deepEqual(log.match(/target \d+/g),['target 3']);
});
