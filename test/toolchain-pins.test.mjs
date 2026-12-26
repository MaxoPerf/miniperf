// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';

const read=path=>readFileSync(new URL('../'+path,import.meta.url),'utf8');
const pins=JSON.parse(read('docs/toolchain-pins.json'));

test('pin file names the API engines, the engines that --install-tools installs and the declared xk6 extensions',()=>{
  assert.deepEqual(Object.keys(pins).sort(),['ab','apiritif','chrome','chromedriver','cpython','dotnet','edge','firefox','gatling','gatling-3.9.5','geckodriver','grinder','java','java8','jmeter','jmeter-5.5','junit','k6','locust','maven','mocha','molotov','msedgedriver','playwright','pytest','robot','selenium','siege','testng','tsung','vegeta','xk6Extensions']);
});

// Every installer pin is listed here; a second version of an engine has the version in its key.
test('installer table versions equal the pin file',async()=>{
  const {enginePins}=await import('../dist/installers/table.js');
  const {classicVersions}=await import('../dist/installers/pins-classic.js');
  const seen=new Set();
  for(const [engine,variants] of Object.entries(enginePins))for(const [index,make] of variants.entries()){
    // ab, Siege and Tsung have a pin only on a system with a published build; their versions are in pins-classic.
    const version=engine in classicVersions?classicVersions[engine]:make().version;
    const key=[engine,`${engine}-${version}`].find(k=>k in pins&&pins[k]===version);
    assert.ok(key,`${engine} ${version} is not in docs/toolchain-pins.json`);
    seen.add(key);
  }
  for(const key of Object.keys(pins))if(key!=='xk6Extensions'&&!seen.has(key)&&!['jmeter','gatling'].includes(key))assert.fail(`${key} is pinned but not installed`);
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

test('resolver and install scripts use the pinned versions',()=>{
  const tools=read('src/native-tools.ts');
  assert.match(tools,new RegExp(`version:'${pins.k6.replaceAll('.','\\.')}'`));
  assert.match(tools,new RegExp(`version:'${pins.jmeter.replaceAll('.','\\.')}'`));
  assert.match(read('src/executors/classic/gatling.ts'),new RegExp(`!=='${pins.gatling.replaceAll('.','\\.')}'`));
  assert.match(read('scripts/ci/load-python.txt'),new RegExp(`^locust==${pins.locust.replaceAll('.','\\.')} `,'m'));
  assert.match(read('scripts/ci/install-jvm-load.sh'),new RegExp(`gatling-charts-highcharts-bundle-${pins.gatling.replaceAll('.','\\.')}`));
  const toolbox=read('scripts/ci/install-toolbox.sh');
  assert.ok(toolbox.includes(`k6-v${pins.k6}-`),'toolbox k6');
  assert.ok(toolbox.includes(`apache-jmeter-${pins.jmeter}`),'toolbox jmeter');
});
