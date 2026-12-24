// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { summarizeKpiRows } from '../dist/kpi-rows.js';

// One authored script per engine does the same flow: read a CSV row (data source), log in, assert the
// login response (mallory's fails), send the extracted token back (correlation) and repeat the call once
// after its first 503 (retry). The loopback server is the oracle for traffic; MiniPerf's KPI rows are
// compared with it. ab, Siege URL files and Vegeta targets cannot express these features.
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const execute = promisify(execFile);
const users = ['alice', 'bob', 'mallory'];

const k6 = origin => `import http from 'k6/http';
import exec from 'k6/execution';
import { check } from 'k6';
const rows = open('./users.csv').trim().split('\\n').slice(1);
export default function () {
  const user = rows[exec.scenario.iterationInTest];
  const login = http.get('${origin}/login?u=' + user, { tags: { name: 'login' } });
  check(login, { allowed: r => r.json('ok') === true });
  const use = () => http.get('${origin}/use?u=' + user + '&t=' + login.json('token'), { tags: { name: 'use' } });
  if (use().status === 503) use();
}
`;

const locust = origin => `from locust import HttpUser, task, constant
from locust.exception import StopUser
ROWS = [line.strip() for line in open(__file__.rsplit('/', 1)[0] + '/users.csv')][1:]
class Flow(HttpUser):
    host = '${origin}'
    wait_time = constant(0)
    @task
    def flow(self):
        if not ROWS:
            raise StopUser()
        user = ROWS.pop(0)
        with self.client.get('/login?u=' + user, name='login', catch_response=True) as response:
            token = response.json()['token']
            if response.json()['ok'] is not True:
                response.failure('login rejected')
        url = '/use?u=' + user + '&t=' + token
        if self.client.get(url, name='use').status_code == 503:
            self.client.get(url, name='use')
`;

const molotov = origin => `from molotov import scenario
ROWS = [line.strip() for line in open(__file__.rsplit('/', 1)[0] + '/users.csv')][1:]
@scenario()
async def flow(session):
    if not ROWS:
        return
    user = ROWS.pop(0)
    async with session.get('${origin}/login?u=' + user) as response:
        body = await response.json()
    url = '${origin}/use?u=' + user + '&t=' + body['token']
    async with session.get(url) as first:
        status = first.status
    if status == 503:
        async with session.get(url) as again:
            assert again.status == 200
    assert body['ok'] is True, 'login rejected'
`;

const grinder = origin => `from net.grinder.script import Test
from net.grinder.script.Grinder import grinder
from java.net import URL
rows = [line.strip() for line in open('users.csv')][1:]
def fetch(path):
    connection = URL('${origin}' + path).openConnection()
    status = connection.getResponseCode()
    body = ''
    if status == 200:
        stream = connection.getInputStream()
        c = stream.read()
        while c != -1:
            body += chr(c)
            c = stream.read()
    return status, body
# Grinder instruments the function object itself, so each Test needs its own function.
login = Test(1, 'login').wrap(lambda path: fetch(path))
use = Test(2, 'use').wrap(lambda path: fetch(path))
def call(test, path, expected):
    grinder.statistics.delayReports = 1
    status, body = test(path)
    if status != 200 or expected not in body:
        grinder.statistics.forLastTest.success = 0
    return status, body
class TestRunner:
    def __call__(self):
        if grinder.runNumber >= len(rows):
            return
        user = rows[grinder.runNumber]
        status, body = call(login, '/login?u=' + user, '"ok":true')
        path = '/use?u=' + user + '&t=' + body.split('"token":"')[1].split('"')[0]
        if call(use, path, '')[0] == 503:
            call(use, path, '')
`;

