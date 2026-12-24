// Downloads the pinned native fixtures the installation suites need and prints them as KEY=VALUE lines,
// so hosted runners execute the real-binary checks instead of skipping them. Run after `npm run build`.
import {execFileSync} from 'node:child_process';
import {appendFile,copyFile,mkdir} from 'node:fs/promises';
import {basename,join,resolve} from 'node:path';
import {jmeterBaselinePlugins} from '../../dist/executors/load/jmeter-baseline.js';
import {protocolPlugins} from '../../dist/executors/load/jmeter-protocol-plugins.js';
import {pluginUrls} from '../../dist/executors/load/jmeter-plugins.js';
import {nativeDownloadUrls,nativeToolManifests} from '../../dist/native-tools.js';
import {cachedPackageFile} from '../../dist/tools.js';

const root=resolve(process.argv[2] ?? 'install-fixtures'), jars=join(root,'jars');
await mkdir(jars,{recursive:true});

// The product downloader retries 429/503 and keeps a file whose digest already matches, such as a restored CI cache.
const fetchPinned=(urls,sha256,path)=>cachedPackageFile(path,{urls,sha256,signal:AbortSignal.timeout(600000)})
  .catch(error=>{throw new Error(`${urls[0]}: ${error.message}`,{cause:error});});

const env={};
const windows=process.platform==='win32';
for(const [tool,key] of [['k6','K6'],['vegeta','VEGETA'],['jmeter','JMETER']]) {
  const manifest=nativeToolManifests[`${tool}:${process.platform}:${process.arch}`];
  const archive=await fetchPinned(nativeDownloadUrls(manifest),manifest.sha256,join(root,manifest.url.split('/').pop()));
  env[`MINIPERF_NATIVE_${key}_ARCHIVE`]=archive;
  const home=join(root,tool);
  await mkdir(home,{recursive:true});
  // bsdtar on macOS and Windows also unpacks the zip releases.
  execFileSync(windows ? join(process.env.SystemRoot,'System32','tar.exe') : 'tar',['-xf',archive,'-C',home]);
  if(tool==='k6') env.MINIPERF_NATIVE_K6_BINARY=join(home,manifest.executable);
  if(tool==='vegeta') env.MINIPERF_NATIVE_VEGETA_BINARY=join(home,manifest.executable);
  // The JMeter shell launcher is POSIX only; on Windows the JAR is configured and run with Java.
  if(tool==='jmeter') env.MINIPERF_JMETER_PATH=join(home,'apache-jmeter-5.6.3','bin',windows?'ApacheJMeter.jar':'jmeter');
}

const randomCsv=protocolPlugins.find(plugin=>plugin.id==='bzm-random-csv' && plugin.version==='0.8');
const files=[...jmeterBaselinePlugins.flatMap(plugin=>[plugin.jar,...plugin.dependencies]),randomCsv,...(randomCsv.dependencies ?? [])];
for(const jar of new Map(files.map(file=>[file.file,file])).values()) {
  const path=await fetchPinned(pluginUrls(jar),jar.sha256,join(jars,jar.file));
  // Some suites look jars up by their published name instead of the staged one.
  const published=join(jars,basename(new URL(jar.url).pathname));
  if(published!==path) await copyFile(path,published);
}
env.MINIPERF_TEST_JMETER_BASELINE_DIR=jars;
env.MINIPERF_JMETER_PLUGINS=jars;
env.MINIPERF_JMETER_RANDOM_CSV_JAR=join(jars,randomCsv.file);
if(process.env.JAVA_HOME) env.MINIPERF_NATIVE_JAVA=join(process.env.JAVA_HOME,'bin',windows?'java.exe':'java');

const lines=Object.entries(env).map(([name,value])=>`${name}=${value}\n`).join('');
if(process.env.GITHUB_ENV) await appendFile(process.env.GITHUB_ENV,lines);
process.stdout.write(lines);
