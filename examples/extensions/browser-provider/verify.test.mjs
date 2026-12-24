// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import { browserProbe } from './index.mjs';

function fakeLauncher(log, failGoto = false) {
  return async () => ({
    async newPage() { log.push('page'); return { goto: async () => { if (failGoto) throw Error('net::ERR'); }, title: async () => 'Shop', close: async () => { log.push('page-closed'); } }; },
    async close() { log.push('browser-closed'); },
  });
}
const context = () => { const events = []; return { events, signal: new AbortController().signal, emit: async event => { events.push(event); } }; };

test('one page per check, closed afterwards, browser closed on shutdown', async () => {
  const log = [], ctx = context();
  const instance = browserProbe(fakeLauncher(log)).create({ url: 'http://shop.test' });
  await instance.prepare(ctx);
  assert.equal(await instance.check(ctx), true);
  await instance.shutdown(ctx);
  assert.deepEqual(log, ['page', 'page-closed', 'browser-closed']);
  assert.equal(ctx.events[0].title, 'Shop');
});

test('a navigation failure still closes the page and the browser', async () => {
  const log = [], ctx = context();
  const instance = browserProbe(fakeLauncher(log, true)).create({ url: 'http://shop.test' });
  await instance.prepare(ctx);
  await assert.rejects(instance.check(ctx), /ERR/);
  await instance.shutdown(ctx);
  assert.deepEqual(log, ['page', 'page-closed', 'browser-closed']);
});
