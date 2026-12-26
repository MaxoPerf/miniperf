// tier: unit
// The normalized plan of every committed project must not change when the journey language grows.
// Regenerate on purpose with UPDATE_GOLDEN=1.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readdirSync,readFileSync,writeFileSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {parseDocument} from 'yaml';
import {parseProject} from '../dist/journey/project.js';
import {expandNativeApi} from '../dist/journey/api-native-flows.js';
import {apiNativePlan} from '../dist/journey/api-native-plan.js';
import {splitApiGroups} from '../dist/journey/api-native-groups.js';

const golden='test/fixtures/golden-plans.json';
const sha=text=>createHash('sha256').update(text).digest('hex');
const root=resolve('.');
function files(dir){
  return readdirSync(dir,{withFileTypes:true}).flatMap(entry=>entry.name==='node_modules'?[]:
    entry.isDirectory()?files(join(dir,entry.name)):/\.ya?ml$/.test(entry.name)?[join(dir,entry.name)]:[]);
}
function normalized(read){
  let result;
  try{result=read();}catch(error){result={error:error.message};}
  return JSON.stringify(result,(_,value)=>value instanceof Map?[...value]:value instanceof Set?[...value]:value)
    .replaceAll(root,'.')
    // The lists of supported keys grow with the language.
    .replaceAll('reporting, plugins, outputs, baseURL','reporting')
    .replaceAll('driver, browser, scheduler','driver, browser').replaceAll('initialConcurrency, onFailure','initialConcurrency')
    .replaceAll('initial-concurrency, on-failure','initial-concurrency').replaceAll('runtimeAi, transport, requestHooks','runtimeAi')
    // Refusals gained a link to the page that explains them.
    .replace(/ See https:\/\/miniperf\.io\/library\/docs-[\w-]+\.html/g,'')
    // An unknown key now stops a run.
    .replaceAll('"code":"unknown_key","severity":"error"','"code":"unknown_key","severity":"warning"');
}
function plans(file,text){
  const path=resolve(file);
  return sha([
    normalized(()=>parseProject(text,path)),
    normalized(()=>splitApiGroups(text)),
    normalized(()=>apiNativePlan(expandNativeApi(text,dirname(path)).yaml)),
  ].join('\n'));
}

test('old projects keep byte-identical plans',()=>{
  const current={};
  for(const file of [...files('examples'),...files('test/fixtures')].sort()){
    // The benchmark fills this address in before it reads its projects.
    const text=readFileSync(file,'utf8').replaceAll('__BASE__','http://127.0.0.1:8765');
    if(!parseDocument(text,{prettyErrors:false}).has?.('scenarios'))continue;
    current[file]={source:sha(text),plan:plans(file,text)};
  }
  if(process.env.UPDATE_GOLDEN)return writeFileSync(golden,JSON.stringify(current,null,1)+'\n');
  const expected=JSON.parse(readFileSync(golden,'utf8'));
  // A project edited after the capture is a new input. Every untouched one must match.
  const same=Object.keys(expected).filter(file=>current[file]?.source===expected[file].source);
  assert.ok(same.length>Object.keys(expected).length*0.9,'regenerate the golden plans');
  assert.deepEqual(same.filter(file=>current[file].plan!==expected[file].plan),[]);
});
