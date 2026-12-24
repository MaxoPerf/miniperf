// tier: e2e
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { deniedEnvName, secretNames } from '../dist/journey/secret-defaults.js';
import { lockPath } from '../dist/journey/compile.js';

const cli = resolve('dist/cli.js');
const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(MAXOPERF_|MINIPERF_|SHOPPER_|DEDUCED_)/.test(k)));

const ptyScript = `import os,pty,sys,select,time
pid,fd=pty.fork()
if pid==0:
    os.execve(sys.argv[1],[sys.argv[1],sys.argv[2],'run','p.yaml','--plain'],os.environ)
buf=b'';sent=[]
t=time.time()
while time.time()-t<40:
    r,_,_=select.select([fd],[],[],0.2)
    if r:
        try: d=os.read(fd,4096)
        except OSError: break
        if not d: break
        buf+=d
    if b'(hidden)' in buf and 'v' not in sent: os.write(fd,b'typed-sentinel\\r'); sent.append('v')
    if b'[y/N]' in buf and 'y' not in sent: os.write(fd,b'y\\r'); sent.append('y')
sys.stdout.buffer.write(buf)
`;

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), 'mp-secdef-'));
  const seen = [];
  const server = createServer((req, res) => { seen.push(req.headers['x-key']); res.end('ok'); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { server.close(); await rm(root, { recursive: true, force: true }); });
  const url = 'http://127.0.0.1:' + server.address().port + '/';
  await writeFile(join(root, 'p.yaml'), `version: 1
scenarios:
  s:
    steps:
      - request:
          url: ${url}
          headers: {X-Key: "\${secret.DEDUCED_TOKEN}"}
`);
  const env = { ...clean, XDG_CONFIG_HOME: join(root, 'cfg') };
  const run = async (args, extra = {}, input = '') => {
    const child = spawn(process.execPath, [cli, ...args], { cwd: root, env: { ...env, ...extra }, timeout: 60000 });
    let out = '', err = '';
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { err += d; });
    child.stdin.end(input);
    const [code] = await once(child, 'close');
    return { code, out, err };
  };
  return { root, seen, run, env };
}

