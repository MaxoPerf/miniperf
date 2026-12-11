import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { writeFile } from 'node:fs/promises';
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
  const body = req.url.endsWith('/assertion/second') ? 'unexpected' : 'ready';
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
    for (const [phase, exit] of [['success',0], ['criterion',3], ['assertion',1]]) {
      const prefix = '/' + name + '/' + phase;
      const artifacts = resolve(name + '-' + phase);
      const env = {...process.env, DESKTOP_ORIGIN:origin + prefix, PYTEST_DISABLE_PLUGIN_AUTOLOAD:'1'};
      const config = {
        settings:{'artifacts-dir':artifacts},
        modules:{[name]:{path, 'downloads-disabled':true}},
        execution:[{executor:name, scenario:'desktop-suite'}],
        scenarios:{'desktop-suite':{script}},
        reporting:[{module:'passfail', criteria:[phase === 'criterion' ? 'p95>5ms' : 'fail>100%']}],
      };
      await writeFile('functional.json', JSON.stringify(config));
      const start = requests.length;
      const diagnostic = await cliRun(['-n','functional.json'], exit, env);
      if (phase === 'assertion') assert.match(diagnostic, new RegExp(name + ' exited 1\\b'));
      assert.deepEqual(requests.slice(start), [['GET',prefix + '/first'], ['GET',prefix + '/second']]);
      const {summary} = JSON.parse(await cliRun(['inspect',artifacts], 0, env));
      const failures = phase === 'assertion' ? 1 : 0;
      assert.equal(summary.count, 2);
      assert.deepEqual(summary.outcomes, {passed:2-failures, failed_assertion:failures, failed_error_code:0});
      assert.ok(summary.p95Ms >= 40, 'The fixture response delay must be present in p95');
      console.log(JSON.stringify({functional:name, version, phase, exit, requests:2,
        passed:summary.outcomes.passed, failedAssertions:summary.outcomes.failed_assertion, p95Ms:summary.p95Ms}));
    }
  }
} finally {
  target.closeAllConnections();
  await new Promise(resolve => target.close(resolve));
}
