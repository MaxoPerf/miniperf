// tier: e2e
import { readerEnv } from './helpers-reader.mjs';
import {credentials,ordinary} from './literal-credential-variants.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { parse } from 'yaml';
import { importAIInstructions, importAIEditorLines } from '../dist/index.js';

const example = readFileSync('examples/api/journey/reserve.txt', 'utf8');
test('numbered instructions keep grouping, source positions and distinct stable identities', () => {
  const text = example + '# Review\r\n@runtime Assert the book is reserved\r\nUse Checkout\r\n';
  const { yaml, lines } = importAIInstructions(text);
  const [book, review] = parse(yaml).scenarios.main.steps;
  assert.equal(book.transaction, 'Reserve a book');
  const [loop] = book.steps;
  assert.equal(loop.repeat, 2);
  assert.equal(loop.steps[1].if, 'loop.first');
  assert.equal(loop.steps[1].then[0].ai.mode, 'compiled');
  assert.equal(loop.steps[1].else[0].ai.instruction, 'Click button "Reserve book"');
  assert.equal(review.steps[0].ai.action, 'assert');
  assert.equal(review.steps[0].ai.mode, 'runtime');
  assert.equal(review.steps[1].use, 'Checkout');
  assert.deepEqual(
    lines.map((l) => l.line),
    [2, 3, 4, 5, 6, 8, 9],
  );
  const reordered = importAIInstructions('Click #other\n' + text);
  assert.deepEqual(
    reordered.lines.slice(1).map((l) => l.id),
    lines.map((l) => l.id),
  );
  const flow = importAIInstructions('Use Login with PASSWORD=secret:READER');
  assert.equal(parse(flow.yaml).scenarios.main.steps[0].steps[0].with.PASSWORD, '${secret.READER}');
  const duplicate = importAIInstructions('Repeat 2 times: Click #a\nClick #a').lines;
  assert.equal(new Set(duplicate.map((i) => i.id)).size, 3);
  assert.deepEqual(
    duplicate.map((l) => l.line),
    [1, 1, 2],
  );
  const quoted = importAIInstructions('If value == "Sale: 5": Click #buy');
  assert.equal(parse(quoted.yaml).scenarios.main.steps[0].steps[0].if, 'value == "Sale: 5"');
});

test('rejects broken blocks and unsupported decisions without exposing the input', () => {
  for (const text of [
    'Otherwise: Click #a',
    'Repeat 2 times:',
    '  Click #a',
    'Click #a\n  Click #b',
    'If banner visible: Click #a',
    'If true: Click #a\nElse: Click #b\nElse: Click #c',
    'Use',
    'Use Login with PASSWORD=PRIVATE',
    '@runtime Enter PRIVATE',
    '@runtime Repeat 2 times: Click #a',
    '@other Click #a',
    'Repeat many times: Click #a',
    'Repeat 1 time:\n  Repeat 1 time:\n    Repeat 1 time:\n      Repeat 1 time:\n        Repeat 1 time:\n          Click #a',
    'Click #a\n# Next\n  Click #b',
    'Type "PRIVATE" into #password',
    'Click #a\n   Click #b',
    '# empty',
  ]) {
    assert.throws(
      () => importAIInstructions(text),
      (e) => /line \d+/i.test(e.message) && !e.message.includes('PRIVATE'),
      text,
    );
  }
});

test('CLI imports without inference, does not overwrite, and the example compiles', async (t) => {
  const { env } = await readerEnv(t);
  const dir = mkdtempSync(resolve('.import-ai-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cli = (...args) =>
    spawnSync(process.execPath, [resolve('dist/cli.js'), ...args], {
      cwd: dir,
      encoding: 'utf8',
      timeout: 15000,
      env,
    });
  writeFileSync(join(dir, 'steps.txt'), example);
  const args = ['project', 'import-ai', 'steps.txt', '--output', 'demo.yaml', '--json'];
  const result = cli(...args);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).lines, importAIInstructions(example).lines);
  assert.doesNotMatch(result.stdout, /reserve|41417/i);
  assert.equal(existsSync(join(dir, 'demo.lock.yaml')), false);
  writeFileSync(join(dir, 'steps.txt'), 'Click #changed');
  assert.notEqual(cli(...args).status, 0);
  assert.equal(readFileSync(join(dir, 'demo.yaml'), 'utf8'), importAIInstructions(example).yaml);
  const compiled = cli('compile', 'demo.yaml', '--json');
  assert.equal(compiled.status, 0, compiled.stderr);
  assert.equal(parse(readFileSync(join(dir, 'demo.lock.yaml'), 'utf8')).scenarios.main.steps.length, 3);
  const instructions = ['@auto If Is the order confirmed?: @compiled Verify receipt',
    'Otherwise: @runtime Assert pending', '@compile-on-run Verify status', 'Verify total'].join('\n');
  writeFileSync(join(dir, 'steps.txt'), instructions);
  const draft = cli('project', 'import-ai', 'steps.txt', '-output', 'order.yaml', '-json');
  assert.equal(draft.status, 0, draft.stderr);
  const expected = importAIInstructions(instructions);
  assert.deepEqual(JSON.parse(draft.stdout), { lines: expected.lines });
  const yaml = readFileSync(join(dir, 'order.yaml'), 'utf8');
  assert.equal(yaml, expected.yaml);
  const [gate, fresh, inherited] = parse(yaml).scenarios.main.steps[0].steps;
  assert.deepEqual([gate.if.mode, gate.then[0].ai.mode, gate.else[0].ai.mode, fresh.ai.mode, inherited.ai.mode],
    ['auto', 'compiled', 'runtime', 'compile-on-run', undefined]);
  assert.equal(existsSync(join(dir, 'order.lock.yaml')), false);
  writeFileSync(join(dir, 'steps.txt'), '@runtime Scroll down');
  const invalid = cli('project', 'import-ai', 'steps.txt', '--output', 'invalid.yaml');
  assert.notEqual(invalid.status, 0);
  assert.match(invalid.stderr, /line 1:.*YAML/);
  assert.equal(existsSync(join(dir, 'invalid.yaml')), false);
});

