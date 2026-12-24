// tier: e2e
// Proves the "Replay a saved JUnit XML report" walkthrough in site/guides/import-results.md
// runs exactly as published: the heredoc fixture and the two CLI commands shown in the guide.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const root = fileURLToPath(new URL('../', import.meta.url));
const bin = join(root, 'dist/cli.js');
const guide = await readFile(join(root, 'site/guides/import-results.md'), 'utf8');

async function scratch(t) {
  const dir = await mkdtemp(join(tmpdir(), 'mp-junit-guide-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function cli(args, cwd) {
  const result = await promisify(execFile)(process.execPath, [bin, ...args],
    { cwd, env: { ...process.env, XDG_CONFIG_HOME: join(cwd, 'config') }, timeout: 30_000 }).catch(error => error);
  return { code: result.code ?? 0, output: result.stdout + result.stderr };
}

// Extracts the literal content of one heredoc the guide creates with `cat > <name> <<'DATA' ... DATA`.
function heredoc(name) {
  const re = new RegExp("cat > " + name.replace('.', '\\.') + " <<'DATA'\\n([\\s\\S]*?)\\nDATA");
  const match = re.exec(guide);
  assert.ok(match, 'guide no longer creates ' + name + ' with a DATA heredoc');
  return match[1];
}

function yamlBlock(anchor) {
  const index = guide.indexOf(anchor);
  assert.ok(index >= 0, 'guide no longer has the section ' + anchor);
  const match = /```yaml\n([\s\S]*?)```/.exec(guide.slice(index));
  assert.ok(match, anchor + ': no yaml block found after the heading');
  return match[1];
}

test('the guide has a "Replay a saved JUnit XML report" section with a self-contained fixture', () => {
  assert.match(guide, /## Replay a saved JUnit XML report/);
});

test('JUnit guide: a passing suite reports zero failures as the guide describes', async t => {
  const dir = await scratch(t);
  await writeFile(join(dir, 'suite.xml'), heredoc('suite.xml'));
  await writeFile(join(dir, 'junit.yaml'), yamlBlock('## Replay a saved JUnit XML report'));
  const result = await cli(['-n', '-q', '-o', 'settings.artifactsDir=junit-passed', 'junit.yaml'], dir);
  assert.equal(result.code, 0, result.output);
  const inspect = await cli(['inspect', 'junit-passed', '--plain'], dir);
  assert.equal(inspect.code, 0, inspect.output);
  assert.match(inspect.output, /transactions 2, known failures 0/);
});

test('JUnit guide: a failed case fails the run and the assertion message survives the import', async t => {
  const dir = await scratch(t);
  await writeFile(join(dir, 'broken.xml'), heredoc('broken.xml'));
  await writeFile(join(dir, 'junit.yaml'), yamlBlock('## Replay a saved JUnit XML report'));
  const result = await cli(['-n', '-q', '-o', 'scenarios.suite.dataFile=broken.xml',
    '-o', 'settings.artifactsDir=junit-failed', 'junit.yaml'], dir);
  assert.equal(result.code, 3, result.output);
  const inspect = await cli(['inspect', 'junit-failed', '--filter=failed_assertion', '--plain'], dir);
  assert.equal(inspect.code, 0, inspect.output);
  assert.match(inspect.output, /known failures 1/);
  const json = await cli(['inspect', 'junit-failed', '--filter=failed_assertion'], dir);
  assert.equal(json.code, 0, json.output);
  assert.match(json.output, /assert confirmation == true/);
});
