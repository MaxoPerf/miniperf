import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { loadConfig } from '../dist/config.js';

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
