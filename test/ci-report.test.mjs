import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync,existsSync} from 'node:fs';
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
