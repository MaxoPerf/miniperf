import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const read=path=>readFileSync(new URL('../'+path,import.meta.url),'utf8');
const pins=JSON.parse(read('docs/toolchain-pins.json'));

test('pin file names exactly the four API engines',()=>{
  assert.deepEqual(Object.keys(pins).sort(),['gatling','jmeter','k6','locust']);
});

test('resolver, workflows and install scripts use the pinned versions',()=>{
  const tools=read('src/native-tools.ts');
  assert.match(tools,new RegExp(`version:'${pins.k6.replaceAll('.','\\.')}'`));
  assert.match(tools,new RegExp(`version:'${pins.jmeter.replaceAll('.','\\.')}'`));
  assert.match(read('src/executors/classic/gatling.ts'),new RegExp(`!=='${pins.gatling.replaceAll('.','\\.')}'`));
  assert.match(read('scripts/ci/load-python.txt'),new RegExp(`^locust==${pins.locust.replaceAll('.','\\.')} `,'m'));
  assert.match(read('scripts/ci/install-jvm-load.sh'),new RegExp(`gatling-charts-highcharts-bundle-${pins.gatling.replaceAll('.','\\.')}`));
  const native=read('.github/workflows/native.yml');
  assert.ok(native.includes(`k6-v${pins.k6}-`),'native.yml k6');
  assert.ok(native.includes(`apache-jmeter-${pins.jmeter}`),'native.yml jmeter');
});
