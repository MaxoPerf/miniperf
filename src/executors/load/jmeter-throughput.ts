import {durationMs} from '../../plan.js';
import {element,prop} from './jmeter-elements.js';

type Row=[number|string,number|string,number];

export function throughputTimer(rows:Row[]) {
  const timerType='kg.apc.jmeter.timers.VariableThroughputTimer';
  const schedule=rows.map(([start,end,seconds])=>'<collectionProp name="">'+
    prop('',String(start))+prop('',String(end))+prop('',seconds)+'</collectionProp>').join('');
  return element(timerType,timerType+'Gui','Throughput_Limiter',
    '<collectionProp name="load_profile">'+schedule+'</collectionProp>');
}

export function generatedTimer(config:Record<string,unknown>) {
  const value=config.throughput;
  const target=typeof value==='string' && /^\+?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value.trim()) ? Number(value) : value;
  if(typeof target!=='number' || !Number.isFinite(target) || target<=0 || Number(target.toFixed(3))===0)
    throw Error('JMeter throughput requires a positive decimal rate at three decimal places');
  const ramp=durationMs(config['ramp-up'])/1000, hold=durationMs(config['hold-for'])/1000;
  if(!Number.isSafeInteger(ramp) || !Number.isSafeInteger(hold) || ramp+hold>2147483647 || ramp+hold<=0)
    throw Error('JMeter throughput requires a positive 32-bit duration with ramp and hold in whole seconds');
  const rate=Number(target.toFixed(3));
  const rows:Row[]=[];
  if(ramp) rows.push([Number(Math.max(1,target/(ramp+hold)).toFixed(3)),rate,ramp]);
  if(hold) rows.push([rate,rate,hold]);
  return throughputTimer(rows);
}
