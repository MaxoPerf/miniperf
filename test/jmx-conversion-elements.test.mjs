// tier: unit
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { convertJmx } from '../dist/converters/core.js';
import { jmeterRequestTree } from '../dist/executors/jmeter-dsl.js';

const str = (name, value) => `<stringProp name="${name}">${value}</stringProp>`;
const bool = (name, value) => `<boolProp name="${name}">${value}</boolProp>`;
const node = (type, body = '', children = '', attrs = '') => `<${type} ${attrs}>${body}</${type}><hashTree>${children}</hashTree>`;
const argument = (name, value) => `<elementProp name="${name}" elementType="Argument">${str('Argument.name', name)}${str('Argument.value', value)}</elementProp>`;
const udv = (...args) => `<collectionProp name="Arguments.arguments">${args.join('')}</collectionProp>`;
const sampler = (children = '', name = 'home', attrs = '') => node('HTTPSamplerProxy',
  str('HTTPSampler.domain', '${host}') + str('HTTPSampler.path', '/a') + str('HTTPSampler.method', 'GET'), children, `testname="${name}" ${attrs}`);
const timer = (delay, attrs) => node('ConstantTimer', str('ConstantTimer.delay', delay), '', attrs);
function convert(group, { plan = '', planProperties = '' } = {}) {
  const warnings = [];
  const result = convertJmx(`<jmeterTestPlan><hashTree>${node('TestPlan', planProperties,
    plan + node('ThreadGroup', '', group, 'testname="users"'))}</hashTree></jmeterTestPlan>`, warnings);
  return { ...result, warnings, users: result.scenarios.users };
}

