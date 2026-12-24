// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {mkdtemp,rm,writeFile,readFile,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {resolve} from 'node:path';
import {runJourney} from '../dist/journey/api.js';

// A stub judge: replies with the score named by the request's rubric text, and counts calls.
async function stub(t,score){
  const calls={app:0,judge:0};
  const server=createServer((req,res)=>{
    let body='';req.on('data',c=>body+=c);
    req.on('end',()=>{
      if(req.url==='/app'){calls.app++;return res.writeHead(200,{'content-type':'application/json'}).end('{"order":"A1"}');}
      calls.judge++;
      const reply={judge:{score:score.value,verdict:score.value>=0.5?'pass':'fail',reasoning:'stub'}};
      res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({choices:[{finish_reason:'stop',message:{content:JSON.stringify(reply)}}]}));
    });
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  return {calls,base:'http://127.0.0.1:'+server.address().port};
}
const journey=(base,extra='')=>`version: 1
name: judged
execution:
  - {executor: http, scenario: s, concurrency: 1, iterations: 1}
scenarios:
  s:
    steps:
      - request:
          url: ${base}/app
          status: 200
          judge:
            rubric: names the order
            threshold: 0.7
            judges: [{provider: local, model: m}]
${extra}`;
const run=async(t,base,yaml,dir)=>{
  const file=join(dir,'j.yaml');await writeFile(file,yaml);
  return runJourney(file,{directory:join(dir,'out'),signal:t.signal,judge:{credentials:{},endpoint:base+'/judge'}});
};
const dirFor=async t=>{const d=await mkdtemp(join(tmpdir(),'judge-rt-'));t.after(()=>rm(d,{recursive:true,force:true}));return d;};

// integration feature: cliFlags/judge-api-key-env cliFlags/judge-endpoint cliFlags/judge-model cliFlags/judge-provider
test('a journey judge step passes on a high score and writes the score row',async t=>{
  const s=await stub(t,{value:0.9}),dir=await dirFor(t);
  const result=await run(t,s.base,journey(s.base),dir);
  assert.equal(result.failed,0);assert.equal(s.calls.judge,1);
  const file=(await readdir(join(dir,'out'))).find(n=>/^journey-outcomes.*\.jsonl$/.test(n));
  const rows=(await readFile(join(dir,'out',file),'utf8')).trim().split('\n').map(l=>JSON.parse(l));
  assert.ok(rows.some(r=>r.kind==='judge'&&r.judgeScore===0.9));
});

test('a journey judge step fails the step when the judge scores low',async t=>{
  const s=await stub(t,{value:0.2}),dir=await dirFor(t);
  await assert.rejects(run(t,s.base,journey(s.base),dir),/failed: stub/);
  assert.equal(s.calls.judge,1);
});

test('a failed deterministic key never reaches the judge',async t=>{
  const s=await stub(t,{value:0.9}),dir=await dirFor(t);
  await assert.rejects(run(t,s.base,journey(s.base).replace('status: 200','status: 201'),dir),/status 200/);
  assert.equal(s.calls.judge,0);
});

test('no judge provider configured fails the step instead of passing it',async t=>{
  const s=await stub(t,{value:0.9}),dir=await dirFor(t);
  const file=join(dir,'j.yaml');
  await writeFile(file,journey(s.base).replace('judges: [{provider: local, model: m}]\n',''));
  await assert.rejects(runJourney(file,{directory:join(dir,'out'),signal:t.signal}),/judge_unavailable/);
  assert.equal(s.calls.judge,0);
});

// feature: commands/judge
test('miniperf judge calibrate prints the disagreement report through the CLI',async t=>{
  const s=await stub(t,{value:0.9}),dir=await dirFor(t);
  const evidence={kind:'api',status:200,body:'ok'};
  const judge={rubric:'ok'};
  const corpus=join(dir,'c.json');
  await writeFile(corpus,JSON.stringify([
    {name:'agree',evidence,judge,goldenVerdict:'pass'},{name:'disagree',evidence,judge,goldenVerdict:'fail'}]));
  const out=await promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'judge','calibrate',corpus,'--provider','local','--model','m','--endpoint',s.base+'/judge'],{encoding:'utf8'});
  const report=JSON.parse(out.stdout);
  assert.equal(report.cases,2);assert.equal(report.disagreements[0].case,'disagree');
  assert.equal(report.perJudgeDrift['local:m'].agreementRate,0.5);
});

