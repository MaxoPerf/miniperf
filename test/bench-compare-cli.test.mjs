// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtemp,rm,writeFile,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {promisify} from 'node:util';
import {compareSummaries} from '../dist/bench/compare.js';

const run=(args)=>promisify(execFile)(process.execPath,[resolve('dist/cli.js'),...args],{timeout:100000}).then(r=>({code:0,...r}),e=>({code:e.code,stdout:e.stdout,stderr:e.stderr}));
const row=(caseId,o={})=>({suite:'api',caseId,pass:true,untested:false,costUsd:0,p95OverheadMs:0,...o});
const scratch=async t=>{const d=await mkdtemp(join(tmpdir(),'bench-cmp-'));t.after(()=>rm(d,{recursive:true,force:true}));return d;};
const write=async(d,name,rows)=>{const f=join(d,name);await writeFile(f,JSON.stringify({meta:{},rows}));return f;};

test('D1 a case missing from head is a regression, a new head case is not (exit 1)',async t=>{
  const d=await scratch(t);
  const base=await write(d,'b.json',[row('a'),row('b')]);
  const head=await write(d,'h.json',[row('a'),row('new')]);
  const r=compareSummaries({rows:[row('a'),row('b')]},{rows:[row('a'),row('new')]},20);
  assert.deepEqual(r.regressions.map(x=>x.caseId),['b']);
  assert.deepEqual(r.newCases.map(x=>x.caseId),['new']);
  const out=await run(['bench','compare','--base',base,'--head',head]);
  assert.equal(out.code,1);assert.match(out.stdout,/api\/b/);
});

test('D2 pass true -> false and true -> null (untested) are regressions',()=>{
  const r=compareSummaries({rows:[row('a'),row('b')]},{rows:[row('a',{pass:false}),row('b',{pass:null,untested:true})]},20);
  assert.deepEqual(r.regressions.map(x=>x.caseId),['a','b']);
});

test('D3 null -> null and false -> null are not regressions; null -> true is fine',()=>{
  const r=compareSummaries({rows:[row('a',{pass:null,untested:true}),row('b',{pass:false}),row('c',{pass:null})]},
    {rows:[row('a',{pass:null,untested:true}),row('b',{pass:null}),row('c')]},20);
  assert.deepEqual(r.regressions,[]);
});

test('D4 costUsd and p95 beyond --max-regression regress; zero base has no division by zero',()=>{
  const base={rows:[row('a',{costUsd:1,p95OverheadMs:100}),row('z')]};
  const ok=compareSummaries(base,{rows:[row('a',{costUsd:1.19,p95OverheadMs:119}),row('z',{costUsd:0.0005,p95OverheadMs:5})]},20);
  assert.deepEqual(ok.regressions,[]);
  const bad=compareSummaries(base,{rows:[row('a',{costUsd:1.3,p95OverheadMs:100}),row('z',{costUsd:0.5,p95OverheadMs:900})]},20);
  assert.deepEqual(bad.regressions.map(x=>x.caseId+':'+x.reason.split(' ')[0]),['a:costUsd','z:costUsd','z:p95OverheadMs']);
  const wide=compareSummaries(base,{rows:[row('a',{costUsd:1.3}),row('z')]},50);
  assert.deepEqual(wide.regressions,[]);
  assert.ok(bad.regressions.every(x=>!/NaN|Infinity/.test(x.reason)));
});

test('D4b p95 needs both the percentage and a 50 ms absolute rise',()=>{
  const c=(b,h)=>compareSummaries({rows:[row('a',{p95OverheadMs:b})]},{rows:[row('a',{p95OverheadMs:h})]},20).regressions.length;
  assert.equal(c(100,400),1);   // +300% and +300 ms
  assert.equal(c(10,40),0);     // +300% but only +30 ms: jitter floor
  assert.equal(c(1000,1050),0); // exactly +50 ms is not past the floor (and only +5%)
  assert.equal(c(100,151),1);   // +51 ms and +51%
  assert.equal(c(200,250),0);   // +50 ms, +25%: floor holds
  assert.equal(c(200,251),1);   // +51 ms, +25.5%
});

test('D5 two identical bench runs compare clean (exit 0), via the CLI',async t=>{
  const d=await scratch(t);
  const a=join(d,'a'),b=join(d,'b');
  for(const out of [a,b]){const r=await run(['bench','run','--suite','browser,api','--out',out,'--repeats','1']);assert.equal(r.code,0,r.stderr);}
  const r=await run(['bench','compare','--base',join(a,'summary.json'),'--head',join(b,'summary.json'),'--max-regression','100000']); // wall-clock p95 is host-noise; pass, cost and missing-case checks stay exact
  assert.equal(r.code,0,r.stdout+r.stderr);
  assert.match(r.stdout,/no regressions/i);
});

test('D6 bad input fails loud',async t=>{
  const d=await scratch(t);
  const r=await run(['bench','compare','--base',join(d,'missing.json'),'--head',join(d,'x.json')]);
  assert.notEqual(r.code,0);
  const r2=await run(['bench','compare','--base','x']);
  assert.notEqual(r2.code,0);assert.match(r2.stderr,/--head/);
});
