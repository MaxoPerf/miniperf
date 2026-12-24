// tier: unit
import './ai-contribution-policy.test.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parse} from 'yaml';
import {catalog,inspectServer} from '../scripts/agent-tools.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const read=file=>readFile(join(root,file),'utf8');

// feature: toolKeys/description
test('discovery, packaged reference, operator instructions and client tests cover the same tools',async()=>{
  const {names,text}=await catalog();
  const skill=await read('agent-skill/SKILL.md');
  const meta=parse(skill.split('---')[1]);
  assert.equal(meta.name,'miniperf');
  assert.ok(meta.description.trim());
  assert.ok(skill.includes('](references/tools.md)'));
  assert.ok(await read('agent-skill/references/tools.md')===text,
    'MCP discovery changed. Run npm run docs:tools after building and review permissions and contracts.');
  for(const name of names)assert.ok(skill.includes('`'+name+'`'),'Add operator guidance for '+name);
});

test('CI requires the real client suites and includes docs and tests in parity review',async()=>{
  const workflow=parse(await read('.github/workflows/native.yml'));
  assert.ok(workflow.jobs['selected-native'].steps.some(step=>step.run==='npm run test:mcp'));
  const scripts=JSON.parse(await read('package.json')).scripts;
  assert.match(scripts['test:mcp'],/require-all-tests.mjs test\/qualify-mcp.mjs/);
  const review=parse(await read('.github/workflows/feature-parity.yml')).on.pull_request;
  assert.equal(review.paths,undefined);
  assert.equal(review['paths-ignore'],undefined);
  assert.ok(review.types.includes('edited')&&review.types.includes('ready_for_review'));
});

// feature: mcpTools/flow_pin mcpTools/run_start mcpTools/journey_ai_debug_start mcpTools/cloud_preview
// feature: mcpTools/cloud_apply
test('default MCP serves trusted installed guidance and validates the documented example offline',async t=>{
  const workspace=await mkdtemp(join(tmpdir(),'miniperf-guidance-'));
  t.after(()=>rm(workspace,{recursive:true,force:true}));
  await writeFile(join(workspace,'SKILL.md'),'fixture, never serve this');
  await inspectServer(workspace,[],async client=>{
    const resources=(await client.listResources()).resources;
    for(const [name,file] of [['skill','agent-skill/SKILL.md'],['tools','agent-skill/references/tools.md'],['errors','docs/errors.md']]){
      const uri='miniperf://'+name;
      assert.ok(resources.some(r=>r.uri===uri));
      const {contents}=await client.readResource({uri});
      assert.deepEqual(contents,[{uri,mimeType:'text/markdown',text:await read(file)}]);
    }
    for(const kind of ['project','lock','bundle']){
      const {contents}=await client.readResource({uri:'miniperf://schema/'+kind});
      assert.equal(JSON.parse(contents[0].text).type,'object',kind);
    }
    const names=(await client.listTools()).tools.map(t=>t.name);
    for(const name of ['run_start','cloud_preview','cloud_apply','flow_pin','journey_ai_debug_start'])assert.ok(!names.includes(name));
  });
  await inspectServer(root,[],async client=>{
    const validate=path=>client.callTool({name:'project_validate',arguments:{path}});
    const example=await validate('examples/api/journey/miniperf.yaml');
    const quoted=await validate('examples/api/journey/quoted-fields.yaml');
    assert.equal(JSON.parse(quoted.content[0].text).valid,true,quoted.content[0].text);
    assert.equal(JSON.parse(example.content[0].text).valid,true,example.content[0].text);
    const shared=JSON.parse((await validate('examples/api/journey/shared-workers.yaml')).content[0].text);
    assert.equal(shared.valid,true);
    assert.equal(shared.plan.scenarios[0].concurrency,2);
    assert.equal(shared.plan.scenarios[0].coordination,'shared-v1');
    const resized=JSON.parse((await validate('examples/api/journey/resize.yaml')).content[0].text);
    assert.equal(resized.valid,true);
    assert.equal(resized.plan.scenarios[0].initialConcurrency,2);
    assert.equal(resized.plan.scenarios[0].concurrency,4);
    assert.equal((await validate('missing-example.yaml')).isError,true);
  });
});

