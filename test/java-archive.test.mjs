// tier: e2e
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, delimiter, resolve } from 'node:path';
import { promisify } from 'node:util';
import { prepareJunit } from '../dist/executors/functional/junit-source.js';
import { prepareTestng } from '../dist/executors/functional/testng-source.js';

const exec = promisify(execFile);
const java = process.env.MINIPERF_TEST_JAVA;
const consoleJar = process.env.MINIPERF_TEST_JUNIT_JAR;
const testngClasspath = process.env.MINIPERF_TEST_TESTNG_CP;

async function fixture(t, testng = false) {
  const cwd = await mkdtemp(join(tmpdir(), 'java suite-'));
  t.after(() => rm(cwd, { force: true, recursive: true }));
  const src = join(cwd, 'src'),
    dir = join(cwd, 'work');
  await mkdir(join(src, 'example'), { recursive: true });
  await mkdir(dir);
  const write = async (name, pkg = '') => {
    const annotation = testng ? 'org.testng.annotations.Test' : 'org.junit.jupiter.api.Test';
    await writeFile(
      join(src, pkg, name + '.java'),
      `${pkg ? 'package ' + pkg + ';' : ''}
import ${annotation};
public class ${name} {
  @Test public void visits() throws Exception {
    java.net.URL root = getClass().getProtectionDomain().getCodeSource().getLocation();
    java.nio.file.Files.write(java.nio.file.Paths.get("${name}.txt"), root.toURI().getPath().getBytes("UTF-8"));
  }
}`,
    );
  };
  const prepare = (settings = {}, load = {}) =>
    (testng ? prepareTestng : prepareJunit)(
      dir,
      src,
      cwd,
      java ?? 'java',
      { consoleJar, testngClasspath, ...settings },
      {},
      load,
      t.signal,
    );
  async function check(settings, folder, file, expected, names) {
    const suite = await prepare(settings);
    const archive = join(dir, folder, file);
    assert.ok(
      suite.args.flatMap((arg) => arg.split(delimiter)).includes(archive),
      'Missing suite archive on classpath',
    );
    const { stdout } = await exec(join(dirname(java), 'jar'), ['tf', archive], { cwd, timeout: 15000 });
    assert.deepEqual(
      stdout
        .split(/\r?\n/)
        .filter((path) => path.endsWith('.class'))
        .sort(),
      expected,
    );
    await exec(java, suite.args, { cwd, timeout: 30000 });
    const rows = await suite.readCases();
    assert.deepEqual(
      rows.map((row) => row.status),
      names.map(() => 'passed'),
    );
    for (const name of names) {
      const loaded = await readFile(join(cwd, name + '.txt'), 'utf8');
      if (expected.some((path) => path.endsWith(name + '.class')))
        assert.ok(loaded.endsWith('/' + file), loaded);
      else assert.ok(loaded.endsWith('/' + folder + '/'), loaded);
    }
  }
  return { write, prepare, check, dir };
}

for (const testng of [false, true]) {
  const label = testng ? 'TestNG' : 'JUnit';
  const skip =
    (!java || !(testng ? testngClasspath : consoleJar)) && 'Set the native Java qualification paths';
  test(
    label + ' packages top-level classes and still runs nested tests in a mixed tree',
    { skip },
    async (t) => {
      const f = await fixture(t, testng);
      await f.write('LocalTest');
      await f.write('NestedTest', 'example');
      await f.check(
        { 'working-dir': 'my suite', 'jar-name': 'unit tests.jar' },
        'my suite',
        'unit tests.jar',
        ['LocalTest.class'],
        ['LocalTest', 'NestedTest'],
      );
    },
  );
  test(label + ' packages the whole class tree for packaged-only suites', { skip }, async (t) => {
    const f = await fixture(t, testng);
    await f.write('NestedTest', 'example');
    await f.check({}, 'classes', 'compiled.jar', ['example/NestedTest.class'], ['NestedTest']);
  });
}

