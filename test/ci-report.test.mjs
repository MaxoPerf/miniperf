// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync,writeFileSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {XMLParser} from 'fast-xml-parser';
import {writeJunit,writeSarif,writeAnnotations,compareBaseline,applyQuarantine} from '../dist/journey/ci-report.js';

const file=(f,exitCode)=>({file:f,exitCode,journeys:[{id:f,passed:exitCode===0}]});
const fixture=()=>({exitCode:3,selection:{selected:['a.yml','b.yml','c.yml'],skipped:[],fullRun:true},
  perFile:[file('a.yml',0),file('b.yml',3),file('c.yml',3)]});
const tmp=t=>{const d=mkdtempSync(join(process.env.TMPDIR||tmpdir(),'ci-report-'));t.after(()=>rmSync(d,{recursive:true,force:true}));return d;};
const parse=p=>new XMLParser({ignoreAttributes:false,attributeNamePrefix:'@_'}).parse(readFileSync(p,'utf8'));

// feature: cliFlags/format
test('JUnit counts match children and a quarantined failure is skipped with its real failure kept',async t=>{
  const out=tmp(t);
  const result=applyQuarantine(fixture(),[{id:'c.yml',reason:'flaky',since:'2026-12-01'}]);
  assert.equal(result.exitCode,3);
  const [path]=await writeJunit(result,out);
  const suites=parse(path).testsuites.testsuite;
  assert.equal(suites.length,3);
  const c=suites.find(s=>s['@_name']==='c.yml');
  assert.equal(c['@_skipped'],'1');assert.equal(c['@_failures'],'0');
  assert.equal(c.testcase.skipped['@_message'],'quarantined');
  assert.match(c['system-err'] ?? c.testcase['system-err'],/criterion breach/);
  const b=suites.find(s=>s['@_name']==='b.yml');
  assert.equal(b['@_failures'],'1');assert.ok(b.testcase.failure);
  assert.equal(suites.find(s=>s['@_name']==='a.yml')['@_tests'],'1');
});

test('SARIF declares every ruleId used and omits locations without a step position',async t=>{
  const out=tmp(t);
  const path=await writeSarif(applyQuarantine(fixture(),[{id:'c.yml',reason:'x',since:'s'}]),out);
  const sarif=JSON.parse(readFileSync(path,'utf8'));
  assert.equal(sarif.version,'2.1.0');
  const run=sarif.runs[0];
  const declared=new Set(run.tool.driver.rules.map(r=>r.id));
  assert.ok(run.tool.driver.version);
  assert.equal(run.results.length,2);
  for(const r of run.results){assert.ok(declared.has(r.ruleId));assert.equal('locations' in r,false);assert.ok(r.locations===undefined);}
  assert.ok(run.results.some(r=>r.level==='note'));
});

test('annotations carry the SPEC shape and no fabricated line',async t=>{
  const out=tmp(t);
  const path=await writeAnnotations(fixture(),out);
  const items=JSON.parse(readFileSync(path,'utf8'));
  assert.equal(items.length,2);
  assert.deepEqual(Object.keys(items[0]).sort(),['evidenceUrl','file','message','severity']);
  assert.equal(items[0].severity,'error');
});

// feature: cliFlags/baseline
test('baseline comparison tolerates a missing baseline',()=>{
  const none=compareBaseline(fixture(),undefined);
  assert.deepEqual(none.map(d=>[d.testId,d.before,d.after]),[['a.yml',undefined,'pass'],['b.yml',undefined,'fail'],['c.yml',undefined,'fail']]);
  const d=compareBaseline(fixture(),{results:[{id:'b.yml',outcome:'pass'}]});
  assert.equal(d.find(x=>x.testId==='b.yml').before,'pass');
  assert.deepEqual(compareBaseline(fixture(),'garbage').length,3);
});

// feature: cliFlags/format
test('reports name step, line, reason and breached rules from the run summary, or why a file was refused',async t=>{
  const out=tmp(t),results=tmp(t),breach=tmp(t);
  const summary=extra=>JSON.stringify({schemaVersion:'1.0.0',project:'shop',startedAt:'2026-12-22T10:00:00.000Z',durationMs:1,criteria:[],...extra});
  writeFileSync(join(results,'run-summary.json'),summary({failures:[{step:'Get order',path:'scenarios.s.steps.0',file:'shop.yaml',line:12,scenario:'s',
    action:'GET http://x/orders',status:200,elapsedMs:3,subject:'$.state',reason:'JSON value differs',expected:'confirmed',count:1}]}));
  writeFileSync(join(breach,'run-summary.json'),summary({criteria:[
    {rule:'fail > 1%',position:{rule:1},status:'failed',actual:4.2,unit:'%'},
    {rule:'p95 of Checkout > 1s',position:{rule:2},status:'failed',actual:null,unit:'s'},
    {rule:'hits < 1',position:{rule:3},status:'ok',actual:4,unit:'count'},
    // A monitor rule has no value of its own.
    {rule:'Monitor cpu > 90',position:{rule:4},status:'failed',actual:null,unit:'count',monitor:true},
    {rule:'hits of Nope > 0',position:{rule:5},status:'failed',actual:null,unit:'count'}],failures:[]}));
  const result={exitCode:3,selection:{selected:[],skipped:[],fullRun:true},perFile:[
    {...file('my shop/shop.yaml',1),results},{...file('b.yml',3),results:breach},
    {...file('sub/bad.yaml',1),results:join(out,'none'),refused:{message:process.cwd()+'/sub/bad.yaml:4:7 Unknown key urll\u0000\u001b[31m',file:'bad.yaml',line:4,column:7}},
    {...file('driver.yml',1),results:join(out,'none')}]};
  const reason='Get order: JSON value differs at $.state (expected "confirmed")';
  const items=JSON.parse(readFileSync(await writeAnnotations(result,out),'utf8'));
  const found=items.map(({file,line,message})=>[file,line,message]);
  assert.deepEqual(found.slice(0,6),[['my shop/shop.yaml',12,reason],['b.yml',undefined,'fail > 1%: 4.2 %'],
    ['b.yml',undefined,'p95 of Checkout > 1s: no data'],['b.yml',undefined,'Monitor cpu > 90'],['b.yml',undefined,'hits of Nope > 0: no data'],['sub/bad.yaml',4,'sub/bad.yaml:4:7 Unknown key urll ']]);
  assert.equal(found[6][2],'The project could not run to completion (run error, exit 1)');
  const sarif=JSON.parse(readFileSync(await writeSarif(result,out),'utf8')).runs[0].results;
  assert.equal(sarif.length,7);
  assert.deepEqual(sarif[0].locations,[{physicalLocation:{artifactLocation:{uri:'my%20shop/shop.yaml'},region:{startLine:12}}}]);
  assert.equal(sarif[0].message.text,reason);
  assert.deepEqual(sarif[5].locations[0].physicalLocation.region,{startLine:4,startColumn:7});
  const [path]=await writeJunit(result,out);
  const suites=parse(path).testsuites.testsuite;
  assert.equal(suites[0].testcase.error['@_message'],reason);
  assert.match(suites[0].testcase.error['#text'],/^my shop\/shop\.yaml:12 Get order: /);
  assert.equal(suites[1].testcase.failure['@_message'],'fail > 1%: 4.2 %; p95 of Checkout > 1s: no data; Monitor cpu > 90; hits of Nope > 0: no data');
});
