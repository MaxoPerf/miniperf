// tier: e2e
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmod, copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { stringify } from 'yaml';
import { createAndroidEmulator } from '../dist/services/android-emulator.js';

const run = promisify(execFile);
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const skip = process.platform === 'win32' && 'the fixture tools are POSIX executables';
async function fixture(t, { environment = false, mode = 'ready', skipService = false, timeout = 4 } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'android-service-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const sdk = join(dir, 'sdk'),
    bin = join(dir, 'bin');
  const emulator = join(sdk, environment ? 'tools' : 'emulator', 'emulator');
  const adb = environment ? join(bin, 'adb') : join(sdk, 'platform-tools', 'adb');
  for (const [name, path] of [
    ['emulator', emulator],
    ['adb', adb],
  ]) {
    await mkdir(join(path, '..'), { recursive: true });
    await copyFile(
      fileURLToPath(new URL('./fixtures/android-tools/' + name + '.cjs', import.meta.url)),
      path,
    );
    await chmod(path, 0o700);
  }
  await writeFile(
    join(dir, 'samples.jtl'),
    'timeStamp,elapsed,label,responseCode,success\n1700000000000,5,local,200,true\n',
  );
  await writeFile(
    join(dir, 'workload.cjs'),
    `const fs=require('node:fs');fs.writeFileSync('workload.json', JSON.stringify([process.env.ANDROID_HOME,process.env.ANDROID_SERIAL]));`,
  );
  const settings = {
    ...(!environment && { class: 'vendor.modules.services.AndroidEmulatorLoader' }),
    avd: 'fixture_avd',
    timeout,
    ...(!environment && { path: 'sdk/emulator/emulator' }),
  };
  const name = environment ? 'android-emulator' : 'android';
  const config = {
    modules: { [name]: settings },
    services: [
      { module: name, ...(skipService && { 'run-at': 'cloud' }) },
      { module: 'shellexec', startup: 'node workload.cjs' },
    ],
    execution: [{ executor: 'external-results-loader', 'data-file': 'samples.jtl', scenario: {} }],
    settings: { 'artifacts-dir': join(dir, 'out') },
  };
  const env = {
    ...process.env,
    HOME: dir,
    PATH: [bin, process.env.PATH].join(delimiter),
    ANDROID_FIXTURE_DIR: dir,
    ANDROID_FIXTURE_MODE: mode,
    ANDROID_SERIAL: 'foreign-device',
    ANDROID_HOME: environment ? sdk : join(dir, 'other-sdk'),
  };
  const launch = async () => {
    await writeFile(join(dir, 'run.yml'), stringify(config));
    try {
      return await run(process.execPath, [cli, '-n', 'run.yml'], { cwd: dir, env, timeout: 14000 });
    } catch (error) {
      // A run that hangs is killed without a word, so tell how far it came.
      const log = await readFile(join(dir, 'out', 'miniperf.log'), 'utf8').catch(() => 'no log');
      error.message += `\n${JSON.stringify(await trace())}\n${log}`;
      throw error;
    }
  };
  const trace = async () => {
    try {
      return (await readFile(join(dir, 'trace'), 'utf8')).trim().split('\n').map(JSON.parse);
    } catch (e) {
      if (e.code === 'ENOENT') return [];
      throw e;
    }
  };
  return { dir, sdk, settings, config, env, launch, trace };
}
const dead = (pid) =>
  assert.throws(
    () => process.kill(pid, 0),
    (e) => e.code === 'ESRCH',
  );

for (const environment of [false, true])
  test(
    'Android emulator CLI discovers ' +
      (environment ? 'ANDROID_HOME with PATH adb' : 'explicit SDK with bundled adb') +
      ' and targets the owned serial',
    { skip },
    async (t) => {
      const f = await fixture(t, { environment, mode: 'retry' });
      const foreign = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' });
      const foreignDone = once(foreign, 'close');
      t.after(async () => {
        foreign.kill();
        await foreignDone;
      });
      await f.launch();
      const events = await f.trace();
      assert.deepEqual(
        events.map((x) => x.event),
        ['list', 'launch', 'probe', 'probe', 'term'],
      );
      assert.deepEqual(events[0].args, ['-list-avds']);
      assert.deepEqual(events[1].args.slice(0, 3), ['-avd', 'fixture_avd', '-report-console']);
      assert.match(events[1].args[3], /^tcp:[0-9]+$/);
      for (const probe of events.filter((x) => x.event === 'probe')) {
        assert.deepEqual(probe.args, ['shell', 'getprop', 'sys.boot_completed']);
        assert.equal(probe.serial, 'emulator-5588');
      }
      assert.ok(events.every((e) => e.home === f.sdk));
      assert.deepEqual(JSON.parse(await readFile(join(f.dir, 'workload.json'), 'utf8')), [
        f.sdk,
        'emulator-5588',
      ]);
      assert.match(await readFile(join(f.dir, 'out', 'emulator-fixture_avd.out'), 'utf8'), /fixture running/);
      assert.ok(!(await readdir(join(f.dir, 'out'))).includes('emulator-fixture_avd.err'));
      events.forEach((e) => dead(e.pid));
      assert.doesNotThrow(() => process.kill(foreign.pid, 0));
    },
  );

