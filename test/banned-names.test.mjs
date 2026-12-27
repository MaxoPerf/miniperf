// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync,readFileSync} from 'node:fs';

const banned=/blazemeter|taurus|\bbzt\b/i;

// Literals that another system matches exactly. Each entry is the whole literal; anything else fails.
const jmeterClasses=[
  'com.blazemeter.jmeter.threads.concurrency.ConcurrencyThreadGroupGui',
  'com.blazemeter.jmeter.threads.concurrency.ConcurrencyThreadGroup',
  'com.blazemeter.jmeter.control.VirtualUserController',
];
const randomCsv=['com.blazemeter.jmeter.RandomCSVDataSetConfigGui','com.blazemeter.jmeter.RandomCSVDataSetConfig'];
const rteSampler='com.blazemeter.jmeter.rte.sampler.';
const allowed={
  // Third-party JMeter plugins: class names, Maven coordinates and release URL.
  'src/executors/load.ts':jmeterClasses,
  'src/executors/jmeter-dsl.ts':randomCsv,
  'src/executors/load/jmeter-rte.ts':[rteSampler,'com.blazemeter.jmeter.rte.extractor.RTEExtractor'],
  'src/executors/load/jmeter-protocol-plugins.ts':['https://github.com/Blazemeter/RTEPlugin/releases/download/',
    'https://repo.maven.apache.org/maven2/com/blazemeter/',randomCsv[1],rteSampler+'RTESampler'],
  'test/fixtures/jmx-rampup.jmx':jmeterClasses,
  'test/load-jmeter-control.test.mjs':jmeterClasses,
  'test/jmeter-prewarm.test.mjs':[randomCsv[1],rteSampler+'RTESampler'],
  'src/executors/load/jmeter-iterations.ts':[jmeterClasses[1]],
  'test/jmeter-ctg-override.test.mjs':[jmeterClasses[1]],
  'test/packed-load-engines.test.mjs':jmeterClasses.slice(0,2),
};
const self='test/banned-names.test.mjs';

test('tracked files name no retired product outside the allow list',()=>{
  const files=execFileSync('git',['ls-files','-z'],{encoding:'utf8'}).split('\0').filter(file=>file&&file!==self&&existsSync(file));
  const found=[],unused=new Set(Object.keys(allowed));
  for(const file of files) {
    assert.doesNotMatch(file,banned);
    const data=readFileSync(file);
    // Compressed bytes can spell the three-letter name by chance.
    const pattern=data.includes(0)?/blazemeter|taurus/i:banned;
    let text=data.toString('latin1');
    for(const literal of allowed[file]??[]) {
      assert.ok(text.includes(literal),`${file}: remove the unused allow-list entry ${literal}`);
      text=text.replaceAll(literal,'');
    }
    unused.delete(file);
    for(const [index,line] of text.split('\n').entries()) if(pattern.test(line)) found.push(`${file}:${index+1}`);
  }
  assert.deepEqual(found,[]);
  assert.deepEqual([...unused],[],'allow-listed files that are no longer tracked');
});
