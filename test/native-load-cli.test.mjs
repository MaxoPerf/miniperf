// tier: e2e
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { copyFile, mkdir, mkdtemp, open, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { stringify } from 'yaml';

const exec = promisify(execFile);
const cli = resolve('dist/cli.js');
const required = {
  ab:'MINIPERF_AB_PATH', siege:'MINIPERF_SIEGE_PATH', tsung:'MINIPERF_TSUNG_PATH', vegeta:'MINIPERF_VEGETA_PATH',
  external:null, locust:'MINIPERF_LOCUST_PATH', molotov:'MINIPERF_MOLOTOV_PATH',
  gatling:'MINIPERF_GATLING_PROJECT', grinder:'MINIPERF_GRINDER_HOME',
};

async function suite(engine, dir, url) {
  switch (engine) {
    case 'external':
      await writeFile(join(dir,'request.cjs'), `fetch(${JSON.stringify(url)}).then(r => r.text()).then(s => require('node:assert/strict').equal(s,'ok'));\n`);
      return [{cmdline:`"${process.execPath}" request.cjs`}, {}];
    case 'locust':
      await writeFile(join(dir,'locustfile.py'), `from gevent import spawn
from locust import HttpUser, task
from locust.exception import StopUser

class User(HttpUser):
    host = "${new URL(url).origin}"

    @task
    def work(self):
        self.client.get("/probe")
        spawn(self.environment.runner.quit)
        raise StopUser()
`);
      // A slow worker can use a short run-time before its first request. The fixture quits
      // after its request event, with a native time limit guarding incomplete execution.
      return [{'hold-for':'45s',concurrency:1}, {script:'locustfile.py'}];
    case 'molotov':
      await writeFile(join(dir,'scenario.py'), `from molotov import scenario\n@scenario()\nasync def work(session):\n    async with session.get("${url}") as response: assert response.status == 200\n`);
      return [{iterations:1,concurrency:1}, {script:'scenario.py'}];
    case 'gatling': {
      const project = process.env.MINIPERF_GATLING_PROJECT;
      for (const file of ['mvnw','pom.xml']) await copyFile(join(project,file), join(dir,file));
      for (const subdir of ['.mvn','.m2']) await symlink(join(project,subdir),join(dir,subdir),'dir');
      await mkdir(join(dir,'src/test/java'),{recursive:true});
      await writeFile(join(dir,'src/test/java/Fixture.java'), `import io.gatling.javaapi.core.*; import static io.gatling.javaapi.core.CoreDsl.*; import static io.gatling.javaapi.http.HttpDsl.*; public class Fixture extends Simulation {{ setUp(scenario("cli").exec(http("probe").get("${url}")).injectOpen(atOnceUsers(1))); }}`);
      return [{}, {script:'src/test/java/Fixture.java'}];
    }
    case 'grinder':
      await writeFile(join(dir,'fixture.py'), `from net.grinder.script import Test\nfrom java.net import URL\ndef request(): assert URL("${url}").openConnection().getResponseCode() == 200\nwork = Test(1,"probe").wrap(request)\nclass TestRunner:\n def __call__(self): work()\n`);
      return [{concurrency:1,iterations:1}, {script:'fixture.py'}];
    case 'tsung': return [{concurrency:1,'hold-for':'1s'}, {requests:[url]}];
    case 'vegeta': return [{throughput:1,'hold-for':'1s'}, {requests:[url]}];
    default: return [{iterations:1,concurrency:1}, {requests:[url]}];
  }
}

const diagnosticBytes = 2048;

async function fileTail(path) {
  let handle;
  try {
    handle = await open(path, 'r');
    const {size} = await handle.stat();
    const length = Math.min(size, diagnosticBytes);
    const buffer = Buffer.alloc(length);
    const {bytesRead} = await handle.read(buffer, 0, length, size - length);
    return buffer.toString('utf8', 0, bytesRead).trim();
  } catch (error) {
    return error.code === 'ENOENT' ? '' : String(error.message).slice(-diagnosticBytes);
  } finally {
    await handle?.close();
  }
}

async function launch(t, engine, file, dir, artifacts, hits) {
  try {
    await exec(process.execPath,[cli,'-n',file],{cwd:dir,timeout:80_000,env:{...process.env,HOME:dir,USERPROFILE:dir}});
  } catch (error) {
    const directories = await readdir(artifacts, {withFileTypes:true}).catch(() => []);
    const native = directories.find(entry => entry.isDirectory() && entry.name.startsWith(engine+'-'));
    const output = [
      ['CLI stdout', String(error.stdout ?? '').slice(-diagnosticBytes).trim()],
      ['CLI stderr', String(error.stderr ?? '').slice(-diagnosticBytes).trim()],
    ];
    if (native) {
      for (const name of ['stdout.log','stderr.log']) {
        output.push([name, await fileTail(join(artifacts,native.name,name))]);
      }
    }
    t.diagnostic(`${engine} exited ${error.code ?? error.signal}, loopback requests: ${hits.length}\n` +
      output.filter(([,body]) => body).map(([name,body]) => name+'\n'+body).join('\n'));
    // execFile embeds stderr in its default Error, which can exceed the diagnostic budget.
    throw new Error(`${engine} CLI failed (${error.signal ?? error.code})`);
  }
}

for (const [engine, prerequisite] of Object.entries(required)) {
  test(`CLI launches native ${engine} from a YAML project`, {timeout:100_000, skip:prerequisite && !process.env[prerequisite] ? `Requires ${prerequisite}` : false}, async t => {
    const dir = await mkdtemp(join(tmpdir(), 'miniperf-load-cli-'));
    t.after(() => rm(dir, {recursive:true, force:true}));
    const hits = [];
    const server = createServer((req,res) => { hits.push(req.url); res.writeHead(200, {'Content-Length':2}); res.end('ok'); });
    server.listen(0,'127.0.0.1'); await once(server, 'listening');
    t.after(() => { server.closeAllConnections(); server.close(); });
    const [settings, scenario] = await suite(engine, dir, `http://127.0.0.1:${server.address().port}/probe`);
    const artifacts = join(dir,'results'), file = join(dir,'project.yml');
    await writeFile(file,stringify({settings:{'artifacts-dir':artifacts},execution:[{executor:engine,scenario:'suite',...settings}],scenarios:{suite:scenario}}));
    await launch(t,engine,file,dir,artifacts,hits);
    assert.deepEqual(hits,['/probe']);
    const kpi = (await readdir(artifacts)).find(file => file.startsWith('maxoperf-kpis') && file.endsWith('.ldjson'));
    assert.ok(kpi,'CLI must produce the KPI artifact');
    const rows = (await readFile(join(artifacts,kpi),'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse);
    if (engine === 'locust') {
      const probe = rows.filter(row => row.executor === 'locust' && row.label === '/probe');
      for (const outcome of ['all','passed']) {
        assert.equal(probe.filter(row => row.outcome === outcome).reduce((total,row) => total+row.count,0),1);
      }
    }
    if (engine === 'external') assert.deepEqual(rows,[]);
    else assert.ok(rows.some(row => row.executor === engine && row.outcome === 'all' && row.count > 0), `Missing ${engine} measurements`);
  });
}
