// tier: unit
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lintConfig } from '../dist/lint.js';

const ids = result => result.problems.map(({identifier, path}) => [identifier, path]);

test('clean and missing scenario match lint-only process observations', () => {
  const clean = {cli: {linter: {'lint-and-exit': true}}, execution: [{scenario: 'main'}], scenarios: {main: {requests: ['https://example.test']}}};
  assert.deepEqual(lintConfig(clean), {enabled: true, problems: [], exitCode: 0});
  const invalid = {cli: {linter: {'lint-and-exit': true}}, execution: [{scenario: 'missing'}]};
  assert.deepEqual(lintConfig(invalid).problems, [{severity: 'Error', identifier: 'undefined-scenario', path: ['execution', 0, 'scenario'], message: "scenario 'missing' is used but isn't defined"}]);
  assert.equal(lintConfig(invalid).exitCode, 1);
  assert.equal(lintConfig({execution: [{scenario: 'missing'}]}).exitCode, null);
});

test('ignored warnings filter IDs and disabled flag follows observed process behavior', () => {
  const input = {cli: {linter: {'lint-and-exit': true, disable: true}}, execution: [{scenario: 'missing'}]};
  assert.equal(lintConfig(input).exitCode, 1);
  input.cli.linter['ignored-warnings'] = ['undefined-scenario'];
  assert.deepEqual(lintConfig(input), {enabled: true, problems: [], exitCode: 0});
});

test('execution shapes, exemptions, and typed paths', () => {
  assert.deepEqual(ids(lintConfig({execution: 'bad'})), [['execution-non-list', ['execution']]]);
  assert.deepEqual(ids(lintConfig({execution: {concurency: 1}})), [
    ['single-execution', ['execution']], ['no-scenario', ['execution']], ['possible-typo', ['execution', 'concurency']],
  ]);
  assert.deepEqual(ids(lintConfig({execution: [{executor: 'external-results-loader'}]})), []);
});

test('scenario checks, selected typo checks, and permissive extension keys', () => {
  const config = {executon: [], arbitraryExtensionName: 1, execution: [
    {concurency: 1, 'hold-fro': '1s', scenario: {script: 'x', requests: [], 'timeuot': '1s'}},
    {executor: 'other', scenario: 'empty'},
    {scenario: 'absent'},
  ], scenarios: {bad: 3, empty: {}, both: {script: 'x', requests: []}}};
  assert.deepEqual(ids(lintConfig(config)), [
    ['possible-typo', ['executon']],
    ['possible-typo', ['execution', 0, 'concurency']], ['possible-typo', ['execution', 0, 'hold-fro']],
    ['possible-typo', ['execution', 0, 'scenario', 'timeuot']], ['script-and-requests', ['execution', 0, 'scenario']],
    ['undefined-scenario', ['execution', 1, 'scenario']], ['undefined-scenario', ['execution', 2, 'scenario']],
    ['scenario-non-dict', ['scenarios', 'bad']], ['script-and-requests', ['scenarios', 'both']], ['no-script-or-requests', ['scenarios', 'empty']],
  ]);
  assert.deepEqual(config.scenarios.empty, {});
});

// feature: projectKeys/execution
test('named scenario typo diagnostics repeat for each relevant execution', () => {
  const config = {execution: [{scenario: 'main'}, {scenario: 'main'}, {executor: 'other', scenario: 'main'}], scenarios: {main: {requests: [], timeuot: 1}}};
  assert.deepEqual(ids(lintConfig(config)), [['possible-typo', ['scenarios', 'main', 'timeuot']], ['possible-typo', ['scenarios', 'main', 'timeuot']]]);
});

test('file-backed replay can name an empty scenario without hiding other errors',()=>{
  const replay={executor:'external-results-loader',scenario:'x','data-file':'in.ldjson'};
  const scenarios={x:{}};
  assert.deepEqual(ids(lintConfig({execution:[replay],scenarios})),[]);
  assert.deepEqual(ids(lintConfig({execution:[replay],scenarios:{}})),[['undefined-scenario',['execution',0,'scenario']]]);
  assert.deepEqual(ids(lintConfig({execution:[replay,{executor:'pytest',scenario:'x'}],scenarios})),
    [['undefined-scenario',['execution',1,'scenario']],['no-script-or-requests',['scenarios','x']]]);
});

// feature: executors/external
test('external validates its command without requiring a scenario',()=>{
  const lint=row=>lintConfig({cli:{linter:{'lint-and-exit':true}},execution:[{executor:'external',...row}]});
  assert.equal(lint({cmdline:'node --version'}).exitCode,0);
  assert.equal(lint({}).problems[0].identifier,'no-cmdline');
  assert.equal(lint({cmdline:'node --version',scenario:'x'}).exitCode,1);
});

test('portable API steps count as a scenario for JMeter, Locust and Gatling and cannot mix with scripts',()=>{
  const lint=(executor,scenario)=>ids(lintConfig({execution:[{executor,scenario:'shop'}],scenarios:{shop:scenario}}));
  const steps=[{id:'one',request:{method:'GET',url:'https://example.test',status:200}}];
  assert.deepEqual(lint('jmeter',{steps}),[]);
  assert.deepEqual(lint('locust',{steps}),[]);
  assert.deepEqual(lint('gatling',{steps}),[]);
  assert.deepEqual(lint('k6',{steps}),[['no-script-or-requests',['scenarios','shop']]]);
  for(const scenario of [{steps:[]},{steps,script:'custom.jmx'},{steps,requests:[]}]){
    assert.deepEqual(lint('gatling',scenario),[['invalid-gatling-steps',['scenarios','shop']]]);
    assert.deepEqual(lint('locust',scenario),[['invalid-locust-steps',['scenarios','shop']]]);
    assert.deepEqual(lint('jmeter',scenario),[['invalid-jmeter-steps',['scenarios','shop']]]);
  }
});
