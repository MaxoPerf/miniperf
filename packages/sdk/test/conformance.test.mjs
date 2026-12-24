// tier: integration
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, unlink, cp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
const sdkDir = resolve('packages/sdk');

// feature: pluginContributions/mcpTools
test('packaged conformance checks config, capability, lifecycle, observer and lock evidence', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'sdk-conformance-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  execFileSync('npm',['pack','--silent','--pack-destination',dir],{cwd:sdkDir,stdio:'pipe'});
  const tarball = join(dir,'maxoperf-miniperf-sdk-0.1.0.tgz');
  const listing = execFileSync('tar',['-tzf',tarball],{encoding:'utf8'});
  assert.match(listing, /package\/LICENSE/);
  const pluginDir = join(dir,'plugin'); await mkdir(pluginDir);
  await writeFile(join(pluginDir,'package.json'), JSON.stringify({name:'conformance-plugin',version:'1.0.0',type:'module',exports:'./index.js'}));
  await writeFile(join(pluginDir,'index.js'), `export default { manifest:{id:'conformance',packageVersion:'1.0.0',sdkVersion:'>=0.0.9 <0.2.0',configSchema:{type:'object',properties:{target:{type:'string'}},required:['target']},hooks:['check'],sampleKinds:['request'],controls:[],capabilities:['network']}, contributions:{executors:{main:{create(){let count=0; return { async check(ctx){await ctx.emit({kind:'request',timestamp:Date.now()}); return ++count === 3}, shutdown(){}, postProcess(){} }}}},reporters:{out:{async onSample() {}}},panels:{main:{render(){return 'ok'}}}}};`);
  execFileSync('npm',['pack','--silent','--pack-destination',dir],{cwd:pluginDir,stdio:'pipe'});
  const oldSdk=join(dir,'old-sdk'); await cp(sdkDir, oldSdk, {recursive:true});
  const oldPackage=JSON.parse(await readFile(join(oldSdk,'package.json'),'utf8')); oldPackage.version='0.0.9';
  await writeFile(join(oldSdk,'package.json'),JSON.stringify(oldPackage));
  const oldIndex=await readFile(join(oldSdk,'dist/index.js'),'utf8'); await writeFile(join(oldSdk,'dist/index.js'),oldIndex.replace('0.1.0','0.0.9'));
  execFileSync('npm',['pack','--silent','--pack-destination',dir],{cwd:oldSdk,stdio:'pipe'});
  const project=join(dir,'project'); await mkdir(project);
  await writeFile(join(project,'package.json'), JSON.stringify({name:'consumer',version:'1.0.0',private:true,type:'module'}));
  execFileSync('npm',['install','--ignore-scripts','--no-audit','--no-fund',join(dir,'maxoperf-miniperf-sdk-0.0.9.tgz'),join(dir,'conformance-plugin-1.0.0.tgz')],{cwd:project,stdio:'pipe'});
  const entry=join(project,'node_modules/conformance-plugin/index.js');
  const cli=join(project,'node_modules/@maxoperf/miniperf-sdk/bin/miniperf-sdk.mjs');
  const good=join(dir,'good.json'); const bad=join(dir,'bad.json'); const prior=join(dir,'prior-lock.json');
  await writeFile(good, JSON.stringify({target:'https://example.test'})); await writeFile(bad,'{}');
  execFileSync('node',[cli,'check',entry,'--valid',good,'--invalid',bad,'--capabilities','network'],{cwd:project,stdio:'pipe'});
  await writeFile(prior,await readFile(join(project,'package-lock.json'),'utf8'));
  execFileSync('npm',['install','--ignore-scripts','--no-audit','--no-fund',tarball],{cwd:project,stdio:'pipe'});
  const args=[cli,'check',entry,'--valid',good,'--invalid',bad,'--capabilities','network','--previous-lock',prior];
  const output=execFileSync('node',args,{cwd:project,encoding:'utf8'});
  assert.match(output,/checks: 3/); assert.match(output,/0\.0\.9.*0\.1\.0/); assert.match(output,/conformance passed/i);
  const mismatch=spawnSync('node',[cli,'check',entry,'--valid',good,'--invalid',bad],{cwd:project,encoding:'utf8'});
  assert.notEqual(mismatch.status,0); assert.match(mismatch.stderr,/network/);
  const invalid=spawnSync('node',[cli,'check',entry,'--valid',bad,'--invalid',bad,'--capabilities','network'],{cwd:project,encoding:'utf8'});
  assert.notEqual(invalid.status,0); assert.match(invalid.stderr,/valid config/i);
  await writeFile(entry, `import {appendFileSync} from 'node:fs';
    const trace = name => appendFileSync('trace.txt', name + '\\n');
    export default { manifest:{id:'conformance',packageVersion:'1.0.0',sdkVersion:'>=0.0.9 <0.2.0',configSchema:{type:'object'},hooks:['check'],sampleKinds:['request'],controls:[],capabilities:[]},
    contributions:{executors:{main:{create(c) { const call = phase => { trace(phase); if(c.phase===phase) throw new Error('injected '+phase); }; call('create'); return {
      prepare(){call('prepare')}, startup(){call('startup')}, async check(ctx){call('check'); if(c.phase==='overflow') await Promise.all(Array.from({length:9}, () => ctx.emit({kind:'request',timestamp:1}))); else await ctx.emit({kind:'request',timestamp:1}); return true},
      shutdown(){call('shutdown')}, postProcess(){call('postProcess')} }; }}},
      reporters:{out:{onSample(){if(process.env.FAIL_PHASE==='observer') throw Error('observer failed')},flush(){if(process.env.FAIL_PHASE==='flush') throw Error('flush failed')}}}, panels:{main:{render(){if(process.env.FAIL_PHASE==='panel') throw Error('panel failed'); return 'ok'}}}}};`);
  for (const phase of ['create','prepare','startup','check','shutdown','postProcess','overflow']) {
    await writeFile(good,JSON.stringify({phase}));
    await unlink(join(project,'trace.txt')).catch(() => {});
    const result=spawnSync('node',[cli,'check',entry,'--valid',good],{cwd:project,encoding:'utf8'});
    assert.notEqual(result.status,0,phase); assert.match(result.stderr, phase==='overflow' ? /queue exceeded/ : new RegExp(phase));
    const trace=await readFile(join(project,'trace.txt'),'utf8');
    if (phase !== 'create') assert.match(trace,/shutdown\npostProcess\n/);
  }
  await writeFile(good,'{}');
  for (const phase of ['observer','flush','panel']) {
    const result=spawnSync('node',[cli,'check',entry,'--valid',good],{cwd:project,encoding:'utf8',env:{...process.env, FAIL_PHASE:phase}});
    assert.notEqual(result.status,0); assert.match(result.stderr,new RegExp(phase+' failed'));
  }
  await writeFile(entry, `export default {manifest:{id:'read-tools',packageVersion:'1.0.0',sdkVersion:'^0.1.0',configSchema:{type:'object'},hooks:[],sampleKinds:[],controls:[],capabilities:['mcp:read']},contributions:{mcpTools:{inspect:{schemaVersion:'1.0.0',source:'diagnostics',description:'Read the validation status',inputSchema:{type:'object',properties:{},additionalProperties:false},evaluate(options,{data}){return {valid:data.valid}}}}}};`);
  const checked=execFileSync('node',[cli,'check',entry,'--capabilities','mcp:read'],{cwd:project,encoding:'utf8'});
  assert.match(checked,/MCP read tool: read-tools:inspect/);

});