test('mismatched run-at skips all Android dependency and process work', { skip }, async (t) => {
  const f = await fixture(t, { skipService: true });
  f.settings.path = 'unavailable';
  delete f.settings.avd;
  await f.launch();
  assert.deepEqual(await f.trace(), []);
  assert.deepEqual(JSON.parse(await readFile(join(f.dir, 'workload.json'), 'utf8')), [
    f.env.ANDROID_HOME,
    'foreign-device',
  ]);
});

// feature: modules/android-emulator
for (const mode of ['no-sdk', 'bad-list', 'no-avd', 'exit-early', 'silent-console', 'hang-adb', 'stubborn'])
  test('Android emulator releases its owned processes on ' + mode, { skip }, async (t) => {
    const f = await fixture(t, { mode, timeout: mode === 'silent-console' || mode === 'hang-adb' ? 0.8 : 4 });
    if (mode === 'no-sdk') {
      delete f.settings.path;
      delete f.env.ANDROID_HOME;
    }
    if (mode === 'no-avd') delete f.settings.avd;
    if (mode === 'stubborn') {
      await f.launch();
    } else {
      await assert.rejects(f.launch(), (e) => e.code === 1);
      const log = await readFile(join(f.dir, 'out', 'miniperf.log'), 'utf8');
      assert.match(
        log,
        {
          'no-sdk': /Set modules.android-emulator.path/,
          'bad-list': /Cannot list Android/,
          'no-avd': /Choose an AVD/,
          'exit-early': /exited 17/,
          'silent-console': /did not boot/,
          'hang-adb': /did not boot/,
        }[mode],
      );
      assert.ok(!(await readdir(f.dir)).includes('workload.json'));
    }
    const events = await f.trace();
    if (mode === 'no-sdk') assert.deepEqual(events, []);
    else if (['bad-list', 'no-avd'].includes(mode))
      assert.deepEqual(
        events.map((x) => x.event),
        ['list'],
      );
    else assert.ok(events.some((e) => e.event === 'launch'));
    if (mode === 'hang-adb') assert.ok(events.some((e) => e.event === 'probe'));
    if (mode === 'exit-early')
      assert.match(
        await readFile(join(f.dir, 'out', 'emulator-fixture_avd.err'), 'utf8'),
        /initialization failed/,
      );
    events.forEach((e) => dead(e.pid));
  });

// integration feature: modules/android-emulator
test(
  'a post-readiness crash reports failure and teardown restores inherited SDK and serial',
  { skip, timeout: 10000 },
  async (t) => {
    const f = await fixture(t);
    const keys = ['ANDROID_FIXTURE_DIR', 'ANDROID_FIXTURE_MODE', 'ANDROID_HOME', 'ANDROID_SERIAL'];
    const original = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
    for (const key of keys) process.env[key] = f.env[key];
    t.after(() => {
      for (const key of keys) {
        if (original[key] === undefined) delete process.env[key];
        else process.env[key] = original[key];
      }
    });
    const artifactsDir = join(f.dir, 'out');
    await mkdir(artifactsDir);
    const service = createAndroidEmulator({}, f.settings, { projectDir: f.dir, artifactsDir });
    let reportFailure;
    const reported = new Promise((resolve) => {
      reportFailure = resolve;
    });
    const context = { signal: new AbortController().signal, reportFailure, emit: async () => {} };
    try {
      await service.prepare(context);
      await service.startup(context);
      assert.equal(process.env.ANDROID_SERIAL, 'emulator-5588');
      await writeFile(join(f.dir, 'crash'), '');
      assert.match((await reported).message, /exited 18/);
      assert.throws(() => service.check(context), /exited 18/);
    } finally {
      await service.shutdown(context);
      await service.shutdown(context);
    }
    assert.equal(process.env.ANDROID_SERIAL, 'foreign-device');
    assert.equal(process.env.ANDROID_HOME, f.env.ANDROID_HOME);
    (await f.trace()).forEach((e) => dead(e.pid));
  },
);
