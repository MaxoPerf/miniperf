// tier: e2e
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { parse } from 'yaml';
import { catalog, validate, inferVersion, minimumVersion } from '../dist/schemas/index.js';

const id = 'journey-project';
const errors = (value) => validate(id, '1.14.0', value);
test('editor and CLI expose the registered schema offline and all standalone project examples conform', async () => {
  const schema = catalog.find((e) => e.id === id)?.schema;
  assert.ok(schema);
  assert.deepEqual(
    JSON.parse(await readFile('schemas/journey-v1.schema.json', 'utf8')),
    schema,
  );
  assert.deepEqual(
    JSON.parse(
      execFileSync(process.execPath, ['dist/cli.js', 'project', 'schema'], {
        encoding: 'utf8',
      }),
    ),
    schema,
  );
  // Examples that use a newer feature validate against the release that introduced it.
  const newer = {'judge.yaml':'1.26.0','miniperf.yaml':'1.35.0','tunnel.yaml':'1.35.0',
    // A sentence as a whole step needs 1.33.0.
    ...Object.fromEntries(['browse','checkout','cloud-provider','forest-agent','providers','sign-in'].map(name=>[name+'.yaml','1.33.0']))};
  let count = 0;
  for (const name of await readdir('examples/api/journey')) {
    if (!name.endsWith('.yaml') || name.endsWith('.lock.yaml')) continue;
    const project = parse(await readFile('examples/api/journey/' + name, 'utf8'));
    if (!project.scenarios) continue;
    count++;
    const found = validate(id, newer[name] ?? '1.14.0', project);
    assert.deepEqual(found, [], name + ': ' + found.slice(0, 4).join(', '));
    assert.equal(inferVersion(id, project), newer[name] ?? (name==='mcp-tunnel.yaml'?'1.13.0':name==='resource.yaml'?'1.12.0':name==='runtime-lookup.yaml'?'1.11.0':['forest.yaml','debug-ai.yaml'].includes(name)?'1.10.0':name==='retry.yaml'?'1.9.0':name==='guidance.yaml'?'1.8.0':name==='reviewed-form.yaml'?'1.14.0':name==='compile-on-run.yaml'?'1.4.0':['resize.yaml','cities.yaml','mixed.yaml','live-loop.yaml','loop-hooks.yaml','sdk-hooks.yaml','elements.yaml'].includes(name)?'1.3.0':['debug.yaml','twins.yaml','named-twins.yaml','managed-reservation.yaml'].includes(name)?'1.1.0':'1.0.0'),name);
  }
  assert.ok(count >= 20);
});

test('editor diagnostics cover mixed actions, nested mistakes, unknown grants and execution settings', () => {
  const make = (step, config = {}) => ({
    ...config,
    scenarios: { cart: { steps: [step] } },
  });
  const valid = make({ ai: { instruction: 'Click Save', mode: 'compiled' } });
  assert.deepEqual(errors(valid), []);
  assert.throws(() => inferVersion(id, { ...valid, version: 2 }));
  for (const project of [
    { ...valid, version: 2 },
    { ...valid, excution: [] },
    { scenarios: {} },
    make({ ai: 'Click', request: { url: 'x' } }),
    make({ repeat: 2, steps: [{ clik: '#save' }] }),
    make({ ai: { mode: 'runtime', action: 'invent', instruction: 'Click' } }),
    make({ ai: { mode: 'frozen', instruction: 'Click' } }),
    make({ ai: { instruction: 'Check stock', tools: ['lookup'] } }),
    make({ ai: { mode: 'runtime', action: null, instruction: 'Check stock' } }),
    make({ request: { method: 'GET' } }),
    make({ assert: true }, { tools: { catalog: { http: 'invalid' } } }),
    make({ call: 'bad' }),
    make({ call: 'a.b', hooks: { beforeEach: [] } }),
    make({ assert: true }, { hooks: { beforeRnu: [] } }),
    make(
      { assert: true },
      {
        tools: {
          shop: { module: 'shop.mjs', functions: { buy: { ai: 'yes' } } },
        },
      },
    ),
    make(
      { assert: true },
      { execution: [{ scenario: 'cart', concurrency: 0 }] },
    ),
    make({ assert: true }, { browser: 'phantom' }),
    make(
      { assert: true },
      {
        mcp: {
          servers: {
            inventory: { url: 'https://example.test', command: 'node' },
          },
        },
      },
    ),
    make(
      { assert: true },
      {
        mcp: {
          servers: { inventory: { command: 'node', expectedVersion: '*' } },
        },
      },
    ),
  ])
    assert.ok(errors(project).length, JSON.stringify(project));
});

