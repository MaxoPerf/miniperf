import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const cli = resolve('node_modules/@maxoperf/miniperf/dist/cli.js');
const mocha = resolve('node_modules/mocha/bin/mocha.js');
const python = resolve(process.argv[2]);
const info = JSON.parse((await exec(python, ['-c', [
  'import json, sysconfig', 'from importlib.metadata import version',
  'print(json.dumps([sysconfig.get_path("scripts"), version("pytest"), version("robotframework")]))',
].join('\n')])).stdout);
const [scripts, pytestVersion, robotVersion] = info;
assert.equal(pytestVersion, '8.3.4');
assert.equal(robotVersion, '7.2.2');
assert.equal((await exec(process.execPath, [mocha, '--version'])).stdout.trim(), '11.1.0');
const suffix = process.platform === 'win32' ? '.exe' : '';
const engines = [
  {name:'pytest', version:pytestVersion, path:join(scripts,'pytest' + suffix), script:'test_desktop.py'},
  {name:'robot', version:robotVersion, path:join(scripts,'robot' + suffix), script:'desktop.robot'},
  {name:'mocha', version:'11.1.0', path:mocha, script:'desktop.cjs'},
];
const requests = [];
const target = createServer((req, res) => {
  requests.push([req.method, req.url]);
  const body = /\/assertion(?:-criterion)?\/second$/.test(req.url) ? 'unexpected' : 'ready';
  setTimeout(() => res.writeHead(200, {'Content-Type':'text/plain'}).end(body), 50);
});
target.listen(0, '127.0.0.1');
await once(target, 'listening');
const origin = 'http://127.0.0.1:' + target.address().port;

async function cliRun(args, expected, env) {
  const result = await exec(process.execPath, [cli, ...args], {env, timeout:90000, maxBuffer:1024 * 1024})
    .then(({stdout, stderr}) => ({code:0, stdout, stderr}), error => {
      if (typeof error.code !== 'number') throw error;
      return error;
    });
  assert.equal(result.code, expected, (result.stdout + result.stderr).slice(-12000));
  return result.stdout + result.stderr;
}

try {
  await writeFile('desktop.cjs', `const assert = require('node:assert/strict');
for (const name of ['first', 'second']) {
  it(name, async () => assert.equal(await (await fetch(process.env.DESKTOP_ORIGIN + '/' + name)).text(), 'ready'));
}
`);
  await writeFile('test_desktop.py', `import os
from urllib.request import urlopen
import pytest

@pytest.mark.parametrize("name", ["first", "second"])
def test_marker(name):
    with urlopen(os.environ["DESKTOP_ORIGIN"] + "/" + name, timeout=5) as response:
        assert response.read() == b"ready"
`);
  await writeFile('DesktopLibrary.py', `import os
from urllib.request import urlopen

def fetch_marker(name):
    with urlopen(os.environ["DESKTOP_ORIGIN"] + "/" + name, timeout=5) as response:
        return response.read().decode()
`);
  await writeFile('desktop.robot', [
    '*** Settings ***',
    'Library    DesktopLibrary.py',
    '',
    '*** Test Cases ***',
    'First',
    '    ${body}=    Fetch Marker    first',
    '    Should Be Equal    ${body}    ready',
    'Second',
    '    ${body}=    Fetch Marker    second',
    '    Should Be Equal    ${body}    ready',
    '',
  ].join('\n'));
  for (const {name, version, path, script} of engines) {
    const phases = [['success',0], ['criterion',3], ['assertion',name === 'robot' ? 0 : 1]];
    if (name === 'robot') phases.push(['assertion-criterion',3], ['empty',1]);
    for (const [phase, exit] of phases) {
      const prefix = '/' + name + '/' + phase;
      const artifacts = resolve(name + '-' + phase);
      const env = {...process.env, DESKTOP_ORIGIN:origin + prefix, PYTEST_DISABLE_PLUGIN_AUTOLOAD:'1'};
      const config = {
        settings:{'artifacts-dir':artifacts},
        modules:{[name]:{path, 'downloads-disabled':true}},
        execution:[{executor:name, scenario:'desktop-suite'}],
        scenarios:{'desktop-suite':{script, ...(phase === 'empty' && {tags:'unselected'})}},
        reporting:[{module:'passfail', criteria:[phase === 'criterion' ? 'p95>5ms' : phase === 'assertion-criterion' ? 'fail>0%' : 'fail>100%']}],
      };
      await writeFile('functional.json', JSON.stringify(config));
      const start = requests.length;
      const diagnostic = await cliRun(['-n','functional.json'], exit, env);
      if (phase === 'assertion' && name !== 'robot') assert.match(diagnostic, new RegExp(name + ' exited 1\\b'));
      const expectedRequests = phase === 'empty' ? [] : [['GET',prefix + '/first'], ['GET',prefix + '/second']];
      assert.deepEqual(requests.slice(start), expectedRequests);
      const {summary} = JSON.parse(await cliRun(['inspect',artifacts], 0, env));
      const failures = phase.startsWith('assertion') ? 1 : 0;
      const count = expectedRequests.length;
      const wire = (await readFile(join(artifacts,'maxoperf-kpis.ldjson'),'utf8')).split(/\r?\n/).filter(Boolean).map(JSON.parse);
      const cases = wire.filter(r => r.sample_kind === 'transaction' && r.outcome === 'all' && r.label !== 'COMBINED');
      assert.equal(cases.reduce((n,r) => n + r.count, 0), count);
      assert.equal(cases.reduce((n,r) => n + r.fail, 0), failures);
      if (failures) assert.match(cases.find(r => r.fail === 1).label, /second/i);
      assert.equal(summary.count, count);
      assert.deepEqual(summary.outcomes, {passed:count-failures, failed_assertion:failures, failed_error_code:0});
      if (count) assert.ok(summary.p95Ms >= 40, 'The fixture response delay must be present in p95');
      else assert.equal(summary.p95Ms, null);
      console.log(JSON.stringify({functional:name, version, phase, exit, requests:count,
        passed:summary.outcomes.passed, failedAssertions:summary.outcomes.failed_assertion, p95Ms:summary.p95Ms}));
    }
  }
} finally {
  target.closeAllConnections();
  await new Promise(resolve => target.close(resolve));
}
