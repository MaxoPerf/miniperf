// What `sdk check` proves about the engine parts of a plugin. Each call into plugin code has 2 seconds.
import {createServer} from 'node:http';
import {isDeepStrictEqual} from 'node:util';
import {gzipSync} from 'node:zlib';
import {Ajv2020} from 'ajv/dist/2020.js';

const LIMIT = 2000;
/** Contribution kind to the function it needs. Outputs are `listeners`. */
export const engineKinds = {schedulers: 'create', transports: 'create', requestHooks: 'create', extractors: 'extract',
  checks: 'check', steps: 'run', dataSources: 'create', listeners: 'create'};

const object = value => !!value && typeof value === 'object' && !Array.isArray(value);
const thenable = value => typeof value?.then === 'function';
const message = error => error instanceof Error ? error.message : String(error);
function fail(text) { throw Error(text); }

export async function bounded(name, callback, timeout = LIMIT) {
  let timer;
  try { return await Promise.race([Promise.resolve().then(callback), new Promise((_, reject) => {timer = setTimeout(() => reject(new Error(`${name} timed out`)), timeout);})]); }
  catch (error) { throw new Error(`${name}: ${message(error)}`); }
  finally { clearTimeout(timer); }
}

/** Call with a signal that aborts after 100 ms. The call must then settle within 2 s. */
async function abortable(action, call) {
  const controller = new AbortController();
  let aborted = false, timer;
  const work = Promise.resolve().then(() => call(controller.signal))
    .then(value => ({value}), error => ({error, aborted}));
  const late = new Promise(resolve => {
    timer = setTimeout(() => { aborted = true; controller.abort(); timer = setTimeout(resolve, LIMIT); }, 100);
  });
  const result = await Promise.race([work, late]);
  clearTimeout(timer);
  if (!result) fail(`${action} did not stop within 2 s of an abort`);
  if ('error' in result && !result.aborted) fail(`${action}: ${message(result.error)}`);
  return result;
}

function sampleOptions(name, schema) {
  if (schema === undefined) return {};
  let validate;
  try {
    if (!object(schema)) fail('expected a JSON Schema object');
    validate = new Ajv2020({allErrors: true, strict: false}).compile(schema);
  } catch (error) { fail(`Invalid options schema for ${name}: ${message(error)}`); }
  const options = structuredClone(schema.examples?.[0] ?? {});
  if (!validate(options)) fail(`${name} rejects its sample options. Add working options to schema.examples: ${JSON.stringify(validate.errors)}`);
  return options;
}

async function checkScheduler(name, scheduler) {
  if (typeof scheduler?.admit !== 'function') fail(`${name} create() must return admit()`);
  const {control} = scheduler;
  if (control !== undefined && (typeof control?.apply !== 'function' || !Array.isArray(control.capabilities)
    || control.capabilities.some(row => !['throughput', 'properties', 'config-file'].includes(row?.kind))))
    fail(`${name} control needs apply() and only the kinds throughput, properties and config-file`);
  // The second call is far in the future, so a scheduler that waits has to honor the abort.
  for (const [slot, iteration] of [[0, 1], [1, 1000]]) {
    const result = await abortable(`${name} admit()`, signal => scheduler.admit(slot, iteration, {startsAtMs: Date.now(), signal}));
    if ('value' in result && typeof result.value !== 'boolean') fail(`${name} admit() must return a boolean`);
  }
}

const listen = server => new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', () => resolve(server.address().port)));
const close = server => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });

