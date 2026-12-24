// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm, stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {managedOperations} from '../dist/journey/managed-operations.js';

test('managed operations report only observed, complete outcomes and repeated effects', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'managed-operations-'));
  try {
    const collector = managedOperations();
    const observe = (path, index, outcome, total = 2) => collector.observe('shop', {path, index, total}, outcome);
    observe('steps[0]', 0, 'passed');
    observe('steps[0]', 1, 'skipped');
    observe('steps[0]', 0, 'passed');
    observe('steps[0]', 1, 'passed');
    observe('steps[1]', 0, 'skipped');
    observe('steps[1]', 1, 'skipped');
    observe('steps[2]', 0, 'passed');
    observe('steps[3]', 0, 'operational_failure');
    await collector.write(dir, 'run-1');
    const file = join(dir, 'run-1.operations.jsonl');
    const rows = (await readFile(file, 'utf8')).trim().split('\n').map(JSON.parse);
    assert.deepEqual(rows.map(({path, outcome, executedEffects}) => ({path, outcome, executedEffects})), [
      {path: 'steps[0]', outcome: 'passed', executedEffects: [0, 0, 1]},
      {path: 'steps[1]', outcome: 'skipped', executedEffects: []},
      {path: 'steps[3]', outcome: 'operational_failure', executedEffects: []}
    ]);
    assert.equal((await stat(file)).mode & 0o077, 0);
    assert.throws(() => observe('steps[0]', 2, 'passed'));
    await assert.rejects(collector.write(dir, '../escape'));
  } finally { await rm(dir, {recursive: true, force: true}); }
});

test('managed replay reports the two different compiled arms without exposing selectors',async t=>{
  const {createServer}=await import('node:http');
  const {once}=await import('node:events');
  const {writeFile,readFile,mkdtemp,rm}=await import('node:fs/promises');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const {compileJourney,runJourney}=await import('@maxoperf/miniperf');
  const dir=await mkdtemp(join(tmpdir(),'managed-effects-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const shop=createServer((req,res)=>res.end('<h1>Ready</h1><button id="sensitive-selector">Pay</button>')).listen(0,'127.0.0.1');
  await once(shop,'listening');
  t.after(()=>{shop.closeAllConnections();shop.close();});
  const file=join(dir,'shop.yaml'),manifestPath=join(dir,'manifest.json');
  const action={ai:{action:'act',instruction:'Click Pay',compiled:{click:{css:'#sensitive-selector'}}}};
  const steps=[{go:'http://127.0.0.1:'+shop.address().port+'/'},
    {if:{ai:'Ready?',mode:'compiled'},then:[action],else:[action]}];
  await writeFile(file,JSON.stringify({execution:[{scenario:'shop',executor:'browser'}],scenarios:{shop:{steps}}}));
  await compileJourney(file,{signal:t.signal,compileProvider:{compilePredicate:async()=>({kind:'compiled',predicate:{version:1,domain:'browser',cases:[{test:{kind:'text',contains:'Ready'},value:true}]}})}});
  await writeFile(manifestPath,JSON.stringify({version:1,scenarios:[{executor:'browser',executionIndex:0,scenarioRef:'shop',scenarioId:'scn-0000000000',artifactStem:'00-scn-0000000000'}]}));
  const result=await runJourney(file,{signal:t.signal,directory:join(dir,'out'),frozen:true,
    assignment:{manifestPath,runId:'run',runnerId:'runner'}});
  assert.equal(result.completed,1);
  const text=await readFile(join(dir,'out','run.operations.jsonl'),'utf8');
  assert.ok(!text.includes('selector'));
  assert.deepEqual(text.trim().split('\n').map(s=>JSON.parse(s)).sort((a,b)=>a.path.localeCompare(b.path)),[
    {version:1,scenario:'shop',path:'steps[1].else[0]',outcome:'skipped',executedEffects:[]},
    {version:1,scenario:'shop',path:'steps[1].then[0]',outcome:'passed',executedEffects:[0]},
  ]);
});
