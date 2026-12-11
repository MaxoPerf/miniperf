import {isDeepStrictEqual} from 'node:util';
import {urlRampAction} from '../../arguments.js';
import {durationMs, mapping} from '../../plan.js';
import {element, prop} from './jmeter-elements.js';
import {stageJmeterPlugins} from './jmeter-plugins.js';

type Config = Record<string,unknown>;

// Both files come from the published plugins bundled with the reference JMeter 5.6.3.
const dependencies=[
  {file:'tst-2.6.jar',sha256:'7ddcf371020fb7a4edaf9ed1f2a85a33ded8d388852fab859dfe99db89b13c1c',
   url:'https://repo.maven.apache.org/maven2/kg/apc/jmeter-plugins-tst/2.6/jmeter-plugins-tst-2.6.jar'},
  {file:'cmn-0.6.jar',sha256:'1b951538abf489f0f8618ca599110f00283f42ba8c2ae52896b8f6547a3c0efb',
   url:'https://repo.maven.apache.org/maven2/kg/apc/jmeter-plugins-cmn-jmeter/0.6/jmeter-plugins-cmn-jmeter-0.6.jar'},
];

export function fixedUrlWorkload(scenario:Config,execution:Config,settings:Config) {
  const requests=scenario.requests;
  if (!Array.isArray(requests) || !isDeepStrictEqual(requests[0],urlRampAction())) return;
  if (Object.keys(scenario).some(key=>!['requests','timeout','keepalive','retrieve-resources'].includes(key))) return;
  if (!requests.slice(1).every(url=>typeof url==='string' && /^https?:\/\//i.test(url) && !url.includes('${'))) return;
  const properties=mapping(settings.properties,'JMeter properties');
  if (Object.keys(properties).some(key=>key!=='throughput' && key!=='concurrencyCap')) throw new Error('Unsupported JMeter property for a fixed URL workload');
  const rate=execution.throughput;
  if (typeof rate!=='number' || !Number.isFinite(rate) || rate<=0 || typeof execution.concurrency!=='number') {
    throw new Error('The adaptive URL profile is unavailable. Set explicit numeric execution throughput and concurrency to run a fixed profile.');
  }
  if (execution['ramp-up']!==undefined || execution['live-control']!==undefined || execution.iterations!==undefined) throw new Error('Fixed URL workload requires hold-for without iterations, ramp-up or live control');
  const duration=durationMs(execution['hold-for'])/1000;
  if (!Number.isSafeInteger(duration) || duration<=0) throw new Error('URL throughput scheduling requires a positive whole-second hold-for');
  // Literal worker count, throughput and URLs cannot read the shorthand action's internal properties.
  // Keep the native Flow Control Action in the schedule without requiring a JavaScript engine.
  const pause=element('TestAction','TestActionGui','pause','<intProp name="ActionProcessor.action">1</intProp><intProp name="ActionProcessor.target">0</intProp>'+prop('ActionProcessor.duration','0'));
  const timerType='kg.apc.jmeter.timers.VariableThroughputTimer';
  const timer=element(timerType,timerType+'Gui','Throughput_Limiter',
    '<collectionProp name="load_profile"><collectionProp name="">'+prop('',rate)+prop('',rate)+prop('',duration)+'</collectionProp></collectionProp>');
  return {scenario:{...scenario,requests:requests.slice(1)},pause,timer};
}

export async function prepareUrlPlugins(destination:string,settings:Config,env:NodeJS.ProcessEnv,signal:AbortSignal) {
  await stageJmeterPlugins(dependencies,destination,undefined,settings,env,signal);
}