test('contributor entry points route feature work to the same parity rules',async()=>{
  for(const file of ['GEMINI.md','CLAUDE.md','.cursor/rules/feature-parity.mdc']){
    const source=await read(file);
    for(const target of ['AGENTS.md','CONTRIBUTING.md'])assert.ok(source.includes(target),file+' must load '+target);
    if(file.endsWith('.mdc'))assert.match(source,/^alwaysApply: true$/m);
  }
  for(const file of ['AGENTS.md','CONTRIBUTING.md','.github/pull_request_template.md']){
    const source=await read(file);
    for(const item of [/MCP/,/agent skill|operator skill/i,/SDK/,/CLI/,/TUI|terminal UI/,/YAML/,/AI provider/i,/managed/i,/check:parity/])
      assert.match(source,item,file+' must cover '+item);
  }
});

test('YAML compatibility guidance reaches contributors, agents and reviewers',async()=>{
  const skill=await read('agent-skill/SKILL.md');
  for(const term of ['camelCase','kebab-case','nested fields','both spellings','equal values','user data','third-party'])
    assert.ok(skill.includes(term),'Operator skill must explain '+term);
  for(const file of ['AGENTS.md','CONTRIBUTING.md','.cursor/rules/feature-parity.mdc','.github/pull_request_template.md']){
    const source=await read(file);
    for(const term of ['camelCase','kebab-case','duplicate','same mapping','literal','third-party','schema','editor','client','documentation'])
      assert.ok(source.includes(term),file+' must explain '+term);
  }
});

test('review requires per-interface evidence and flags unverified, omitted or duplicated rows',async()=>{
  const {incomplete}=await import('../scripts/ci/check-feature-evidence.mjs');
  const template=await read('.github/pull_request_template.md');
  const labels=incomplete(template,'');
  const yamlRow='MiniPerf YAML keys (camelCase and kebab-case)';
  assert.ok(labels.includes(yamlRow));
  assert.ok(labels.includes('Adversarial simplicity review of syntax, YAML and examples'));
  assert.ok(labels.includes('Local MCP and assistant'));
  assert.ok(labels.includes('Regression and integration tests'));
  assert.deepEqual(incomplete(template,template),labels);
  const completed=labels.map(label=>'| '+label+' | verified unchanged | fixture passed and invalid input refused |');
  const body=completed.join('\n');
  assert.deepEqual(incomplete(template,body),[]);
  assert.deepEqual(incomplete(template,completed.filter(row=>!row.includes(yamlRow)).join('\n')),[yamlRow]);
  for(const example of [body.replace('verified unchanged','unverified'),
    body.replace('fixture passed and invalid input refused','<!-- placeholder -->'),
    completed.slice(1).join('\n'),body+'\n'+completed[0]]){
    assert.deepEqual(incomplete(template,example),[labels[0]]);
  }
});

// feature: executionKeys/holdFor executionKeys/arrivalRate executionKeys/initialConcurrency stepActions/assertText
test('the MCP client plans both native YAML styles and rejects conflicting keys',async t=>{
  const workspace=await mkdtemp(join(tmpdir(),'mini-spelling-'));
  t.after(()=>rm(workspace,{recursive:true,force:true}));
  const source=await read('examples/api/journey/resize.yaml');
  const alternate=source.replace('initialConcurrency:', 'initial-concurrency:').replace('holdFor:', 'hold-for:').replace('arrivalRate:', 'arrival-rate:');
  await inspectServer(workspace,[],async client=>{
    async function validate(text){
      await writeFile(join(workspace,'case.yaml'),text);
      return client.callTool({name:'project_validate',arguments:{path:'case.yaml'}});
    }
    const plan=async text=>{
      const response=await validate(text);
      const result=JSON.parse(response.content[0].text);
      assert.equal(result.valid,true);
      return result.plan.scenarios;
    };
    assert.deepEqual(await plan(alternate),await plan(source));
    const sequence=await read('examples/api/journey/compile-on-run.yaml');
    const form=await read('examples/api/journey/reviewed-form.yaml');
    assert.deepEqual(await plan(form),await plan(form.replaceAll('assertText','assert-text')));
    assert.deepEqual(await plan(sequence),await plan(sequence.replaceAll('assertText','assert-text')));
    const invalid=await validate(sequence.replace('click, assertText','private-action, assertText'));
    assert.match(JSON.stringify(invalid.content),/action sequence/);
    assert.doesNotMatch(JSON.stringify(invalid.content),/private-action|Reserve a book/);
    const conflict=await validate(source.replace('holdFor:', 'hold-for: 1m\n    holdFor:'));
    assert.match(JSON.stringify(conflict.content),/holdFor.*hold-for/);
    const nested=await validate(source.replace('url: http', 'cookieTransfer: private-marker\n          cookie-transfer: private-marker\n          url: http'));
    assert.match(JSON.stringify(nested.content),/cookieTransfer.*cookie-transfer/);
    assert.doesNotMatch(JSON.stringify(nested.content),/private-marker/);
  });
});

