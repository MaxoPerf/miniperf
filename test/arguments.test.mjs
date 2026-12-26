// tier: unit
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArguments, expandShorthands, defaultConfigFiles, helpText, CliArgumentError } from '../dist/arguments.js';

test('parses options, aliases and the terminator without splitting single-dash aliases', () => {
  assert.deepEqual(parseArguments(['a.yml', '-vq', '-v', '-q', '-o', 'a=b=c', '--option=x=2', '--log=', '-n', '--', '-file']), {
    configFiles: ['a.yml', '-file'], aliases: ['vq'], overrides: ['a=b=c', 'x=2'], logFile: '', quiet: true, verbose: true, noSystemConfigs: true, help: false, version: false,
  });
  assert.equal(parseArguments(['--help']).help, true);
  assert.equal(parseArguments(['--version']).version, true);
  assert.match(helpText, /miniperf/);
});

test('reports invalid flags and missing option values', () => {
  for (const argv of [['--missing'], ['-x'], ['-o'], ['--log'], ['--quiet=1']]) {
    assert.throws(() => parseArguments(argv), CliArgumentError);
  }
});

test('groups shorthand inputs after ordinary files in URL, script, results order', () => {
  const { files, generated } = expandShorthands(['one.yml', 'https://example.test/a', 'r.JTL', 't.JMX', 'http://example.test/b', 'two.json']);
  assert.deepEqual(files, ['one.yml', 'two.json']);
  assert.deepEqual(generated.map(item => item.kind), ['url', 'jmx', 'jtl']);
  assert.deepEqual(generated[1].config, { execution: [{ executor: 'jmeter', scenario: { script: 't.JMX' } }] });
  assert.deepEqual(generated[2].config, { execution: [{ executor: 'external-results-loader', 'data-file': 'r.JTL' }] });
  const config = generated[0].config;
  assert.equal(config.execution[0]['hold-for'], '2m');
  assert.equal(config.scenarios['linear-growth'].timeout, '5s');
  assert.deepEqual(config.scenarios['linear-growth'].requests.slice(1), ['https://example.test/a', 'http://example.test/b']);
  assert.equal(config.modules.jmeter.properties.concurrencyCap, 500);
});

test('discovers sorted system files then personal config and honors suppression', () => {
  const root = mkdtempSync(join(tmpdir(), 'miniperf-args-'));
  try {
    const systemDir = join(root, 'system'); const homeDir = join(root, 'home');
    mkdirSync(systemDir); mkdirSync(homeDir); mkdirSync(join(systemDir, 'ignored'));
    writeFileSync(join(systemDir, 'z.yml'), ''); writeFileSync(join(systemDir, 'a.yml'), '');
    writeFileSync(join(homeDir, '.miniperf-rc'), '');
    assert.deepEqual(defaultConfigFiles({ systemDir, homeDir }), [join(systemDir, 'a.yml'), join(systemDir, 'z.yml'), join(homeDir, '.miniperf-rc')]);
    assert.deepEqual(defaultConfigFiles({ systemDir, homeDir, noSystemConfigs: true }), []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('matches reference option prefixes and parse error exit status while adding version', () => {
  assert.equal(parseArguments(['--ver']).verbose, true);
  assert.equal(parseArguments(['--no']).noSystemConfigs, true);
  assert.deepEqual(parseArguments(['--o=a=b']).overrides, ['a=b']);
  assert.equal(parseArguments(['--lo', '--quiet']).logFile, '--quiet');
  assert.equal(parseArguments(['--version']).version, true);
  assert.throws(() => parseArguments(['--q=x']), error => error instanceof CliArgumentError && error.exitCode === 2);
});

test('initializes the personal machine config once and never with suppression', async () => {
  const { ensurePersonalConfig } = await import('../dist/arguments.js');
  const root = mkdtempSync(join(tmpdir(), 'miniperf-home-'));
  try {
    assert.equal(ensurePersonalConfig({ homeDir: root, noSystemConfigs: true }), null);
    const path = ensurePersonalConfig({ homeDir: root });
    assert.equal(path, join(root, '.miniperf-rc'));
    assert.equal((await import('node:fs')).readFileSync(path, 'utf8'), '{}\n');
    writeFileSync(path, 'settings:\n  verbose: true\n');
    ensurePersonalConfig({ homeDir: root });
    assert.equal((await import('node:fs')).readFileSync(path, 'utf8'), 'settings:\n  verbose: true\n');
    assert.deepEqual(defaultConfigFiles({ homeDir: root, systemDir: join(root, 'absent') }), [path]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('an unwritable home continues without a personal config', () => {
  return import('../dist/arguments.js').then(({ ensurePersonalConfig }) => {
    const root = mkdtempSync(join(tmpdir(), 'miniperf-home-'));
    try {
      assert.equal(ensurePersonalConfig({ homeDir: join(root, 'missing') }), null);
      writeFileSync(join(root, 'file'), '');
      assert.equal(ensurePersonalConfig({ homeDir: join(root, 'file') }), null);
      if (process.getuid?.() !== 0) {
        const ro = join(root, 'ro'); mkdirSync(ro, { mode: 0o555 });
        assert.equal(ensurePersonalConfig({ homeDir: ro }), null);
      }
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

test('the passed transaction switch applies in order with explicit overrides', () => {
  assert.deepEqual(parseArguments(['-o','modules.console.filter=all','--exclude-failed-transactions']).overrides,
    ['modules.console.filter=all','modules.console.filter=passed']);
  assert.deepEqual(parseArguments(['--','--exclude-failed-transactions']).configFiles,['--exclude-failed-transactions']);
  assert.throws(()=>parseArguments(['--exclude-failed-transactions=true']), CliArgumentError);
});

test('--install-tools LIST --tools-dir DIR becomes install-checker settings; without a folder LIST stays a config file', () => {
  const a = parseArguments(['--install-tools', 'k6,jmeter@5.5', '--tools-dir', '/opt/t']);
  assert.deepEqual(a.aliases, ['install-tools']);
  assert.deepEqual(a.configFiles, []);
  assert.deepEqual(a.overrides, ['modules.install-checker.include=k6,jmeter@5.5', 'modules.install-checker.tools-dir=/opt/t']);
  assert.deepEqual(parseArguments(['-tools-dir=/x', '-install-tools', 'k6']).overrides, ['modules.install-checker.tools-dir=/x', 'modules.install-checker.include=k6']);
  assert.deepEqual(parseArguments(['--install-tools', 'prewarm.yaml']).configFiles, ['prewarm.yaml']);
  assert.throws(() => parseArguments(['--tools-dir', '/x']), CliArgumentError);
  assert.throws(() => parseArguments(['--install-tools', '--tools-dir']), CliArgumentError);
});
