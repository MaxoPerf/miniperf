// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {SDK_VERSION} from '@maxoperf/miniperf-sdk';

const dir='packages/sdk/dist/';
const frozen=JSON.parse(readFileSync('packages/sdk/test/abi-0.1.0.json','utf8'));
const declared=file=>readFileSync(dir+file,'utf8');
/** Member names of one interface declaration in the emitted types. */
function members(file,name) {
  const text=declared(file),start=text.search(new RegExp('interface '+name+'\\b'))+1;
  assert.ok(start>0,name);
  let depth=0,open=text.indexOf('{',start),end=open;
  for(;end<text.length;end++){if(text[end]==='{')depth++;if(text[end]==='}'&&--depth===0)break;}
  return [...text.slice(open+1,end).matchAll(/^ {4}(?:readonly )?(\w+)\??[:(]/gm)].map(m=>m[1]);
}

test('the 0.1.0 tool and plugin ABI keeps every frozen export and member',()=>{
  assert.equal(SDK_VERSION,frozen.sdkVersion,'bump the fixture and the changelog together with SDK_VERSION');
  const names=new Set();
  for(const file of readdirSync(dir).filter(f=>f.endsWith('.d.ts')))
    for(const m of declared(file).matchAll(/^export (?:declare )?(?:interface|type|const|function|class) (\w+)/gm)) names.add(m[1]);
  assert.deepEqual(frozen.exports.filter(name=>!names.has(name)),[],'an export was removed');
  for(const [name,file] of [['JourneyToolContext','journey.d.ts'],['PluginHookContext','index.d.ts'],['PluginHook','index.d.ts']]) {
    const have=members(file,name);
    assert.deepEqual(frozen[name].filter(member=>!have.includes(member)),[],name+' lost a member');
  }
});

test('the changelog has an entry for the current SDK version, the tool ABI and plugin guidance',()=>{
  const log=readFileSync('packages/sdk/CHANGELOG.md','utf8');
  assert.match(log,new RegExp('^## '+SDK_VERSION.replaceAll('.','\\.')+'$','m'));
  for(const heading of ['### Tool ABI','### Plugin contributions','### Guidance for plugin authors']) assert.ok(log.includes(heading),heading);
  assert.ok(JSON.parse(readFileSync('packages/sdk/package.json','utf8')).files.includes('CHANGELOG.md'));
});

test('preview engine contracts are exported beside the frozen ABI',()=>{
  const types=declared('engine.d.ts');
  for(const name of ['PluginRef','EngineContext','StepInfo','AdmitContext','Scheduler','SchedulerFactory','TransportRequest','TransportResponse',
    'Transport','TransportFactory','RequestHook','RequestHookFactory','ResponseView','Extractor','ResponseCheck','StepType','DataSource',
    'DataSourceFactory','EngineContributions']) assert.match(types,new RegExp('^export interface '+name+'\\b','m'),name);
  assert.match(types,/Preview/);
  assert.match(declared('index.d.ts'),/export type \* from '\.\/engine\.js'/);
  assert.match(declared('index.d.ts'),/interface PluginContributions extends EngineContributions/);
});