// feature: mcpTools/project_validate errorCodes/dataset_exhausted
test('MCP validates dataset capacity without returning names or row contents',async t=>{
  const workspace=await mkdtemp(join(tmpdir(),'mini-dataset-'));
  t.after(()=>rm(workspace,{recursive:true,force:true}));
  const source=await read('examples/api/journey/datasets.yaml');
  await inspectServer(workspace,[],async client=>{
    const validate=async text=>{
      await writeFile(join(workspace,'case.yaml'),text);
      const response=await client.callTool({name:'project_validate',arguments:{path:'case.yaml'}});
      return JSON.parse(response.content[0].text);
    };
    assert.equal((await validate(source)).valid,true);
    const short=await validate(source.replace('concurrency: 3','concurrency: 4').replaceAll('readers','privateAccounts'));
    assert.equal(short.valid,false);
    assert.equal(short.diagnostics[0].code,'dataset_exhausted');
    assert.match(short.diagnostics[0].message,/4 rows.*3/);
    assert.doesNotMatch(JSON.stringify(short),/privateAccounts|Ada|Sam|Lee/);
  });
});

// Walk both grammars through the same nested structures so new workload
// options inside alternatives and lists get the same coverage as journeys.
function checkYamlKeys(schema,aliasFor,runtime){
  let count=0;
  function walk(node,wrap,refs=new Set()){
    if(!node||typeof node!=='object')return;
    if(node.$ref){
      if(refs.has(node.$ref))return;
      assert.ok(node.$ref.startsWith('#/'),node.$ref);
      const target=node.$ref.slice(2).split('/').reduce((value,part)=>value[part.replaceAll('~1','/').replaceAll('~0','~')],schema);
      assert.ok(target,node.$ref);
      walk(target,wrap,new Set([...refs,node.$ref]));
    }
    for(const key of ['anyOf','oneOf','allOf'])for(const option of node[key]??[])walk(option,wrap,refs);
    for(const key of ['if','then','else'])walk(node[key],wrap,refs);
    for(const child of Object.values(node.patternProperties??{}))walk(child,value=>wrap({sample:value}),refs);
    walk(node.items,value=>wrap([value]),refs);
    walk(node.additionalProperties,value=>wrap({sample:value}),refs);
    for(const [name,child] of Object.entries(node.properties??{})){
      const alias=aliasFor(name);
      if(name!==alias){
        count++;
        assert.deepEqual(node.properties[alias],child,name);
        const normalize=input=>runtime(wrap(input));
        assert.deepEqual(normalize({[name]:1}),normalize({[alias]:1}),name);
        for(const second of [1,2])
          assert.throws(()=>normalize({[name]:1,[alias]:second}),/not both/,name);
      }
      walk(child,value=>wrap({[name]:value}),refs);
    }
  }
  walk(schema,value=>value);
  return count;
}

