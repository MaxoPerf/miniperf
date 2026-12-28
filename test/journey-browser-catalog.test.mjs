// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { launchBrowser } from '../dist/journey/browser.js';

// TASK-1936 AC1: tab, dialog, file upload/download, screenshot, shadow root, settling and
// session options on real browsers. Chrome needs MINIPERF_TEST_CHROME; Firefox uses the cached
// Playwright build and is skipped when it is absent.
const chrome = process.env.MINIPERF_TEST_CHROME;
const edge = process.env.MINIPERF_TEST_EDGE;
const page = `<title>Catalog</title>
<button id="alert" onclick="alert('hi');document.title='after-alert'">alert</button>
<button id="confirm" onclick="document.querySelector('#out').innerText=String(confirm('sure?'))">confirm</button>
<button id="prompt" onclick="document.querySelector('#out').innerText=String(prompt('name?','x'))">prompt</button>
<output id="out"></output>
<input id="file" type="file" onchange="document.querySelector('#fname').innerText=this.files[0].name">
<output id="fname"></output>
<a id="dl" href="/file.txt" download="got.txt">download</a>
<button id="late" onclick="setTimeout(()=>document.querySelector('#late-out').innerText='done',200)">late</button>
<output id="late-out"></output>
<div id="host"></div><script>document.getElementById('host').attachShadow({mode:'open'}).innerHTML='<button id="sb" onclick="this.textContent=&quot;clicked&quot;">shadow</button>';</script>
<a id="blank" href="/second" target="_blank">second</a>`;

