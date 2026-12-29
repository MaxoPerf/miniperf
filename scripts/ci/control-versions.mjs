// Linux x64 control compatibility candidates. These are fixture inputs, not the
// advertised executor catalog. The two k6 paths run in separate jobs.
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {pinnedUrls} from '../../dist/installers/index.js';
import {requireDriverVersion} from '../../dist/journey/api-driver-pin.js';
import {cachedPackageFile, extractArchive} from '../../dist/tools.js';

const k6 = '0.55.0';
export const candidates = {
  k6, 'k6-browser': k6,
  jmeter: '5.6.2',
  locust: '2.46.0',
  gatling: '3.13.4',
  playwright: '1.59.0',
  // The Selenium adapter uses W3C WebDriver directly through ChromeDriver.
  selenium: '153.0.8010.47',
};

const run = (binary, ...args) => execFileSync(binary, args, {encoding:'utf8', timeout:120000});
// A host that accepts the connection and never answers must not hold the job for
// the whole budget: bounded attempts, Maven Central and Apache files have further hosts. A cache directory
// outside the temp dir (restored by the workflow) lets a later run skip the download entirely.
const fetchFile = async (dir, url, sha256) => {
  const urls = url.startsWith('https://repo.maven.apache.org/maven2/')
    ? [url, url.replace('https://repo.maven.apache.org/maven2/','https://maven-central.storage-download.googleapis.com/maven2/')] : pinnedUrls(url);
  for (let attempt = 1;; attempt++) {
    try { return await cachedPackageFile(join(process.env.MINIPERF_CONTROL_DOWNLOADS ?? dir, sha256), {urls, sha256, hostBudgetMs:45000, signal:AbortSignal.timeout(600000)}); }
    catch (error) { if (attempt === 3 || /SHA-256 mismatch/.test(String(error?.cause?.message ?? error?.message))) throw error; }
  }
};

async function loadTool(dir, name, version) {
  // JMeter 5.6.2 is an explicitly installed API driver only. The general
  // managed installer still requires JMeter >= 5.6.3.
  const base = 'k6-v'+version+'-linux-amd64';
  const file = name === 'k6' ? {
    url:'https://github.com/grafana/k6/releases/download/v'+version+'/'+base+'.tar.gz',
    sha256:'47a43a8dbb4c1f5d5bd7b8ed6a1b8c83b35546acf989b78400b4e6ce3adaf628', executable:base+'/k6',
  } : {
    url:'https://archive.apache.org/dist/jmeter/binaries/apache-jmeter-'+version+'.tgz',
    sha256:'08696d3b6278d272342d18609e2167ef28d2d1d5f71b592809c00bbd57cc8ef0', executable:'apache-jmeter-'+version+'/bin/jmeter',
  };
  await extractArchive(await fetchFile(dir,file.url,file.sha256),dir,'tar.gz');
  process.env['MINIPERF_'+name.toUpperCase()+'_PATH'] = join(dir,file.executable);
}

function locust(dir) {
  // Use the existing hash lock for the entire Python dependency graph.
  const lock = readFileSync('scripts/ci/load-python.txt','utf8').replace(/^molotov==.*$/m,'');
  const requirements = join(dir,'requirements.txt');
  writeFileSync(requirements,lock.replace(/^locust==.*$/m,
    'locust=='+candidates.locust+' --hash=sha256:f5a90bb191d28f7e524bb52ddc702d84b2408a2c72e62dab6a9580f5bf5b0b3c'));
  run('python3.11','-m','venv',dir);
  const pip = (...args) => run(join(dir,'bin/python'),'-m','pip','--disable-pip-version-check',...args);
  pip('install','--only-binary=:all:','--require-hashes','-r',requirements);
  pip('check');
  process.env.MINIPERF_LOCUST_PATH = join(dir,'bin/locust');
}

async function gatling(dir, version) {
  const bundle = 'gatling-charts-highcharts-bundle';
  const sha = 'f2b973e08414c67d83928c0b3361bf62ed7e91376668145621b91d111a43a3d2';
  const url = 'https://repo.maven.apache.org/maven2/io/gatling/highcharts/'+bundle+'/'+version+'/'+bundle+'-'+version+'.zip';
  run('unzip','-q',await fetchFile(dir,url,sha),'-d',dir);
  const project = join(dir,bundle+'-'+version);
  const wrapper = join(project,'.mvn/wrapper/dists/apache-maven-3.9.9-bin/33b4b2b4/apache-maven-3.9.9-bin.zip');
  run('unzip','-q',wrapper,'-d',dir);
  process.env.MINIPERF_GATLING_PROJECT = project;
  process.env.MINIPERF_GATLING_MAVEN_REPOSITORY = join(project,'.m2/repository');
  process.env.MINIPERF_GATLING_PATH = join(dir,'apache-maven-3.9.9/bin/mvn');
  const {gatlingApiVersion} = await import('../../dist/executors/load/gatling-api-pom.js');
  return gatlingApiVersion(project,AbortSignal.timeout(5000));
}

async function chrome(dir) {
  const version = '153.0.8010.52';
  let binary = process.env.MINIPERF_TEST_CHROME;
  if (!binary) {
    const url = 'https://dl.google.com/linux/chrome/deb/pool/main/g/google-chrome-stable/google-chrome-stable_'+version+'-1_amd64.deb';
    run('dpkg-deb','-x',await fetchFile(dir,url,'29e0e4b5af01213915ffdb7f4e49a11956dc5fc591165c85af8688dcdff907ac'),dir);
    binary = join(dir,'opt/google/chrome/chrome');
  }
  assert.equal(run(binary,'--version').trim().split(' ').at(-1), version);
  process.env.MINIPERF_TEST_CHROME = binary;
}

