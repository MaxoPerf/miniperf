// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {parseProject, explainProject} from '../dist/journey/project.js';

const parse = steps => parseProject(`version: 1\nexecution:\n  - scenario: shop\n    executor: journey\nscenarios:\n  shop:\n    steps:\n${steps}\n`, 'shop.yaml');
const cases = [
  ['plain', 'Is the order ready?', 'Is the order ready?'],
  ['double quoted escape', '"Is the order \\"ready\\"?"', 'Is the order "ready"?'],
  ['single quoted apostrophe', "'Is the customer''s order ready?'", "Is the customer's order ready?"],
  ['colon and hash', '"Is status: ready #1?"', 'Is status: ready #1?'],
  ['Unicode', '"Is café 東京 ready?"', 'Is café 東京 ready?'],
  ['literal clip', '|\n          Is the order\n          ready?', 'Is the order\nready?\n'],
  ['literal strip', '|-\n          Is the order\n          ready?', 'Is the order\nready?'],
  ['folded clip', '>\n          Is the order\n          ready?', 'Is the order ready?\n'],
  ['folded strip', '>-\n          Is the order\n          ready?', 'Is the order ready?'],
];

for (const [label, scalar, expected] of cases) {
  test(`YAML ${label} preserves control prompt across shorthand and explicit AI`, () => {
    const short = parse(`      - if: ${scalar}\n        then: []`);
    const explicit = parse(`      - if:\n          ai: ${scalar.replaceAll('\n          ', '\n            ')}\n        then: []`);
    assert.deepEqual(short.plans[0].steps, explicit.plans[0].steps);
    assert.deepEqual(explainProject(short, true), explainProject(explicit, true));
    assert.ok(JSON.stringify(short.plans[0].steps).includes(JSON.stringify(expected)), `lost scalar ${JSON.stringify(expected)}`);
    assert.ok(!JSON.stringify(explainProject(short)).includes(expected));
  });
  test(`YAML ${label} preserves action prompt across shorthand and explicit AI`, () => {
    const short = parse(`      - ${scalar}`);
    const explicit = parse(`      - ai: ${scalar}`);
    assert.deepEqual(short.plans[0].steps, explicit.plans[0].steps);
    assert.deepEqual(explainProject(short, true), explainProject(explicit, true));
    assert.ok(JSON.stringify(short.plans[0].steps).includes(JSON.stringify(expected)), `lost scalar ${JSON.stringify(expected)}`);
    assert.ok(!JSON.stringify(explainProject(short)).includes(expected));
  });
}

test('guidance and questions are disclosed only when requested', () => {
  const project = parse('      - if: {ai: "Is the order ready?", directives: ["Private rule"]}\n        then: []');
  assert.doesNotMatch(JSON.stringify(explainProject(project)), /Private rule|Is the order ready/);
  assert.match(JSON.stringify(explainProject(project, true)), /Private rule/);
});

test('malformed expressions and credentials are rejected locally', () => {
  for (const expression of ['"ready = true?"', '"${order.status} =="', '"${broken"', '"Is password=supersecret ready?"']) {
    assert.throws(() => parse(`      - if: ${expression}\n        then: []`), undefined, expression);
  }
});

test('native interpolation and string-like data remain unchanged', () => {
  const project = parse('      - request:\n          url: "https://example.test/${id}"\n          body: {enabled: "true", count: "123", text: "${value}"}');
  const text = JSON.stringify(project.plans[0].steps);
  for (const value of ['${id}', '${value}', '"true"', '"123"']) assert.ok(text.includes(value), value);
});

test('a step cannot specify two actions', () => {
  assert.throws(() => parse('      - ai: "Click the button"\n        request: {url: "https://example.test"}'));
});

test('literal action verb retains its trailing newline', () => {
  const short = parse('      - |\n          Click the submit\n          button');
  const explicit = parse('      - ai: |\n          Click the submit\n          button');
  assert.deepEqual(short.plans[0].steps, explicit.plans[0].steps);
  assert.ok(JSON.stringify(short.plans[0].steps).includes(JSON.stringify('Click the submit\nbutton\n')));
});
