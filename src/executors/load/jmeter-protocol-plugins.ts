import {SaxesParser} from 'saxes';
import {baselineCommon, defaultJmeterPluginIds, jmeterBaselinePlugins} from './jmeter-baseline.js';
import { selectedJmeterHome, stageJmeterPlugins, jmeterCommonPlugin, jmeterConcurrencyPlugin, type JmeterPluginFile } from './jmeter-plugins.js';

export interface JmeterProtocolPlugin extends JmeterPluginFile {
  id:string; version:string; sampler:string | readonly string[]; dependencies?:readonly JmeterPluginFile[];
}

const rteRelease = 'https://github.com/Blazemeter/RTEPlugin/releases/download/v3.3.1/';
function rteFile(file:string, sha256:string):JmeterPluginFile {
  return {file,sha256,url:rteRelease + file};
}

export const protocolPlugins: readonly JmeterProtocolPlugin[] = [
  {id:'bzm-rte', version:'3.3.1', sampler:'com.blazemeter.jmeter.rte.sampler.RTESampler',
    ...rteFile('jmeter-bzm-rte-3.3.1.jar','51aa65a3ea755a676e62d86daf09529dc83aadd5e7c8d98876b5f9b86b61c01e'),
    dependencies:[
      rteFile('dm3270-lib-0.15.jar','e8868ca32314086a3bdabb1af38c23c180d20f630744a0a548f5f48cbeb675e2'),
      rteFile('jVT220-1.3.2.jar','25dfd1515e80e8ca7a208d5279830db3bc094c561617e197a3f7efba9ecc4319'),
      rteFile('jmeter-bzm-commons-0.2.4.jar','b7580117a798181d424f13b98b0b5d706dd3f843ad9482c8b5af5922afcb99a5'),
      rteFile('xtn5250-3.2.4.jar','1d114e9d7e5442a02474b715e477bf58909a87792bea0f40e19349abb04f8a82'),
    ]},
  {id:'bzm-random-csv', version:'0.8', file:'jmeter-plugins-random-csv-data-set-0.8.jar',
    sha256:'2c0cda90992d19937928b2e763eb989164f7a8045c5da0e99aee0415de8f8b1f',
    url:'https://repo.maven.apache.org/maven2/com/blazemeter/jmeter-plugins-random-csv-data-set/0.8/jmeter-plugins-random-csv-data-set-0.8.jar',
    sampler:'com.blazemeter.jmeter.RandomCSVDataSetConfig',dependencies:[jmeterCommonPlugin]},
  {id:'mqtt-xmeter', version:'2.0.2', file:'mqtt-xmeter-2.0.2-jar-with-dependencies.jar',
    sha256:'979bc63e8a026996561d6f7f255bc32aa83d298d7d0a7f51a820361dd5afb0cd',
    url:'https://raw.githubusercontent.com/emqx/mqtt-jmeter/897317fba7fb6a0520e49f8c5501c697ce68ad2c/Download/v2.0.2/mqtt-xmeter-2.0.2-jar-with-dependencies.jar',
    sampler:['net.xmeter.samplers.ConnectSampler','net.xmeter.samplers.PubSampler','net.xmeter.samplers.SubSampler','net.xmeter.samplers.DisConnectSampler']},
  {id:'jmeter-grpc-request', version:'1.2.6', file:'jmeter-grpc-request.jar',
    sha256:'3bdd71cfb13634d29379e9d73f21912330f0416e02386e853f513ece679aafae',
    url:'https://github.com/zalopay-oss/jmeter-grpc-request/releases/download/v1.2.6/jmeter-grpc-request.jar',
    sampler:'vn.zalopay.benchmark.GRPCSampler'},
];

const extensionDigests = new Set([...jmeterBaselinePlugins.map(p=>p.jar.sha256),...protocolPlugins.map(p=>p.sha256)]);
interface PluginSelection {plan?:string; controlDir?:string; launcher?:string}

// Only an actual JMX element requires a sampler. Do not fetch code because
// a comment or an embedded script mentions a class name.
function authoredSamplers(plan:string) {
  const found = new Set<string>();
  const names = new Set(protocolPlugins.flatMap(plugin=>plugin.sampler));
  if (![...names].some(name=>plan.includes('<'+name))) return found;
  const parser = new SaxesParser();
  parser.on('doctype',()=>{throw Error('Unsupported declaration in JMeter plugin plan');});
  parser.on('opentag',tag=>{if(names.has(tag.name))found.add(tag.name);});
  parser.write(plan).close();
  return found;
}

/** The install checker verifies every configured ID. Installed engines load the baseline needed by a plan. */
export async function prepareJmeterProtocolPlugins(destination:string, generatedTree:string, settings:Record<string,unknown>,
  env:NodeJS.ProcessEnv, signal:AbortSignal, required:readonly JmeterPluginFile[]=[], selection:PluginSelection={}):Promise<boolean> {
  const configured = settings.plugins === undefined ? [] : settings.plugins;
  if (!Array.isArray(configured)) throw new Error('JMeter plugins must be a list of plugin names');
  const files = new Map<string,JmeterPluginFile>();
  const add = (file:JmeterPluginFile) => {
    const previous=files.get(file.file);
    if (previous && previous.sha256!==file.sha256) throw new Error('Conflicting JMeter plugin JAR: '+file.file);
    files.set(file.file,file);
  };
  required.forEach(add);
  const hasDefaults = defaultJmeterPluginIds.every((id,i)=>configured[i]===id);
  for (const [i,name] of configured.entries()) {
    const matches = (plugin:{id:string;version:string})=>name===plugin.id || name===plugin.id+'='+plugin.version;
    const baseline = jmeterBaselinePlugins.find(matches);
    if (baseline) {
      if (hasDefaults && i<defaultJmeterPluginIds.length && selection.plan!==undefined) {
        // Generated controls and URL timers already carry their verified dependency set.
        if (required.some(file=>file.sha256===baseline.jar.sha256) || !baseline.matches.test(selection.plan)) continue;
      }
      add(baseline.jar);
      baseline.dependencies.forEach(add);
      continue;
    }
    const plugin=protocolPlugins.find(matches);
    if (!plugin) throw new Error('Unsupported JMeter plugin or version: '+String(name));
    add(plugin);
    plugin.dependencies?.forEach(add);
  }
  const authored = !generatedTree && selection.plan ? authoredSamplers(selection.plan) : undefined;
  for (const plugin of protocolPlugins) {
    const classes = typeof plugin.sampler === 'string' ? [plugin.sampler] : plugin.sampler;
    if (classes.some(name=>authored?.has(name) || generatedTree.includes('<'+name+' '))) {
      add(plugin);
      plugin.dependencies?.forEach(add);
    }
  }
  // The baseline resolves the common library at 0.7. A single JVM must not see both versions.
  if (files.has(baselineCommon.file)) files.delete(jmeterCommonPlugin.file);
  if (!files.size) return false;
  const local:JmeterPluginFile[]=[], cached:JmeterPluginFile[]=[];
  for (const file of files.values()) {
    if (selection.controlDir && [jmeterCommonPlugin.file,jmeterConcurrencyPlugin.file].includes(file.file)) local.push(file);
    else cached.push(file);
  }
  const home = await selectedJmeterHome(settings,env,selection.launcher);
  const localStaged = await stageJmeterPlugins(local,destination,selection.controlDir,settings,env,signal,home,extensionDigests);
  const cachedStaged = await stageJmeterPlugins(cached,destination,undefined,settings,env,signal,home,extensionDigests,
    hasDefaults ? baselineCommon : undefined);
  return localStaged || cachedStaged;
}