function jmeter(origin) {
  const { hostname, port } = new URL(origin);
  const element = (tag, gui, name) => `<${tag} guiclass="${gui}" testclass="${tag}" testname="${name}"`;
  const text = (key, value) => `<stringProp name="${key}">${value}</stringProp>`;
  const sampler = (name, path, children) => element('HTTPSamplerProxy', 'HttpTestSampleGui', name) + '>' + text('HTTPSampler.domain', hostname) + text('HTTPSampler.port', port) +
    text('HTTPSampler.protocol', 'http') + text('HTTPSampler.path', path) + text('HTTPSampler.method', 'GET') + `</HTTPSamplerProxy><hashTree>${children}</hashTree>`;
  const extractor = element('JSONPostProcessor', 'JSONPostProcessorGui', 'token') + '>' + text('JSONPostProcessor.referenceNames', 'token') + text('JSONPostProcessor.jsonPathExprs', '$.token') + text('JSONPostProcessor.match_numbers', '1') + '</JSONPostProcessor><hashTree/>';
  const assertion = element('ResponseAssertion', 'AssertionGui', 'allowed') + '><collectionProp name="Asserion.test_strings">' + text('1', '"ok":true') + '</collectionProp>' + text('Assertion.test_field', 'Assertion.response_data') + '<intProp name="Assertion.test_type">16</intProp></ResponseAssertion><hashTree/>';
  const csv = element('CSVDataSet', 'TestBeanGUI', 'users') + '>' + text('filename', 'users.csv') + text('variableNames', 'user') + text('delimiter', ',') + text('shareMode', 'shareMode.all') +
    '<boolProp name="ignoreFirstLine">true</boolProp><boolProp name="recycle">false</boolProp><boolProp name="stopThread">true</boolProp></CSVDataSet><hashTree/>';
  const use = () => sampler('use', '/use?u=${user}&amp;t=${token}', '');
  const retry = element('IfController', 'IfControllerPanel', 'retry') + '>' + text('IfController.condition', '${__jexl3("${JMeterThread.last_sample_ok}" == "false")}') +
    `<boolProp name="IfController.useExpression">true</boolProp></IfController><hashTree>${use()}</hashTree>`;
  return '<?xml version="1.0" encoding="UTF-8"?><jmeterTestPlan version="1.2" properties="5.0"><hashTree>' + element('TestPlan', 'TestPlanGui', 'Plan') + '/><hashTree>' +
    element('ThreadGroup', 'ThreadGroupGui', 'Users') + '>' + text('ThreadGroup.num_threads', 1) + text('ThreadGroup.ramp_time', 0) +
    '<elementProp name="ThreadGroup.main_controller" elementType="LoopController" guiclass="LoopControlPanel" testclass="LoopController">' + text('LoopController.loops', users.length) + '</elementProp></ThreadGroup><hashTree>' +
    csv + sampler('login', '/login?u=${user}', extractor + assertion) + use() + retry + '</hashTree></hashTree></hashTree></jmeterTestPlan>';
}

const gatling = origin => `import io.gatling.javaapi.core.Simulation;
import static io.gatling.javaapi.core.CoreDsl.*;
import static io.gatling.javaapi.http.HttpDsl.*;
public class Flow extends Simulation {{
  setUp(scenario("flow").repeat(${users.length}).on(
      feed(csv("users.csv").queue())
      .exec(http("login").get("${origin}/login?u=#{user}").check(jsonPath("$.token").saveAs("token"), jsonPath("$.ok").is("true")))
      .tryMax(2).on(exec(http("use").get("${origin}/use?u=#{user}&t=#{token}").check(status().is(200)))))
    .injectOpen(atOnceUsers(1)));
}}
`;

const tsung = (origin, directory) => {
  const { port } = new URL(origin);
  const request = (path, extra) => `<request subst="true">${extra}<http url="${path}" method="GET" version="1.1"/></request>`;
  return `<?xml version="1.0"?><!DOCTYPE tsung SYSTEM "${process.env.MINIPERF_TSUNG_DTD??'/usr/share/tsung/tsung-1.0.dtd'}"><tsung loglevel="notice" version="1.0" dumptraffic="protocol_local" backend="text">
<clients><client host="localhost" use_controller_vm="true" maxusers="10"/></clients><servers><server host="127.0.0.1" port="${port}" type="tcp"/></servers>
<load><arrivalphase phase="1" duration="20" unit="second"><users maxnumber="${users.length}" arrivalrate="1" unit="second"/></arrivalphase></load>
<options><option name="file_server" id="users" value="${join(directory, 'rows.txt')}"/></options>
<sessions><session name="flow" probability="100" type="ts_http"><setdynvars sourcetype="file" fileid="users" delimiter=";" order="iter"><var name="user"/></setdynvars>
${request('/login?u=%%_user%%', '<match do="continue" when="nomatch">"ok":true</match><dyn_variable name="token" jsonpath="token"/>')}
${request('/use?u=%%_user%%&amp;t=%%_token%%', '<match do="loop" loop_back="0" max_loop="2" sleep_loop="1" when="match">503 Service</match>')}
</session></sessions></tsung>`;
};