test('constant timers add up over their JMeter scope, wherever they sit in it', () => {
  const { users } = convert(
    sampler(timer(5), 'own') + node('TransactionController', '', sampler('', 'nested') + timer(20), 'testname="t"')
      + sampler('', 'plain') + timer(100), { plan: timer(1000) });
  assert.equal(users.requests[0]['think-time'], '1105ms');
  assert.equal(users.requests[1].do[0]['think-time'], '1120ms');
  assert.equal(users.requests[2]['think-time'], '1100ms');
  assert.match(jmeterRequestTree({ ...users, variables: { host: 'example.test' } }), /ConstantTimer\.delay">1105</);
  const variable = convert(sampler(timer('${wait}')));
  assert.equal(variable.users.requests[0]['think-time'], undefined);
  assert.deepEqual(variable.warnings, ['Omitted JMX ConstantTimer: unsupported delay ${wait}']);
});

test('Test Plan and User Defined Variables values reach every scenario, later definitions winning', () => {
  const planProperties = `<elementProp name="TestPlan.user_defined_variables" elementType="Arguments">${udv(argument('host', 'example.test'), argument('empty', ''))}</elementProp>`;
  const { users } = convert(node('Arguments', udv(argument('inGroup', '2'))) + sampler(node('Arguments', udv(argument('underSampler', '3')))),
    { planProperties, plan: node('Arguments', udv(argument('global', '1'), argument('inGroup', '0'))) });
  assert.deepEqual(users.variables, { host: 'example.test', empty: '', global: '1', inGroup: '2', underSampler: '3' });
  assert.match(jmeterRequestTree(users), /Argument\.name">host<\/stringProp><stringProp name="Argument\.value">example\.test</);
});

test('JSONPath and XPath assertions convert and are generated again', () => {
  const json = node('JSONPathAssertion', str('JSON_PATH', '$.id') + str('EXPECTED_VALUE', '7') + bool('JSONVALIDATION', true) + bool('ISREGEX', false));
  const xpath = node('XPathAssertion', str('XPath.xpath', '//ok') + bool('XPath.negate', true) + bool('XPath.tolerant', true));
  const { users } = convert(sampler(json) + xpath, { planProperties: '' });
  assert.deepEqual(users.requests[0]['assert-jsonpath'], [{ jsonpath: '$.id', 'expected-value': '7', validate: true, 'expect-null': false, invert: false, regexp: false }]);
  assert.deepEqual(users.requests[0]['assert-xpath'], [{ xpath: '//ok', 'validate-xml': false, 'ignore-whitespace': false, 'use-tolerant-parser': true, invert: true }]);
  const tree = jmeterRequestTree({ ...users, variables: { host: 'example.test' } });
  const again = convert(tree).users.requests[0];
  assert.deepEqual(again['assert-jsonpath'], users.requests[0]['assert-jsonpath']);
  assert.deepEqual(again['assert-xpath'], users.requests[0]['assert-xpath']);
  const plugin = convert(sampler(node('com.atlantbh.jmeter.plugins.jsonutils.jsonpathassertion.JSONPathAssertion', str('JSON_PATH', '$.a'))));
  assert.equal(plugin.users.requests[0]['assert-jsonpath'][0].jsonpath, '$.a');
  for (const broken of [{ 'assert-jsonpath': {} }, { 'assert-jsonpath': [{}] }, { 'assert-xpath': [{ xpath: '/a', nope: 1 }] }])
    assert.throws(() => jmeterRequestTree({ requests: [{ url: 'http://localhost/', ...broken }] }), /assert-/);
});

test('response assertions and extractors outside a sampler apply to the samplers in scope', () => {
  const assertion = node('ResponseAssertion', `<collectionProp name="Asserion.test_strings">${str('0', 'ok')}</collectionProp>` + str('Assertion.test_type', '2'));
  const extractor = node('RegexExtractor', str('RegexExtractor.refname', 'id') + str('RegexExtractor.regex', 'id=(\\d+)'));
  const { users } = convert(node('TransactionController', '', sampler('', 'inside') + extractor, 'testname="t"') + sampler('', 'outside'), { plan: assertion });
  const [inside, outside] = [users.requests[0].do[0], users.requests[1]];
  assert.deepEqual([inside.assert[0].contains, outside.assert[0].contains], [['ok'], ['ok']]);
  assert.ok(inside['extract-regexp'].id);
  assert.equal(outside['extract-regexp'], undefined);
});

test('authorization and pre/post scripts are reported and do not stop the conversion', () => {
  const types = ['AuthManager', 'JSR223PreProcessor', 'JSR223PostProcessor', 'BeanShellPreProcessor', 'BeanShellPostProcessor', 'BSFPreProcessor', 'BSFPostProcessor'];
  for (const type of types) for (const at of ['sampler', 'group', 'plan']) {
    const element = node(type);
    const result = convert(sampler(at === 'sampler' ? element : '') + (at === 'group' ? element : ''), { plan: at === 'plan' ? element : '' });
    assert.equal(result.users.requests.length, 1);
    assert.deepEqual(result.warnings, [`Omitted JMX ${type}: no equivalent was generated`]);
  }
});

test('disabled elements and their subtrees are ignored at every level', () => {
  const off = 'enabled="false"';
  const unknown = node('SomethingElse', '', sampler('', 'hidden'), off);
  const { users, warnings, execution } = convert(
    unknown + sampler(unknown + node('JSR223PostProcessor', '', '', off) + timer(5, off)) + sampler('', 'off', off)
      + node('TransactionController', '', unknown, 'testname="t"') + node('Arguments', udv(argument('no', '1')), '', off),
    { plan: unknown + node('ThreadGroup', '', sampler(), `testname="off" ${off}`) });
  assert.deepEqual(users.requests.map(request => request.label ?? request.transaction), ['home', 't']);
  assert.deepEqual(users.requests[1].do, []);
  assert.equal(users.requests[0]['think-time'], undefined);
  assert.equal(users.variables, undefined);
  assert.equal(execution.length, 1);
  assert.deepEqual(warnings, []);
});

test('concurrency thread groups keep their target, ramp, steps and hold', () => {
  const fixture = readFileSync(new URL('fixtures/jmx-rampup.jmx', import.meta.url), 'utf8');
  const tag = fixture.match(/<(\S+\.ConcurrencyThreadGroup) /)[1];
  const group = (properties) => convertJmx(`<jmeterTestPlan><hashTree>${node('TestPlan', '',
    node(tag, Object.entries(properties).map(([key, value]) => str(key, value)).join(''), sampler(), 'testname="users"'))}</hashTree></jmeterTestPlan>`).execution[0];
  assert.deepEqual(group({ TargetLevel: '8', RampUp: '2', Steps: '4', Hold: '3', Unit: 'M' }),
    { scenario: 'users', concurrency: 8, 'ramp-up': '120s', steps: 4, 'hold-for': '180s' });
  assert.deepEqual(group({ TargetLevel: '5', Iterations: '2', Unit: 'S' }),
    { scenario: 'users', concurrency: 5, iterations: 2, 'ramp-up': '0s', 'hold-for': '0s' });
  assert.equal(convertJmx(fixture).execution[0].scenario, 'Measured');
});

const concurrencyTag = () => readFileSync(new URL('fixtures/jmx-rampup.jmx', import.meta.url), 'utf8').match(/<(\S+\.ConcurrencyThreadGroup) /)[1];
function load(tag, properties) {
  const warnings = [];
  const body = Object.entries(properties).map(([key, value]) => str(key, value)).join('');
  const { execution } = convertJmx(`<jmeterTestPlan><hashTree>${node('TestPlan', '', node(tag, body, sampler(), 'testname="users"'))}</hashTree></jmeterTestPlan>`, warnings);
  return { entry: execution[0], warnings };
}

test('concurrency group properties convert to their defaults before the unit applies', () => {
  const { entry, warnings } = load(concurrencyTag(),
    { TargetLevel: '${__P(u,5)}', RampUp: '${__P(r, 2)}', Steps: '${__P(s,3)}', Hold: '${__P(d,1)}', Iterations: '${__P(i,4)}', Unit: 'M' });
  assert.deepEqual(entry, { scenario: 'users', concurrency: 5, iterations: 4, 'ramp-up': '120s', steps: 3, 'hold-for': '60s' });
  assert.ok(warnings.includes('Converted JMX Hold ${__P(d,1)} to its property default 1; the property is not read at run time'));
  assert.equal(warnings.length, 5);
  // JMeter gives a property without a default the value 1.
  assert.equal(load(concurrencyTag(), { Hold: '${__P(d)}', Unit: 'M' }).entry['hold-for'], '60s');
});

test('unsupported concurrency group values are never scaled into a load and are named', () => {
  for (const value of ['${hold}', '${__P(d,${x})}', '${__P(d,abc)}', '${__property(d,,1)}', '1.5']) {
    const { entry, warnings } = load(concurrencyTag(), { TargetLevel: value, RampUp: value, Hold: value, Unit: 'M' });
    assert.deepEqual(entry, { scenario: 'users', concurrency: 1, 'ramp-up': '0s' });
    assert.deepEqual(warnings.sort(), [
      `Omitted JMX Hold: unsupported value ${value}; no value was generated`,
      `Omitted JMX RampUp: unsupported value ${value}; used 0 instead`,
      `Omitted JMX TargetLevel: unsupported value ${value}; used 1 instead`,
    ]);
  }
  for (const Hold of ['', undefined]) assert.equal(load(concurrencyTag(), { Unit: 'M', ...(Hold === '' ? { Hold } : {}) }).entry['hold-for'], '0s');
});

test('ordinary thread group settings follow the same property and expression rules', () => {
  const group = value => load('ThreadGroup', { 'ThreadGroup.scheduler': 'true', 'ThreadGroup.num_threads': value('n', 3),
    'LoopController.loops': value('l', 2), 'ThreadGroup.ramp_time': value('r', 4), 'ThreadGroup.duration': value('d', 14) });
  assert.deepEqual(group((name, number) => `\${__P(${name},${number})}`).entry,
    { scenario: 'users', concurrency: 3, iterations: 2, 'ramp-up': '4s', 'hold-for': '10s' });
  const { entry, warnings } = group(name => `\${${name}}`);
  assert.deepEqual(entry, { scenario: 'users', concurrency: 1, iterations: 1, 'ramp-up': '60s' });
  assert.ok(warnings.includes('Omitted JMX ThreadGroup.ramp_time: unsupported value ${r}; used 60s instead'));
  assert.ok(warnings.includes('Omitted JMX ThreadGroup.duration: unsupported value ${d}; no value was generated'));
});

test('dependent variables keep their definition order through conversion and generation', () => {
  const { users } = convert(sampler(), { plan: node('Arguments', udv(argument('host', 'h'), argument('base', 'http://${host}'), argument('api', '${base}/v1'))) });
  assert.deepEqual(Object.keys(users.variables), ['host', 'base', 'api']);
  const names = tree => [...tree.matchAll(/Argument\.name">([^<]*)</g)].map(match => match[1]);
  const tree = jmeterRequestTree(users);
  assert.deepEqual(names(tree), ['host', 'base', 'api']);
  assert.deepEqual(Object.entries(convert(tree).users.variables), Object.entries(users.variables));
});

test('a redefined variable leaves earlier uses with the value they read', () => {
  const { users } = convert(sampler(), { plan: node('Arguments', udv(argument('early', '${path}'), argument('path', '/a'), argument('first', '${path}')))
    + node('Arguments', udv(argument('path', '${path}/b'), argument('last', '${path}'))) });
  assert.deepEqual(Object.entries(users.variables), [['early', '${path}'], ['path', '/a/b'], ['first', '/a'], ['last', '${path}']]);
});
