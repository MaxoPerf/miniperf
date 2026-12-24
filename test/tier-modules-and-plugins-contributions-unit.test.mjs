// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {newLoadState,registerPlugin} from '../dist/plugin-register.js';
import {createSampleConsumers} from '../dist/sample-plugins.js';

const configSchema={type:'object',additionalProperties:false,required:['size'],properties:{size:{type:'integer',minimum:1}}};
const manifest={id:'acme',packageVersion:'1.0.0',sdkVersion:'^0.1.0',configSchema,hooks:[],sampleKinds:[],controls:[],capabilities:[]};
/** The registry of a host that grants these capabilities, with one contribution of a plugin. */
function register(kind,part,capabilities=[],granted=capabilities) {
  const state=newLoadState(granted);
  registerPlugin(state,{name:'acme-pack',version:'1.0.0',loaded:{manifest:{...manifest,capabilities},contributions:{[kind]:{part}}}});
  return state.registry;
}
const context={provenance:{source:'run.yml',path:'modules.part'}};
const wrong=/Invalid configuration for acme:part at run\.yml:modules\.part: \/size must be >= 1/;

// feature: pluginContributions/executors pluginContributions/readers pluginContributions/services pluginContributions/monitorSources
for(const [kind,host] of [['executors',{concurrency:5}],['readers',{'data-file':'log.txt'}],['services',{module:'acme:part'}],['monitorSources',{}]])
  test(kind+' of a plugin are created with options that match its schema',()=>{
    const part=register(kind,{create:({size},{provenance})=>({check:()=>size+' from '+provenance.source})})[kind].get('acme:part');
    // Keys that belong to the host are no options of the plugin.
    assert.equal(part.create({size:2,...host},context).check(),'2 from run.yml');
    assert.throws(()=>part.create({size:0},context),wrong);
    assert.throws(()=>part.create({size:2,other:1},context),/must NOT have additional properties/);
    assert.throws(()=>register(kind,{check(){}}),/Plugin acme-pack contribution part requires create\(\)/);
    assert.throws(()=>register(kind.slice(0,-1),{create(){}}),/Invalid contribution kind/);
  });

// feature: pluginContributions/provisioners
test('a provisioner of a plugin gets the plan, and its options are its modules entry',()=>{
  const part=register('provisioners',{create:({plan,config})=>plan.executions.length*config.modules['acme:part'].size}).provisioners.get('acme:part');
  const input=size=>({plan:{executions:[1,2]},config:{modules:{'acme:part':{size}}}});
  assert.equal(part.create(input(3),context),6);
  assert.throws(()=>part.create(input(0),context),wrong);
  assert.throws(()=>part.create({plan:{},config:{}},context),/must have required property 'size'/);
  assert.throws(()=>register('provisioners',{}),/requires create\(\)/);
});

test('only an executor learns whether the host lets it keep error bodies',()=>{
  const captures=granted=>register('executors',{create(){}},granted?['capture:error-bodies']:[]).executors.get('acme:part').capturesErrorBodies;
  assert.deepEqual([captures(true),captures(false)],[true,false]);
  assert.throws(()=>register('executors',{create(){}},['capture:error-bodies'],[]),/requires unavailable capabilities: capture:error-bodies/);
});

// feature: pluginContributions/listeners pluginContributions/aggregators workloadKeys/sample-listeners
for(const [kind,setting] of [['listeners',{'sample-listeners':['tap']}],['aggregators',{aggregator:'tap'}]])
  test('the run sends samples to '+kind+' that its settings select',async()=>{
    const seen=[],guarded=[];
    const create=({size})=>({onSample:sample=>seen.push([size,sample.label])});
    const select=(settings,modules,part={create})=>createSampleConsumers(settings,modules,register(kind,part),{},'run.yml',(instance,id)=>{guarded.push(id);return instance;});
    const [consumer,...rest]=await select(setting,{tap:{class:'acme:part',size:3}});
    assert.deepEqual([rest,guarded],[[],['acme:part']]);
    consumer.onSample({label:'cart'});
    assert.deepEqual(seen,[[3,'cart']]);
    assert.deepEqual(await select({},{tap:{class:'acme:part',size:3}}),[]);
    // An own schema replaces the one in the manifest.
    const schema={type:'object',properties:{class:{},unit:{enum:['ms']}},additionalProperties:false};
    assert.equal((await select(setting,{tap:{class:'acme:part',unit:'ms'}},{create,schema})).length,1);
    await assert.rejects(select(setting,{tap:{class:'acme:part',unit:'s'}},{create,schema}),/Invalid configuration for acme:part at run\.yml:modules\.tap: \/unit/);
    await assert.rejects(select(setting,{tap:{class:'acme:other'}}),/No (?:listener|aggregator) registered for "tap"/);
    await assert.rejects(select(setting,{tap:{class:'acme:part',size:3}},{create:()=>({})}),/Sample consumer "tap" requires onSample\(\)/);
    assert.throws(()=>register(kind,{}),/requires create\(\)/);
  });