test('each declared multiword journey key has both spellings in the editor and an explicit runtime mapping',async()=>{
  const {aliasFor,normalizeProjectKeys}=await import('../dist/journey/yaml-keys.js');
  const {normalizeTiming}=await import('../dist/journey/timing-keys.js');
  const schema=JSON.parse(await read('schemas/journey-v1.schema.json'));
  const normalize=input=>{
    const project=normalizeProjectKeys(input);
    if(project.execution)project.execution=project.execution.map(normalizeTiming);
    return project;
  };
  const count=checkYamlKeys(schema,aliasFor,normalize);
  assert.ok(count>100);
});

test('shared flows and standalone tool catalogs accept every applicable journey alias',async()=>{
  const {aliasFor,normalizeFlowKeys,normalizeServerKeys,normalizeToolKeys}=await import('../dist/journey/yaml-keys.js');
  const {$defs}=JSON.parse(await read('schemas/journey-v1.schema.json'));
  for(const [name,normalize] of [
    ['steps',value=>normalizeFlowKeys({steps:value})],
    ['tool',normalizeToolKeys],
    ['server',normalizeServerKeys],
  ]){
    assert.ok(checkYamlKeys({$defs,$ref:'#/$defs/'+name},aliasFor,normalize)>0,name);
  }
});

test('declared workload control keys have equivalent spellings and reject duplicates',async()=>{
  const {workloadExecution}=await import('../dist/workload-keys.js');
  const {aliasFor}=await import('../dist/yaml-spelling.js');
  const entries=JSON.parse(await read('schemas/catalog.json'));
  const controls=entries.filter(entry=>entry.id.endsWith('-control-config'));
  assert.ok(controls.length>=4);
  for(const id of new Set(controls.map(item=>item.id))){
    const latest=controls.filter(row=>row.id===id).sort((a,b)=>b.version.localeCompare(a.version,'en',{numeric:true}))[0];
    assert.ok(checkYamlKeys(latest.schema,aliasFor,workloadExecution)>0,id);
  }
});

test('a future nested option cannot pass parity with only one spelling or no runtime support',async()=>{
  const {aliasFor}=await import('../dist/yaml-spelling.js');
  const properties={retryDelay:{type:'number'}};
  const schema={anyOf:[{items:{$ref:'#/$defs/step'}}],$defs:{step:{properties}}};
  assert.throws(()=>checkYamlKeys(schema,aliasFor,value=>value),/retryDelay/);
  properties['retry-delay']=properties.retryDelay;
  assert.throws(()=>checkYamlKeys(schema,aliasFor,value=>value),/retryDelay/);
  assert.throws(()=>checkYamlKeys(schema,aliasFor,()=>({})),/Missing expected exception/);
});

test('every registered workload option normalizes both spellings and rejects collisions',async()=>{
  const {workloadGrammar,workloadKeys,workloadOverride}=await import('../dist/workload-keys.js');
  const {aliasFor}=await import('../dist/yaml-spelling.js');
  let checked=0;
  function visit(rule,path,wrap) {
    for(const key of rule.keys??[]){
      const alias=aliasFor(key);
      if(alias===key) continue;
      const label=[...path,key].join('.');
      const original=wrap({[key]:42});
      assert.deepEqual(workloadKeys(wrap({[alias]:42})),original,label);
      for(const row of [{[key]:42,[alias]:42},{[alias]:42,[key]:42}])
        assert.throws(()=>workloadKeys(wrap(row)),/not both/,label);
      const override=[...path,alias];
      workloadOverride(override,original);
      assert.deepEqual(override,[...path,key],label);
      checked++;
    }
    for(const [key,child] of Object.entries(rule.fields??{}))
      visit(child,[...path,key],value=>wrap({[key]:value}));
    if(rule.values) visit(rule.values,[...path,'myScenario'],value=>wrap({myScenario:value}));
    if(rule.items) visit(rule.items,[...path,'0'],value=>wrap([path.at(-1)==='requests'?{transaction:'Shop',...value}:value]));
    for(const [module,options] of Object.entries(rule.byModule??{}))
      visit(options,path,value=>wrap({module,...value}));
  }
  visit(workloadGrammar(),[],value=>value);
  assert.ok(checked>100);
});

