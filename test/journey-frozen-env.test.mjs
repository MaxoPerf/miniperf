// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {compileJourney,inspectFrozenJourneyBundle,packJourney,previewJourneyBundle,runJourney,unpackJourney} from '@maxoperf/miniperf';
import {checked,inspectForRuntimeBroker} from '../dist/journey/exchange.js';

async function fixture(t,steps){
  const root=await mkdtemp(join(tmpdir(),'mp-env-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const signal=AbortSignal.timeout(10000);
  const file=join(root,'shop.yaml'),archive=join(root,'bundle.json');
  await writeFile(file,[
    'version: 1',
    'execution: [{executor: http, scenario: shop}]',
    'scenarios:',
    '  shop:',
    '    steps:',
    '      - use: ./flow.yaml',
  ].join('\n'));
  await writeFile(join(root,'flow.yaml'),'steps:\n'+steps);
  await compileJourney(file,{signal});
  const {revision}=previewJourneyBundle(file);
  await packJourney(file,archive,revision);
  return {archive,revision,root,signal};
}

test('managed HTTP replay binds SITE after a frozen cloud inspection of a shared flow',async t=>{
  const traffic=[];
  const server=createServer((req,res)=>{traffic.push(req.url);res.end('ok');});
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(()=>server.close());
  const SITE='http://127.0.0.1:'+server.address().port;
  const {archive,revision,root,signal}=await fixture(t,[
    '  - request:',
    '      url: "${env.SITE}/health"',
    '      headers: {X-Example: "$${env.NOT_REQUIRED}"}',
  ].join('\n'));
  const inspected=await inspectForRuntimeBroker(archive,revision,signal);
  assert.deepEqual(inspected.bindings,{secret:[],env:['SITE']});
  assert.equal(inspected.plan.executions[0].browser,false);
  assert.deepEqual(await inspectFrozenJourneyBundle(archive,revision,signal),inspected);
  const copy=join(root,'worker');
  await unpackJourney(archive,copy,revision);
  const file=join(copy,inspected.entry);
  const manifestPath=join(root,'assignment.json');
  await writeFile(manifestPath,JSON.stringify({version:1,scenarios:[
    {executor:'http',executionIndex:0,scenarioRef:'shop',scenarioId:'scn-0000000000',artifactStem:'00-scn-0000000000'}
  ]}));
  const options={signal,frozen:true,assignment:{runId:'run-1',runnerId:'worker-1',manifestPath}};
  await assert.rejects(runJourney(file,{...options,directory:join(root,'missing')}),/Unknown variable: env\.SITE/);
  assert.deepEqual(traffic,[]);
  const result=await runJourney(file,{...options,env:{SITE},directory:join(root,'success')});
  assert.equal(result.completed,1);
  assert.deepEqual(traffic,['/health']);
  assert.equal(previewJourneyBundle(file).revision,revision);
  assert.ok(!JSON.stringify(inspected).includes(SITE));
});

test('frozen inspector rejects a recomputed archive that substitutes an unrelated environment name',async t=>{
  const {archive,signal}=await fixture(t,'  - go: "${env.SITE}"');
  const {revision:_,...raw}=JSON.parse(await readFile(archive,'utf8'));
  raw.bindings.env=['OTHER'];
  const {summary:{revision}}=checked(raw);
  await writeFile(archive,JSON.stringify({...raw,revision}));
  await assert.rejects(inspectForRuntimeBroker(archive,revision,signal),/bindings/);
});

test('bare environment and secret condition operands are declared without treating quoted text as bindings',async t=>{
  const {archive,revision,signal}=await fixture(t,[
    '  - if: env.SITE != "env.EXAMPLE"',
    '    then:',
    '      - assert:',
    '          expression: secret.PIN != "secret.IGNORED" && env.REGION != ""',
  ].join('\n'));
  const inspected=await inspectForRuntimeBroker(archive,revision,signal);
  assert.deepEqual(inspected.bindings,{secret:['PIN'],env:['REGION','SITE']});
});
