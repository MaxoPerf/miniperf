// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync,readdirSync} from 'node:fs';
import {stringify} from 'yaml';
import {nativeApiExecutors} from '../dist/portable-executors.js';
import {compileNativeApi} from '../dist/journey/api-native-export.js';
import {apiNativeGroups} from '../dist/journey/api-native-groups.js';
import {limitsFor} from '../scripts/api-engine-slo.mjs';

// Coverage is derived from the executor registry. A new API executor fails here until
// it has an export, both plugins, a portable test, real tests that CI cannot skip, a
// benchmark entry, an SLO, group coverage, a docs row and a documented example.
const read=path=>readFileSync(path,'utf8');
const slo=JSON.parse(read('docs/api-engine-slo.json'));
const benchmark=read('scripts/benchmark-api-engines.mjs')+read('scripts/api-engine-bench-lib.mjs'); // the engine registry (configured) lives in the shared lib
const groupsTest=read('test/api-native-groups.test.mjs');
const parity=read('docs/native-api-parity.md');
const examples=read('docs/executors.md');
const realTest=read('test/api-intent-engines.test.mjs');
const strict=readdirSync('.github/workflows').flatMap(name=>read('.github/workflows/'+name).split('\n'))
  .filter(line=>line.includes('require-all-tests.mjs')&&line.includes('test/api-intent-engines.test.mjs'));
const project=stringify({version:1,execution:[{executor:'http',scenario:'a',concurrency:2,iterations:2}],
  scenarios:{a:{steps:[{id:'one',request:{url:'https://shop.example/',status:200}}]}}});

function missingArtifacts(engine){
  const holds={
    'native export':()=>{const {files,summary}=compileNativeApi(project,engine);
      return Object.keys(files).length>0&&summary.requests===4;},
    'runtime plugin':()=>existsSync('src/executors/load/'+engine+'-runtime-plugin.ts'),
    'correlation plugin':()=>existsSync('src/executors/load/'+engine+'-correlation-plugin.ts'),
    'portable round-trip test':()=>existsSync('test/api-portable-'+engine+'.test.mjs'),
    'real-engine test':()=>new RegExp('\\b'+engine+'\\b').test(realTest),
    'real-engine CI run without skips':()=>strict.some(line=>new RegExp("test-name-pattern='[^']*\\b"+engine+'\\b').test(line)),
    'benchmark entry':()=>new RegExp('\\b'+engine+':').test(benchmark),
    'numeric SLO':()=>limitsFor(slo,engine).minRateRatio>0,
    'real-engine group run':()=>groupsTest.includes(engine+':'),
    'parity docs':()=>parity.toLowerCase().includes(engine),
    'documented example':()=>new RegExp('miniperf compile \\S+ --executor '+engine+' ').test(examples),
  };
  return Object.entries(holds).filter(([,check])=>{try{return !check();}catch{return true;}}).map(([name])=>name);
}

for(const engine of nativeApiExecutors){
  test(engine+' has every artifact the registry requires',()=>assert.deepEqual(missingArtifacts(engine),[]));
}

test('an executor without artifacts fails every requirement',()=>{
  // The default SLO applies to any engine, so it is the one check a new name satisfies.
  assert.equal(missingArtifacts('vegeta').length,10);
});

test('one group plan compiles for every registered engine',()=>{
  const groups=apiNativeGroups(project);
  assert.equal(groups.length,1);
  for(const engine of nativeApiExecutors)assert.ok(compileNativeApi(groups[0].yaml,engine).files);
});
