// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile,execFileSync} from 'node:child_process';
import {mkdtemp,mkdir,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {promisify} from 'node:util';
import {stringify} from 'yaml';

// Decision (owner standing instruction 2026-12-15): custom metrics use the existing typed monitorSources
// contribution (value, unit, labels), which needs a host grant. No new hook-context surface and no ABI bump.
async function packed(t,values) {
  const dir=await mkdtemp(join(tmpdir(),'miniperf-custom-metrics-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const plugin=join(dir,'plugin'),project=join(dir,'project');
  await mkdir(plugin);await mkdir(project);
  await writeFile(join(plugin,'package.json'),JSON.stringify({name:'depth-plugin',version:'1.2.3',type:'module',exports:'./index.js'}));
  await writeFile(join(plugin,'index.js'),`let n=0;const values=${JSON.stringify(values)};
export default {manifest:{id:'depth-plugin',packageVersion:'1.2.3',sdkVersion:'^0.1.0',configSchema:{type:'object',additionalProperties:false},hooks:[],sampleKinds:[],controls:[],capabilities:[]},
contributions:{monitorSources:{depth:{create(){return async()=>({value:values[Math.min(n++,values.length-1)],unit:'count',labels:{tenant:'acme'}})}}}}};`);
  execFileSync('npm',['pack','--silent','--pack-destination',dir],{cwd:plugin,stdio:'pipe'});
  await writeFile(join(project,'package.json'),JSON.stringify({name:'p',version:'1.0.0',private:true,type:'module'}));
  execFileSync('npm',['install','--ignore-scripts','--no-audit','--no-fund',join(dir,'depth-plugin-1.2.3.tgz')],{cwd:project,stdio:'pipe'});
  await writeFile(join(project,'input.jtl'),'timeStamp,elapsed,label,responseCode,responseMessage,success\n1000,25,checkout,200,OK,true\n');
  await writeFile(join(project,'run.yaml'),stringify({settings:{'artifacts-dir':'out',plugins:['depth-plugin']},
    execution:[{executor:'external-results-loader','data-file':'input.jtl'}],
    services:[{module:'monitoring','depth-plugin:depth':[{label:'queue',metric:'depth',unit:'count',logging:true}]}]}));
  return project;
}
// The fixture plugin is unsigned, so every run opts in explicitly.
const run=(cwd,...args)=>promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'-n','--allow-unsigned-plugin',...args,'run.yaml'],{cwd,timeout:20000}).catch(error=>error);

// feature: pluginContributions/monitorSources
test('a packed plugin custom metric with its value, unit and labels reaches the monitoring report',{timeout:60000},async t=>{
  const project=await packed(t,[42,43]);
  const result=await run(project,'--allow-monitor','depth-plugin:depth');
  assert.equal(result.code??0,0,result.stdout+result.stderr);
  const csv=await readFile(join(project,'out','monitor-queue-depth.csv'),'utf8');
  assert.match(csv,/^ts,value,unit\n[\d.]+,4[23],count,tenant=acme\n/);
  const collectors=JSON.parse(await readFile(join(project,'out','monitor-results.json'),'utf8')).collectors;
  assert.deepEqual(collectors.map(c=>[c.source,c.metric,c.failed,c.dropped]),[['queue','depth',0,0]]);
  assert.ok(collectors[0].polls>=1);
});

test('negative control: without the host grant the plugin metric is refused and nothing is written',{timeout:60000},async t=>{
  const project=await packed(t,[42]);
  const result=await run(project);
  assert.equal(result.code,1,result.stdout+result.stderr);
  assert.match(result.stdout+result.stderr,/allow-monitor depth-plugin:depth/);
  assert.equal(await readFile(join(project,'out','monitor-queue-depth.csv'),'utf8').catch(()=>null),null);
});