// One-file plugins, checked by the repository's own checker. They need no package, lock file or signature.
const checker = resolve('packages/sdk/bin/miniperf-sdk.mjs');
const folder = async t => {
  const dir = await mkdtemp(join(tmpdir(), 'sdk-engine-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  return dir;
};
// Runs without blocking the other cases. A checker that hangs is killed and reports no status.
const checkFile = (dir, file, args = [], node = [], command = ['check', file]) => new Promise(done => {
  execFile(process.execPath, [...node, checker, ...command, ...args], {cwd:dir, timeout:20000},
    (error, stdout, stderr) => done({status: error ? error.killed ? null : error.code : 0, stdout, stderr}));
});

const scheduler = admit => `schedulers: {main: {create: () => ({admit: ${admit}})}}`;
const hook = before => `requestHooks: {main: {create: () => ({beforeRequest: ${before}})}}`;
const data = row => `dataSources: {main: {create: () => ({length: 2, row: ${row}})}}`;
const output = body => `listeners: {main: {create: () => (${body})}}`;
const transport = send => `transports: {main: {create: () => ({async send({url, method, headers, body, signal}) { ${send} }})}}`;
const viaFetch = (options = '{method, headers, body, signal}') => `const response = await fetch(url, ${options});
  return {status: response.status, headers: Object.fromEntries(response.headers), body: response.body ?? []};`;
// node:http keeps the body as received, so these differ from a working transport in one way each.
const viaNode = ({sent = 'body', signal = 'signal', heard = 'headers', failure = 'error', status = 'response.statusCode'} = {}) => `
  const {request} = await import('node:http');
  return new Promise((resolve, reject) => {
    const outgoing = request(url, {method, headers, signal: ${signal}}, response => resolve({status: ${status}, headers: ${heard === 'headers' ? 'response.headers' : heard}, body: response}));
    outgoing.on('error', error => reject(${failure}));
    outgoing.end(${sent});
  });`;

const broken = [
  ['missing function', `schedulers: {main: {}}`, /requires create\(\)/],
  ['bad contribution ID', `steps: {'No Good': {run() {}}}`, /Invalid steps contribution/],
  ['create throws', `schedulers: {main: {create() { throw Error('no config'); }}}`, /main create\(\): no config/],
  ['create never returns', `transports: {main: {create: () => new Promise(() => { setInterval(() => {}, 1000); })}}`, /main create\(\) timed out/],
  ['bad schema', `steps: {main: {schema: {type: 'nothing'}, run() {}}}`, /Invalid options schema/],
  ['no sample options', `steps: {main: {schema: {type: 'object', required: ['topic']}, run() {}}}`, /Add working options to schema.examples/],
  ['no admit', `schedulers: {main: {create: () => ({})}}`, /must return admit\(\)/],
  ['admit not boolean', scheduler(`async () => 'yes'`), /admit\(\) must return a boolean/],
  ['admit throws', scheduler(`() => { throw Error('lost'); }`), /admit\(\): lost/],
  ['admit ignores abort', scheduler(`() => new Promise(resolve => setTimeout(resolve, 60000, true))`), /admit\(\) did not stop within 2 s of an abort/],
  ['foreign control kind', `schedulers: {main: {create: () => ({admit: () => true, control: {capabilities: [{kind: 'stop'}], apply() {}}})}}`, /only the kinds throughput/],
  ['close never returns', `schedulers: {main: {create: () => ({admit: () => true, close: () => new Promise(() => { setInterval(() => {}, 1000); })})}}`, /main close\(\) timed out/],
  ['no send', `transports: {main: {create: () => ({})}}`, /must return send\(\)/],
  ['transport decodes the body', transport(viaFetch()), /bytes as received/],
  ['transport drops headers', transport(viaNode({heard:'{}'})), /headers were lost/],
  ['transport changes the status', transport(viaNode({status:'200'})), /POST: expected status 201/],
  ['transport changes the bytes', transport(viaNode({sent:'body && String(body)'})), /body bytes changed/],
  ['transport ignores abort', transport(viaNode({signal:'undefined'})), /send\(\) did not stop within 2 s of an abort/],
  ['transport calls a received write unsent', transport(viaNode({failure:'Object.assign(error, {notSent: true})'})), /notSent/],
  ['transport hides a refused connection', transport(viaNode({failure:`error.code === 'ECONNREFUSED' ? undefined : error`})
    .replace('reject(', `(error.code === 'ECONNREFUSED' ? () => resolve({status: 599, headers: {}, body: []}) : reject)(`)), /must reject when the connection is refused/],
  ['empty hook', `requestHooks: {main: {create: () => ({})}}`, /beforeRequest\(\) or afterResponse\(\)/],
  ['hook returns a copy', hook(`request => ({...request})`), /returned value is ignored/],
  ['hook changes origin', hook(`request => { request.url = 'https://other.test/'; }`), /changed the request origin/],
  ['hook changes method', hook(`request => { request.method = 'PUT'; }`), /cannot change the method/],
  ['hook adds a body', hook(`request => { request.body = 'x'; }`), /cannot add a body/],
  ['hook sets a number header', hook(`request => { request.headers.length = 1; }`), /headers must be an object with text values/],
  ['response hook changes status', `requestHooks: {main: {create: () => ({afterResponse: response => { response.status = 500; }})}}`, /cannot change the status/],
  ['step throws', `steps: {main: {run() { throw Error('boom'); }}}`, /run\(\): boom/],
  ['step ignores abort', `steps: {main: {run: () => new Promise(resolve => setTimeout(resolve, 60000))}}`, /run\(\) did not stop within 2 s of an abort/],
  ['async extractor', `extractors: {main: {async extract() {}}}`, /must return a value, not a promise/],
  ['extractor fails on empty body', `extractors: {main: {extract: response => JSON.parse(response.body)}}`, /must handle an empty body/],
  ['async check', `checks: {main: {async check() { return true; }}}`, /must return a value, not a promise/],
  ['check returns false', `checks: {main: {check: () => false}}`, /true or the failure reason/],
  ['check fails on empty body', `checks: {main: {check: response => JSON.parse(response.body) && true}}`, /must handle an empty body/],
  ['no row', `dataSources: {main: {create: () => ({})}}`, /must return row\(\)/],
  ['empty rows', data(`() => undefined`), /gave no row/],
  ['unequal rows', `dataSources: {main: {create() { let n = 0; return {row: () => ({n: n++})}; }}}`, /equal rows/],
  ['row past the end', data(`() => ({n: 1})`), /row\(length\) must be undefined/],
  ['async row', data(`async () => ({})`), /not a promise/],
  ['output without onSample', output(`{}`), /must return onSample\(\)/],
  ['output rejects a sample', output(`{onSample() { throw Error('full'); }}`), /onSample\(\): full/],
  ['output never closes', output(`{onSample() {}, shutdown: () => new Promise(() => {})}`), /shutdown\(\) timed out/],
  ['output reports a failure', `listeners: {main: {create: (options, context) => ({onSample() { context.reportFailure(Error('disk')); }})}}`, /disk/],
  ['output emits', `listeners: {main: {create: () => ({onSample: (sample, context) => context.emit(sample)})}}`, /cannot emit samples/],
];

test('a working transport written either way passes, and TypeScript needs a new enough Node.js', async t => {
  const dir = await folder(t);
  await writeFile(join(dir,'node.mjs'), `export const contributions = {${transport(viaNode())}};`);
  const passed = await checkFile(dir, 'node.mjs');
  assert.equal(passed.status, 0, passed.stderr);
  assert.match(passed.stdout, /Engine part: node:main \(transports passed\)/);
  assert.doesNotMatch(passed.stderr, /left work running/);
  await writeFile(join(dir,'burst.ts'), `export const contributions = {${scheduler('() => true')}};`);
  const old = await checkFile(dir, 'burst.ts', [], ['--no-experimental-strip-types']);
  assert.equal(old.status, 1);
  assert.match(old.stderr, /need Node\.js 22\.18 or later/);
});

test('a default export is a project file too, and a leftover timer does not keep the check open', async t => {
  const dir = await folder(t);
  await writeFile(join(dir,'left.mjs'), `export default {contributions: {schedulers: {main: {create() { setInterval(() => {}, 1000); return {admit: () => true}; }}}}};`);
  const result = await checkFile(dir, 'left.mjs');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /A plugin left work running/);
});

test('packaged listeners without sample options are skipped only when something else is checked', async t => {
  const dir = await folder(t);
  await writeFile(join(dir,'package.json'), JSON.stringify({name:'listening', version:'1.0.0', type:'module'}));
  await writeFile(join(dir,'package-lock.json'), JSON.stringify({packages:{'':{name:'listening',version:'1.0.0'}, 'node_modules/@maxoperf/miniperf-sdk':{version:'0.1.0'}}}));
  const plugin = (extra) => `export default {manifest:{id:'listening',packageVersion:'1.0.0',sdkVersion:'^0.1.0',configSchema:{type:'object'},hooks:[],sampleKinds:[],controls:[],capabilities:[]},
    contributions:{listeners:{main:{create(options) { return {onSample() { if (!options.file) throw Error('needs file'); }}; }}}${extra}}};`;
  await writeFile(join(dir,'index.js'), plugin(`, installers:{tool:{install() {}}}`));
  const skipped = await checkFile(dir, 'index.js');
  assert.equal(skipped.status, 0, skipped.stderr);
  assert.match(skipped.stdout, /Outputs skipped/);
  await writeFile(join(dir,'valid.json'), '{}');
  assert.match((await checkFile(dir, 'index.js', ['--valid','valid.json'])).stderr, /needs file/);
  await writeFile(join(dir,'alone.js'), plugin(''));
  assert.match((await checkFile(dir, 'alone.js')).stderr, /needs file/);
});

test('a broken engine part of each kind fails the check and names the problem', async t => {
  const dir = await folder(t);
  const queue = [...broken.entries()];
  // At most three checkers run at once.
  await Promise.all(Array.from({length:3}, async () => {
    for (let next; (next = queue.shift());) {
      const [index, [label, contributions, expected]] = next;
      await writeFile(join(dir, `case-${index}.mjs`), `export const contributions = {${contributions}};`);
      const result = await checkFile(dir, `case-${index}.mjs`);
      assert.equal(result.status, 1, `${label}: status ${result.status}\n${result.stdout}${result.stderr}`);
      assert.match(result.stderr, expected, label);
      assert.doesNotMatch(result.stdout, /Conformance passed/, label);
    }
  }));
});

test('a project file whose default export sets its own id is checked as a project file, as a run loads it', async t => {
  const dir = await folder(t);
  await writeFile(join(dir,'shop.mjs'), `export default {manifest:{id:'my-id'}, contributions:{checks:{ok:{check:()=>true}}}};`);
  const result = await checkFile(dir, 'shop.mjs');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /my-id:ok/);
});