async function fixture(t) {
  const server = createServer((req, res) => {
    if (req.url === '/file.txt') { res.setHeader('content-disposition', 'attachment; filename=got.txt'); return res.end('payload'); }
    if (req.url === '/204') { res.statusCode = 204; return res.end(); }
    res.setHeader('content-type', 'text/html');
    res.end(req.url === '/second' ? '<title>Second</title>' : page);
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => server.close());
  const dir = await mkdtemp(join(process.env.TMPDIR ?? tmpdir(), 'catalog-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  return {url: 'http://127.0.0.1:' + server.address().port, dir};
}

// The test runner drops the message of a DOMException, which is what an expired browser step throws.
const readable = error => { throw error instanceof DOMException ? new Error(`${error.name}: ${error.message}\n${error.stack}`) : error; };

for (const [name, options, skip] of [
  ['chrome', {executablePath: chrome}, !chrome && 'Set MINIPERF_TEST_CHROME'],
  ['firefox', {}, process.env.MINIPERF_TEST_FIREFOX === '0' && 'Firefox disabled'],
  ['webkit', {}, !process.env.MINIPERF_TEST_WEBKIT && 'Set MINIPERF_TEST_WEBKIT=1 where Playwright WebKit is installed'],
  ['edge', {executablePath: edge}, !edge && 'Set MINIPERF_TEST_EDGE'],
]) {
  test(`${name}: dialog, upload, download, screenshot, shadow root, settling, tabs`, {skip, timeout: 170000}, async t => {
    const {url, dir} = await fixture(t);
    const s = await launchBrowser(name, {...options, timeout: name !== 'chrome' ? '60s' : '15s', viewport: {width: 800, height: 600}, locale: 'de-DE', timezone: 'Asia/Tokyo'}, new AbortController().signal, dir).catch(readable);
    t.after(() => s.close());
    const execute = step => s.execute(step).catch(readable);
    await execute({go: url});
    // options applied
    assert.equal(await s.page.evaluate(() => navigator.language), 'de-DE');
    assert.equal(await s.page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone), 'Asia/Tokyo');
    assert.deepEqual(await s.page.evaluate(() => [innerWidth, innerHeight]), [800, 600]);
    // dialogs: accept, dismiss, prompt text
    await execute({dialog: 'accept'}); await execute({click: '#alert'});
    await execute({assertTitle: 'after-alert'});
    await execute({dialog: 'accept'}); await execute({click: '#confirm'});
    await execute({assertText: {css: '#out', expected: 'true'}});
    await execute({dialog: 'dismiss'}); await execute({click: '#confirm'});
    await execute({assertText: {css: '#out', expected: 'false'}});
    await execute({dialog: {mode: 'accept', prompt: 'maxo'}}); await execute({click: '#prompt'});
    await execute({assertText: {css: '#out', expected: 'maxo'}});
    // upload
    const up = join(dir, 'up.txt'); await writeFile(up, 'x');
    await execute({upload: {css: '#file', file: up}});
    await execute({assertText: {css: '#fname', expected: 'up.txt'}});
    // download saved under the trusted directory, refuses overwrite
    await execute({download: {css: '#dl', file: 'got.txt'}});
    const saved = (await readdir(dir, {recursive: true})).filter(f => f.endsWith('got.txt'));
    assert.equal(saved.length, 1);
    assert.equal(await readFile(join(dir, saved[0]), 'utf8'), 'payload');
    await assert.rejects(execute({download: {css: '#dl', file: 'got.txt'}}), /already exists/);
    await assert.rejects(execute({download: {css: '#dl', file: '../x.txt'}}), /without directories/);
    // screenshot: png bytes, rejects traversal, keeps both pictures of one name
    const bytes = await execute({screenshot: {name: 'shot.png'}});
    assert.equal(Buffer.from(bytes).subarray(1, 4).toString(), 'PNG');
    await execute({screenshot: {name: 'shot.png'}});
    assert.ok((await readdir(dir, {recursive: true})).some(f => f.endsWith('shot-2.png')));
    await assert.rejects(execute({screenshot: {name: '../shot.png'}}), /PNG or JPEG/);
    // shadow root: locators pierce open shadow roots
    await execute({click: {css: '#sb'}});
    assert.equal(await execute({read: {css: '#sb'}}), 'clicked');
    // settling: assertion after click waits for delayed DOM change
    await execute({click: '#late'});
    await execute({assertText: {css: '#late-out', expected: 'done'}});
    // tabs: openWindow, switchWindow by index, closeWindow
    const first = s.page;
    await execute({openWindow: '/second'});
    await execute({assertTitle: 'Second'});
    await execute({switchWindow: 0});
    assert.equal(s.page, first);
    await execute({switchWindow: 1});
    const second = s.page;
    assert.equal(await second.title(), 'Second');
    await execute({closeWindow: true});
    assert.equal(second.isClosed(), true);
    assert.equal(s.page, first);
    // Closing the last window leaves an empty one in its place.
    await execute({closeWindow: true});
    assert.equal(await execute({storeUrl: true}), 'about:blank');
    await assert.rejects(execute({switchWindow: 9}), /window not found/);
  });
}

// After a download Edge adds a page target that belongs to no browser window. Playwright lists it
// with an empty URL but never resumes it, so every call on it hangs. Chrome has no such target, so
// this refuses the window lookup Edge refuses, which leaves Playwright's page in the same state.
test('chrome: a page target without a browser window is not a journey window', {skip: !chrome && 'Set MINIPERF_TEST_CHROME', timeout: 60000}, async t => {
  const {url, dir} = await fixture(t);
  const {CRSession} = createRequire(import.meta.url)(join(dirname(createRequire(import.meta.url).resolve('playwright-core/package.json')),'lib/server/chromium/crConnection.js'));
  const s = await launchBrowser('chrome', {executablePath: chrome}, new AbortController().signal, dir).catch(readable);
  t.after(() => s.close());
  const execute = step => s.execute(step).catch(readable);
  await execute({go: url});
  // Created outside any page, as Edge creates its own: no opener.
  const cdp = await s.page.context().browser().newBrowserCDPSession();
  const {browserContextIds} = await cdp.send('Target.getBrowserContexts');
  const send = CRSession.prototype.send;
  const mock = t.mock.method(CRSession.prototype, 'send', function (method, params) {
    return method === 'Browser.getWindowForTarget' ? Promise.reject(Error('Browser window not found')) : send.call(this, method, params);
  });
  const context = s.page.context();
  const listed = context.waitForEvent('page');
  await cdp.send('Target.createTarget', {url: 'about:blank', browserContextId: browserContextIds.at(-1)});
  const ghost = await listed;
  mock.mock.restore();
  assert.deepEqual([ghost.url(), await ghost.opener(), context.pages().length], ['', null, 2]);
  const first = s.page;
  // A popup that never commits a URL is still a window: it has an opener.
  const popped = context.waitForEvent('page');
  await execute({scriptEval: "window.open('/204')"});
  assert.equal((await popped).url(), '');
  await execute({switchWindow: 1});
  await execute({closeWindow: true});
  assert.equal(s.page, first);
  // Header setup visits every tab and must not wait on the ghost.
  await s.setHeaders({'x-journey': '1'});
  await execute({openWindow: '/second'});
  await execute({switchWindow: 0});
  await execute({switchWindow: 1});
  assert.equal(await s.page.title(), 'Second');
  await execute({closeWindow: true});
  assert.equal(s.page, first);
  // Closing the last window leaves an empty one in its place.
  await execute({closeWindow: true});
  assert.equal(await execute({storeUrl: true}), 'about:blank');
});

// TASK-1936 AC3: unavailable combinations are refused before any allocation or traffic.
test('unavailable browser combinations are refused before launch', {timeout: 60000}, async () => {
  const signal = new AbortController().signal;
  const refused = [
    ['safari', {}, /Safari.*WebDriver/],
    ['netscape', {}, /Unsupported browser/],
    ['firefox', {cdp: 'http://127.0.0.1:1'}, /CDP requires Chromium/],
    ['chrome', {viewport: {width: -1, height: 2}}, /viewport\.width/],
    ['chrome', {unknownKey: true}, /unknownKey/],
    ['chrome', {device: 'Not a Device'}, /device/],
  ];
  for (const [name, options, pattern] of refused) {
    const started = Date.now();
    await assert.rejects(launchBrowser(name, options, signal), pattern, name + JSON.stringify(options));
    assert.ok(Date.now() - started < 5000, 'refusal must not wait on a browser launch');
  }
});