test('actual compiled actions and packed files validate with their own versioned contracts', async (t) => {
  const { mkdtemp, writeFile, rm } = await import('node:fs/promises');
  const { join, resolve } = await import('node:path');
  const dir = await mkdtemp(resolve('.contract-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { env } = await (await import('./helpers-reader.mjs')).readerEnv(t);
  const cli = (...args) =>
    JSON.parse(
      execFileSync(
        process.execPath,
        [resolve('dist/cli.js'), ...args, '--json'],
        { cwd: dir, encoding: 'utf8', env },
      ),
    );
  await writeFile(
    join(dir, 'miniperf.yaml'),
    'version: 1\nscenarios:\n  browse:\n    steps:\n      - ai: Click button "Reserve book"\n',
  );
  cli('compile');
  const { revision } = cli('project', 'pack');
  cli('project', 'pack', '--output', 'bundle.json', '--revision', revision);
  const lock = parse(await readFile(join(dir, 'miniperf.lock.yaml'), 'utf8'));
  const bundle = JSON.parse(await readFile(join(dir, 'bundle.json'), 'utf8'));
  for (const [kind, value] of Object.entries({ lock, bundle })) {
    const name = 'journey-' + kind;
    assert.deepEqual(validate(name, '1.0.0', value), []);
    assert.equal(inferVersion(name, value), '1.0.0');
    assert.deepEqual(
      cli('project', 'schema', kind),
      catalog.find((e) => e.id === name).schema,
    );
    assert.deepEqual(
      cli('project', 'schema', kind),
      JSON.parse(await readFile('schemas/' + name + '-v1.schema.json', 'utf8')),
    );
    for (const version of [undefined, 2, '1']) {
      const bad = { ...value, version };
      assert.throws(() => inferVersion(name, bad));
      assert.ok(validate(name, '1.0.0', bad).length);
    }
  }
  assert.ok(
    validate('journey-bundle', '1.0.0', { ...bundle, revision: 'unknown' })
      .length,
  );
  assert.ok(
    validate('journey-bundle', '1.0.0', {
      ...bundle,
      bindings: { env: ['x.y'], secret: [] },
    }).length,
  );
  lock.scenarios.browse.steps[0].actions = [{ scriptEval: 'never' }];
  assert.ok(validate('journey-lock', '1.0.0', lock).length);
});

test('ordered pins use the additive project schema while single mappings keep their historical version',()=>{
  const item={assertText:{locators:[{by:'css',value:'.receipt'}],expected:'Renewed'}};
  const project=compiled=>({scenarios:{shop:{steps:[{ai:{action:'assert',instruction:'Verify',compiled}}]}}});
  assert.equal(inferVersion(id,project(item)),'1.0.0');
  assert.equal(inferVersion(id,project([item,item])),'1.1.0');
  assert.ok(validate(id,'1.0.0',project([item])).length);
  assert.deepEqual(errors(project([item,item])),[]);
  for(const list of [[],[{}],[{...item,click:{css:'button'}}],[{call:'tool.x'}],Array(41).fill(item)])
    assert.ok(errors(project(list)).length);
});

test('editor and runtime accept either spelling and reject both together', async()=>{
  const {parseProject}=await import('../dist/journey/project.js');
  const input={version:1,execution:[{scenario:'demo',concurrency:4,'initial-concurrency':2,'arrival-rate':2,rampUp:'1s',holdFor:'2s'}],
    scenarios:{demo:{'variables-lifetime':'virtualUser',steps:[{forEach:['x'],do:[{'assert-text':{css:'p',expected:'x'}}]}]}}};
  assert.deepEqual(errors(input),[]);
  assert.equal(inferVersion(id,input),'1.3.0');
  assert.equal(parseProject(JSON.stringify(input),'example.yaml').plans[0].pacing.durationMs,3000);
  for (const [where,key,value] of [
    [input.execution[0],'initialConcurrency',2],[input.execution[0],'arrivalRate',2],
    [input.execution[0],'hold-for','2s'],[input.execution[0],'ramp-up','1s'],
    [input.scenarios.demo,'variablesLifetime','iteration'],
    [input.scenarios.demo.steps[0],'for-each',[]],
    [input.scenarios.demo.steps[0].do[0],'assertText',{}],
  ]){
    where[key]=value;
    assert.ok(errors(input).length,key);
    assert.throws(()=>parseProject(JSON.stringify(input),'example.yaml'),/Choose either|conflicts/);
    delete where[key];
  }
});

test('ordered compiler intent requires the new reader and preserves older spelling guards',async()=>{
  const {minimumVersion,checkCompatibility}=await import('../dist/schemas/index.js');
  const project=action=>({scenarios:{shop:{steps:[{ai:{action,instruction:'Check both'}}]}}});
  const valid=project(['click','assert-text','assertText']);
  assert.equal(minimumVersion(id,valid),'1.4.0');
  assert.equal(inferVersion(id,valid),'1.4.0');
  assert.ok(validate(id,'1.3.0',valid).length);
  for(const action of [[],['call'],Array(41).fill('click')]) assert.ok(errors(project(action)).length);
  const schema=version=>structuredClone(catalog.find(e=>e.id===id&&e.version===version).schema);
  const changed=schema('1.4.0');
  delete changed.$defs.execution.properties['hold-for'];
  assert.ok(checkCompatibility(schema('1.2.0'),changed,'1.2.0','1.4.0','Changed').length);
});

test('form pins select a compatible reader without inspecting request data',async()=>{
  const {minimumVersion}=await import('../dist/schemas/index.js');
  const project=step=>({scenarios:{shop:{steps:[{repeat:1,do:[step]}]}}});
  for(const pin of [{go:'https://example.test/'},{press:{css:'button',key:'Enter'}},{wait:{css:'button'}}]){
    for(const compiled of [pin,[pin]]){
      const input=project({ai:{action:'act',instruction:'Reserve',compiled}});
      assert.deepEqual(errors(input),[]);
      assert.equal(minimumVersion(id,input),'1.5.0');
      assert.equal(inferVersion(id,input),'1.5.0');
      if(Array.isArray(compiled))assert.ok(validate(id,'1.4.0',input).length);
    }
    const literal=project({request:{url:'https://example.test/',body:{ai:{compiled:pin}}}});
    assert.equal(inferVersion(id,literal),'1.0.0');
  }
});

test('checkout fixture inputs bind CSS IDs with either YAML spelling',()=>{
  const project=fields=>({scenarios:{guest:{steps:[{ai:{instruction:'Perform checkout',...fields}}]}}});
  for(const name of ['formInputs','form-inputs']){
    const fields={[name]:{'#city':'Portland'}};
    assert.equal(inferVersion(id,project(fields)),'1.6.0');
    assert.deepEqual(errors(project(fields)),[]);
    for(const bad of [{[name]:{}},{[name]:{'#city':'${secret.a}'}},{[name]:{city:'Portland'}},
      {...fields,mode:'runtime',action:'act'},{...fields,tools:['shop']},{...fields,compiled:[{click:{css:'button'}}]}])
      assert.ok(errors(project(bad)).length);
  }
  assert.ok(errors(project({formInputs:{'#city':'a'},'form-inputs':{'#city':'b'}})).length);
});

test('new field guards cannot restrict existing AI fields',async()=>{
  const {checkCompatibility}=await import('../dist/schemas/index.js');
  const schema=v=>structuredClone(catalog.find(e=>e.id===id&&e.version===v).schema);
  const after=schema('1.6.0');
  const check=()=>checkCompatibility(schema('1.5.0'),after,'1.5.0','1.6.0','Add form inputs');
  assert.deepEqual(check(),[]);
  after.$defs.ai.allOf.push({not:{required:['instruction']}});
  assert.ok(check().some(error=>error.includes('allOf')));
});

test('synthetic compile data has an explicit reader and is distinct from literal bindings',()=>{
  const project=fields=>({scenarios:{guest:{steps:[{ai:{instruction:'Perform checkout',data:'synthetic',...fields}}]}}});
  assert.equal(inferVersion(id,project({})),'1.7.0');
  assert.deepEqual(errors(project({})),[]);
  for(const other of [{data:true},{data:'supplied'},{formInputs:{'#city':'Portland'}},{'form-inputs':{'#city':'Portland'}},{mode:'runtime',action:'type'},{tools:['shop']}])
    assert.ok(errors(project(other)).length);
});

test('file directives select 1.8 only in guidance scopes and preserve step fields',async()=>{
  const {minimumVersion,checkCompatibility}=await import('../dist/schemas/index.js');
  const directives=['Guest only',{file:'guide.md'}];
  const sample=()=>({workspace:{},scenarios:{shop:{steps:[{ai:{instruction:'Checkout'}}]}}});
  for(const scope of [p=>p,p=>p.workspace,p=>p.scenarios.shop,p=>p.scenarios.shop.steps[0],p=>p.scenarios.shop.steps[0].ai]){
    const p=sample();
    scope(p).directives=directives;
    assert.deepEqual(errors(p),[]);
    assert.equal(minimumVersion(id,p),'1.8.0');
    assert.equal(inferVersion(id,p),'1.8.0');
    assert.ok(validate(id,'1.7.0',p).length);
  }
  assert.equal(inferVersion(id,{scenarios:{shop:{steps:[{request:{url:'https://example.test',body:{directives}}}]}}}),'1.0.0');
  const schema=v=>structuredClone(catalog.find(e=>e.id===id&&e.version===v).schema);
  const changed=schema('1.8.0');
  delete changed.$defs.step.anyOf[1].properties.ai;
  assert.ok(checkCompatibility(schema('1.7.0'),changed,'1.7.0','1.8.0','Changed').some(e=>e.includes('ai removed')));
});

test('retry policies select the 1.9 reader only on native request steps', async () => {
  const { minimumVersion } = await import('../dist/schemas/index.js');
  const retry = { attempts: 2, delayMs: 100, statuses: [503] };
  const make = fields => ({
    scenarios: { cart: { steps: [{ if: true, then: [{ repeat: 1, do: [
      { request: { url: 'https://example.test/', ...fields } },
    ] }] }] } },
  });
  const input = make({ retry });
  for (const project of [input, { ...input, directives: [{ file: 'guide.md' }] }]) {
    assert.equal(inferVersion(id, project), '1.9.0');
    assert.equal(minimumVersion(id, project), '1.9.0');
    assert.deepEqual(errors(project), []);
  }
  // Old schemas leave additional request keys open. Never infer support from validation alone.
  assert.deepEqual(validate(id, '1.8.0', input), []);
  const literal = make({ method: 'POST', json: { request: { retry }, retry: true } });
  assert.equal(inferVersion(id, literal), '1.0.0');
  assert.equal(minimumVersion(id, literal), '1.0.0');
  assert.deepEqual(errors(literal), []);
});

test('retry requires a bounded policy on a bodyless GET or HEAD', () => {
  const policy = { attempts: 2, delayMs: 1, statuses: [503] };
  const make = (retry, fields = {}) => ({
    scenarios: { cart: { steps: [{ request: { url: '/items', retry, ...fields } }] } },
  });
  for (const method of ['GET', 'gEt', 'HEAD', 'heAd']) {
    assert.deepEqual(errors(make(policy, { method })), []);
    assert.deepEqual(errors(make({
      attempts: 5, 'delay-ms': 60000, statuses: [504, 503, 502, 429],
    }, { method })), []);
  }
  for (const key of Object.keys(policy)) {
    const incomplete = { ...policy };
    delete incomplete[key];
    assert.ok(errors(make(incomplete)).length, key);
  }
  for (const invalid of [
    null, true, [], {}, { ...policy, jitter: true }, { ...policy, 'delay-ms': 1 },
    ...[1, 6, 2.5, '3'].map(attempts => ({ ...policy, attempts })),
    ...[0, 60001, 1.1, '10'].map(delayMs => ({ ...policy, delayMs })),
    ...[[], [429, 429], [500], [503, 200], ['503'], 503].map(statuses => ({ ...policy, statuses })),
  ]) assert.ok(errors(make(invalid)).length, JSON.stringify(invalid));
  for (const fields of [
    { method: 'POST' }, { method: 'put' }, { method: 'GETTER' }, { method: 'GET\n' },
    { body: '' }, { json: null }, { form: {} }, { multipart: {} },
  ]) assert.ok(errors(make(policy, fields)).length, JSON.stringify(fields));
});

test('request retry guards cannot change existing request constraints', async () => {
  const { checkCompatibility } = await import('../dist/schemas/index.js');
  const schema = version => structuredClone(catalog.find(e => e.id === id && e.version === version).schema);
  const after = schema('1.9.0');
  const compare = () => checkCompatibility(schema('1.8.0'), after, '1.8.0', '1.9.0', 'Add retry');
  assert.deepEqual(compare(), []);
  after.$defs.step.anyOf[1].properties.request.allOf.push({ not: { required: ['method'] } });
  assert.ok(compare().some(e => e.includes('allOf')));
});

test('omitted runtime action selects the assertion reader at every AI scope', async () => {
  const { minimumVersion } = await import('../dist/schemas/index.js');
  const runtime = { ai: { mode: 'runtime' } };
  const instruction = 'The cover shows a forest';
  const project = (step, root = {}, scenario = {}) => ({
    ...root, scenarios: { library: { ...scenario, steps: [{ if: true, then: [step] }] } },
  });
  const explicit = project({ ai: { mode: 'runtime', instruction } });
  assert.ok(validate(id, '1.9.0', explicit).length);
  for (const input of [
    explicit,
    project({ ai: instruction, mode: 'runtime' }),
    project({ ai: { instruction } }, {}, runtime),
    project({ ai: instruction }, runtime),
    project({ ai: instruction }, { workspace: runtime }),
    project({ ai: { mode: 'runtime', instruction }, mode: 'compiled' }),
    project({ ai: instruction }, { directives: [{ file: 'guide.md' }] }, runtime),
  ]) {
    assert.equal(minimumVersion(id, input), '1.10.0');
    assert.equal(inferVersion(id, input), '1.10.0');
    assert.deepEqual(errors(input), []);
  }
  const compiled = { ai: { mode: 'compiled' } };
  for (const input of [
    project({ ai: { mode: 'runtime', action: 'assert', instruction } }),
    project({ ai: instruction }),
    project({ ai: instruction }, { workspace: runtime, ...compiled }),
    project({ ai: instruction }, runtime, compiled),
    project({ ai: instruction, mode: 'auto' }, runtime),
    project({ ai: { instruction, mode: 'compiled' }, mode: 'runtime' }),
    project({ request: { url: '/items', json: explicit } }, runtime),
  ]) {
    assert.equal(minimumVersion(id, input), '1.0.0');
    assert.equal(inferVersion(id, input), '1.0.0');
    assert.deepEqual(errors(input), []);
  }
  for (const action of [null, false, '', 'click', 'invent', ['click']])
    assert.ok(errors(project({ ai: { mode: 'runtime', instruction, action } })).length);
});

test('the assertion default is conditional and leaves historical action guards intact', async () => {
  const { checkCompatibility } = await import('../dist/schemas/index.js');
  const schema = version => structuredClone(catalog.find(e => e.id === id && e.version === version).schema);
  const before = schema('1.9.0');
  const after = schema('1.10.0');
  assert.deepEqual(before.$defs.ai.then, { required: ['action'] });
  assert.equal(after.$defs.ai.then.properties.action.default, 'assert');
  assert.equal(after.$defs.ai.properties.action.default, undefined);
  const check = () => checkCompatibility(before, after, '1.9.0', '1.10.0', 'Runtime assertions');
  assert.deepEqual(check(), []);
  after.$defs.ai.then.properties.action.default = 'act';
  assert.ok(check().some(e => e.includes('then')));
});

test('required lookup objects need the new reader, including nested steps',()=>{
  const entry={call:'stock.check',with:{'item-id':'book'}};
  const step={ai:{mode:'runtime',action:'assert',instruction:'Check stock',tools:[entry]}};
  const project={version:1,scenarios:{shop:{steps:[{repeat:2,steps:[step]}]}}};
  assert.deepEqual(errors(project),[]);
  assert.equal(inferVersion(id,project),'1.11.0');
  assert.ok(validate(id,'1.10.0',project).length);
  entry.extra=true;
  assert.ok(errors(project).length);
});

test('resource declarations require the new reader and preserve existing method constraints',async()=>{
  const {checkCompatibility}=await import('../dist/schemas/index.js');
  const input=parse(await readFile('examples/api/journey/resource.yaml','utf8'));
  assert.ok(validate(id,'1.11.0',input).length);
  assert.equal(inferVersion(id,input),'1.12.0');
  const version=v=>structuredClone(catalog.find(e=>e.id===id&&e.version===v).schema);
  const old=version('1.11.0'),next=version('1.12.0');
  const check=()=>checkCompatibility(old,next,'1.11.0','1.12.0','Allow fixed resources');
  assert.deepEqual(check(),[]);
  const method=next.$defs.tool.properties.functions.additionalProperties;
  method.required=['resource'];
  assert.ok(check().some(message=>message.includes('newly required')));
  delete method.required;
  method.properties.ai.type='string';
  assert.ok(check().some(message=>message.includes('type changed')));
});

test('compiled wait and press fallbacks select a compatible reader only in journey steps',()=>{
  const project=step=>({scenarios:{shop:{steps:[{repeat:1,do:[step]}]}}});
  const locators=[{by:'id',value:'old'},{by:'css',value:'.next'}];
  for(const pin of [{press:{locators,key:'Enter'}},{wait:{locators}},
    {wait:{locators,condition:'clickable',timeout:'5s'}},{press:{target:'form.next',key:'Enter'}},
    {wait:{target:'form.next'}}]){
    for(const compiled of [pin,[{click:{css:'button'}},pin]]){
      const input=project({ai:{instruction:'Reserve',compiled}});
      assert.equal(inferVersion(id,input),'1.14.0');
      assert.deepEqual(errors(input),[]);
    }
    const literal=project({request:{url:'https://example.test/',body:{ai:{compiled:[pin]}}}});
    assert.equal(inferVersion(id,literal),'1.0.0');
  }
});

test('whole header maps select the same reader at project and scenario scope', async t => {
  // The compiler resolved these references while every published reader rejected them.
  // Compile the same inputs that select the new reader, including both layers together.
  const { minimumVersion } = await import('../dist/schemas/index.js');
  const { compileJourney } = await import('../dist/journey/api.js');
  const { mkdtemp, writeFile, rm } = await import('node:fs/promises');
  const { join, resolve } = await import('node:path');
  const dir = await mkdtemp(resolve('.headers-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'books.yaml');
  const compile = async project => {
    await writeFile(file, JSON.stringify(project));
    await compileJourney(file, { signal: t.signal });
  };
  const [{ value, version }] = JSON.parse(await readFile('schemas/fixtures/journey-project-1.17.0.json', 'utf8'));
  const latest = catalog.find(entry => entry.id === id).version;
  for (const layer of ['project', 'scenario', 'both', 'literal']) {
    const project = structuredClone(value);
    if (layer === 'scenario' || layer === 'literal') project.headers = project.config.defaultHeaders;
    if (layer === 'project' || layer === 'literal') project.scenarios.books.headers = project.variables.localHeaders;
    const expected = layer === 'literal' ? '1.0.0' : version;
    await compile(project);
    assert.equal(inferVersion(id, project), expected);
    assert.equal(minimumVersion(id, project), expected);
    assert.deepEqual(validate(id, expected, project), []);
    assert.deepEqual(validate(id, latest, project), []);
    if (layer !== 'literal') assert.ok(validate(id, '1.16.0', project).length);
  }
  for (const scope of [project => project, project => project.scenarios.books]) {
    for (const invalid of ['', 'literal', '${}', '$${localHeaders}', 'x${localHeaders}', '${a}${b}', '${${nested}}', [], 42]) {
      const project = structuredClone(value);
      scope(project).headers = invalid;
      assert.ok(validate(id, latest, project).length, JSON.stringify(invalid));
      await assert.rejects(compile(project), /headers must be a mapping/);
    }
  }
  const request = value.scenarios.books.steps[0].request;
  delete value.headers;
  delete value.scenarios.books.headers;
  request.json = { headers: '${localHeaders}' };
  request.headers = { 'X-Desk': '${desk}' };
  assert.equal(inferVersion(id, value), '1.0.0');
  request.headers = '${localHeaders}';
  assert.ok(validate(id, latest, value).length);
});

test('baseURL, short forms and text criteria need journey-project 1.35.0; old forms keep their version',()=>{
  const project=(step,more={})=>({version:1,scenarios:{shop:{steps:[step]}},execution:[{scenario:'shop',executor:'http'}],...more});
  const rule=criteria=>({reporting:[{module:'passfail',criteria:[criteria]}]});
  const plain={request:{url:'http://shop.test/a'}};
  const old={subject:'fail',condition:'>',threshold:1,stop:false};
  for(const value of [
    project(plain,{baseURL:'http://shop.test'}),project(plain,{'base-url':'http://shop.test'}),
    project({request:'http://shop.test/a'}),
    project({transaction:'T',steps:[{request:'/a'}]},{baseURL:'${config.origin}'}),
    project({request:{url:'http://shop.test/a',assertJsonpath:{'$.state':'confirmed'}}}),
    project({websocket:{url:'ws://shop.test/a',receive:1,'assert-jsonpath':{'$.ready':true}}}),
    project(plain,rule('p95 of Get order > 500ms')),
    project(plain,rule({subject:'fail',condition:'>',threshold:1})),
    project(plain,rule({subject:'rc500',condition:'>',threshold:0,tier:'request',stop:false})),
  ]){
    assert.equal(minimumVersion('journey-project',value),'1.35.0',JSON.stringify(value));
    assert.equal(inferVersion('journey-project',value),'1.35.0');
    assert.deepEqual(validate('journey-project','1.35.0',value),[],JSON.stringify(value));
    assert.notDeepEqual(validate('journey-project','1.34.0',value),[],JSON.stringify(value));
  }
  for(const value of [project(plain),project(plain,rule(old)),
    project({request:{url:'http://shop.test/a',assertJsonpath:[{jsonpath:'$.a'}]}})]){
    assert.notEqual(minimumVersion('journey-project',value),'1.35.0',JSON.stringify(value));
    assert.deepEqual(validate('journey-project','1.35.0',value),[]);
  }
  for(const value of [rule({...old,stop:true}),rule({subject:'bytes',condition:'>',threshold:1})])
    assert.notDeepEqual(validate('journey-project','1.35.0',project(plain,value)),[]);
});

test('engine plugin keys need journey-project 1.34.0 and keep earlier versions strict',async()=>{
  const {minimumVersion,validate}=await import('../dist/schemas/index.js');
  const step={request:{url:'https://example.test/'}};
  const base={version:1,execution:[{scenario:'a'}],scenarios:{a:{steps:[step]}}};
  const part={plugin:'p:n',with:{'keep-this':1}};
  const cases={
    plugins:{...base,plugins:['./plugins/a.ts']},
    outputs:{...base,outputs:[part]},
    scheduler:{...base,execution:[{scenario:'a',duration:'1s',scheduler:part}]},
    transport:{...base,scenarios:{a:{transport:part,steps:[step]}}},
    requestHooks:{...base,scenarios:{a:{requestHooks:[part],steps:[step]}}},
    'request-hooks':{...base,scenarios:{a:{'request-hooks':[part],steps:[step]}}},
    step:{...base,scenarios:{a:{steps:[{plugin:'p:n',with:{a:1},save:'x',timeout:'1s'}]}}},
    extract:{...base,scenarios:{a:{steps:[{request:{url:'https://example.test/',extract:{id:part}}}]}}},
    check:{...base,scenarios:{a:{steps:[{request:{url:'https://example.test/',assert:[part]}}]}}},
    dataset:{...base,datasets:{users:part}},
  };
  for(const [name,value] of Object.entries(cases)){
    assert.equal(minimumVersion('journey-project',value),'1.34.0',name);
    assert.deepEqual(validate('journey-project','1.34.0',value),[],name);
    assert.notDeepEqual(validate('journey-project','1.33.0',value),[],name);
  }
  // A payload key called plugin is data, not a reference.
  const data={...base,scenarios:{a:{steps:[{request:{url:'https://example.test/',body:{plugin:'p:n'}}}]}}};
  assert.notEqual(minimumVersion('journey-project',data),'1.34.0');
  assert.notDeepEqual(validate('journey-project','1.34.0',{...base,scenarios:{a:{requestHooks:[],'request-hooks':[],steps:[step]}}}),[]);
  assert.notDeepEqual(validate('journey-project','1.34.0',{...base,scenarios:{a:{transport:{with:{}},steps:[step]}}}),[]);
});
