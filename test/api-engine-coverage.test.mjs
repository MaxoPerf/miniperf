import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
import {stringify} from 'yaml';
import {nativeApiExecutors} from '../dist/portable-executors.js';
import {compileNativeApi} from '../dist/journey/api-native-export.js';
import {apiNativeGroups} from '../dist/journey/api-native-groups.js';
import {limitsFor} from '../scripts/api-engine-slo.mjs';

// Coverage is derived from the executor registry. A new API executor fails here until
// it has an export, a portable test, a benchmark entry, an SLO, group coverage and a docs row.
const slo=JSON.parse(readFileSync('docs/api-engine-slo.json','utf8'));
const benchmark=readFileSync('scripts/benchmark-api-engines.mjs','utf8');
const groupsTest=readFileSync('test/api-native-groups.test.mjs','utf8');
const parity=readFileSync('docs/native-api-parity.md','utf8');
const project=stringify({version:1,execution:[{executor:'http',scenario:'a',concurrency:2,iterations:2}],
  scenarios:{a:{steps:[{id:'one',request:{url:'https://shop.example/',status:200}}]}}});

for(const engine of nativeApiExecutors){
  test(engine+' has every artifact the registry requires',()=>{
    const {files,summary}=compileNativeApi(project,engine);
    assert.ok(Object.keys(files).length>0,'native files');
    assert.equal(summary.requests,4);
    assert.ok(existsSync('test/api-portable-'+engine+'.test.mjs'),'portable round-trip test');
    assert.match(benchmark,new RegExp('\\b'+engine+':'),'benchmark engine entry');
    assert.ok(limitsFor(slo,engine).minRateRatio>0,'numeric SLO');
    assert.ok(groupsTest.includes(engine+':'),'real-engine group run');
    assert.ok(parity.toLowerCase().includes(engine==='jmeter'?'jmeter':engine),'documented');
  });
}

test('one group plan compiles for every registered engine',()=>{
  const groups=apiNativeGroups(project);
  assert.equal(groups.length,1);
  for(const engine of nativeApiExecutors)assert.ok(compileNativeApi(groups[0].yaml,engine).files);
});