test('CLI examples use the installed command and CI qualifies the public package',async()=>{
  for(const path of ['README.md','CONTRIBUTING.md','agent-skill/SKILL.md','docs/journeys.md','docs/assistants.md','docs/distribution.md']){
    assert.doesNotMatch(await read(path),/\bnode\s+["']?[^\s]*dist\/cli\.js\b|\bnpx\s+-g\b/,path);
  }
  for(const path of ['README.md','docs/journeys.md']){
    const guide=await read(path);
    assert.match(guide,/npm install -g @maxoperf\/miniperf/);
    assert.match(guide,/npx @maxoperf\/miniperf /);
    assert.match(guide,/^miniperf /m);
  }
  for(const path of ['test.yml','cli-publish.yml']){
    const workflow=parse(await read('.github/workflows/'+path));
    const steps=Object.values(workflow.jobs).flatMap(job=>(job.steps??[]).map(step=>step.run));
    assert.ok(steps.includes('node scripts/ci/qualify-npm.mjs'),path);
    assert.ok(steps.includes('node scripts/ci/qualify-npm.mjs --scoped'),path);
  }
});

test('trusted publishing stages only the reviewed scoped tarball and keeps the SDK bundled',async()=>{
  const workflow=parse(await read('.github/workflows/cli-publish.yml'));
  const {qualify,stage}=workflow.jobs;
  assert.equal(qualify.permissions?.['id-token'],undefined);
  assert.equal(stage.needs,'qualify');
  assert.equal(stage.environment,undefined);
  assert.equal(stage.permissions['id-token'],'write');
  assert.equal(stage.if,"github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main'");
  const commands=stage.steps.map(step=>step.run).join('\n');
  assert.match(commands,/sha256sum --check SHA256SUMS/);
  assert.ok(commands.includes('npm stage publish "./maxoperf-miniperf-$VERSION.tgz" --access public'));
  assert.doesNotMatch(commands,/npm publish|NPM_TOKEN|NODE_AUTH_TOKEN/);
  for(const path of ['README.md','packages/sdk/README.md','docs/journeys.md','agent-skill/SKILL.md']){
    const guide=await read(path);
    assert.doesNotMatch(guide,/npx miniperf-sdk|npm install .*@maxoperf\/miniperf-sdk/);
    assert.ok(guide.includes('miniperf sdk scaffold'),path);
  }
});

test('each native HTTP driver runs frozen CLI and MCP checks under strict qualification',async()=>{
  const workflow=parse(await read('.github/workflows/native.yml'));
  const load=parse(await read('.github/workflows/native-load.yml'));
  const groups=[[workflow.jobs['selected-native'],'k6,jmeter'],[load.jobs.python,'locust'],[load.jobs.jvm,'gatling']];
  for(const [job,drivers] of groups){
    const command='MINIPERF_TEST_HTTP_DRIVERS='+drivers+' node --test --test-reporter=./scripts/ci/require-all-tests.mjs test/qualify-http-drivers.mjs';
    assert.ok(job.steps.some(step=>step.run?.includes(command)),drivers);
  }
  const full=JSON.parse(await read('package.json')).scripts['test:qualification'];
  assert.match(full,/MINIPERF_TEST_HTTP_DRIVERS=k6,jmeter,locust,gatling .*require-all-tests\.mjs .*test\/qualify-http-drivers\.mjs/);
});

test('installed control qualification covers every native HTTP and browser driver without skips',async()=>{
  const selected=new Set();
  for(const name of ['native','native-load']){
    const workflow=parse(await read('.github/workflows/'+name+'.yml'));
    for(const job of Object.values(workflow.jobs)){
      for(const {run,env} of job.steps??[]){
        if(run?.includes('node scripts/ci/qualify-controls.mjs')){
          for(const driver of env.MINIPERF_CONTROL_DRIVERS.split(','))selected.add(driver);
        }
      }
    }
  }
  assert.deepEqual(selected,new Set(['k6','jmeter','gatling','locust','playwright','selenium','k6-browser']));
  const check=await read('scripts/ci/qualify-controls.mjs');
  for(const item of ['packCli','require-all-tests.mjs','qualify-control-effects.mjs','control-parity.test.mjs'])
    assert.ok(check.includes(item),item);
});