async function checkTransport(name, transport, signal) {
  if (typeof transport?.send !== 'function') fail(`${name} create() must return send()`);
  const packed = gzipSync('miniperf');
  let held = 0;
  const server = createServer((request, response) => {
    const chunks = [];
    request.on('data', chunk => chunks.push(chunk)).on('error', () => {}).on('end', () => {
      if (request.url === '/hang') { held++; return; }
      if (request.method === 'GET') {
        response.writeHead(200, {'content-encoding': 'gzip', 'x-echo': request.headers['x-check'] ?? ''});
        response.end(packed);
      } else { response.writeHead(201); response.end(Buffer.concat(chunks)); }
    });
  });
  const origin = 'http://127.0.0.1:' + await listen(server);
  const exchange = (label, request) => bounded(`${name} ${label}`, async () => {
    const response = await transport.send({url: origin + '/check', headers: {'x-check': 'sent'}, signal, ...request});
    const chunks = [];
    for await (const chunk of response.body) {
      if (!(chunk instanceof Uint8Array)) fail('the body must give bytes');
      chunks.push(chunk);
    }
    return {status: response.status, headers: response.headers, body: Buffer.concat(chunks)};
  });
  try {
    const got = await exchange('GET', {method: 'GET'});
    if (got.status !== 200) fail(`${name} GET: expected status 200, got ${got.status}`);
    const echo = Object.entries(got.headers ?? {}).find(([key]) => key.toLowerCase() === 'x-echo')?.[1];
    if (echo !== 'sent') fail(`${name} GET: request or response headers were lost`);
    if (!got.body.equals(packed)) fail(`${name} GET: the body must be the bytes as received, not decoded`);
    for (const body of [new Uint8Array([0, 1, 128, 255]), 'grüße']) {
      const posted = await exchange('POST', {method: 'POST', body});
      if (posted.status !== 201) fail(`${name} POST: expected status 201, got ${posted.status}`);
      if (!posted.body.equals(Buffer.from(body))) fail(`${name} POST: the body bytes changed`);
    }
    const stopped = await abortable(`${name} send()`, abort =>
      transport.send({url: origin + '/hang', method: 'POST', headers: {}, body: 'write', signal: abort}));
    if ('value' in stopped) fail(`${name} send() answered a request that got no response`);
    // The server has the write, so calling it unsent would let the host report a safe failure.
    if (held && stopped.error?.notSent === true) fail(`${name} send() says notSent for a request the server received`);
    const gone = createServer();
    const port = await listen(gone);
    await close(gone);
    const answered = await bounded(`${name} refused connection`, () =>
      transport.send({url: `http://127.0.0.1:${port}/`, method: 'GET', headers: {}, signal}).then(() => true, () => false));
    if (answered) fail(`${name} send() must reject when the connection is refused`);
  } finally { await close(server); }
}

const textValues = headers => object(headers) && Object.values(headers).every(value => typeof value === 'string');

async function checkRequestHook(name, hook, step) {
  for (const method of ['beforeRequest', 'afterResponse'])
    if (hook?.[method] !== undefined && typeof hook[method] !== 'function') fail(`${name} ${method} must be a function`);
  if (!hook?.beforeRequest && !hook?.afterResponse) fail(`${name} create() must return beforeRequest() or afterResponse()`);
  // The host reads the object it passed in, so a replacement that is only returned is lost.
  const replaced = (returned, given) => object(returned) && returned !== given && ['url', 'headers', 'body'].some(key => key in returned);
  const url = 'https://example.test/check?page=1';
  for (const [method, body] of [['GET'], ['POST', '{}']]) {
    if (!hook.beforeRequest) break;
    const request = {url, method, headers: {accept: '*/*'}, ...(body !== undefined && {body})};
    const returned = await bounded(`${name} beforeRequest()`, () => hook.beforeRequest(request, step));
    if (replaced(returned, request)) fail(`${name} beforeRequest() must change the request it receives. A returned value is ignored.`);
    if (!URL.canParse(request.url) || new URL(request.url).origin !== new URL(url).origin) fail(`${name} changed the request origin`);
    if (request.method !== method) fail(`${name} cannot change the method`);
    if (body === undefined && request.body !== undefined) fail(`${name} cannot add a body to a request without one`);
    if (request.body !== undefined && typeof request.body !== 'string' && !(request.body instanceof Uint8Array)) fail(`${name} body must be text or bytes`);
    if (!textValues(request.headers)) fail(`${name} headers must be an object with text values`);
  }
  if (!hook.afterResponse) return;
  const response = {status: 200, headers: {'content-type': 'application/json'}, body: '{}'};
  const returned = await bounded(`${name} afterResponse()`, () => hook.afterResponse(response, step));
  if (replaced(returned, response)) fail(`${name} afterResponse() must change the response it receives. A returned value is ignored.`);
  if (response.status !== 200) fail(`${name} cannot change the status`);
  if (typeof response.body !== 'string' || !textValues(response.headers)) fail(`${name} must keep a text body and text headers`);
}

// Extractors and checks are synchronous, so no time limit can apply to them.
function checkReading(name, method, part, options) {
  const url = 'https://example.test/check';
  for (const response of [{status: 204, headers: {}, body: '', url},
    {status: 200, headers: {'content-type': 'application/json'}, body: '{"id":"check"}', url}]) {
    let result;
    try { result = part[method](response, structuredClone(options)); }
    catch (error) {
      if (response.body) continue; // The sample body need not be in the format this part reads.
      fail(`${name} ${method}() must handle an empty body: ${message(error)}`);
    }
    if (thenable(result)) {
      result.then(() => {}, () => {});
      fail(`${name} ${method}() must return a value, not a promise`);
    }
    if (method === 'check' && result !== true && typeof result !== 'string') fail(`${name} check() must return true or the failure reason`);
  }
}

