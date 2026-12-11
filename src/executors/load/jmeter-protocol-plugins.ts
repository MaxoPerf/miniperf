import { stageJmeterPlugins, jmeterCommonPlugin, type JmeterPluginFile } from './jmeter-plugins.js';

export interface JmeterProtocolPlugin extends JmeterPluginFile {
  id:string; version:string; sampler:string | readonly string[]; dependencies?:readonly JmeterPluginFile[];
}

const protocolPlugins: JmeterProtocolPlugin[] = [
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

/** Generated plans use their sampler classes. Authored JMX can explicitly request pinned plugins. */
export async function prepareJmeterProtocolPlugins(destination:string, generatedTree:string, settings:Record<string,unknown>,
  env:NodeJS.ProcessEnv, signal:AbortSignal):Promise<boolean> {
  const configured = settings.plugins ?? [];
  if (!Array.isArray(configured)) throw new Error('JMeter plugins must be a list of plugin names');
  const selected = new Set<JmeterProtocolPlugin>();
  for (const name of configured) {
    const plugin = protocolPlugins.find(p => name === p.id || name === p.id+'='+p.version);
    if (!plugin) throw new Error(`Unsupported JMeter plugin or version: ${String(name)}`);
    selected.add(plugin);
  }
  for (const plugin of protocolPlugins) {
    const classes = typeof plugin.sampler === 'string' ? [plugin.sampler] : plugin.sampler;
    if (classes.some(name => generatedTree.includes('<'+name+' '))) selected.add(plugin);
  }
  if (!selected.size) return false;
  const files = new Map<string,JmeterPluginFile>();
  for (const plugin of selected) {
    for (const file of [plugin,...(plugin.dependencies ?? [])]) {
      const previous = files.get(file.file);
      if (previous && previous.sha256 !== file.sha256) throw new Error(`Conflicting JMeter plugin JAR: ${file.file}`);
      files.set(file.file,file);
    }
  }
  await stageJmeterPlugins([...files.values()],destination,undefined,settings,env,signal);
  return true;
}