test('a package that states no versions is checked as a package, so it cannot pass', async t => {
  const dir = await folder(t);
  await writeFile(join(dir,'package.json'), JSON.stringify({name:'nov', version:'1.0.0', type:'module'}));
  await writeFile(join(dir,'index.js'), `export default {manifest:{id:'nov', configSchema:{}, hooks:[], sampleKinds:[], controls:[], capabilities:[]}, contributions:{checks:{ok:{check:()=>true}}}};`);
  const result = await checkFile(dir, 'index.js');
  assert.equal(result.status, 1, result.stdout);
  assert.doesNotMatch(result.stdout, /Conformance passed/);
  assert.match(result.stderr, /The manifest of index\.js sets hooks, controls, capabilities\. A project file sets only id, configSchema, sampleKinds\./);
});

test('a package output with a schema is checked when an older output is skipped', async t => {
  const dir = await folder(t);
  await writeFile(join(dir,'package.json'), JSON.stringify({name:'mixed', version:'1.0.0', type:'module'}));
  await writeFile(join(dir,'package-lock.json'), JSON.stringify({packages:{'':{name:'mixed',version:'1.0.0'}, 'node_modules/@maxoperf/miniperf-sdk':{version:'0.1.0'}}}));
  await writeFile(join(dir,'index.js'), `export default {manifest:{id:'mixed', packageVersion:'1.0.0', sdkVersion:'^0.1.0', configSchema:{}, hooks:[], sampleKinds:[], controls:[], capabilities:[]},
    contributions:{checks:{ok:{check:()=>true}}, listeners:{old:{create() { throw Error('old ran'); }}, main:{schema:{type:'object'}, create() { throw Error('main ran'); }}}}};`);
  const result = await checkFile(dir, 'index.js');
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stdout, /Outputs skipped/);
  assert.match(result.stderr, /main ran/);
});

