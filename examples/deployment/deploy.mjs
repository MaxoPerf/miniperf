// Deploy a packed plugin into a directory that runs MiniPerf, and roll back a release the host refuses.
// Usage: node deploy.mjs <plugin source directory> <deployment directory>
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

function npm(cwd, ...args) {
  const done = spawnSync('npm', args, { cwd, encoding: 'utf8', shell: process.platform === 'win32' });
  if (done.status !== 0) throw new Error('npm ' + args[0] + ' failed: ' + done.stderr.trim());
  return done.stdout.trim();
}

// The check a run performs: entry point, manifest, installed version and SDK range. A fresh process, so no
// module of an earlier release is cached.
function check(target, name) {
  const code = 'const { loadPlugins } = await import(process.argv[1]);' +
    'await loadPlugins({ projectDir: process.argv[2], packages: [process.argv[3]], capabilities: [] });';
  const done = spawnSync(process.execPath, ['--input-type=module', '-e', code, import.meta.resolve('@maxoperf/miniperf'), target, name], { encoding: 'utf8' });
  if (done.status !== 0) throw new Error(done.stderr.split('\n').find(line => /^\w*Error: /.test(line)) ?? done.stderr.trim());
}

export function deploy(source, target) {
  const releases = join(resolve(target), 'releases'), current = join(resolve(target), 'current.json');
  mkdirSync(releases, { recursive: true });
  if (!existsSync(join(target, 'package.json'))) writeFileSync(join(target, 'package.json'), '{"name":"deployment","private":true}');
  const { name, version } = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8'));
  const tarball = join(releases, npm(resolve(source), 'pack', '--silent', '--pack-destination', releases).split('\n').pop());
  const previous = existsSync(current) ? JSON.parse(readFileSync(current, 'utf8')) : null;
  const install = file => npm(resolve(target), 'install', '--offline', '--no-audit', '--no-fund', '--ignore-scripts', '--omit=dev', '--legacy-peer-deps', file);
  install(tarball);
  try {
    check(resolve(target), name);
  } catch (error) {
    if (previous) install(previous.tarball);
    else npm(resolve(target), 'uninstall', '--offline', '--no-audit', '--no-fund', name);
    rmSync(tarball, { force: true });
    throw new Error(name + '@' + version + ' was rolled back: ' + error.message);
  }
  writeFileSync(current, JSON.stringify({ name, version, tarball }));
  return { name, version };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [source, target] = process.argv.slice(2);
  if (!source || !target) throw new Error('Usage: node deploy.mjs <plugin source directory> <deployment directory>');
  console.log(deploy(source, target));
}
