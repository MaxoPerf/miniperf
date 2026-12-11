import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp, readFile, readdir, rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {jmeterRequestTree} from '../dist/executors/jmeter-dsl.js';
import {summarizeKpiRows} from '../dist/kpi-rows.js';

const cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url));
const yaml=fileURLToPath(new URL('./fixtures/jmeter-flow.yml',import.meta.url));
const run=promisify(execFile);

test('rejects malformed controller and extractor fields before issuing requests', () => {
  for (const [request,error] of [
    [{if:'true',else:[]},/if.then must be a list/],
    [{loop:'twice',do:[]},/loop count/],
    [{transaction:'work',do:[],'typo':true},/Unsupported transaction fields/],
    [{url:'http://localhost','extract-jsonpath':{item:{jsonpath:'$.id',subject:'url'}}},/Unsupported extract-jsonpath fields/],
    [{url:'http://localhost','extract-regexp':{item:{regexp:'(x)',scope:'variable'}}},/from-variable/],
  ]) assert.throws(() => jmeterRequestTree({requests:[request]}),error);
  assert.match(jmeterRequestTree({requests:['http://localhost/${ID}/%24%7BID%7D']}), /\/\$\{ID\}\/%24%7BID%7D/);
});

for (const [parent,capture] of [[false,true],[true,true],[true,false]]) test(`native JMeter executes YAML branches and transaction outcomes with parent=${parent}, capture=${capture}`, {
  skip:!process.env.MINIPERF_JMETER_PATH, timeout:45000,
}, async t => {
  const dir=await mkdtemp(join(tmpdir(),'jmeter-flow-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const observed=[];
  const server=createServer((req,res) => {
    observed.push([req.url,req.headers['x-item']??'']);
    if (req.url==='/seed') res.writeHead(200,{'Content-Type':'application/json','X-Route':'green'}).end('{"item":"book","copies":2}');
    else if (req.url==='/unavailable') setTimeout(() => res.writeHead(503).end('currently unavailable'), 400);
    else res.end('ok');
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(() => {server.closeAllConnections(); return new Promise(resolve=>server.close(resolve));});
  const artifacts=join(dir,'out');
  await run(process.execPath,[cli,'-n',yaml,'-o','scenarios.flow.default-address=http://127.0.0.1:'+server.address().port,'-o','settings.artifacts-dir='+artifacts,'-o','settings.captureErrorBodies='+capture,...(parent ? ['-o','scenarios.flow.force-parent-sample=true'] : [])],
    {cwd:dir,env:{...process.env,HOME:dir}});
  assert.deepEqual(observed,[['/seed',''],['/item/book?route=green','book'],['/item/book?route=green','book'],['/unavailable',''],['/done','']]);
  const files=await readdir(artifacts,{recursive:true});
  const read=async match => readFile(join(artifacts,files.find(match)),'utf8');
  const jmx=await read(path=>path.endsWith('generated.jmx'));
  for (const name of ['TransactionController','LoopController','IfController','RegexExtractor','JSONPostProcessor']) assert.ok(jmx.includes('<'+name+' '));
  const rows=(await read(path=>path.startsWith('maxoperf-kpis.'))).trim().split('\n').map(JSON.parse);
  const all=summarizeKpiRows(rows), passed=summarizeKpiRows(rows,{outcome:'passed'});
  assert.equal(all.count,parent ? 3 : 6);
  assert.equal(passed.count,parent ? 2 : 4);
  assert.equal(all.outcomes.failed_error_code,parent ? 1 : 2);
  assert.ok(all.p95Ms >= 350);
  // Build the expected passed-only histogram from the successful native sampler labels.
  const timings={};
  for (const row of rows.filter(r=>r.outcome==='all' && ['seed','selected','completed'].includes(r.label))) {
    for (const [ms,n] of Object.entries(row.rt_hist)) timings[ms]=(timings[ms]??0)+n;
  }
  assert.deepEqual(passed.rtHist,timings);
  const counts=rows.filter(r=>r.outcome==='all' && r.label!=='COMBINED').reduce((out,row)=>{
    out[row.label]=(out[row.label]??0)+row.count; return out;
  },{});
  assert.deepEqual(counts,parent ? {seed:1,checkout:1,completed:1} : {seed:1,selected:2,unavailable:1,checkout:1,completed:1});
});