test('Java compilation refuses paths outside the isolated work area and stale build outputs', async (t) => {
  const f = await fixture(t);
  await f.write('LocalTest');
  const consolePath = join(f.dir, 'console.jar');
  await writeFile(consolePath, 'unused');
  for (const [key, name] of [
    ['working-dir', '../outside'],
    ['working-dir', '..'],
    ['working-dir', 'CON'],
    ['jar-name', 'C:\\bad.jar'],
    ['jar-name', '../bad.jar'],
    ['jar-name', 'bad.jar:stream'],
    ['jar-name', 'wrong.zip'],
    ['jar-name', '@arguments.jar'],
    ['jar-name', null],
  ])
    await assert.rejects(f.prepare({ [key]: name, consoleJar: consolePath }), /Invalid Java/);
  const stale = join(f.dir, 'classes', 'compiled.jar');
  await mkdir(join(f.dir, 'classes'));
  await writeFile(stale, 'stale');
  await assert.rejects(f.prepare({ consoleJar: consolePath }), { code: 'EEXIST' });
  assert.equal(await readFile(stale, 'utf8'), 'stale');
});

// feature: executors/testng
// feature: workloadKeys/jar-name workloadKeys/working-dir
test(
  'TestNG CLI loads an explicitly selected source class from the requested JAR',
  { skip: (!java || !testngClasspath) && 'Set the native TestNG qualification paths' },
  async (t) => {
    const f = await fixture(t, true);
    await f.write('LocalTest');
    const cwd = dirname(f.dir);
    await writeFile(
      join(cwd, 'project.json'),
      JSON.stringify({
        settings: { artifactsDir: 'out', checkInterval: '50ms' },
        modules: {
          testng: {
            command: java,
            testngClasspath,
            testClass: 'LocalTest',
            workingDir: 'unit',
            jarName: 'selected.jar',
          },
        },
        execution: [{ executor: 'testng', scenario: { script: 'src' } }],
      }),
    );
    await exec(process.execPath, [resolve('dist/cli.js'), '-n', 'project.json'], { cwd, timeout: 30000 });
    assert.match(await readFile(join(cwd, 'LocalTest.txt'), 'utf8'), /\/unit\/selected\.jar$/);
  },
);

test(
  'explicit JUnit archive settings rebuild a source tree containing stale bytecode',
  { skip: (!java || !consoleJar) && 'Set the native JUnit qualification paths' },
  async (t) => {
    const f = await fixture(t);
    await f.write('LocalTest');
    await writeFile(join(dirname(f.dir), 'src', 'LocalTest.class'), 'stale');
    await f.check(
      { 'jar-name': 'rebuilt.jar' },
      'classes',
      'rebuilt.jar',
      ['LocalTest.class'],
      ['LocalTest'],
    );
  },
);

async function runSelected(cwd, modules, env = process.env) {
  const executor = Object.keys(modules)[0];
  await writeFile(
    join(cwd, 'selected.json'),
    JSON.stringify({
      settings: { artifactsDir: 'artifacts', checkInterval: '50ms' },
      modules,
      execution: [{ executor, scenario: { script: 'src' } }],
      reporting: [{ module: 'passfail', criteria: ['fail>0'] }],
    }),
  );
  return exec(process.execPath, [resolve('dist/cli.js'), '-n', 'selected.json'], {
    cwd,
    env,
    timeout: 30000,
  });
}

test(
  'TestNG testClass compiles plain directories without extra archive settings',
  { skip: (!java || !testngClasspath) && 'Set the native TestNG qualification paths' },
  async (t) => {
    const f = await fixture(t, true);
    await f.write('LocalTest');
    const cwd = dirname(f.dir);
    await runSelected(cwd, { testng: { command: java, testngClasspath, testClass: 'LocalTest' } });
    assert.match(await readFile(join(cwd, 'LocalTest.txt'), 'utf8'), /\/classes\/compiled\.jar$/);
  },
);

