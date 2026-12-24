// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises';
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

test('named JMeter includes reject missing targets and cycles, including cycles inside loops', () => {
  const first={requests:[{foreach:'item in names',do:[{'include-scenario':'second'}]}]};
  const second={requests:[{while:'true',do:[{'include-scenario':'first'}]}]};
  assert.throws(() => jmeterRequestTree(first,{first,second}),/first -> second -> first/);
  assert.throws(() => jmeterRequestTree(first,{first}),/Unknown JMeter include-scenario: second/);
  const self={requests:[{'include-scenario':'self'}]};
  assert.throws(() => jmeterRequestTree(self,{self}),/self -> self/);
});

for (const users of [1,2]) test(`native JMeter scopes collections, while conditions and included variables with ${users} concurrent virtual user(s)`, {
  skip:!process.env.MINIPERF_JMETER_PATH, timeout:45000,
}, async t => {
  const dir=await mkdtemp(join(tmpdir(),'jmeter-includes-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const observed=new Map();
  const server=createServer((req,res) => {
    const thread=req.headers['x-thread'];
    const requests=observed.get(thread) ?? [];
    requests.push([req.url,req.headers['x-actor']]);
    observed.set(thread, requests);
    res.setHeader('content-type','application/json');
    if (req.url==='/inventory') res.end(JSON.stringify({items:[`first-${thread}`,`second-${thread}`]}));
    else if (req.url==='/poll') res.end(JSON.stringify({more:requests.filter(([path])=>path==='/poll').length===1 ? 'true' : 'false'}));
    else res.end('{}');
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(() => {server.closeAllConnections(); return new Promise(resolve=>server.close(resolve));});
  const fixture=fileURLToPath(new URL('./fixtures/jmeter-includes.yml',import.meta.url));
  const out=join(dir,'out');
  await run(process.execPath,[cli,'-n',fixture,'-o','scenarios.shop.default-address=http://127.0.0.1:'+server.address().port,
    '-o','execution.0.concurrency='+users,'-o','scenarios.shop.headers.X-Thread=${__threadNum}','-o','settings.artifacts-dir='+out],
    {cwd:dir,env:{...process.env,HOME:dir},timeout:35000});
  assert.equal(observed.size,users);
  for (let thread=1; thread<=users; thread++) {
    const first='first-'+thread, second='second-'+thread;
    const paths=['/inventory',`/buy/${first}`,`/state/${first}/shop`,`/buy/${second}`,`/state/${second}/shop`,'/poll','/poll',`/state/${second}/shop`,`/state/${second}/shop`];
    assert.deepEqual(observed.get(String(thread)),paths.map(path=>[path,'shop']));
  }
  const name=(await readdir(out)).find(name=>name.startsWith('maxoperf-kpis.'));
  const rows=(await readFile(join(out,name),'utf8')).trim().split('\n').map(JSON.parse);
  const summary=summarizeKpiRows(rows);
  assert.equal(summary.count,9*users);
  assert.equal(summary.outcomes.passed,9*users);
});


test('the CLI rejects an indirect include cycle before starting native JMeter', {
  skip:!process.env.MINIPERF_JMETER_PATH,
}, async t => {
  const dir=await mkdtemp(join(tmpdir(),'jmeter-cycle-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const config=join(dir,'cycle.yml'), artifacts=join(dir,'out');
  await writeFile(config, JSON.stringify({
    execution:[{executor:'jmeter',scenario:'a','scenario-ref':'reporting-label',iterations:1}],
    scenarios:{a:{requests:[{'include-scenario':'b'}]},b:{requests:[{'include-scenario':'a'}]}},
  }));
  await assert.rejects(run(process.execPath,[cli,'-n',config,'-o','settings.artifacts-dir='+artifacts],
    {cwd:dir,env:{...process.env,HOME:dir}}), error => {
    assert.equal(error.code,1);
    assert.match(error.stdout + error.stderr,/Recursive JMeter include-scenario: a -> b -> a/);
    return true;
  });
  const files=await readdir(artifacts,{recursive:true});
  assert.ok(files.every(path=>!path.endsWith('.jtl') && !path.endsWith('.jmx')));
});

test('HTTP session managers honor explicit flags only at the thread group boundary', () => {
  const requests=['http://127.0.0.1/'];
  const options={'store-cookie':false,'store-cache':false,'use-dns-cache-mgr':false};
  assert.equal(jmeterRequestTree({requests,...options}),jmeterRequestTree({requests}));
  for (const key of Object.keys(options)) {
    assert.throws(()=>jmeterRequestTree({requests,[key]:'false'}),/must be boolean/);
    assert.throws(()=>jmeterRequestTree({requests,protocol:'grpc',[key]:true}),/HTTP scenario/);
  }
  assert.throws(()=>jmeterRequestTree({requests:[{'include-scenario':'child'}]},
    {child:{requests,'store-cookie':true}}),/Unsupported generated scenario/);
});

test('transaction flags accept either spelling and preserve nested controllers',()=>{
  const tree=flags=>jmeterRequestTree({requests:[{transaction:'Shop',do:[{transaction:'Buy',do:['https://shop.invalid/one','https://shop.invalid/two'],...flags}]}]});
  const xml=tree({includeTimers:true,forceParentSample:true});
  assert.equal(xml,tree({'include-timers':true,'force-parent-sample':true}));
  assert.match(xml,/testname="Shop".*testname="Buy".*TransactionController.parent">true.*TransactionController.includeTimers">true/s);
  for(const key of ['includeTimers','forceParentSample']){
    const alt=key==='includeTimers'?'include-timers':'force-parent-sample';
    for(const flags of [{[key]:true,[alt]:true},{[alt]:true,[key]:true}])assert.throws(()=>tree(flags),/not both/);
  }
});