async function selenium(dir, version) {
  const debs = [
    ['1fe000e8ca80d8b40ccbf737d78f5260fbfa42e2','55b44bd25c15629ab579d22bd9f45d4d30220dccb5ef9db703ade3789898ed8c'],
    // Debian bookworm libdouble-conversion3 and libminizip1 for chromium-driver.
    ['e8e0a6729c7bf624dc0dddbf246019bd54db4cd6','802b880ed900e4a8d54bab77b7551a7f3408b04891c3e5650fdc2368cc1fbc0a'],
    ['2cc669ccc8c54ec73e8b58fdbbe1321cd4fce145','b2999b980cbb9e6dcaa2d5154c9d1f1b9d55f5a0ca8166699de7ab47afaf4a36'],
  ];
  for (const [file,sha] of debs) run('dpkg-deb','-x',await fetchFile(dir,'https://snapshot.debian.org/file/'+file,sha),dir);
  writeFileSync(join(dir,'chromedriver'),'#!/bin/sh\nroot=$(dirname "$0")/usr\nLD_LIBRARY_PATH="$root/lib/x86_64-linux-gnu" exec "$root/bin/chromedriver" "$@"\n',{mode:0o700});
  process.env.PATH = dir+':'+process.env.PATH;
  assert.equal(run('chromedriver','--version').split(' ')[1],version);
}

async function playwright(dir, version) {
  // The host resolves playwright-core relative to its own dist. Never replace
  // a contributor's installation or rely on NODE_PATH for ESM resolution.
  const cwd = join(dir,'app');
  const modules = join(cwd,'node_modules');
  mkdirSync(modules,{recursive:true});
  for (const name of readdirSync('node_modules')) {
    if (name !== 'playwright-core') symlinkSync(resolve('node_modules',name),join(modules,name));
  }
  for (const file of ['package.json','dist'])
    cpSync(file,join(cwd,file),{recursive:true});
  const url = 'https://registry.npmjs.org/playwright-core/-/playwright-core-'+version+'.tgz';
  const tar = await fetchFile(dir,url,'804c7a66773fe8e5a6d37d7c7bbbf8e827713adcc979a8b7b190f580e4706d4b');
  await extractArchive(tar,dir,'tar.gz');
  symlinkSync(join(dir,'package'),join(modules,'playwright-core'));
  assert.equal(createRequire(join(cwd,'dist/cli.js'))('playwright-core/package.json').version,version);
  return cwd;
}

function requiredProofs(driver) {
  const proofs = [
    ['test/qualify-control-effects.mjs','checks frozen decisions against observed shop effects'],
    ['test/control-parity.test.mjs','executes independently exported files and launches the frozen journey with opposite decisions'],
  ];
  if (['k6','jmeter','locust','gatling'].includes(driver))
    proofs.push(['test/control-native-extensions.test.mjs','preserves reviewed hooks, source edits and ramp']);
  return proofs;
}

export function verifyResults(driver, tap) {
  const proofs = requiredProofs(driver);
  const passed = tap.split('\n').filter(line => /^ok [0-9]+ - /.test(line)).map(line => line.replace(/^ok [0-9]+ - /,''));
  for (const [,title] of proofs) assert.ok(passed.includes(driver+' '+title),'Missing proof: '+driver+' '+title);
  assert.match(tap,new RegExp('^# pass '+proofs.length+'$','m'));
  assert.match(tap,/^# fail 0$/m);
  assert.match(tap,/^# skipped 0$/m);
  assert.match(tap,/^# todo 0$/m);
}

async function qualify(driver, dir) {
  assert.equal(process.platform+'-'+process.arch,'linux-x64');
  assert.ok(Object.hasOwn(candidates,driver),'Choose a known driver');
  const version = candidates[driver];
  const tool = driver === 'k6-browser' ? 'k6' : driver;
  let cliRoot = process.cwd();
  if (['playwright','selenium','k6-browser'].includes(driver)) await chrome(dir);
  if (tool === 'playwright') cliRoot = await playwright(dir,version);
  else if (tool === 'selenium') await selenium(dir,version);
  else {
    let gatlingVersion;
    if (tool === 'gatling') gatlingVersion = await gatling(dir,version);
    else if (tool === 'locust') locust(dir);
    else await loadTool(dir,tool,version);
    await requireDriverVersion(tool,version,AbortSignal.timeout(35000),gatlingVersion);
  }
  console.log('Checking '+driver+' '+version+' on linux-x64');
  const proofs = requiredProofs(driver);
  const result = spawnSync(process.execPath,['--test','--test-concurrency=1','--test-reporter=tap',
    '--test-name-pattern=^'+driver+' ('+proofs.map(([,title]) => title).join('|')+')$',
    ...proofs.map(([file]) => file)],{
    env:{...process.env,MINIPERF_LIVE_CONTROLS:'',MINIPERF_CONTROL_DRIVERS:driver,MINIPERF_CONTROL_CLI:join(cliRoot,'dist/cli.js')},
    encoding:'utf8',timeout:420000,
  });
  process.stdout.write(result.stdout ?? '');
  process.stderr.write(result.stderr ?? '');
  if (result.error) throw result.error;
  assert.equal(result.status,0);
  verifyResults(driver,result.stdout);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dir = mkdtempSync(join(tmpdir(),'control-versions-'));
  try { await qualify(process.argv[2],dir); }
  finally { rmSync(dir,{recursive:true,force:true}); }
}
