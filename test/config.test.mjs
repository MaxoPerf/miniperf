import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { compileConfig, loadConfig } from '../dist/config.js';

async function fixtures(t, files) {
  const dir = await mkdtemp(join(tmpdir(), 'miniperf-config-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await Promise.all(Object.entries(files).map(async ([name, body]) => { const path = join(dir, name); await mkdir(dirname(path), { recursive: true }); await writeFile(path, body); }));
  return dir;
}

test('merges files, includes and aliases before typed overrides', async t => {
  const cwd = await fixtures(t, {
    'first.yml': 'items: [first]\nnested: {a: 1}\nincluded-configs: [included.yml]\n',
    'second.yml': 'items: [second]\nnested: {b: 2}\n',
    'included.yml': 'items: [included]\ncli-aliases:\n  quick: {nested: {a: 3}, items: [alias]}\n',
  });
  const config = await loadConfig(['first.yml', 'second.yml'], { cwd, aliases: ['quick'], overrides: ['nested.a=4'] });
  assert.deepEqual(config.items, ['first', 'second', 'included', 'alias']);
  assert.deepEqual(config.nested, { a: 4, b: 2 });
  assert.deepEqual(config['included-configs'], ['included.yml']);
});

test('merge modifiers and recursive includes preserve merge order', async t => {
  const cwd = await fixtures(t, {
    'one.yml': 'list: [{a: 1}, 2]\nremove: yes\nreplace: {x: 1}\nincluded-configs: [two.yml]\n',
    'two.yml': '"$list": [{b: 2}, 3, 4]\n"^remove": null\n"~replace": {y: 2}\nincluded-configs: [one.yml, three.yml]\n',
    'three.yml': 'list: [5]\n',
  });
  const c = await loadConfig(['one.yml'], { cwd });
  assert.deepEqual(c.list, [{ a: 1, b: 2 }, 3, 4, 5]);
  assert.deepEqual(c.replace, { y: 2 });
  assert.equal('remove' in c, false);
  assert.deepEqual(c['included-configs'], ['two.yml', 'one.yml', 'three.yml']);
});

test('override traversal pads and appends lists, deletes, and recursively replaces raw strings', async () => {
  const c = await loadConfig([], { defaults: { items: [{v: 1}, {v: 2}], gone: {x: 1}, words: ['one', 'one'] }, overrides: [
    'items.*v=123', 'items.3.v=123', 'items.-1.v=true', 'items.^1=', 'items.^99=', 'gone.^x=', 'words.*one=zero', 'complex={x: [1, false]}', 'literal=hello=world',
  ] });
  assert.deepEqual(c.items, [{v: '123'}, {}, {v: 123}, {v: true}]);
  assert.deepEqual(c.gone, {});
  assert.deepEqual(c.words, ['zero', 'one']);
  assert.deepEqual(c.complex, {x: [1, false]});
  assert.equal(c.literal, 'hello=world');
});

test('rejects invalid files, unknown aliases and malformed overrides', async t => {
  const cwd = await fixtures(t, { 'invalid.yml': '- not a mapping\n' });
  await assert.rejects(loadConfig(['invalid.yml'], {cwd}), /mapping/i);
  await assert.rejects(loadConfig([], {aliases: ['missing'], defaults: {'cli-aliases': {quick: {}}}}), /missing.*quick/);
  await assert.rejects(loadConfig([], {overrides: ['missing-equals']}), /override/i);
  await assert.rejects(loadConfig([], {overrides: ['a..b=1']}), /override/i);
});

test('generated documents precede includes and aliases, and environment expansion follows overrides', async t => {
  const cwd = await fixtures(t, { 'one.yml': 'order: [file]\nincluded-configs: [two.yml]\nsettings: {env: {ROOT: "$BASE", NAME: "${ROOT}/child"}}\n', 'two.yml': 'order: [include]\ncli-aliases: {fast: {order: [alias]}}\n' });
  const c = await loadConfig(['one.yml'], { cwd, env: { BASE: '/tmp/base' }, generated: [{order: ['generated']}], aliases: ['fast'], overrides: ['location=${NAME}'] });
  assert.deepEqual(c.order, ['file', 'generated', 'include', 'alias']);
  assert.equal(c.location, '/tmp/base/child');
});

test('loads multiple documents, uses source config directories for includes, and leaves defaults untouched', async t => {
  const cwd = await fixtures(t, { 'sub/one.yml': 'flag: yes\ny: no\nincluded-configs: [included.yml]\n---\nlist: [second]\n', 'sub/included.yml': 'list: [included]\n' });
  const defaults = { list: ['default'], nested: { value: 1 } };
  const c = await loadConfig(['sub/one.yml'], { cwd, defaults, overrides: ['nested.value=2'] });
  assert.equal(c.flag, true);
  assert.equal(c.y, false);
  assert.deepEqual(c.list, ['default', 'second', 'included']);
  assert.equal(defaults.nested.value, 1);
  await assert.rejects(loadConfig(['missing.yml'], { cwd }), /missing\.yml/);
});

test('detailed compilation retains sources, user-only merge and defers environment effects', async t => {
  const { compileConfig } = await import('../dist/config.js');
  const cwd = await fixtures(t, { 'one.yml': 'list: [user]\nincluded-configs: [two.yml]\nsettings:\n  env:\n    ROOT: "$BASE"\n    DELETE: null\npath: "${ROOT}/${TAURUS_ARTIFACTS_DIR}"\n', 'two.yml': 'list: [included]\n' });
  const inputEnv = { BASE: 'base', DELETE: 'old' };
  const result = await compileConfig(['one.yml'], { cwd, defaults: { list: ['default'] }, generated: [{list: ['generated']}], env: inputEnv });
  assert.deepEqual(result.merged.list, ['user', 'generated']);
  assert.deepEqual(result.config.list, ['default', 'user', 'generated', 'included']);
  assert.equal(result.config.path, '${ROOT}/${TAURUS_ARTIFACTS_DIR}');
  assert.equal(inputEnv.DELETE, 'old');
  assert.deepEqual(result.sources.map(s => s.kind), ['defaults', 'file', 'generated', 'include']);
  result.applyEnvironment(inputEnv, '/artifacts');
  assert.equal(result.config.path, 'base//artifacts');
  assert.equal(inputEnv.ROOT, 'base');
  assert.equal(inputEnv.TAURUS_ARTIFACTS_DIR, '/artifacts');
  assert.equal('DELETE' in inputEnv, false);
});

test('resolves home, input-directory and loopback HTTP includes without repeating cyclic aliases', async t => {
  const { createServer } = await import('node:http');
  const { compileConfig } = await import('../dist/config.js');
  const cwd = await fixtures(t, {
    'home/start.yml': 'order: [home]\nincluded-configs: [nested/child.yml]\n',
    'home/nested/child.yml': 'order: [child]\nincluded-configs: [./start.yml]\n',
  });
  const server = createServer((req, res) => {
    if (req.url === '/remote.yml') { res.end('order: [remote]\nincluded-configs: [nested.yml]\n'); return; }
    if (req.url === '/nested.yml') { res.end('order: [nested]\nincluded-configs: [./remote.yml]\n'); return; }
    res.writeHead(404).end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}/remote.yml`;
  const result = await compileConfig(['~/start.yml', url], { cwd, env: { HOME: join(cwd, 'home') } });
  assert.deepEqual(result.config.order, ['home', 'remote', 'child', 'nested']);
  assert.equal(result.sources.filter(s => s.kind === 'file' || s.kind === 'include').length, 4);
});

test('rejects unsafe cyclic YAML and excessively large override indexes', async t => {
  const cwd = await fixtures(t, { 'cycle.yml': 'node: &a {self: *a}\n' });
  await assert.rejects(loadConfig(['cycle.yml'], {cwd}), /cyclic/i);
  await assert.rejects(loadConfig([], {overrides: ['items.1000000000.value=1']}), /override/i);
});

test('base files precede user files and do not appear in the merged user config', async t => {
  const { compileConfig } = await import('../dist/config.js');
  const cwd = await fixtures(t, { 'system.yml': 'order: [system]\n', 'user.yml': 'order: [user]\n' });
  const result = await compileConfig(['user.yml'], { cwd, defaults: {order: ['packaged']}, baseFiles: ['system.yml'] });
  assert.deepEqual(result.config.order, ['packaged', 'system', 'user']);
  assert.deepEqual(result.merged.order, ['user']);
  assert.deepEqual(result.sources.map(s => s.kind), ['defaults', 'base-file', 'file']);
});

test('aliases can merge their own definition without mutating the input during traversal', async () => {
  const c = await loadConfig([], { defaults: { 'cli-aliases': { self: { 'cli-aliases': { self: { values: [1] } } } } }, aliases: ['self'] });
  assert.deepEqual(c['cli-aliases'].self['cli-aliases'].self.values, [1]);
});

test('reports remote include failures and rejects unsafe keys in override collections', async t => {
  const { createServer } = await import('node:http');
  const server = createServer((_req, res) => res.writeHead(404).end());
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}/missing.yml`;
  await assert.rejects(loadConfig([], { defaults: { 'included-configs': [url] } }), /HTTP 404/);
  await assert.rejects(loadConfig([], { overrides: ['value={__proto__: {polluted: true}}'] }), /Invalid configuration key/);
  assert.equal({}.polluted, undefined);
});

test('redirected remote includes resolve relative to the final URL and record safe provenance', async t => {
  const { createServer } = await import('node:http');
  const { compileConfig } = await import('../dist/config.js');
  const seen = [];
  const server = createServer((req, res) => {
    seen.push(req.url);
    if (req.url === '/redirect?token=private-query') return res.writeHead(302, {location: '/final/main.yml?secret=hidden'}).end();
    if (req.url === '/final/main.yml?secret=hidden') return res.end('items: [remote]\nincluded-configs: [child.yml]\n');
    if (req.url === '/final/child.yml') return res.end('items: [child]\n');
    return res.writeHead(404).end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const result = await compileConfig([`${origin}/redirect?token=private-query`]);
  assert.deepEqual(result.config.items, ['remote', 'child']);
  assert.deepEqual(seen, ['/redirect?token=private-query', '/final/main.yml?secret=hidden', '/final/child.yml']);
  const source = result.sources.find(s => s.kind === 'file');
  assert.ok(source.id.startsWith('remote:'));
  assert.doesNotMatch(JSON.stringify(result.sources), /private-query|hidden|\/redirect|\/final/);
});

test('remote configuration errors do not disclose URL credentials or sensitive YAML excerpts', async t => {
  const { createServer } = await import('node:http');
  const server = createServer((_req, res) => res.end('secret: [private-value\n'));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  await assert.rejects(loadConfig([`${origin}/private-path?token=private-query`]), error => {
    assert.doesNotMatch(error.message, /private-path|private-query|private-value/);
    return true;
  });
  await assert.rejects(loadConfig([`http://user:password@127.0.0.1:${server.address().port}/secret`]), error => {
    assert.doesNotMatch(error.message, /user|password|\/secret/);
    return true;
  });
});

test('override and alias errors do not echo embedded URL credentials', async () => {
  const secret = 'https://user:password@example.test/path?token=private';
  await assert.rejects(loadConfig([], { overrides: [`items..v=${secret}`] }), error => {
    assert.doesNotMatch(error.message, /user|password|private/); return true;
  });
  await assert.rejects(loadConfig([], { aliases: [secret] }), error => {
    assert.doesNotMatch(error.message, /user|password|private/); return true;
  });
});

test('removes explicitly signed list indexes and leaves scalars unchanged for recursive replacement', async () => {
  const c = await loadConfig([], { defaults: { rows: ['a', 'b', 'c'], scalar: 'original' }, overrides: ['rows.^+1=', 'scalar.*missing=ignored'] });
  assert.deepEqual(c.rows, ['a', 'c']);
  assert.equal(c.scalar, 'original');
});

test('resolves case-sensitive booleans and signed scientific notation in CLI values', async () => {
  const c = await loadConfig([], { overrides: ['values=[fAlSe, oN, OFF, True, 010, 008, 1e3, 1.2e3, 1.2e+3, .2e-2, -.5]'] });
  assert.deepEqual(c.values, ['fAlSe', 'oN', false, true, 8, '008', '1e3', '1.2e3', 1200, 0.002, '-.5']);
});

test('preserves modifier keys when a mapping replaces a scalar or list', async t => {
  const cwd = await fixtures(t, { 'one.yml': 'a: 7\nb: [1]\nc: {}\n', 'two.yml': 'a: {"~value": 4, "^old": 8}\nb: {"$list": [1]}\nc: {"~value": 4, "^old": 8}\n' });
  const c = await loadConfig(['one.yml', 'two.yml'], { cwd });
  assert.deepEqual(c.a, { '~value': 4, '^old': 8 });
  assert.deepEqual(c.b, { '$list': [1] });
  assert.deepEqual(c.c, { value: 4 });
});

test('rejects invalid mapping indexes and intermediate keys inside lists assigned by an override', async () => {
  for (const overrides of [['map.2.name=x'], ['map.-1.name=x'], ['rows=[{site: {count: 1}}]', 'rows.0.site.count=4']]) {
    await assert.rejects(loadConfig([], { defaults: { map: {} }, overrides }), /override/i);
  }
  const c = await loadConfig([], { overrides: ['rows=[{site: old}]', 'rows.0.site=new', 'map={rows: [{site: {count: 1}}]}', 'map.rows.0.site.count=4'] });
  assert.equal(c.rows[0].site, 'new');
  assert.equal(c.map.rows[0].site.count, 4);
});

test('only searches the working directory and original input directories for local nested includes', async t => {
  const cwd = await fixtures(t, { 'input/main.yml': 'included-configs: [layers/first.yml]\n', 'input/layers/first.yml': 'included-configs: [choice.yml]\n', 'input/layers/choice.yml': 'value: wrong\n' });
  await assert.rejects(loadConfig(['input/main.yml'], { cwd }), /choice\.yml/);
});

test('environment expansion uses two passes and preserves boolean scalar spelling in child variables', async () => {
  const values = {
    SNAPSHOT:'${FIRST}/${UNKNOWN}/${DROP}/$FIRST', FIRST:'${SECOND}', SECOND:'${THIRD}', THIRD:'leaf',
    DROP:null, ENABLED:true, DISABLED:false, LITERAL:'false', COUNT:0,
  };
  const compiled = await compileConfig([], {generated:[{settings:{env:values}, downstream:['${FIRST}','${ENABLED}','${DISABLED}','${DROP}']}]});
  const env = {DROP:'inherited'};
  const config = compiled.applyEnvironment(env);
  assert.deepEqual(config.downstream,['leaf','True','False','']);
  assert.deepEqual(env,{
    SNAPSHOT:'${THIRD}/${UNKNOWN}/inherited/$FIRST', FIRST:'leaf', SECOND:'leaf', THIRD:'leaf',
    ENABLED:'True', DISABLED:'False', LITERAL:'false', COUNT:'0',
  });
});

test('recorder spelling follows the built-in class across files and dotted overrides',async t=>{
  const cwd=await fixtures(t,{
    'base.yml':'modules:\n  rec: {class: bzt.modules.proxy2jmx.Proxy2JMX}\n',
    'outputs.yml':`modules:
  rec: {simpleOutput: a.jmx, smart-output: b.jmx}
services:
  - {module: rec, runAt: local, simpleOutput: c.jmx}
  - {module: custom, simpleOutput: literal, smart-output: literal}
`});
  const files=['base.yml','outputs.yml'];
  const config=await loadConfig(files,{cwd,overrides:['modules.rec.smartOutput=d.jmx','services.0.simple-output=e.jmx']});
  assert.deepEqual(config.modules.rec,{class:'bzt.modules.proxy2jmx.Proxy2JMX','simple-output':'a.jmx','smart-output':'d.jmx'});
  assert.deepEqual(config.services,[{module:'rec','run-at':'local','simple-output':'e.jmx'},
    {module:'custom',simpleOutput:'literal','smart-output':'literal'}]);
});

test('late built-in classes select only their registered module, service and reporting keys',async t=>{
  const cwd=await fixtures(t,{
    'config.yml':`includedConfigs: [classes.yml]
modules:
  load: {javaPath: jvm, properties: {javaPath: literal}}
services: [{module: capture, smartOutput: result.jmx}]
reporting: [{module: metrics, sendData: false}]
`,
    'classes.yml':`modules:
  load: {class: bzt.modules.jmeter.JMeterExecutor}
  metrics: {class: bzt.modules.influxdb_reporter.InfluxdbStatusReporter}
  capture: {class: bzt.modules.proxy2jmx.Proxy2JMX}
`});
  const config=await loadConfig(['config.yml'],{cwd});
  assert.equal(config.modules.load['java-path'],'jvm');
  assert.deepEqual(config.modules.load.properties,{javaPath:'literal'});
  assert.equal(config.services[0]['smart-output'],'result.jmx');
  assert.equal(config.reporting[0]['send-data'],false);
});

test('both recorder key styles agree and conflicts fail for the same value',async t=>{
  for(const keys of [['simpleOutput','simple-output'],['smartOutput','smart-output']]){
    for(const prefix of ['modules: {proxy2jmx: {','services: [{module: proxy2jmx, ']){
      const yaml=value=>prefix+value+(prefix.startsWith('modules')?'}}':'}]')+'\n';
      const cwd=await fixtures(t,{'a.yml':yaml(keys[0]+': a.jmx'),'b.yml':yaml(keys[1]+': a.jmx'),
        'ab.yml':yaml(keys.join(': a.jmx, ')+': a.jmx'),'ba.yml':yaml([...keys].reverse().join(': a.jmx, ')+': a.jmx')});
      assert.deepEqual(await loadConfig(['a.yml'],{cwd}),await loadConfig(['b.yml'],{cwd}));
      for(const file of ['ab.yml','ba.yml'])await assert.rejects(loadConfig([file],{cwd}),/not both/);
    }
  }
});

test('portable HTTP steps preserve correlation references independently from environment expansion',async t=>{
  const literal='${order}';
  const cwd=await fixtures(t,{'load.yaml':JSON.stringify({
    settings:{env:{order:'override'}}, execution:[{executor:'jmeter',scenario:'shop'}],
    scenarios:{shop:{steps:[{id:'buy',request:{query:{id:literal},url:'https://example.test/'+literal}}]},
      legacy:{requests:['https://example.test/'+literal]}}
  })});
  const project=await compileConfig(['load.yaml'],{cwd});
  const {scenarios}=project.applyEnvironment({});
  assert.equal(scenarios.shop.steps[0].request.query.id,literal);
  assert.equal(scenarios.shop.steps[0].request.url,'https://example.test/'+literal);
  assert.deepEqual(scenarios.legacy.requests,['https://example.test/override']);
});
