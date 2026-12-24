// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';

const read=path=>readFileSync(new URL('../'+path,import.meta.url),'utf8');
const pins=JSON.parse(read('docs/toolchain-pins.json'));

test('pin file names exactly the four API engines and the declared xk6 extensions',()=>{
  assert.deepEqual(Object.keys(pins).sort(),['gatling','jmeter','k6','locust','xk6Extensions']);
});

// MiniPerf runs stock k6. A built-in module under k6/x/ or an xk6 build step
// means a new extension: declare it with a version in the pin file first.
test('declared xk6 extensions match what the code and images use',()=>{
  assert.ok(Array.isArray(pins.xk6Extensions));
  for(const item of pins.xk6Extensions)assert.match(item,/^[\w./-]+@v?\d+\.\d+\.\d+$/,'extension pin must be module@version');
  let used=[];
  try{used=execFileSync('git',['grep','-lE','xk6|k6/x/','--','src','scripts','Dockerfile','.github'],{cwd:new URL('..',import.meta.url),encoding:'utf8'}).split('\n').filter(Boolean);}
  catch(error){if(error.status!==1)throw error;} // exit 1 = no match
  assert.equal(used.length>0,pins.xk6Extensions.length>0,'xk6 or k6/x/ referenced in '+used+' but declared '+JSON.stringify(pins.xk6Extensions));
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