function checkDataSource(name, source) {
  if (typeof source?.row !== 'function') fail(`${name} create() must return row()`);
  const {length} = source;
  if (length !== undefined && !(Number.isSafeInteger(length) && length >= 0)) fail(`${name} length must be a whole number`);
  const row = index => {
    const value = source.row(index);
    if (thenable(value)) { value.then(() => {}, () => {}); fail(`${name} row() must return a value, not a promise`); }
    if (value !== undefined && !object(value)) fail(`${name} row(${index}) must return an object or undefined`);
    return structuredClone(value);
  };
  const first = row(0);
  if (first === undefined && length !== 0) fail(`${name} row(0) gave no row. Add options that give data to schema.examples.`);
  if (!isDeepStrictEqual(first, row(0))) fail(`${name} row(0) must give equal rows each time`);
  if (length !== undefined && row(length) !== undefined) fail(`${name} row(length) must be undefined`);
}

async function checkOutput(name, factory, options, signal) {
  let failure;
  const context = {signal, reportFailure(error) { failure ??= Error(`${name}: ${message(error)}`); },
    emit: () => Promise.reject(Error('Journey outputs cannot emit samples'))};
  const output = await bounded(`${name} create()`, () => factory.create(structuredClone(options), context));
  if (typeof output?.onSample !== 'function') fail(`${name} create() must return onSample()`);
  const run = async (phase, ...args) => {
    if (output[phase] !== undefined) await bounded(`${name} ${phase}()`, () => output[phase](...args));
  };
  let primary;
  const attempt = async (phase, ...args) => { try { await run(phase, ...args); } catch (error) { primary ??= error; } };
  const now = Date.now();
  try {
    await run('prepare', context);
    await run('startup', context);
    await run('onSample', {kind: 'observation', timestamp: now, timestampMs: now, scenarioId: 'check', scenarioRef: 'check',
      executor: 'http', label: 'GET /', stepLabel: 'GET /', sampleKind: 'request', elapsedMs: 1, latencyMs: 1,
      outcome: 'passed', responseCode: '200'}, context);
  } catch (error) { primary = error; }
  await attempt('shutdown', context);
  await attempt('postProcess', context);
  if (primary || failure) throw primary ?? failure;
}

/** Check every engine part of `contributions`. `config` holds the plugin options that outputs receive. */
export async function checkEngine(pluginId, contributions, config) {
  for (const [kind, needs] of Object.entries(engineKinds)) {
    for (const [id, part] of Object.entries(contributions[kind] ?? {})) {
      const name = `${pluginId}:${id}`;
      if (!/^[a-z0-9][a-z0-9._-]*$/.test(id) || !object(part)) fail(`Invalid ${kind} contribution ${name}`);
      if (typeof part[needs] !== 'function') fail(`${kind} contribution ${name} requires ${needs}()`);
      const controller = new AbortController();
      const context = {signal: controller.signal, runId: 'sdk-check', scenario: ['dataSources', 'listeners'].includes(kind) ? '' : 'check',
        partition: {index: 0, count: 1}};
      const step = {user: 1, iteration: 1, label: 'check', signal: controller.signal};
      let made = part, primary;
      try {
        const options = kind === 'listeners' && part.schema === undefined ? config : sampleOptions(name, part.schema);
        if (kind === 'listeners') await checkOutput(name, part, options, controller.signal);
        else if (kind === 'steps') await abortable(`${name} run()`, signal => part.run(options, {...context, ...step, signal}));
        else if (needs !== 'create') checkReading(name, needs, part, options);
        else {
          made = undefined;
          const extra = kind === 'schedulers' ? {users: 2, durationMs: 1000} : {};
          made = await bounded(`${name} create()`, () => part.create(options, {...context, ...extra}));
          if (!object(made)) fail(`${name} create() must return an object`);
          if (kind === 'schedulers') await checkScheduler(name, made);
          else if (kind === 'transports') await checkTransport(name, made, controller.signal);
          else if (kind === 'requestHooks') await checkRequestHook(name, made, step);
          else checkDataSource(name, made);
        }
      } catch (error) { primary = error; }
      // Outputs close through shutdown and postProcess. Everything else through close.
      try {
        if (kind !== 'listeners' && made?.close !== undefined) {
          if (typeof made.close !== 'function') fail(`${name} close must be a function`);
          await bounded(`${name} close()`, () => made.close());
        }
      } catch (error) { primary ??= error; }
      controller.abort();
      if (primary) throw primary;
      console.log(`Engine part: ${name} (${kind} passed)`);
    }
  }
}
