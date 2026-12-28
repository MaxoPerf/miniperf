// tier: e2e
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { catalog, validate, inferVersion, minimumVersion, checkCompatibility } from '../dist/schemas/index.js';

const side = { headers: {}, body_text: null, body_truncated: false, body_bytes: 0, body_encoding: 'utf-8', body_content_type: null };
const item = { schema_version: 1, scenario_id: 's', scenario_ref: 'r', executor: 'e', label_id: 'l', sample_label: null, role: 'first', role_index: 0, timestamp: 1000, duration_ms: 20, response_code: '200', response_message: null, error_key: 'x', request: { ...side, method: 'GET', url: null }, response: { ...side, status: 200 }, capture_source: 'test' };

test('offline catalog is immutable and validates legacy and explicit availability', () => {
  assert.ok(Object.isFrozen(catalog));
  assert.ok(catalog.some(e => e.id === 'error-body-item' && e.version === '1.1.0'));
  assert.deepEqual(validate('error-body-item', '1.0.0', item), []);
  assert.deepEqual(validate('error-body-item', '1.1.0', { ...item, response: { ...item.response, body_availability: 'known_empty' } }), []);
  assert.notDeepEqual(validate('error-body-item', '1.1.0', { ...item, response: { ...item.response, body_availability: 'unknown' } }), []);
  assert.notDeepEqual(validate('error-body-item', '1.1.0', { ...item, schema_version: 2 }), []);
  assert.notDeepEqual(validate('error-body-item', '1.1.0', { ...item, request: { ...item.request, url: 'é'.repeat(4097) } }), []);
});

test('inference preserves numeric discriminator and minimal versions', () => {
  assert.equal(inferVersion('error-body-item', item), '1.0.0');
  assert.equal(minimumVersion('error-body-item', { ...item, response: { ...item.response, body_availability: 'unavailable' } }), '1.1.0');
  assert.throws(() => inferVersion('error-body-item', { ...item, schema_version: 2 }));
});

test('compatibility rejects breaking and stale releases and permits correct bumps', () => {
  const before = { type: 'object', properties: { duration: { type: 'number', 'x-unit': 'ms' } }, required: ['duration'] };
  const add = { ...before, properties: { ...before.properties, extra: { type: 'string' } } };
  assert.equal(checkCompatibility(before, add, '1.0.0', '1.1.0', 'added extra').length, 0);
  assert.ok(checkCompatibility(before, add, '1.0.0', '1.0.1', 'added extra').length);
  assert.ok(checkCompatibility(before, { ...before, properties: { duration: { type: 'number', 'x-unit': 's' } } }, '1.0.0', '2.0.0', 'change').length);
  assert.ok(checkCompatibility(before, add, '1.0.0', '1.1.0', '').length);
});

test('SDK wire contracts require their witnessed fields and tolerate extensions', () => {
  const cases = [
    ['sample-event', { kind: 'sample', timestamp: 123, future: true }, 'kind'],
    ['control-command', { kind: 'stop', revision: 1, correlationId: 'c' }, 'revision'],
    ['plugin-manifest', { id: 'my.plugin', packageVersion: '1.0.0', sdkVersion: '0.1.0', configSchema: {}, hooks: [], sampleKinds: [], controls: [], capabilities: [] }, 'capabilities'],
  ];
  for (const [id, value, missing] of cases) {
    assert.deepEqual(validate(id, '1.0.0', value), [], id);
    const invalid = { ...value }; delete invalid[missing];
    assert.notDeepEqual(validate(id, '1.0.0', invalid), [], id);
    assert.equal(inferVersion(id, value), '1.0.0');
  }
});

test('scenario result formats retain numeric discriminator and per-outcome moments', () => {
  const base = { schema_version: 1, scenario_id: 'scn-0000000001', scenario_ref: 'checkout', executor: 'example', timestamp: 123 };
  const kpi = { ...base, source_kind: 'kpi', outcome: 'failed_assertion', count: 2, sum_rt_ms: 20, sumsq_rt_ms: 200, min_rt_ms: 10, max_rt_ms: 10, rt_hist: { 10: 2 } };
  assert.deepEqual(validate('scenario-kpi', '1.0.0', kpi), []);
  assert.notDeepEqual(validate('scenario-kpi', '1.0.0', { ...kpi, count: 0 }), []);
  const missing = { ...kpi }; delete missing.rt_hist;
  assert.notDeepEqual(validate('scenario-kpi', '1.0.0', missing), []);
  assert.deepEqual(validate('scenario-error', '1.0.0', { ...base, source_kind: 'error', aggregation: '1s', sample_count: 2 }), []);
  assert.notDeepEqual(validate('scenario-error', '1.0.0', { ...base, source_kind: 'error', aggregation: '1s', sample_count: 0 }), []);
});

