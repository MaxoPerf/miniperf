// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename, join, resolve} from 'node:path';
import {promisify} from 'node:util';
import {stringify} from 'yaml';
import lock from '../src/prerequisites/load-python-lock.json' with {type:'json'};

const exec = promisify(execFile);
const cli = resolve('dist/cli.js');
const wheelhouse = process.env.MINIPERF_LOAD_PYTHON_ARCHIVES;
const python = process.env.MINIPERF_LOAD_PYTHON_INTERPRETER;

const systems = [['linux','x64'],['linux','arm64'],['darwin','x64'],['darwin','arm64'],['win32','x64']];
const key = (platform, arch) => platform === 'linux' ? arch : platform+'-'+arch;
const wheelTag = {linux:/manylinux/, darwin:/macosx_\d+_\d+_(x86_64|arm64|universal2)/, win32:/win_amd64/};

test('every load distribution has a hashed file for each system, and the Linux files match the Python CI hash pins', async () => {
  const pins = new Map((await Promise.all(['load-python.txt','load-python-build.txt'].map(name =>
    readFile(new URL('../scripts/ci/'+name, import.meta.url), 'utf8')))).join('\n').split('\n')
    .filter(line => line && !line.startsWith('#')).map(line => [line.split('==')[0], [...line.matchAll(/sha256:([a-f0-9]{64})/g)].map(match=>match[1])]));
  const listed = engine => [...engine.packages, ...(engine.win32 ?? [])];
  assert.deepEqual(new Set(Object.keys(lock.packages)), new Set(Object.values(lock.engines).flatMap(listed)));
  for (const [name, artifacts] of Object.entries(lock.packages)) {
    const linux = Object.entries(artifacts).filter(([system]) => system === 'any' || system === 'x64' || system === 'arm64');
    if (pins.has(name)) assert.deepEqual(new Set(linux.map(([, file]) => file.sha256)), new Set(pins.get(name)), name);
    for (const [platform, arch] of systems) {
      // colorama and pywin32 are only installed on Windows.
      if (!lock.engines.locust.win32.includes(name) || platform === 'win32') {
        const file = artifacts.any ?? artifacts[key(platform, arch)];
        assert.ok(file, `${name} has no file for ${platform}-${arch}`);
        assert.equal(new URL(file.url).hostname, 'files.pythonhosted.org', name);
        assert.match(file.sha256, /^[0-9a-f]{64}$/, name);
        if (!artifacts.any) assert.match(basename(file.url), wheelTag[platform], `${name} ${platform}-${arch}`);
      }
    }
  }
});