test('structured drafts retain original identities, explicit guidance and reviewed click locators', async () => {
  const source = [
    { lineId: 'L0', text: 'Repeat 2 times:', transaction: 'Buy' },
    {
      lineId: 'L1',
      text: 'Click Reserve',
      transaction: 'Buy',
      depth: 1,
      guidance: ['Use the catalog'],
      pin: [{ by: 'id', value: 'the-book' }],
    },
    { lineId: 'L2', text: 'Check availability', executionMode: 'runtime', transaction: 'Buy', depth: 1 },
    { lineId: 'L3', text: 'Use Checkout', transaction: 'Pay', guidance: ['Only once'] },
  ];
  const draft = importAIEditorLines(source);
  const [buy, pay] = parse(draft.yaml).scenarios.main.steps;
  assert.equal(buy.steps[0].id, 'L0');
  assert.deepEqual(buy.steps[0].steps[0], {
    id: 'L1',
    directives: ['Use the catalog'],
    ai: {
      instruction: 'Click Reserve',
      compiled: [{ click: { locators: source[1].pin } }],
      action: 'act',
    },
  });
  assert.equal(buy.steps[0].steps[1].ai.mode, 'runtime');
  assert.deepEqual(pay.steps, [{ id: 'L3', use: 'Checkout', directives: ['Only once'] }]);
  assert.deepEqual(
    draft.lines.map((l) => l.id),
    source.map((l) => l.lineId),
  );
  for (const change of [
    { lineId: 'L1' },
    { text: '@runtime Click #button' },
    { skip: true },
    { answers: [{ questionId: 'q', optionId: 'o', label: 'PRIVATE' }] },
    { flowEditOf: 'L0' },
    { scenarioId: 'other' },
    { depth: 3 },
    { text: 'If true: Click #x' },
    { reset: true },
    { edited: true },
  ]) {
    assert.throws(
      () => importAIEditorLines([...source.slice(0, 2), { ...source[2], ...change }]),
      (e) => /line 3/.test(e.message) && !e.message.includes('PRIVATE'),
    );
  }
  // The element a user picked works for any action on an element, not only an explicit Click.
  assert.doesNotThrow(() => importAIEditorLines([...source.slice(0, 2), { ...source[2], pin: source[1].pin }]));
});

test('structured alternate branch provenance points to its owning If', () => {
  const { separators } = importAIEditorLines([
    { lineId: 'gate', text: 'If true:' },
    { lineId: 'yes', text: 'Click #yes', depth: 1 },
    { lineId: 'alternate', text: 'Otherwise:' },
    { lineId: 'no', text: 'Click #no', depth: 1 },
  ]);
  assert.deepEqual(separators, [{ line: 3, id: 'alternate', parentId: 'gate' }]);
});

test('flow arguments never persist literal credentials', () => {
  for (const text of [
    'use login password=DUMMY_ONLY',
    'use login password:DUMMY_ONLY',
    'Use Login with url=https://admin:DUMMY_ONLY@h/x',
    'Use Login with url=https://h/x?access_token=DUMMY_ONLY',
    'Use Login with url=/x?access_token=DUMMY_ONLY',
    'Use Login with url=https://h/x#DUMMY_ONLY',
    'Use Login with header="Authorization: Bearer DUMMY_ONLY"',
    'Use Login with header="Basic DUMMY_ONLY"',
    'Use Login with header="Bearer ${secret.TOKEN}DUMMY_ONLY"',
  ]) {
    for (const convert of [
      () => importAIInstructions(text),
      () => importAIEditorLines([{ lineId: 'a', text }]),
    ])
      assert.throws(convert, (e) => /line 1:/.test(e.message) && !e.message.includes('DUMMY_ONLY'), text);
  }
  const { yaml } = importAIInstructions(
    'Use Login with header="Bearer  ${secret.TOKEN}", url=https://h/x, PASSWORD=secret:READER, item="Cookie jar", target="#buy"',
  );
  assert.equal(parse(yaml).scenarios.main.steps[0].steps[0].with.header, 'Bearer  ${secret.TOKEN}');
});

const flowCall=value=>'Use Login with item='+JSON.stringify(value);
for(const value of credentials)test('flow argument rejects the literal credential '+value,()=>{
  for(const convert of [
    ()=>importAIInstructions(flowCall(value)),
    ()=>importAIEditorLines([{lineId:'a',text:flowCall(value)}]),
  ])
    assert.throws(convert,(e)=>/line 1:/.test(e.message)&&!e.message.includes('DUMMY'),value);
});

for(const value of [...ordinary,'Authorization: Bearer ${secret.TOKEN}','password=${secret.PASSWORD}','#buy'])
  test('flow argument keeps the value '+value,()=>{
    const {yaml}=importAIInstructions(flowCall(value));
    assert.equal(parse(yaml).scenarios.main.steps[0].steps[0].with.item,value);
  });

test('a flow argument name supplies the authorization context for Basic',()=>{
  assert.throws(()=>importAIInstructions('Use Login with auth="Basic DUMMY"'),/line 1:/);
});