test('offline editor catalog matches runtime schemas and digests', async () => {
  const { readFile } = await import('node:fs/promises');
  const { createHash } = await import('node:crypto');
  const offline = JSON.parse(await readFile(new URL('../schemas/catalog.json', import.meta.url), 'utf8'));
  assert.deepEqual(offline, catalog);
  for (const entry of offline) assert.equal(entry.digest, `sha256:${createHash('sha256').update(JSON.stringify(entry.schema)).digest('hex')}`);
});

test('evidence byte limits count UTF-8 bytes and tolerate historic missing availability', () => {
  const response = { ...item.response, body_text: 'é'.repeat(32768), body_bytes: 65536 };
  assert.deepEqual(validate('error-body-item', '1.1.0', { ...item, response }), []);
  assert.ok(validate('error-body-item', '1.1.0', { ...item, response: { ...response, body_text: response.body_text + 'a' } }).length);
  assert.equal(item.response.body_availability, undefined);
  assert.notEqual(item.response.body_availability, 'known_empty');
});

test('scenario inference rejects incompatible numeric wire versions', () => {
  assert.equal(inferVersion('scenario-kpi', { schema_version: 1 }), '1.0.0');
  assert.throws(() => inferVersion('scenario-kpi', { schema_version: 2 }));
});

test('legacy config versions are selected out of band without consuming user keys', async () => {
  const { selectConfigVersion, minimumConfigVersion } = await import('../dist/schemas/index.js');
  const document = { schemaVersion: 'a user value', execution: [{ executor: 'example' }], custom: { feature: true } };
  assert.deepEqual(validate('config', '1.0.0', document), []);
  assert.equal(selectConfigVersion(document), '1.0.0');
  assert.equal(selectConfigVersion(document, '1.0.0'), '1.0.0');
  assert.equal(minimumConfigVersion(document), '1.0.0');
  assert.throws(() => selectConfigVersion(document, '2.0.0'));
  assert.notDeepEqual(validate('config', '1.0.0', ['not a mapping']), []);
});

test('compiled plan version is explicit and validates the declared shape', () => {
  const plan = { version: '1.0.0', provisioning: 'local', executions: [{ executor: 'example', scenario: {}, settings: {}, delayMs: 0 }], services: [], reporting: [] };
  assert.deepEqual(validate('compiled-plan', '1.0.0', plan), []);
  assert.equal(inferVersion('compiled-plan', plan), '1.0.0');
  assert.throws(() => inferVersion('compiled-plan', { ...plan, version: '2.0.0' }));
  assert.ok(validate('compiled-plan', '1.0.0', { ...plan, executions: [{ executor: 'example' }] }).length);
});