// feature: pluginContributions/reporters
test('a reporter of a plugin is a set of phases or a factory',()=>{
  const seen=[];
  const phases=register('reporters',{onSample:sample=>seen.push(sample),flush:()=>seen.length}).reporters.get('acme:part');
  phases.onSample('a');
  assert.equal(phases.flush(),1);
  const made=register('reporters',{create:({size})=>({flush:()=>size})}).reporters.get('acme:part');
  assert.equal(made.create({size:4},context).flush(),4);
  assert.throws(()=>made.create({size:0},context),wrong);
  assert.throws(()=>register('reporters',{flush:true}),/Reporter acme:part requires a function for flush/);
  assert.throws(()=>register('reporters',{create:{}}),/Reporter acme:part requires a function for create/);
});

// feature: pluginContributions/installers
test('an installer of a plugin gets checked options',async()=>{
  const part=register('installers',{install:({size},{offline})=>({size,offline})}).installers.get('acme:part');
  assert.deepEqual(part.install({size:2},{offline:true}),{size:2,offline:true});
  assert.throws(()=>part.install({size:0},context),wrong);
  assert.throws(()=>register('installers',{create(){}}),/Installer acme:part requires install\(\)/);
});

// feature: pluginContributions/tools
test('a command tool of a plugin is reached by its full name',async()=>{
  const {tools}=register('tools',{run:args=>args.length});
  assert.equal(tools.get('acme:part').run(['a','b']),2);
  assert.equal(tools.get('part'),undefined);
  assert.throws(()=>register('tools',{create(){}}),/Command tool acme:part requires run\(\)/);
});

// feature: pluginContributions/panels
test('a panel of a plugin renders its data, and a name that breaks the full name is refused',()=>{
  const {panels}=register('panels',{title:'Errors',render:selection=>'<p>'+selection.count+'</p>'});
  assert.equal(panels.get('acme:part').render({count:2}),'<p>2</p>');
  assert.throws(()=>registerPlugin(newLoadState([]),{name:'acme-pack',version:'1.0.0',
    loaded:{manifest,contributions:{panels:{'Bad Name':{render(){}}}}}}),/Invalid panels contribution Bad Name in plugin acme-pack/);
});

// feature: pluginContributions/mcpTools
test('an MCP tool of a plugin needs the read capability and evaluate()',async()=>{
  const part={schemaVersion:'1.0.0',source:'results',inputSchema:{type:'object'},evaluate:({max},{data})=>({over:data.p95>max})};
  const {mcpTools}=register('mcpTools',part,['mcp:read']);
  assert.deepEqual(mcpTools.get('acme:part').evaluate({max:10},{data:{p95:12}}),{over:true});
  assert.throws(()=>register('mcpTools',part),/MCP tool acme:part requires mcp:read and evaluate\(\)/);
  assert.throws(()=>register('mcpTools',{...part,evaluate:undefined},['mcp:read']),/requires mcp:read and evaluate\(\)/);
  assert.throws(()=>register('mcpTools',part,['mcp:read'],[]),/requires unavailable capabilities: mcp:read/);
});

// feature: pluginContributions/inferenceProviders
test('an inference provider of a plugin needs its capability and valid limits',async()=>{
  const capabilities={operations:['compile'],maxInputBytes:4096,toolProposals:false};
  const part={version:'1.0',capabilities,async *stream({prompt}){yield {type:'text',text:prompt};}};
  const {inferenceProviders}=register('inferenceProviders',part,['assistant:inference']);
  const events=[];
  for await(const event of inferenceProviders.get('acme:part').stream({prompt:'hi'}))events.push(event);
  assert.deepEqual(events,[{type:'text',text:'hi'}]);
  assert.throws(()=>register('inferenceProviders',part),/require the assistant:inference capability/);
  for(const [change,code] of [[{version:'2.0'},'incompatible_version'],[{stream:undefined},'invalid_request'],
    [{capabilities:{...capabilities,operations:['shell']}},'invalid_request'],[{capabilities:{...capabilities,maxInputBytes:65537}},'invalid_request']])
    assert.throws(()=>register('inferenceProviders',{...part,...change},['assistant:inference']),{code});
});
