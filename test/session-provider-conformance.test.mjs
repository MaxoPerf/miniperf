// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {remoteBrowserSessions} from '@maxoperf/miniperf';
import {startProvider} from './fixtures/sessions-provider.mjs';

// Conformance of the public client against a second, independently written implementation of the
// sessions protocol, with two accounts. A fixture is not a separately deployed third-party provider;
// that evidence stays open in TASK-1963.
const owner = {token: 'owner-secret', accountId: 'acct-owner'}, foreign = {token: 'foreign-secret', accountId: 'acct-foreign'};
const run = 'run-0123456789', otherRun = 'run-9876543210';

async function setup(t, opts = {}) {
  let clock = 1_800_000_000_000;
  t.mock.method(Date, 'now', () => clock);
  const provider = await startProvider({accounts: {[owner.token]: 'o', [foreign.token]: 'f'}, now: () => clock});
  t.after(() => provider.close());
  provider.add({id: 'ctl-1', runId: run, account: 'o', ...opts});
  provider.add({id: 'frn-1', runId: otherRun, account: 'f'});
  const client = (who, runId = run) => remoteBrowserSessions('third-party', {url: provider.url, runId, ...who});
  const post = (who, id, action, body) => fetch(provider.url + '/' + id + '/' + action, {method: 'POST', headers: {Authorization: 'Bearer ' + who.token, 'Content-Type': 'application/json'}, body: JSON.stringify(body)});
  return {provider, client, post, tick: ms => { clock += ms; }};
}

test('owner discovers and drives pause, takeover, resume and close, then the browser is cleaned up', async t => {
  const {provider, client} = await setup(t);
  const c = client(owner);
  let s = (await c.discover()).sessions;
  assert.deepEqual(s.map(x => x.id), ['ctl-1']);
  assert.ok(Object.values(s[0].protocols).some(Boolean));
  for (const [action, state] of [['pause', 'paused'], ['takeover', 'takenOver'], ['resume', 'running']]) {
    const before = await c.inspect('ctl-1');
    const after = await c.control('ctl-1', action);
    assert.equal(after.state, state);
    assert.ok(after.version > before.version);
  }
  assert.deepEqual(provider.processes().sort(), ['ctl-1', 'frn-1']);
  await c.control('ctl-1', 'close');
  assert.deepEqual((await c.discover()).sessions, []);
  assert.deepEqual(provider.stopped(), ['ctl-1']);
  assert.deepEqual(provider.processes(), ['frn-1']);
});

test('a foreign account sees nothing and cannot mutate the owner session', async t => {
  const {provider, client, post} = await setup(t);
  assert.deepEqual((await client(foreign).discover()).sessions, [], 'foreign discovery of the owner run');
  assert.equal((await client(foreign, otherRun).discover()).sessions.length, 1, 'foreign credential is valid for its own run');
  await assert.rejects(client(foreign).control('ctl-1', 'close'), {code: 'unknown-session'});
  for (const body of [{runId: run, version: 1}, {runId: otherRun, version: 1}]) {
    const r = await post(foreign, 'ctl-1', 'close', body);
    assert.equal(r.status, 404);
    assert.doesNotMatch(await r.text(), /ctl-1|owner|chromium/);
  }
  assert.equal((await post({token: 'nope'}, 'ctl-1', 'close', {runId: run, version: 1})).status, 401);
  assert.deepEqual(provider.processes().sort(), ['ctl-1', 'frn-1']);
  assert.equal((await client(owner).inspect('ctl-1')).state, 'running');
});

test('stale versions and invalid transitions are refused with 409 and change nothing', async t => {
  const {client, post} = await setup(t);
  const c = client(owner);
  await c.control('ctl-1', 'pause'); // version 1 -> 2
  const stale = await post(owner, 'ctl-1', 'resume', {runId: run, version: 1});
  assert.equal(stale.status, 409);
  const wrong = await post(owner, 'ctl-1', 'pause', {runId: run, version: 2}); // already paused
  assert.equal(wrong.status, 409);
  const now = await c.inspect('ctl-1');
  assert.equal(now.state, 'paused');
  assert.equal(now.version, 2);
});

test('an expired lease is refused with 410, disappears from discovery and its browser is reaped', async t => {
  const {provider, client, post, tick} = await setup(t, {leaseMs: 5000});
  const c = client(owner);
  assert.equal((await c.discover()).sessions.length, 1);
  tick(5001);
  assert.equal((await post(owner, 'ctl-1', 'pause', {runId: run, version: 1})).status, 410);
  assert.deepEqual((await c.discover()).sessions, []);
  assert.deepEqual(provider.stopped(), ['ctl-1']);
  assert.deepEqual(provider.processes(), ['frn-1']);
});

test('an unversioned provider still enforces ownership and state on every command', async t => {
  const {provider, client, post} = await setup(t, {versioned: false});
  const c = client(owner);
  const [row] = (await c.discover()).sessions;
  assert.equal(row.version, undefined);
  assert.equal((await post(foreign, 'ctl-1', 'close', {runId: run})).status, 404);
  assert.equal((await post(owner, 'ctl-1', 'resume', {runId: run})).status, 409);
  assert.equal((await c.control('ctl-1', 'close')).state, 'closed');
  assert.deepEqual(provider.stopped(), ['ctl-1']);
});