test('schema gate catches missing fixture and generated asset drift', async () => {
  const { mkdtemp, cp, rm, writeFile } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { spawnSync } = await import('node:child_process');
  const root = await mkdtemp(join(tmpdir(), 'schema-gate-'));
  try {
    await cp('schemas', join(root, 'schemas'), { recursive: true });
    await cp('docs/schemas.md', join(root, 'schemas.md'));
    await cp('docs', join(root, 'docs'), { recursive: true });
    const run = () => spawnSync(process.execPath, ['scripts/check-schemas.mjs', '--root', root], { encoding: 'utf8' });
    assert.equal(run().status, 0);
    const asset = 'schemas/journey-v1.schema.json';
    await writeFile(join(root, asset), '{}');
    assert.match(run().stderr, /offline journey schema drift/);
    await cp(asset, join(root, asset));
    await rm(join(root, 'schemas/fixtures/initial.json'));
    assert.notEqual(run().status, 0);
    await cp('schemas/fixtures/initial.json', join(root, 'schemas/fixtures/initial.json'));
    await writeFile(join(root, 'docs/schemas.md'), 'stale');
    assert.notEqual(run().status, 0);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('real compiler output conforms to the plan schema', async () => {
  const { compilePlan } = await import('../dist/plan.js');
  const plan = compilePlan({ execution: [{ executor: 'example', scenario: 'smoke' }], scenarios: { smoke: { requests: ['https://example.test/'] } } });
  assert.deepEqual(validate('compiled-plan', '1.0.0', plan), []);
});

test('native control capability direction is optional and constrained', () => {
  assert.deepEqual(validate('native-control-registration','1.0.0',{capabilities:[{kind:'target-vus'}]}), []);
  assert.deepEqual(validate('native-control-registration','1.1.0',{capabilities:[{kind:'target-vus',direction:'increase-only'}]}), []);
  assert.equal(minimumVersion('native-control-registration',{capabilities:[{kind:'target-vus',direction:'increase-only'}]}),'1.1.0');
  assert.ok(validate('native-control-registration','1.1.0',{capabilities:[{kind:'target-vus',direction:'unknown'}]}).length);
});

test('live control config validates generated workload boundaries', async () => {
  const {validateLiveControlConfig} = await import('../dist/schemas/index.js');
  const base={executor:'jmeter',scenario:{requests:['https://example.test/']},concurrency:2,'hold-for':'30s','live-control':{'max-vus':4,'plugins-dir':'/opt/plugins'}};
  assert.deepEqual(validateLiveControlConfig(base,'linux'),[]);
  assert.deepEqual(validateLiveControlConfig({...base,'live-control':{'max-vus':4}},'linux'),[]);
  assert.ok(validateLiveControlConfig({...base,scenario:{script:'test.jmx'}},'linux').length);
  assert.ok(validateLiveControlConfig({...base,'live-control':{'max-vus':1,'plugins-dir':'/opt/plugins'}},'linux').length);
  assert.ok(validateLiveControlConfig({...base,'live-control':{'max-vus':4,'plugins-dir':'relative'}},'linux').length);
  assert.ok(validateLiveControlConfig({...base,'live-control':{'max-vus':1001,'plugins-dir':'/opt/plugins'}},'linux').length);
  assert.ok(validateLiveControlConfig({...base,executor:'k6','live-control':{'max-vus':4,'plugins-dir':'/opt/plugins'}},'linux').length);
  assert.ok(validateLiveControlConfig({...base,iterations:1},'linux').length);
  assert.ok(validateLiveControlConfig({...base,'hold-for':'0s'},'linux').length);
  assert.deepEqual(validateLiveControlConfig({...base,executor:'k6','live-control':{'max-vus':4}},'linux'),[]);
  assert.ok(validateLiveControlConfig({...base,executor:'k6','live-control':{'max-vus':4}},'darwin').length);
});

test('cohort control is restricted to finite generated workloads', async () => {
 const {validateCohortControlConfig}=await import('../dist/schemas/index.js');
 const value={executor:'k6',scenario:{requests:['https://example.test/']},iterations:3,concurrency:2,'cohort-control':{'max-vus':4}};
 assert.deepEqual(validateCohortControlConfig(value),[]);
 assert.ok(validateCohortControlConfig({...value,'hold-for':'30s'}).length);
 assert.ok(validateCohortControlConfig({...value,'live-control':{'max-vus':4}}).length);
 assert.ok(validateCohortControlConfig({...value,scenario:{script:'test.js'}}).length);
 assert.ok(validateCohortControlConfig({...value,concurrency:5}).length);
});

test('untimed sidecar preserves measured subset without changing v1 KPI shape',()=>{
 const row={schema_version:1,source_kind:'kpi_timing_unavailable',timestamp:100,scenario_id:'s',scenario_ref:'suite',executor:'pytest',label:'case',sample_kind:'transaction',step_label:'',outcome:'failed_assertion',count:2,timed_count:1,known_failures:0,timed_sum_rt_ms:0,timed_sumsq_rt_ms:0,timed_min_rt_ms:0,timed_max_rt_ms:0,timed_rt_hist:{'0':1}};
 assert.deepEqual(validate('scenario-kpi-untimed','1.0.0',row),[]);
 assert.ok(validate('scenario-kpi-untimed','1.0.0',{...row,timed_count:3}).length);
 assert.deepEqual(validate('scenario-kpi-untimed','1.0.0',{...row,count:1,timed_count:1}),[]);
 assert.ok(validate('scenario-kpi-untimed','1.0.0',{...row,timed_rt_hist:{'0':2}}).length);
 const missing={...row};delete missing.timed_rt_hist;assert.ok(validate('scenario-kpi-untimed','1.0.0',missing).length);
 assert.deepEqual(validate('scenario-kpi-untimed','1.0.0',{schema_version:1,source_kind:'kpi_timing_unavailable',timestamp:100,scenario_id:'s',scenario_ref:'suite',executor:'pytest',label:'case',sample_kind:'transaction',step_label:'',outcome:'unclassified',count:1,timed_count:0,known_failures:1}),[]);
});

test('inspection evidence attribution is an additive reader revision with a stable wire discriminator', async () => {
  const {readFile} = await import('node:fs/promises');
  const {execFileSync} = await import('node:child_process');
  const fixture = async name => JSON.parse(await readFile(new URL('../schemas/fixtures/'+name+'.json',import.meta.url),'utf8'))[0].value;
  const legacy = await fixture('inspect-summary');
  const classified = await fixture('inspect-evidence-match');
  const real = JSON.parse(execFileSync(process.execPath,['dist/cli.js','inspect','test/fixtures/inspect-manifest',
    '--filter=failed_assertion','--show-evidence'],{encoding:'utf8'}));
  assert.deepEqual(real.evidence.map(item => item.evidence_match),['related_sample','related_sample','related_sample']);
  for (const [payload,minimum] of [[legacy,'1.0.0'],[{...legacy,evidence:[{role:'first'}]},'1.0.0'],
    [classified,'1.1.0'],[real,'1.3.0']]) {
    assert.equal(payload.schema_version,'1.0.0');
    assert.equal(inferVersion('inspect-summary',payload),minimum);
    assert.equal(minimumVersion('inspect-summary',payload),minimum);
    for (const reader of ['1.0.0','1.1.0','1.2.0','1.3.0']) assert.deepEqual(validate('inspect-summary',reader,payload),[]);
  }
  assert.equal(inferVersion('inspect-summary',{}),'1.0.0');
  for (const invalid of ['unconfirmed',null,1]) {
    const payload = {...legacy,evidence:[{},{evidence_match:invalid}]};
    assert.equal(inferVersion('inspect-summary',payload),'1.1.0');
    assert.ok(validate('inspect-summary','1.1.0',payload).some(error=>error.includes('/evidence/1/evidence_match')));
    assert.deepEqual(validate('inspect-summary','1.0.0',payload),[]);
  }
  assert.ok(validate('inspect-summary','1.1.0',{...classified,schema_version:'1.1.0'}).length);
});

test('plugin manifest optionalCapabilities is additive in 1.1.0', () => {
  const base={id:'my.plugin',packageVersion:'1.0.0',sdkVersion:'0.1.0',configSchema:{},hooks:[],sampleKinds:[],controls:[],capabilities:[]};
  assert.deepEqual(validate('plugin-manifest','1.0.0',base), []);
  assert.deepEqual(validate('plugin-manifest','1.0.0',{...base,optionalCapabilities:['x']}), []);
  assert.deepEqual(validate('plugin-manifest','1.1.0',{...base,optionalCapabilities:['x']}), []);
  assert.ok(validate('plugin-manifest','1.1.0',{...base,optionalCapabilities:'x'}).length);
  assert.equal(minimumVersion('plugin-manifest',{...base,optionalCapabilities:['x']}),'1.1.0');
  assert.equal(minimumVersion('plugin-manifest',base),'1.0.0');
});

test('new name patterns are additive only on a closed object and beside its known keys',()=>{
  const closed={type:'object',properties:{name:{type:'string'}},additionalProperties:false};
  const check=(before,after)=>checkCompatibility(before,after,'1.0.0','1.1.0','Notes of the author in keys that start with x-.');
  assert.deepEqual(check(closed,{...closed,patternProperties:{'^x-':{}}}),[]);
  assert.match(check(closed,{...closed,patternProperties:{'^n':{type:'number'}}}).join(),/patternProperties changed/);
  const open={type:'object',properties:closed.properties};
  assert.match(check(open,{...open,patternProperties:{'^x-':{type:'string'}}}).join(),/patternProperties changed/);
});
