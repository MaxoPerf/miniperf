import {builtinClass} from './builtin-modules.js';
import {mapping} from './plan.js';

export const defaultPercentiles = [0,50,90,95,99,99.9,100] as const;
export function consolidatorPercentiles(config:Record<string,unknown>, record=false):readonly number[] {
  const name = mapping(config.settings,'settings').aggregator;
  if (typeof name !== 'string') return defaultPercentiles;
  const modules = mapping(config.modules,'modules');
  const settings = mapping(modules[name],name);
  const identity = String(settings.class ?? name);
  if ((builtinClass(identity) ?? identity) !== 'consolidator') return defaultPercentiles;
  const configured = settings.percentiles === undefined ? defaultPercentiles : settings.percentiles;
  if (!Array.isArray(configured) || configured.some(p => typeof p !== 'number' || !Number.isFinite(p) || p < 0 || p > 100))
    throw new TypeError('Consolidator percentiles must be a list of numbers from 0 to 100');
  const levels = [...new Set<number>(configured)].sort((a,b) => a-b);
  if (record) config.modules = {...modules,[name]:{...settings,percentiles:levels}};
  return levels;
}

/** Native percentile displays use the low equivalent of the HDR bucket. Saved
 * transaction histograms use its high equivalent. Other sample tiers use plain milliseconds. */
export function histogramPercentiles(hist:Record<string,number>|null, levels:readonly number[], nativeHdr=true):Record<number,number|null> {
  const result:Record<number,number|null> = Object.fromEntries(levels.map(p => [p,null]));
  if (!hist || !levels.length) return result;
  const bins = Object.entries(hist).map(([v,n]) => [Number(v),n] as const).sort(([a],[b]) => a-b);
  const total = bins.reduce((n,[,count]) => n+count,0);
  let cumulative=0, index=0;
  for (const [ms,count] of bins) {
    cumulative+=count;
    const width=nativeHdr && ms>=2048 ? 2**(Math.floor(Math.log2(ms))-10) : 1;
    while (index<levels.length && levels[index]!<=100*cumulative/total) {
      result[levels[index++]!] = Math.floor(ms/width)*width/1000;
    }
  }
  return result;
}
export function percentileKey(level:number):string {
  if (Number.isInteger(level)) return level.toFixed(1);
  if (level >= 0.0001) return String(level);
  const [mantissa,exponent]=level.toExponential().split('e-');
  return mantissa+'e-'+exponent!.padStart(2,'0');
}