// outcomes is what each engine's own result model says about the nine requests. k6 checks are counters
// beside the samples and Molotov fails the scenario, not the login request. Gatling counts every written
// check, the status check included, as an assertion failure. Only Locust exits 1 on HTTP failures.
const all = { served: 9, kpi: 9 };
const engines = {
  k6: { env: 'MINIPERF_K6_PATH', file: 'flow.js', source: k6, load: { iterations: 3, concurrency: 1 }, expected: { code: 0, outcomes: { passed: 6, failed_error_code: 3, failed_assertion: 0 } } },
  jmeter: { env: 'MINIPERF_JMETER_PATH', file: 'flow.jmx', source: jmeter, load: {}, expected: { code: 0, outcomes: { passed: 5, failed_error_code: 3, failed_assertion: 1 } } },
  locust: { env: 'MINIPERF_LOCUST_PATH', file: 'locustfile.py', source: locust, load: { iterations: 9, concurrency: 1 }, expected: { code: 1, outcomes: { passed: 5, failed_error_code: 3, failed_assertion: 1 } } },
  gatling: { env: 'MINIPERF_GATLING_PROJECT', file: 'layout/src/test/java/Flow.java', script: 'layout', source: gatling, load: {}, expected: { code: 0, outcomes: { passed: 5, failed_error_code: 0, failed_assertion: 4 } } },
  molotov: { env: 'MINIPERF_MOLOTOV_PATH', file: 'loadtest.py', source: molotov, load: { iterations: 3, concurrency: 1 }, expected: { code: 0, outcomes: { passed: 6, failed_error_code: 3, failed_assertion: 0 } } },
  grinder: { env: 'MINIPERF_GRINDER_HOME', file: 'script.py', source: grinder, load: { iterations: 3, concurrency: 1 }, expected: { code: 0, outcomes: null } },
  tsung: { env: 'MINIPERF_TSUNG_PATH', file: 'scenario.xml', source: tsung, load: {}, expected: { code: 0, outcomes: { passed: 6, failed_error_code: 3, failed_assertion: 0 } } },
};

async function native(artifacts, files, engine) {
  const folder = join(artifacts, files.find(file => file.startsWith(engine + '-')));
  return (await readFile(join(folder, 'stdout.log'), 'utf8').catch(() => '')) + (await readFile(join(folder, 'stderr.log'), 'utf8').catch(() => ''));
}

