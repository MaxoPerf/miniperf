// tier: integration
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { locustApiExport } from '../dist/executors/load/locust-api-export.js';

// Run the generated locustfile against a stand-in for the locust package, so no engine is needed.
// Real-engine coverage of correlation lives in locust-correlation.test.mjs.
const python = (() => { try { execFileSync('python3', ['--version'], { stdio: 'ignore' }); return 'python3'; } catch { return undefined; } })();
const origin = 'https://example.test';
const step = (id, extra = {}) => ({ id, method: 'GET', url: origin + '/' + id, status: 200, assertions: [], ...extra });

const stub = {
  'locust/__init__.py': `class _Hook:
    def add_listener(self, fn):
        return fn

class _Events:
    def __getattr__(self, name):
        return _Hook()

events = _Events()
def task(fn): return fn
def constant(value): return value
class HttpUser: pass
class LoadTestShape: pass
`,
  'locust/exception.py': 'class RescheduleTask(Exception): pass\nclass StopUser(Exception): pass\n',
  'locust/runners.py': 'class LocalRunner: pass\n',
};

const driver = `import json, sys
import locustfile

bodies = json.loads(sys.argv[1])
calls = []

class Response:
    def __init__(self, url):
        self.status_code = 200
        self.error = None
        self.content = bodies[url.rsplit("/", 1)[1]].encode()
        self.headers = {"content-type": "application/json"}
        self.failed = False
    def failure(self, message): self.failed = True
    def success(self): pass
    def __enter__(self): return self
    def __exit__(self, *exc): return False

class Client:
    def request(self, method, url, params=None, **kwargs):
        calls.append([method, url.rsplit("/", 1)[1], dict(params or {})])
        return Response(url)

user = locustfile.Journey.__new__(locustfile.Journey)
user.client = Client()
user.on_start()
user.journey()
print(json.dumps(calls))
`;

async function run(t, steps, bodies) {
  const cwd = await mkdtemp(join(tmpdir(), 'locust-cleanup-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const files = { ...locustApiExport({ scenario: 'Stock', users: 1, iterations: 1, steps }, 1000), ...stub, 'driver.py': driver };
  for (const [name, text] of Object.entries(files)) {
    await mkdir(join(cwd, name, '..'), { recursive: true });
    await writeFile(join(cwd, name), text);
  }
  const { stdout } = await promisify(execFile)(python, ['driver.py', JSON.stringify(bodies)], { cwd, env: { PATH: process.env.PATH }, timeout: 20000 });
  return JSON.parse(stdout);
}

const live = { skip: !python && 'Requires python3', timeout: 30000 };

test('a failed extraction skips the dependent request and still runs an unbound cleanup request', live, async t => {
  const steps = [step('issue', { extract: { ref: ['id'] } }), step('use', { query: { item: 'ref' } }),
    step('release', { method: 'DELETE', cleanup: true })];
  const calls = await run(t, steps, { issue: '{"other":1}', use: '{}', release: '{}' });
  assert.deepEqual(calls.map(call => call[1]), ['issue', 'release']);
});

test('a cleanup request bound to a value the failed producer never captured is not sent', live, async t => {
  const steps = [step('issue', { extract: { ref: ['id'] } }),
    step('release', { method: 'DELETE', cleanup: true, query: { item: 'ref' } }), step('final', { method: 'DELETE', cleanup: true })];
  const calls = await run(t, steps, { issue: '{"other":1}', release: '{}', final: '{}' });
  assert.deepEqual(calls.map(call => call[1]), ['issue', 'final']);
});

test('a captured value reaches its dependent cleanup request', live, async t => {
  const steps = [step('issue', { extract: { ref: ['id'] } }),
    step('release', { method: 'DELETE', cleanup: true, query: { item: 'ref' } })];
  const calls = await run(t, steps, { issue: '{"id":"a1"}', release: '{}' });
  assert.deepEqual(calls, [['GET', 'issue', {}], ['DELETE', 'release', { item: 'a1' }]]);
});