test('names come from nested references in actions, ai text and the lock', async t => {
  const root = await mkdtemp(join(tmpdir(), 'mp-secnames-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, 'p.yaml');
  await writeFile(file, `version: 1
scenarios:
  s:
    steps:
      - go: https://example.test/
      - ai: "Type \${secret.SHOPPER_EMAIL} into #email"
      - request: {url: "https://example.test/x", headers: {X-Key: "\${secret.API_KEY}"}}
`);
  await writeFile(lockPath(file), '{"actions":[{"text":"fill #p with ${secret.SHOPPER_PASSWORD}"}]}');
  assert.deepEqual(secretNames(file), ['API_KEY', 'SHOPPER_EMAIL', 'SHOPPER_PASSWORD']);
});

test('credential-shaped names are never read from the environment on their own', () => {
  for (const name of ['AWS_SECRET_ACCESS_KEY', 'GITHUB_TOKEN', 'GH_TOKEN', 'NPM_TOKEN', 'SSH_AUTH_SOCK', 'GOOGLE_API_KEY',
    'AZURE_CLIENT_SECRET', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'MAXOPERF_API_KEY', 'MINIPERF_X', 'SLACK_TOKEN', 'MY_PRIVATE_KEY'])
    assert.equal(deniedEnvName(name), true, name);
  for (const name of ['SHOPPER_EMAIL', 'CATALOG_TOKEN', 'PASSWORD']) assert.equal(deniedEnvName(name), false, name);
});

// feature: commands/secret
test('secret set stores 0600, never prints, and a run uses it without --secret', async t => {
  const { root, seen, run } = await setup(t);
  const value = 'stored-sentinel-value';
  const set = await run(['secret', 'set', 'DEDUCED_TOKEN'], {}, value + '\n');
  assert.equal(set.code, 0, set.err);
  assert.doesNotMatch(set.out + set.err, /stored-sentinel/);
  const file = join(root, 'cfg', 'miniperf', 'secrets.json');
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  const list = await run(['secret', 'list']);
  assert.equal(list.out.trim(), 'DEDUCED_TOKEN');
  const result = await run(['run', 'p.yaml', '--output', 'out', '--json']);
  assert.equal(result.code, 0, result.err);
  assert.deepEqual(seen, [value]);
  assert.doesNotMatch(result.out + result.err, /stored-sentinel/);
  for (const e of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (e.isFile() && !e.parentPath.includes('cfg')) assert.equal((await readFile(join(e.parentPath, e.name))).includes(value), false, e.name);
  }
  assert.equal((await run(['secret', 'rm', 'DEDUCED_TOKEN'])).code, 0);
  assert.equal((await run(['secret', 'list'])).out, '');
});

test('precedence is flag, then local file, then store, and the environment is never read on its own', async t => {
  const { root, seen, run } = await setup(t);
  await run(['secret', 'set', 'DEDUCED_TOKEN'], {}, 'from-store');
  let r = await run(['run', 'p.yaml', '--json'], { DEDUCED_TOKEN: 'from-env' });
  assert.equal(r.code, 0, r.err);
  assert.doesNotMatch(r.err, /from the environment/);
  r = await run(['run', 'p.yaml', '--json', '--secret', 'DEDUCED_TOKEN'], { DEDUCED_TOKEN: 'from-flag' });
  assert.equal(r.code, 0, r.err);
  await run(['secret', 'rm', 'DEDUCED_TOKEN']);
  r = await run(['run', 'p.yaml', '--json'], { DEDUCED_TOKEN: 'from-env' });
  assert.equal(r.code, 1);
  assert.match(r.out + r.err, /Missing secret DEDUCED_TOKEN\. Run: miniperf secret set DEDUCED_TOKEN/);
  await mkdir(join(root, '.miniperf'), { recursive: true });
  await writeFile(join(root, '.miniperf', 'secrets.env'), '# local\nDEDUCED_TOKEN="from-local"\n');
  await run(['run', 'p.yaml', '--json'], { DEDUCED_TOKEN: 'from-env' });
  assert.deepEqual(seen, ['from-store', 'from-flag', 'from-local']);
});

test('doctor does not take a project-named variable from the environment', async t => {
  const { run } = await setup(t);
  const r = await run(['doctor', 'p.yaml', '--json'], { DEDUCED_TOKEN: 'env-sentinel' });
  assert.match(r.out + r.err, /secret set DEDUCED_TOKEN/);
  assert.doesNotMatch(r.out + r.err, /env-sentinel/);
});

test('a missing secret fails with one actionable line and no name is taken from the environment', async t => {
  const { root, seen, run } = await setup(t);
  const r = await run(['run', 'p.yaml', '--json']);
  assert.equal(r.code, 1);
  assert.match(r.out + r.err, /Missing secret DEDUCED_TOKEN\. Run: miniperf secret set DEDUCED_TOKEN/);
  await writeFile(join(root, 'p.yaml'), (await readFile(join(root, 'p.yaml'), 'utf8')).replace('DEDUCED_TOKEN', 'AWS_SECRET_ACCESS_KEY'));
  const d = await run(['run', 'p.yaml', '--json'], { AWS_SECRET_ACCESS_KEY: 'aws-sentinel' });
  assert.equal(d.code, 1);
  assert.match(d.out + d.err, /Missing secret AWS_SECRET_ACCESS_KEY/);
  assert.doesNotMatch(d.out + d.err, /aws-sentinel/);
  assert.deepEqual(seen, []);
});

test('a terminal prompt reads the value hidden and can save it', { skip: process.platform === 'win32' || spawnSync('python3', ['-V']).status !== 0 }, async t => {
  const { root, seen, env } = await setup(t);
  const script = ptyScript;
  const child = spawn('python3', ['-c', script, process.execPath, cli], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let text = '';
  child.stdout.on('data', d => { text += d; });
  await once(child, 'close');
  assert.match(text, /Secret DEDUCED_TOKEN \(hidden\)/);
  assert.equal(text.includes('typed-sentinel'), false, 'the typed value must not echo');
  assert.deepEqual(seen, ['typed-sentinel']);
  assert.equal(JSON.parse(await readFile(join(root, 'cfg', 'miniperf', 'secrets.json'), 'utf8')).DEDUCED_TOKEN, 'typed-sentinel');
});

test('doctor and compile use the stored secret without a flag, and the compile provider never sees the value', async t => {
  const { root, run } = await setup(t);
  const value = 'compile-sentinel-value';
  await run(['secret', 'set', 'DEDUCED_TOKEN'], {}, value);
  const bodies = [];
  const provider = createServer(async (req, res) => {
    let body = '';
    for await (const part of req) body += part;
    bodies.push(body);
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ steps: [{ click: { role: 'button', name: 'Buy' } }], left: [] }) } }] }));
  });
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  t.after(() => provider.close());
  await writeFile(join(root, 'a.yaml'), `version: 1
scenarios:
  s:
    steps:
      - go: http://127.0.0.1:1/
      - ai: Click the buy button
      - request: {url: "http://127.0.0.1:1/", headers: {X-Key: "\${secret.DEDUCED_TOKEN}"}}
`);
  const doctor = await run(['doctor', 'a.yaml', '--json']);
  assert.doesNotMatch(doctor.out, /secret set/);
  assert.doesNotMatch(doctor.out + doctor.err, /compile-sentinel/);
  const compile = await run(['compile', 'a.yaml', '--compile-provider', 'local', '--compile-model', 'm',
    '--compile-endpoint', 'http://127.0.0.1:' + provider.address().port + '/v1']);
  assert.equal(compile.code, 0, compile.out + compile.err);
  assert.ok(bodies.length > 0);
  assert.equal(bodies.join('').includes(value), false);
  assert.doesNotMatch(compile.out + compile.err, /compile-sentinel/);
  const lock = await readdir(root);
  for (const name of lock) if (name.endsWith('.lock') || name.includes('lock')) assert.equal((await readFile(join(root, name), 'utf8')).includes(value), false);
});