for (const [engine, spec] of Object.entries(engines)) {
  test('authored ' + engine + ' script: data source, scoped assertion, correlation and retry', { skip: !process.env[spec.env] && spec.env + ' not set', timeout: 130000 }, async t => {
    const directory = await mkdtemp(join(tmpdir(), 'miniperf-flow-'));
    const seen = [];
    const rejected = new Set();
    const server = createServer((request, response) => {
      const url = new URL(request.url, 'http://x');
      const user = url.searchParams.get('u');
      let status = 200, body = 'ok';
      if (url.pathname === '/login') body = JSON.stringify({ ok: user !== 'mallory', token: 'token-' + user });
      else if (!rejected.has(user)) { rejected.add(user); status = 503; }
      seen.push([url.pathname, user, url.searchParams.get('t'), status]);
      response.writeHead(status, { 'Content-Type': url.pathname === '/login' ? 'application/json' : 'text/plain', 'Content-Length': Buffer.byteLength(body) }).end(body);
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(async () => { server.closeAllConnections(); server.close(); if (!process.env.KEEP) await rm(directory, { recursive: true, force: true }); });
    const artifacts = join(directory, 'results');
    await writeFile(join(directory, 'users.csv'), 'user\n' + users.join('\n') + '\n');
    await writeFile(join(directory, 'rows.txt'), users.join('\n') + '\n');
    await mkdir(join(directory, 'layout/src/test/java'), { recursive: true });
    await mkdir(join(directory, 'layout/src/test/resources'), { recursive: true });
    await writeFile(join(directory, 'layout/src/test/resources/users.csv'), 'user\n' + users.join('\n') + '\n');
    await writeFile(join(directory, spec.file), spec.source('http://127.0.0.1:' + server.address().port, directory));
    await writeFile(join(directory, 'plan.json'), JSON.stringify({
      settings: { 'artifacts-dir': artifacts },
      // A Java source directory compiles with the offline bundle's wrapper.
      ...(engine === 'gatling' ? { modules: { gatling: { path: join(process.env.MINIPERF_GATLING_PROJECT, 'mvnw') } } } : {}),
      execution: [{ executor: engine, scenario: 's', ...spec.load }],
      scenarios: { s: { script: spec.script ?? spec.file } },
    }));
    let code = 0, output = '';
    try {
      const run = await execute(process.execPath, [cli, '-n', 'plan.json'], { cwd: directory, env: { ...process.env, HOME: directory }, timeout: 110000 });
      output = run.stdout + run.stderr;
    } catch (error) { code = error.code; output = String(error.stdout) + String(error.stderr); }
    // Every row once, every token sent back to the user it was issued to, one repeat after each 503.
    const expected = users.flatMap(user => [['/login', user, null, 200], ['/use', user, 'token-' + user, 503], ['/use', user, 'token-' + user, 200]]);
    // Tsung users arrive at random and overlap; each user's own order is still checked.
    if (engine === 'tsung') seen.sort((left, right) => users.indexOf(left[1]) - users.indexOf(right[1]));
    assert.deepEqual(seen, expected, output.slice(-4000));
    const files = await readdir(artifacts);
    const rows = (await readFile(join(artifacts, files.find(file => file.startsWith('maxoperf-kpis.'))), 'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse);
    // k6, JMeter and Molotov also report transactions; compare the request-level samples.
    let { count, outcomes } = summarizeKpiRows(rows, { sampleKind: 'request' });
    if (!count) ({ count, outcomes } = summarizeKpiRows(rows));
    if (!count) {
      const folder = files.find(file => file.startsWith(engine + '-'));
      const sampled = (await readFile(join(artifacts, folder, 'samples.jsonl'), 'utf8')).split('\n').filter(Boolean).map(JSON.parse).filter(row => row.kind === 'request');
      count = sampled.length;
      outcomes = { passed: 0, failed_error_code: 0, failed_assertion: 0 };
      for (const row of sampled) outcomes[row.outcome]++;
    }
    const observed = { code, served: seen.length, kpi: count, outcomes };
    // Where an engine keeps the scoped assertion beside the request samples, its own report must show it.
    if (engine === 'k6') assert.match(await native(artifacts, files, engine), /checks[^\n]*66\.66% 2 out of 3/);
    // Tsung keeps match rules as counters in its own log. nomatch: mallory's login and the three 200 calls.
    if (engine === 'tsung') {
      const folder = join(artifacts, files.find(file => file.startsWith('tsung-')), 'logs');
      const log = await readFile(join(folder, (await readdir(folder))[0], 'tsung.log'), 'utf8');
      assert.match(log, /stats: nomatch \d+ 4$/m);
    }
    // Grinder reports failures as a count on the combined row, without splitting HTTP from assertion failures.
    if (engine === 'grinder') assert.equal(rows.filter(row => row.label === 'COMBINED' && row.outcome === 'all').reduce((sum, row) => sum + row.fail, 0), 4);
    if (engine === 'molotov') assert.equal(summarizeKpiRows(rows).outcomes.failed_assertion, 1);
    if (process.env.MATRIX_RECORD) console.log('RECORD ' + engine + ' ' + JSON.stringify(observed));
    else assert.deepEqual(observed, { ...all, ...spec.expected }, output.slice(-4000));
  });
}