for (const testng of [true, false]) {
  const label = testng ? 'TestNG' : 'JUnit';
  const skip =
    (!java || !(testng ? testngClasspath : consoleJar)) && 'Set the native Java qualification paths';
  const modules = (command) =>
    testng
      ? { testng: { command, testngClasspath, testClass: 'LocalTest' } }
      : { junit: { command, consoleJar, testClass: 'LocalTest' } };
  test(
    label + ' testClass rebuilds a changed test rather than executing stale passing bytecode',
    { skip },
    async (t) => {
      const f = await fixture(t, testng);
      await f.write('LocalTest');
      const cwd = dirname(f.dir),
        file = join(cwd, 'src', 'LocalTest.java');
      await exec(join(dirname(java), 'javac'), ['-cp', testng ? testngClasspath : consoleJar, file], {
        cwd,
        timeout: 30000,
      });
      await writeFile(
        file,
        (await readFile(file, 'utf8')).replace(
          'getBytes("UTF-8"));',
          'getBytes("UTF-8")); throw new AssertionError("current source");',
        ),
      );
      // Both selected-class launchers preserve the native failure exit.
      await assert.rejects(runSelected(cwd, modules(java)), { code: 1 });
      assert.match(await readFile(join(cwd, 'LocalTest.txt'), 'utf8'), /\/classes\/compiled\.jar$/);
    },
  );
  test(label + ' rejects collisions with its own helper before a test can disappear', { skip }, async (t) => {
    const f = await fixture(t, testng);
    await f.write('LocalTest');
    const name = testng ? 'SuiteRunner' : 'MiniPerfJUnit';
    await writeFile(
      join(dirname(f.dir), 'src', name + '.java'),
      (testng ? 'package io.miniperf.testng;' : '') + 'public class ' + name + ' {}',
    );
    await assert.rejects(f.prepare({}, { iterations: 2 }), new RegExp('Rename.*' + name));
  });
  test(label + ' resolves compiler and packager beside an explicit ./java command', { skip }, async (t) => {
    const f = await fixture(t, testng);
    await f.write('LocalTest');
    const cwd = dirname(f.dir);
    const suffix = process.platform === 'win32' ? '.exe' : '';
    for (const tool of ['java', 'jar', 'javac']) {
      const file = tool + suffix;
      await symlink(join(dirname(java), file), join(cwd, file), 'file');
    }
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([key]) => key.toUpperCase() !== 'PATH'),
    );
    await runSelected(cwd, modules('./java' + suffix), { ...env, PATH: join(cwd, 'empty') });
    assert.match(await readFile(join(cwd, 'LocalTest.txt'), 'utf8'), /\/classes\/compiled\.jar$/);
  });
}

test(
  'TestNG testClass keeps compiled-only suites on their original classpath',
  { skip: (!java || !testngClasspath) && 'Set the native TestNG qualification paths' },
  async (t) => {
    const f = await fixture(t, true);
    await f.write('LocalTest');
    const cwd = dirname(f.dir),
      file = join(cwd, 'src', 'LocalTest.java');
    await exec(join(dirname(java), 'javac'), ['-cp', testngClasspath, file], { cwd, timeout: 30000 });
    await rm(file);
    await runSelected(cwd, { testng: { command: java, testngClasspath, testClass: 'LocalTest' } });
    assert.match(await readFile(join(cwd, 'LocalTest.txt'), 'utf8'), /\/src\/$/);
  },
);

test(
  'TestNG detects a helper collision in a precompiled suite JAR',
  { skip: (!java || !testngClasspath) && 'Set the native TestNG qualification paths' },
  async (t) => {
    const f = await fixture(t, true);
    const cwd = dirname(f.dir),
      file = join(cwd, 'SuiteRunner.java'),
      jar = join(cwd, 'tests.jar');
    await writeFile(file, 'package io.miniperf.testng; public class SuiteRunner {}');
    await exec(join(dirname(java), 'javac'), ['-d', 'src', file], { cwd, timeout: 30000 });
    await exec(join(dirname(java), 'jar'), ['cf', jar, '-C', 'src', '.'], { cwd, timeout: 30000 });
    await assert.rejects(
      prepareTestng(f.dir, jar, cwd, java, { testngClasspath }, {}, {}, t.signal),
      /Rename io\.miniperf\.testng\.SuiteRunner/,
    );
  },
);