test('a terminal prompt offers a safe environment variable and uses it only after yes', { skip: process.platform === 'win32' || spawnSync('python3', ['-V']).status !== 0 }, async t => {
  const { root, seen, env } = await setup(t);
  const child = spawn('python3', ['-c', ptyScript, process.execPath, cli], { cwd: root, env: { ...env, DEDUCED_TOKEN: 'env-ok' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let text = '';
  child.stdout.on('data', d => { text += d; });
  await once(child, 'close');
  assert.match(text, /Use \$DEDUCED_TOKEN from the environment\? \[y\/N\]/);
  assert.deepEqual(seen, ['env-ok']);
});

// feature: commands/secret
test('a stored secret is used silently only for the project it was set for', async t => {
  const { root, seen, run } = await setup(t);
  await writeFile(join(root, 'miniperf.yaml'), 'version: 1\nscenarios: {}\n');
  const other = join(root, 'other');
  await mkdir(other);
  await writeFile(join(other, 'p.yaml'), await readFile(join(root, 'p.yaml'), 'utf8'));
  assert.equal((await run(['secret', 'set', 'DEDUCED_TOKEN'], {}, 'mine')).code, 0);
  // p.yaml is another project: the store refuses it without prompting off a terminal.
  const refused = await run(['run', 'p.yaml', '--json']);
  assert.equal(refused.code, 1);
  assert.match(refused.out + refused.err, /Missing secret DEDUCED_TOKEN for this project\. Run: miniperf secret set DEDUCED_TOKEN --for /);
  assert.deepEqual(seen, []);
  assert.equal((await run(['secret', 'set', 'DEDUCED_TOKEN', '--for', 'p.yaml'], {}, 'mine')).code, 0);
  assert.equal((await run(['run', 'p.yaml', '--json'])).code, 0);
  assert.deepEqual(seen, ['mine']);
  assert.equal((await run(['secret', 'set', 'DEDUCED_TOKEN', '--any-project'], {}, 'wide')).code, 0);
  assert.equal((await run(['run', 'other/p.yaml', '--json'])).code, 0);
  assert.deepEqual(seen, ['mine', 'wide']);
});

test('legacy entries migrate once at list', async t => {
  const { root, seen, run } = await setup(t);
  await mkdir(join(root, 'cfg', 'miniperf'), { recursive: true });
  await writeFile(join(root, 'cfg', 'miniperf', 'secrets.json'), '{"DEDUCED_TOKEN":"legacy"}');
  assert.equal((await run(['run', 'p.yaml', '--json'])).code, 0);
  assert.deepEqual(seen, ['legacy']);
  const first = await run(['secret', 'list']);
  assert.match(first.err, /now allow any project/);
  assert.equal(first.out.trim(), 'DEDUCED_TOKEN');
  assert.doesNotMatch((await run(['secret', 'list'])).err, /now allow/);
});

test('a corrupt store reports one clear line and never echoes its content', async t => {
  const { root, run } = await setup(t);
  await mkdir(join(root, 'cfg', 'miniperf'), { recursive: true });
  await writeFile(join(root, 'cfg', 'miniperf', 'secrets.json'), '{"DEDUCED_TOKEN":"fragment-sentinel" oops');
  const doctor = await run(['doctor', 'p.yaml', '--json']);
  assert.match(doctor.out, /is not valid JSON\. Fix or delete it\./);
  const r = await run(['run', 'p.yaml', '--json']);
  assert.equal(r.code, 1);
  assert.match(r.err + r.out, /is not valid JSON\. Fix or delete it\./);
  assert.doesNotMatch(r.err + r.out + doctor.out, /fragment-sentinel/);
});

test('a relative or empty XDG_CONFIG_HOME is ignored', async t => {
  const { root, run } = await setup(t);
  const home = join(root, 'home');
  await mkdir(home);
  assert.equal((await run(['secret', 'set', 'DEDUCED_TOKEN'], { XDG_CONFIG_HOME: 'rel', HOME: home }, 'v')).code, 0);
  assert.equal((await stat(join(home, '.config', 'miniperf', 'secrets.json'))).isFile(), true);
  await assert.rejects(stat(join(root, 'rel')));
});
