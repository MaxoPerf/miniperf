import {readFileSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {execFileSync} from 'node:child_process';
const [source,mode]=process.argv.slice(2);
if(!source||(mode!==undefined&&mode!=='--sync'))throw Error('Usage: node scripts/runtime-plugins.mjs CHECKOUT [--sync]');
const git=(...args)=>execFileSync('git',['-C',resolve(source),...args]);
const sha=git('rev-parse','HEAD').toString().trim();
const pin='scripts/runtime-plugins.rev';
if(!mode&&sha!==readFileSync(pin,'utf8').trim())throw Error('Check out the pinned load-testing-plugins revision first');
for(const engine of ['k6','jmeter','locust','gatling']){
  const code=git('show','HEAD:'+engine+'/ai-runtime/plugin.ts');
  const copy='src/executors/load/'+engine+'-runtime-plugin.ts';
  if(mode)writeFileSync(copy,code);
  else if(!code.equals(readFileSync(copy)))throw Error('Runtime plugin drift: '+engine);
}
if(mode)writeFileSync(pin,sha+'\n');
console.log('Verified four runtime plugins from MaxoPerf/load-testing-plugins',sha);
