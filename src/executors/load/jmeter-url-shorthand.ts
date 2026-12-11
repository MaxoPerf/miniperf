import {defaultJmeterProperties} from '../../builtin-modules.js';
import {isDeepStrictEqual} from 'node:util';
import {urlRampAction} from '../../arguments.js';
import {durationMs, mapping} from '../../plan.js';
import {element, prop} from './jmeter-elements.js';
import {jmeterCommonPlugin, jmeterConcurrencyPlugin, type JmeterPluginFile} from './jmeter-plugins.js';

type Config = Record<string,unknown>;

const throughputTimer: JmeterPluginFile = {
  file:'tst-2.6.jar',sha256:'7ddcf371020fb7a4edaf9ed1f2a85a33ded8d388852fab859dfe99db89b13c1c',
  url:'https://repo.maven.apache.org/maven2/kg/apc/jmeter-plugins-tst/2.6/jmeter-plugins-tst-2.6.jar',
};

// JMeter 5.6.3 bundles Groovy. All workers share these properties and a single start time.
export const urlFeedbackRamp = `synchronized (props) {
  long now = System.currentTimeMillis().intdiv(1000L)
  String started = props.getProperty('startTime')
  if (started == null) {
    props.setProperty('startTime', now.toString())
  } else {
    long offset = now - started.toLong()
    if (offset >= 0 && offset < 60) props.setProperty('throughput', Math.max(offset * 10L, 10L).toString())
  }
}`;

export interface LocalUrlFeedback {cap:number; initial:number}
export function urlWorkload(scenario:Config,execution:Config,settings:Config) {
  const requests=scenario.requests;
  if (!Array.isArray(requests) || !isDeepStrictEqual(requests[0],urlRampAction())) return;
  if (Object.keys(scenario).some(key=>!['requests','timeout','keepalive','retrieve-resources'].includes(key))) return;
  if (!requests.slice(1).every(url=>typeof url==='string' && /^https?:\/\//i.test(url) && !url.includes('${'))) return;
  const properties=mapping(settings.properties,'JMeter properties');
  if (Object.keys(properties).some(key=>key!=='throughput' && key!=='concurrencyCap' && !Object.hasOwn(defaultJmeterProperties,key))) throw new Error('Unsupported JMeter property for a URL workload');
  const rate=execution.throughput;
  if (execution['ramp-up']!==undefined || execution['live-control']!==undefined || execution.iterations!==undefined) throw new Error('URL workload requires hold-for without iterations, ramp-up or live control');
  const duration=durationMs(execution['hold-for'])/1000;
  if (!Number.isSafeInteger(duration) || duration<=0) throw new Error('URL throughput scheduling requires a positive whole-second hold-for');
  let feedback:LocalUrlFeedback|undefined;
  if (typeof rate==='string' || typeof execution.concurrency==='string') {
    if (rate!=='${__P(throughput,600)}' || execution.concurrency!=='${__tstFeedback(Throughput_Limiter,1,${__P(concurrencyCap,1)},2)}') {
      throw new Error('Expected the supported feedback expressions for URL shorthand');
    }
    const local=/^https?:\/\/(?:127\.0\.0\.1|\[::1\])(?::\d+)?(?:[/?#]|$)/i;
    if (!requests.slice(1).every(url=>local.test(url))) throw new Error('Adaptive URL workloads require literal loopback URLs');
    if (scenario['retrieve-resources']!==false) throw new Error('Adaptive loopback runs require embedded resources to be disabled');
    const cap=properties.concurrencyCap, initial=properties.throughput;
    if ((cap!==1 && cap!==2) || duration>10) {
      throw new Error('Adaptive loopback runs support up to two workers and 10 seconds. Set modules.jmeter.properties.concurrencyCap and execution.0.hold-for.');
    }
    if (typeof initial!=='number' || !Number.isInteger(initial) || initial<1 || initial>10) throw new Error('Adaptive loopback initial throughput must be 1 to 10 samples per second');
    feedback={cap,initial};
  } else if (typeof rate!=='number' || !Number.isFinite(rate) || rate<=0 || typeof execution.concurrency!=='number') {
    throw new Error('Fixed URL workloads require numeric throughput and concurrency');
  }
  const processor=feedback ? element('JSR223PreProcessor','TestBeanGUI','Update local throughput',prop('scriptLanguage','groovy')+prop('cacheKey','true')+prop('script',urlFeedbackRamp)) : '';
  const pause=element('TestAction','TestActionGui','pause','<intProp name="ActionProcessor.action">1</intProp><intProp name="ActionProcessor.target">0</intProp>'+prop('ActionProcessor.duration','0'),processor);
  const timerType='kg.apc.jmeter.timers.VariableThroughputTimer';
  const timer=element(timerType,timerType+'Gui','Throughput_Limiter',
    '<collectionProp name="load_profile"><collectionProp name="">'+prop('',String(rate))+prop('',String(rate))+prop('',duration)+'</collectionProp></collectionProp>');
  const plugins=feedback ? [throughputTimer,jmeterCommonPlugin,jmeterConcurrencyPlugin] : [throughputTimer,jmeterCommonPlugin];
  return {scenario:{...scenario,requests:requests.slice(1),...(feedback && {'follow-redirects':false})},pause,timer,feedback,plugins};
}