async function endpoint(t, handler) {
  const server = createServer(handler);
  server.listen(0,'127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  return 'http://127.0.0.1:'+server.address().port;
}

async function project(t) {
  const dir = await mkdtemp(join(tmpdir(), 'miniperf-load-python-test-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const bin = join(dir, 'bin');
  const temp = join(dir, 'temp');
  await mkdir(bin); await mkdir(temp);
  const env = {...process.env, PATH:bin, HOME:dir, USERPROFILE:dir, TMPDIR:temp};
  for (const key of Object.keys(env)) {
    if (key.startsWith('MINIPERF_') || key.endsWith('_DISABLE_DOWNLOADS')) delete env[key];
  }
  if (python) await symlink(python,join(bin,'python3.11'));
  const hits = [];
  const target = await endpoint(t, (req,res) => { hits.push(req.url); res.end('ok'); });
  const scripts = {
    locust:`from locust import HttpUser, task
from locust.exception import StopUser
from gevent import spawn
class User(HttpUser):
    host = "${target}"
    @task
    def work(self):
        self.client.get('/probe')
        spawn(self.environment.runner.quit)
        raise StopUser()
`,
    molotov:`from molotov import scenario
@scenario()
async def work(session):
    async with session.get("${target}/probe") as response:
        assert response.status == 200
`,
  };
  return {dir, temp, hits, async check(name, settings) {
    const file = join(dir,'check.yml');
    await writeFile(file,stringify({settings:{'artifacts-dir':join(dir,'check')}, modules:{[name]:settings,
      'install-checker':{include:[name],offline:true}}, services:['install-checker']}));
    const {stdout} = await exec(process.execPath,[cli,'-n',file],{env, cwd:dir, timeout:90_000});
    assert.ok(stdout.includes(name+': '+settings.version+' (managed)'), stdout);
  }, async run(name, settings, label) {
    await writeFile(join(dir,name+'-suite.py'), scripts[name]);
    const artifacts = join(dir, label);
    const file = join(dir,'project.yml');
    const load = name === 'locust' ? {'hold-for':'45s'} : {iterations:1};
    await writeFile(file,stringify({settings:{'artifacts-dir':artifacts}, modules:{[name]:settings},
      execution:[{executor:name,scenario:'suite',concurrency:1,...load}],scenarios:{suite:{script:name+'-suite.py'}}}));
    try {
      await exec(process.execPath,[cli,'-n',file],{env, cwd:dir, timeout:90_000});
    } catch (error) {
      throw new Error([error.code, error.stdout, error.stderr].join('\n'));
    }
    const kpi = (await readdir(artifacts)).find(file => file.startsWith('maxoperf-kpis') && file.endsWith('.ldjson'));
    const rows = (await readFile(join(artifacts,kpi),'utf8')).trim().split('\n').map(JSON.parse);
    assert.ok(rows.some(row => row.executor === name && row.outcome === 'passed' && row.count === 1), JSON.stringify(rows));
  }};
}

test('absent Molotov and an invalid explicit Locust path fail before acquiring packages', async t => {
  const f = await project(t);
  await assert.rejects(f.run('molotov',{'auto-install':false},'absent'), /molotov executable is required/);
  await assert.rejects(f.run('locust',{path:join(f.dir,'missing binary')},'explicit'), /Could not verify the locust executable/);
  await assert.rejects(f.run('locust',{version:'0.0.1'},'version'), /No managed distribution for locust 0.0.1/);
  assert.deepEqual(f.hits, []);
});

// feature: workloadKeys/locust workloadKeys/molotov workloadKeys/auto-install workloadKeys/cache-dir workloadKeys/downloads-disabled
for (const name of ['locust','molotov']) {
  test('normal CLI installs verified '+name+' from a loopback mirror and reuses only checked files offline',
    {skip:(!wheelhouse || !python) && 'requires the locked Python distribution files and CPython 3.11', timeout:200_000}, async t => {
    const f = await project(t);
    const seen = [];
    const mirror = await endpoint(t, async (req,res) => {
      const filename = basename(req.url);
      seen.push(filename);
      try { res.end(await readFile(join(wheelhouse,filename))); } catch { res.writeHead(404); res.end(); }
    });
    const cache = join(f.dir,'cache with spaces');
    const settings = {version:lock.engines[name].version, mirror, 'cache-dir':cache};
    const offline = {...settings, 'downloads-disabled':true};
    await assert.rejects(f.run(name,offline,'cold-offline'), /missing or corrupt in offline cache/);
    assert.deepEqual(seen, []);
    const expected = [...lock.engines[name].packages, ...(process.platform === 'win32' ? lock.engines[name].win32 ?? [] : [])]
      .map(pkg => lock.packages[pkg].any ?? lock.packages[pkg][key(process.platform, process.arch)]);
    await f.run(name,settings,'cold');
    assert.deepEqual(seen, expected.map(file => basename(file.url)));
    await f.run(name,offline,'warm');
    await f.check(name,offline);
    assert.equal(seen.length, expected.length);
    assert.deepEqual(f.hits, ['/probe','/probe']);
    const {sha256, url} = expected.at(-1);
    const artifact = join(cache,'python',sha256,basename(url));
    assert.equal(createHash('sha256').update(await readFile(artifact)).digest('hex'), sha256);
    await writeFile(artifact,'corrupt locked package');
    await assert.rejects(f.run(name,offline,'corrupt'), /missing or corrupt in offline cache/);
    assert.equal(await readFile(artifact,'utf8'), 'corrupt locked package');
    assert.equal(seen.length, expected.length);
    assert.deepEqual(f.hits, ['/probe','/probe']);
    assert.ok(!(await readdir(f.temp)).some(dir => dir.startsWith('miniperf-python-load-')));
  });
}
