import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {createServer} from 'node:net';
import {once} from 'node:events';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {LdjsonWriter} from '../dist/ldjson.js';

const exec = promisify(execFile);
const cli = fileURLToPath(new URL('../dist/cli.js',import.meta.url));
const binary = process.env.MINIPERF_LLAMA_SERVER, model = process.env.MINIPERF_LLAMA_MODEL;

test('a local native model drafts a bounded edit and reports measured failures and p95 through the CLI',
  {skip:!binary || !model, timeout:120000}, async t => {
  const dir = await mkdtemp(join(tmpdir(),'assistant-model-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const listener = createServer();
  await new Promise(resolve => listener.listen(0,'127.0.0.1',resolve));
  const port = listener.address().port;
  await new Promise(resolve => listener.close(resolve));
  const child = spawn(binary,['-m',model,'--host','127.0.0.1','--port',String(port),'-t','2','-c','1024','-n','48','--temp','0','--seed','41','--no-webui'],{stdio:'ignore'});
  const stopped = once(child,'exit');
  void stopped.catch(() => {});
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null && child.pid) {
      child.kill('SIGTERM');
      await Promise.race([stopped,delay(5000,undefined,{ref:false})]);
      if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await stopped; }
    }
  });
  const origin = `http://127.0.0.1:${port}`;
  let ready = false;
  for (let i=0; i<200 && !ready; i++) {
    if (child.exitCode !== null || !child.pid) throw new Error('Local inference server exited before ready');
    try { ready = (await fetch(origin+'/health',{signal:AbortSignal.timeout(500)})).ok; } catch {}
    if (!ready) await delay(100);
  }
  assert.ok(ready, 'local inference server did not start');
  const run = async args => (await exec(process.execPath,[cli,'assistant',...args],{cwd:dir,timeout:30000})).stdout;
  async function ask(operation, prompt, args = [], summary) {
    const request = [operation,...args,'--endpoint',origin+'/v1','--model','local','--prompt',prompt];
    const preview = JSON.parse((await run(request)).trim().split('\n').at(-1)).preview;
    if (summary) {
      const expected = prompt+'\n\nApproved context:\n'+JSON.stringify(summary);
      assert.equal(preview.request.messages[0].content,expected);
    }
    const output = await run([...request,'--send','--approve-digest',preview.digest]);
    const previewEnd = output.indexOf(JSON.stringify({operation,provider:'local',preview})+'\n');
    assert.ok(previewEnd >= 0);
    const answer = output.slice(output.indexOf('\n',previewEnd)+1).trim();
    t.diagnostic(operation+' returned '+JSON.stringify(answer));
    return answer;
  }

  const project = {execution:[{executor:'k6',iterations:1,scenario:'cart'}],scenarios:{cart:{requests:['http://localhost/cart']}}};
  await writeFile(join(dir,'run.json'),JSON.stringify(project));
  const draft = await ask('author','Generate one JSON mapping for a performance test. Format example for five iterations: {"iterations":5}. The requested test should run 3 iterations. JSON:');
  const change = JSON.parse(draft);
  assert.deepEqual(change,{iterations:3});
  project.execution[0].iterations = change.iterations;
  const content = JSON.stringify(project), edit = ['author','--file','run.json','--content',content];
  const reviewed = JSON.parse(await run(edit)).preview;
  assert.equal(reviewed.plan.executions[0].settings.iterations,3);
  assert.equal(JSON.parse(await readFile(join(dir,'run.json'),'utf8')).execution[0].iterations,1);
  await run([...edit,'--apply','--confirm','--base-digest',reviewed.baseDigest]);
  assert.deepEqual(JSON.parse(await readFile(join(dir,'run.json'),'utf8')),project);

  for (const [outcome,category] of [['failed_assertion','assertion'],['failed_error_code','error_code']]) {
    const directory = join(dir,outcome);
    await mkdir(directory);
    const writer = await LdjsonWriter.create({directory,flushIntervalMs:0});
    for (let i=0;i<20;i++) await writer.add({
      timestampMs:1000,scenarioId:'private-scenario',scenarioRef:'private-ref',executor:'k6',label:'https://fixture.invalid/private',sampleKind:'transaction',
      outcome:i<17?'passed':outcome,elapsedMs:i<17?15:i<19?80:120,
      ...(i>=17 && {error:{code:'SYNTHETIC',message:'private-source-message'}})
    });
    await writer.finalize();
    const args = ['--results',outcome+'/maxoperf-kpis.ldjson','--include-result-summary'];
    const summary = {samples:20,failures:[{category,count:3}],p95Ms:80,p99Ms:120};
    const diagnosis = await ask('diagnose','Which failure category was observed? Reply only with the category in the report.',args,summary);
    assert.match(diagnosis,category==='assertion'?/\bassertion\b/i:/\berror[ _]code\b/i);
    assert.doesNotMatch(diagnosis,category==='assertion'?/\berror[ _]code\b/i:/\bassertion\b/i);
    if (category==='assertion') {
      const report = await ask('explain','Report p95Ms in milliseconds only.',args,summary);
      assert.deepEqual(report.match(/(?<![A-Za-z])\b\d+\b/g),['80']);
      const comparison = {
        p95DifferenceMs:65,sampleKind:'transaction',outcome:'passed',
        selected:{count:17,p95Ms:15},all:{count:20,p95Ms:80},passed:{count:17,p95Ms:15},
        failures:{assertion:0,errorCode:0,unclassified:0},knownFailures:0,unknownVerdicts:0,
      };
      const difference = await ask('explain','What is the value of "p95DifferenceMs"? Reply with the exact key and value.',
        ['--results',args[1],'--include-result-comparison','--filter','passed','--from-ms','1000','--to-ms','2000'],comparison);
      assert.deepEqual(difference.match(/(?<![A-Za-z])\b\d+\b/g),['65']);
    }
  }
});
