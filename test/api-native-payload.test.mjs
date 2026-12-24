// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import { nativePayload, validateNativeHeaders, validateNativePayload } from '../dist/journey/api-native-payload.js';

const payload = (spec, ...defaults) => nativePayload('POST', spec, 'steps[0].request', ...defaults);
const unsafe = (action) => assert.throws(action, (error) => !error.message.includes('PRIVATE'));

test('native payload merges project, scenario and request headers using case-insensitive overrides', () => {
  const project = Object.freeze({
    'X-Suite': 'A',
    'X-Request': 'base',
    'X-Remove': 'root',
    Accept: 'application/json',
  });
  const scenario = Object.freeze({ 'x-suite': 'B', 'x-request': 'scenario', 'x-remove': null });
  const headers = Object.freeze({ 'X-REQUEST': 'top', accept: null, 'X-Flag': false, 'X-Count': 3 });
  assert.deepEqual(payload({ headers }, project, scenario), {
    headers: { 'x-suite': 'B', 'x-request': 'top', 'x-flag': 'false', 'x-count': '3' },
  });
  assert.deepEqual(payload({ headers: { accept: null } }, { Accept: 'text/plain' }), {});
  assert.deepEqual(payload({}, undefined, undefined), {});
  assert.doesNotThrow(() => validateNativeHeaders(project, 'project.headers'));
  assert.throws(() => validateNativeHeaders({ 'x-count': 2 }, 'project.headers'));
  assert.throws(() => payload({ headers: { 'x-token': null } }, { 'X-Token': 'PRIVATE' }));
});

test('native JSON keeps author order, escaped characters, Unicode and explicit media types', () => {
  const json = { z: 'café 🦉', a: [null, true, 42, '\\x\n"'] };
  const media = 'application/vnd.store+json';
  assert.deepEqual(payload({ json }), { headers: { 'content-type': 'application/json' }, body: JSON.stringify(json) });
  assert.deepEqual(payload({ json }, { 'Content-Type': media }), {
    headers: { 'content-type': media },
    body: JSON.stringify(json),
  });
  assert.deepEqual(payload({ json: null, headers: { 'content-type': null } }, { 'Content-Type': media }), {
    headers: { 'content-type': 'application/json' },
    body: 'null',
  });
  assert.equal(payload({ json: false }).body, 'false');
  assert.equal(payload({ json: 0 }).body, '0');
});

test('native text is explicit even when empty and bounded by UTF-8 bytes', () => {
  const headers = { 'content-type': 'text/plain;charset=UTF-8' };
  for (const body of ['', '🦉'.repeat(8192), 'First\r\nLast\tline'])
    assert.deepEqual(payload({ body }), { headers, body });
  assert.equal(payload({ json: 'x'.repeat(32766) }).body.length, 32768);
  for (const spec of [
    { body: '🦉'.repeat(8192) + ' ' },
    { json: 'x'.repeat(32767) },
    { body: 1 },
    { body: null },
    { json: 1, body: '' },
  ])
    unsafe(() => payload(spec));
  for (const spec of [{ body: '' }, { json: false }]) assert.throws(() => nativePayload('get', spec, 'where'), /GET/);
});

test('rejects unsafe header names, transport control, private values and conflicting spellings', () => {
  for (const key of [
    'Authorization',
    'Content-Length',
    'Host',
    'X-Forwarded-For',
    'Forwarded',
    'X-Http-Method-Override',
    'Connection',
    'Transfer-Encoding',
    'TE',
    'Trailer',
    'Keep-Alive',
    'Accept-Encoding',
    'Content-Encoding',
    'Upgrade',
    'Expect',
    'Cookie',
    'Set-Cookie',
    'X-Api-Key',
    'X-Auth-Token',
    'X-Session-Id',
    'X-Credential',
    'X-Access-Key',
    'X-Private-Key',
    'X-Signature',
    'Proxy-Authorization',
    'Sec-Fetch-Site',
    'constructor',
    'prototype',
    '__proto__',
    'bad name',
    'bad:header',
    'X-\nPRIVATE',
    '',
  ])
    unsafe(() => payload({ headers: { [key]: 'PRIVATE' } }));
  for (const headers of [
    null,
    [],
    1,
    { 'X-Foo': 'one', 'x-foo': 'two' },
    Object.fromEntries(Array.from({ length: 129 }, (_, i) => ['H' + i, 'v'])),
  ])
    unsafe(() => payload({ headers }));
  for (const value of [
    Infinity,
    {},
    [],
    'bad\r\nPRIVATE: foo',
    'spaced ',
    ' leading',
    '☀',
    'Bearer PRIVATE',
    '${env.FOO}',
    '#{var}',
    'x'.repeat(32768),
  ])
    unsafe(() => payload({ headers: { 'X-Value': value } }));
});

test('public literals exclude private fields, credentials and expressions, including escaped JSON', () => {
  for (const value of [
    'token=PRIVATE',
    'Bearer PRIVATE',
    'alice@example.com',
    '${secret.value}',
    '#{value}',
    '${__groovy(code)}',
    'https://name:PRIVATE@example.test',
    'sk-' + 'x'.repeat(32),
    '\u0000',
    '\ud800',
    '-----BEGIN PRIVATE KEY-----',
  ]) {
    unsafe(() => payload({ body: value }));
    unsafe(() => payload({ json: { nested: [value] } }));
  }
  for (const key of [
    'passcode',
    'authorization',
    'cookie',
    'secret',
    'token',
    'credential',
    'apiKey',
    'access_key',
    'email',
    'phone',
    'password',
    'session',
    'signature',
    'pwd',
    'constructor',
    '__proto__',
    'prototype',
    'toJSON',
    '${id}',
  ]) {
    unsafe(() => payload({ json: { nested: [{ [key]: 'PRIVATE' }] } }));
  }
  unsafe(() => payload({ body: '{"p\\u0061ssword":"PRIVATE"}' }));
  unsafe(() => payload({ body: '{"v":"Bearer PRIVATE","v":"ok"}' }));
  unsafe(() => payload({ body: '{"v":{"p\\u0061ssword":"PRIVATE"},"\\u0076":{}}' }));
  unsafe(() => payload({ body: '{"v":1,"v":2}' }));
  assert.equal(payload({ body: '[plain text]' }).body, '[plain text]');
  unsafe(() => payload({ json: { v: NaN } }));
  unsafe(() => payload({ json: { v: undefined } }));
});

test('SDK validates direct inputs without mutating steps or invoking hooks', () => {
  const body = 'raw';
  const step = Object.freeze({ method: 'PUT', body, headers: Object.freeze({ 'X-Trace': 'id' }) });
  assert.deepEqual(validateNativePayload(step), {
    body,
    headers: { 'x-trace': 'id', 'content-type': 'text/plain;charset=UTF-8' },
  });
  assert.deepEqual(validateNativePayload({ method: 'GET' }), {});
  for (const input of [
    { method: 'GET', body },
    { method: 'PUT', headers: { value: null } },
    { method: 'POST', headers: { value: 1 } },
    { method: 'POST', json: {} },
  ])
    unsafe(() => validateNativePayload(input));
  let called = false;
  const trap = () => {
    called = true;
    return 'PRIVATE';
  };
  const accessor = {
    get value() {
      return trap();
    },
  };
  for (const spec of [
    { headers: accessor },
    { json: accessor },
    { json: { toJSON: trap } },
    {
      get body() {
        return trap();
      },
    },
    { headers: new Proxy({}, { ownKeys: trap }) },
    { json: new Proxy({}, { get: trap }) },
  ])
    unsafe(() => payload(spec));
  assert.equal(called, false);
});
