// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {stringify} from 'yaml';
import {runJourney} from '../dist/journey/api.js';
import {validate} from '../dist/schemas/index.js';

const criteria = ['fail > 1%','p95 > 500ms'];
async function project(t,{answer=200,assignment}={}) {
  const dir = await mkdtemp(join(tmpdir(),'journey criteria results '));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const server = createServer((req,res)=>res.writeHead(answer).end('ok'));
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const file = join(dir,'shop.yaml');
  await writeFile(file,stringify({version:1,baseURL:'http://127.0.0.1:'+server.address().port,
    scenarios:{shop:{steps:[{request:'/health'}]}},execution:[{scenario:'shop',executor:'http',iterations:20}],
    reporting:[{module:'passfail',criteria}]}));
  const options = {directory:join(dir,'out'),signal:t.signal,frozen:true};
  if (assignment) {
    const manifestPath = join(dir,'assignment.json');
    await writeFile(manifestPath,JSON.stringify({version:1,scenarios:[{executor:'http',executionIndex:0,scenarioId:'scn-0000000000',scenarioRef:'shop',artifactStem:'00-scn-0000000000'}]}));
    options.assignment = {runId:'run-1',runnerId:'worker-1',manifestPath};
  }
  return {file,options,out:options.directory};
}
const rows = async out => JSON.parse(await readFile(join(out,'miniperf-criteria.json'),'utf8'));

test('a local journey run writes the outcome of each rule',async t=>{
  const {file,options,out} = await project(t);
  await runJourney(file,options);
  const result = await rows(out);
  assert.deepEqual(validate('criteria-results','1.0.0',result),[]);
  assert.deepEqual(result.criteria.map(row=>[row.rule,row.outcome,row.fail,row.text]),
    [[1,'ok',true,'fail > 1%'],[2,'ok',true,'p95 > 500ms']]);
  assert.ok(result.criteria.every(row=>!('execution' in row)));
  assert.deepEqual(result.criteria.map(row=>[row.unit,row.threshold]),[['%',1],['s',0.5]]);
  assert.deepEqual(result.criteria[1].written,{subject:'p95',condition:'>',threshold:'500ms'});
  assert.ok((await readdir(out)).includes('miniperf-verdict.json'));
});

test('a failing journey run shows the failed rule with its measured value',async t=>{
  const {file,options,out} = await project(t,{answer:500});
  await assert.rejects(runJourney(file,options),{exitCode:3});
  const [failed,other] = (await rows(out)).criteria;
  assert.deepEqual([failed.rule,failed.outcome,failed.fail],[1,'breached',true]);
  assert.ok(failed.actual > 1);
  assert.notEqual(other.outcome,'breached');
});

test('a managed assignment writes the rule results although it saves no verdict',async t=>{
  const {file,options,out} = await project(t,{assignment:true});
  await runJourney(file,options);
  const names = await readdir(out);
  assert.ok(names.includes('miniperf-criteria.json'),names.join());
  assert.ok(!names.includes('miniperf-verdict.json'));
  assert.deepEqual((await rows(out)).criteria.map(row=>row.rule),[1,2]);
});