test('a plugin that throws a plain value while loading keeps its message', async t => {
  const dir = await folder(t);
  await writeFile(join(dir,'plain.mjs'), `throw 'set SHOP_URL first';`);
  const result = await checkFile(dir, 'plain.mjs');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /set SHOP_URL first/);
  assert.doesNotMatch(result.stderr, /Cannot create property/);
});

test('an output with a schema is checked with its own sample options', async t => {
  const dir = await folder(t);
  await writeFile(join(dir,'out.mjs'), `export const contributions = {listeners:{main:{schema:{type:'object',required:['file'],examples:[{file:'x.csv'}]},
    create(options) { if (options.file !== 'x.csv') throw Error('got ' + JSON.stringify(options)); return {onSample() {}}; }}}};`);
  const result = await checkFile(dir, 'out.mjs');
  assert.equal(result.status, 0, result.stderr);
});

test('a one-file plugin in a CommonJS project is refused before writing, and a failed load says why', async t => {
  const dir = await folder(t);
  await writeFile(join(dir,'package.json'), JSON.stringify({type:'commonjs'}));
  const refused = await checkFile(dir, '', [], [], ['scaffold', 'plugins/burst.ts', '--kind', 'scheduler']);
  assert.equal(refused.status, 1, refused.stdout);
  assert.match(refused.stderr, /"type": "commonjs".*plugins\/burst\.mts/);
  await assert.rejects(readFile(join(dir,'plugins/burst.ts')));
  await writeFile(join(dir,'old.ts'), `export const contributions = {checks:{ok:{check: () => true}}};`);
  const loaded = await checkFile(dir, 'old.ts');
  assert.equal(loaded.status, 1);
  assert.match(loaded.stderr, /"type": "commonjs".*old\.mts/);
  const made = await checkFile(dir, '', [], [], ['scaffold', 'plugins/burst.mts', '--kind', 'scheduler']);
  assert.equal(made.status, 0, made.stderr);
  const checked = await checkFile(dir, 'plugins/burst.mts');
  assert.equal(checked.status, 0, checked.stderr);
});
