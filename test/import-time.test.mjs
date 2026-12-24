// tier: unit
import assert from 'node:assert/strict';
import test from 'node:test';
import {readNativeReport} from '../dist/executors/import-snapshot.js';

// These readers also support live runs, where a missing clock may be supplied
// locally. Snapshot dispatch must never take that branch, even for epoch zero.
const reports={
  'mocha-json':start=>{
    const row={fullTitle:'cart'};
    return JSON.stringify({stats:{start,tests:1,passes:1,pending:0,failures:0},
      tests:[row],passes:[row],pending:[],failures:[]});
  },
  'junit-xml':start=>`<testsuite${start?` timestamp="${start}"`:''}><testcase name="cart"/></testsuite>`,
  'playwright-json':startTime=>JSON.stringify({suites:[{specs:[{title:'cart',tests:[
    {results:[{status:'passed',startTime,steps:[{title:'open'}]}]}
  ]}]}]}),
  trx:start=>`<TestRun><Results><UnitTestResult testName="cart" outcome="Passed"${
    start?` startTime="${start}"`:''}/></Results></TestRun>`,
};

for(const [format,report] of Object.entries(reports)){
  test(format+' snapshot dispatch never consults the live run clock',t=>{
    const now=t.mock.method(Date,'now',()=>987654321);
    const read=time=>[...readNativeReport(format,Buffer.from(report(time)),'shop')];
    const source=format==='mocha-json'||format==='junit-xml'?'suite':'case';
    for(const [stamp,expected] of [['1970-01-01T00:00:00Z',0],['1970-01-01T02:00:01.234+02:00',1234]]){
      const events=read(stamp);
      assert.equal(events.length,format==='playwright-json'?3:2);
      for(const row of events){
        assert.equal(row.timestamp,expected);
        assert.equal(row.timestampMs,expected);
        assert.equal(row.timestampSource,source);
      }
    }
    for(const invalid of [undefined,'2025-01-01T12:00:00','2025-02-31T12:00:00Z'])
      assert.throws(()=>read(invalid),format==='mocha-json'?/Mocha/:/timestamp/);
    assert.equal(now.mock.callCount(),0);
  });
}
