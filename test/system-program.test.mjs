// tier: unit
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { systemProgram } from '../dist/installers/system-program.js';

// A fake PATH search: a table of "dir/name" files, found in PATH order.
const files = list => async (name, path, platform) => {
  const sep = platform === 'win32' ? ';' : ':';
  for (const dir of path.split(sep)) { const file = dir + (platform === 'win32' ? '\\' : '/') + name; if (list.includes(file)) return file; }
  return undefined;
};
const real = links => async file => links[file] ?? file;
const probes = (ok = {}) => { const calls = []; return { calls, probe: async (command, args) => { calls.push([command, ...args].join(' ')); return ok[command]; } }; };

for (const name of ['java', 'javac']) {
  test(`the macOS ${name} placeholder is not a program until a JDK is installed`, async () => {
    const jdk = '/Library/Java/JavaVirtualMachines/21.jdk/Contents/Home', find = files([`/usr/bin/${name}`, `/links/${name}`, `${jdk}/bin/${name}`]);
    const none = probes();
    assert.equal(await systemProgram(name, '/usr/bin', { platform: 'darwin', find, probe: none.probe }), undefined);
    assert.deepEqual(none.calls, ['/usr/libexec/java_home']);
    const { probe } = probes({ '/usr/libexec/java_home': jdk }), links = real({ [`/links/${name}`]: `/usr/bin/${name}` });
    assert.equal(await systemProgram(name, '/usr/bin', { platform: 'darwin', find, probe }), `${jdk}/bin/${name}`);
    // Also through a link: with a JAVA_HOME of /usr, the placeholder would call itself without end.
    assert.equal(await systemProgram(name, '/links', { platform: 'darwin', find, probe, real: links }), `${jdk}/bin/${name}`);
    assert.equal(await systemProgram(name, '/links', { platform: 'darwin', find, probe: none.probe, real: links }), undefined);
  });
}

test('a placeholder is skipped and a real program later on PATH is used', async () => {
  const find = files(['/usr/bin/java', '/opt/jdk/bin/java']);
  assert.equal(await systemProgram('java', '/usr/bin:/opt/jdk/bin', { platform: 'darwin', find, probe: probes().probe }), '/opt/jdk/bin/java');
});

for (const name of ['git', 'make', 'python3', 'clang']) {
  test(`the macOS ${name} placeholder needs the developer tools`, async () => {
    const find = files([`/usr/bin/${name}`]);
    assert.equal(await systemProgram(name, '/usr/bin', { platform: 'darwin', find, probe: probes().probe }), undefined);
    assert.equal(await systemProgram(name, '/usr/bin', { platform: 'darwin', find, probe: probes({ 'xcode-select': '/Library/Developer' }).probe }), `/usr/bin/${name}`);
  });
}

test('the placeholders of macOS are real programs on other systems', async () => {
  assert.equal(await systemProgram('java', '/usr/bin', { platform: 'linux', find: files(['/usr/bin/java']), probe: probes().probe }), '/usr/bin/java');
});

for (const name of ['python.exe', 'python3.exe']) {
  test(`the Microsoft Store ${name} alias is skipped`, async () => {
    const stub = 'C:\\Users\\me\\AppData\\Local\\Microsoft\\WindowsApps';
    const base = name.replace('.exe', '');
    const find = async (n, path) => { for (const dir of path.split(';')) if (dir === stub || dir === 'C:\\Python311') return dir + '\\' + n + '.exe'; };
    assert.equal(await systemProgram(base, stub, { platform: 'win32', find }), undefined);
    assert.equal(await systemProgram(base, `${stub};C:\\Python311`, { platform: 'win32', find }), `C:\\Python311\\${base}.exe`);
  });
}