const noJudges=(base)=>journey(base).replace('judges: [{provider: local, model: m}]\n','');

// feature: cliFlags/judge-endpoint cliFlags/judge-model cliFlags/judge-provider
test('miniperf run --judge-* flags configure the judge with no test seam',async t=>{
  const s=await stub(t,{value:0.9}),dir=await dirFor(t);
  const file=join(dir,'j.yaml');await writeFile(file,noJudges(s.base));
  await promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'run',file,'--judge-provider','local','--judge-model','m','--judge-endpoint',s.base+'/judge'],{encoding:'utf8',cwd:dir});
  assert.equal(s.calls.judge,1);
});

test('MINIPERF_JUDGE_* environment configures the judge for runJourney callers',async t=>{
  const s=await stub(t,{value:0.9}),dir=await dirFor(t);
  const file=join(dir,'j.yaml');await writeFile(file,noJudges(s.base));
  const saved={...process.env};
  Object.assign(process.env,{MINIPERF_JUDGE_PROVIDER:'local',MINIPERF_JUDGE_MODEL:'m',MINIPERF_JUDGE_ENDPOINT:s.base+'/judge'});
  t.after(()=>{for(const k of ['MINIPERF_JUDGE_PROVIDER','MINIPERF_JUDGE_MODEL','MINIPERF_JUDGE_ENDPOINT'])delete process.env[k];Object.assign(process.env,saved);});
  const result=await runJourney(file,{directory:join(dir,'out'),signal:t.signal});
  assert.equal(result.failed,0);assert.equal(s.calls.judge,1);
});

test('a judged step runs status, assert and assert-jsonpath checks before the judge',async t=>{
  const s=await stub(t,{value:0.9}),dir=await dirFor(t);
  const checked=extra=>journey(s.base).replace('          status: 200\n','          status: 200\n'+extra);
  const jsonpath=(path,value)=>`          assert: [{contains: order}]\n          assert-jsonpath: [{jsonpath: '${path}', expectedValue: ${value}}]\n`;
  assert.equal((await run(t,s.base,checked(jsonpath('$.order','A1')),dir)).failed,0);
  assert.equal(s.calls.judge,1);
  await assert.rejects(run(t,s.base,checked(jsonpath('$.order','B2')),await dirFor(t)),/JSONPath did not match/);
  await assert.rejects(run(t,s.base,checked('          assert: [{contains: nothing}]\n'),await dirFor(t)),/unexpected body/);
  assert.equal(s.calls.judge,1);
});

test('check and run refuse an invalid JSONPath on a judged step',async t=>{
  const s=await stub(t,{value:0.9}),dir=await dirFor(t);
  const file=join(dir,'bad.yaml');
  await writeFile(file,journey(s.base).replace('          status: 200\n',"          assert-jsonpath: [{jsonpath: 'order'}]\n"));
  await assert.rejects(promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'check',file]),
    error=>/assert-jsonpath/.test(error.stdout+error.stderr));
  await assert.rejects(run(t,s.base,await readFile(file,'utf8'),dir),/assert-jsonpath/);
  assert.equal(s.calls.judge,0);
});

test('a judge entry without a model takes --judge-model',async t=>{
  const s=await stub(t,{value:0.9}),dir=await dirFor(t),file=join(dir,'j.yaml');
  await writeFile(file,journey(s.base).replace('{provider: local, model: m}','{provider: local}'));
  await promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'check',file]);
  await promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'run',file,'--judge-model','m','--judge-endpoint',s.base+'/judge','--output',join(dir,'out')],{cwd:dir});
  assert.equal(s.calls.judge,1);
});

test('check refuses a judge provider that can never run',async t=>{
  const s=await stub(t,{value:0.9}),dir=await dirFor(t),file=join(dir,'j.yaml');
  for(const provider of ['gemini','maxoperf']){
    await writeFile(file,journey(s.base).replace('{provider: local, model: m}','{provider: '+provider+', model: m}'));
    await assert.rejects(promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'check',file]),
      error=>/judge provider/i.test(error.stdout+error.stderr));
  }
});
