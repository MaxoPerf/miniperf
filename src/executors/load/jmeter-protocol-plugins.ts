import { stageJmeterPlugins } from './jmeter-plugins.js';

export interface JmeterProtocolPlugin {
  id:string; version:string; file:string; sha256:string; url:string; sampler:string | readonly string[];
}

const protocolPlugins: JmeterProtocolPlugin[] = [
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
  await stageJmeterPlugins([...selected],destination,undefined,settings,env,signal);
  return true;
}
