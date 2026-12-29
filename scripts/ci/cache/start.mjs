#!/usr/bin/env node
/**
 * Starts server.mjs on a CI machine and points every tool at it. Run it after the checkout: see
 * .github/actions/download-cache. Without the password, as in a pull request from a fork, the same process fetches
 * everything from the sources, so all runs take the same way.
 */
import {spawn, spawnSync} from 'node:child_process';
import {appendFileSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const {port, hosts} = JSON.parse(readFileSync(join(here, 'sources.json'), 'utf8'));
const {RUNNER_TEMP: temp, GITHUB_ENV: env} = process.env;
if (!temp || !env) throw Error('start.mjs changes the settings of the machine, so it runs only in GitHub Actions');
const dir = join(temp, 'download-cache'), url = `http://127.0.0.1:${port}`;
mkdirSync(dir, {recursive: true});

const output = openSync(join(dir, 'server.log'), 'a');
// GitHub ends a step only when nobody holds its output any more, and it ends processes with its own marker.
spawn(process.execPath, [join(here, 'server.mjs'), join(dir, 'downloads.ndjson')],
  {detached: true, stdio: ['ignore', output, output], env: {...process.env, RUNNER_TRACKING_ID: '', NODE_OPTIONS: ''}}).unref();
for (let i = 0;; i++) {
  if (await fetch(url + '/_ready').then(answer => answer.ok, () => false)) break;
  if (i === 50) throw Error('The download process did not start:\n' + readFileSync(join(dir, 'server.log'), 'utf8'));
  await new Promise(done => setTimeout(done, 200));
}

const root = process.platform !== 'win32' && process.getuid() !== 0;
/** Changes a file of the system, with sudo where the job is not root. */
const system = (file, text, append) => {
  if (!root) { mkdirSync(dirname(file), {recursive: true}); (append ? appendFileSync : writeFileSync)(file, text); return; }
  const {status, stderr} = spawnSync('sudo', ['tee', ...(append ? ['-a'] : []), file], {input: text, encoding: 'utf8'});
  if (status !== 0) throw Error(`Could not change ${file}: ${stderr}`);
};
const own = (file, text) => { mkdirSync(dirname(file), {recursive: true}); writeFileSync(file, text); };

// Curl gets its address from cached.sh and every Node program from preload.cjs. GitHub refuses NODE_OPTIONS in this file,
// so the steps set it from the variable here.
appendFileSync(env, [`CI_CACHE_LOCAL=${url}`, `CI_CACHE_NODE_OPTIONS=--require ${join(here, 'preload.cjs').replaceAll('\\', '/')}`,
  `PIP_INDEX_URL=${url}/pypi.org/simple/`, ''].join('\n'));
// Maven writes the id next to every file, and offline it accepts only files of an id that it knows.
own(join(homedir(), '.m2', 'settings.xml'), `<settings><mirrors><mirror><id>central</id><mirrorOf>central</mirrorOf>
<url>${url}/repo.maven.apache.org/maven2</url></mirror></mirrors></settings>\n`);
const nuget = process.platform === 'win32' ? join(process.env.APPDATA, 'NuGet', 'NuGet.Config') : join(homedir(), '.nuget', 'NuGet', 'NuGet.Config');
own(nuget,
  `<configuration><packageSources><clear/>
<add key="nuget.org" value="${url}/api.nuget.org/v3/index.json" protocolVersion="3" allowInsecureConnections="true"/>
</packageSources></configuration>\n`);
// Many tests run a build with an empty home folder. This variable names the settings for those.
appendFileSync(env, `RestoreConfigFile=${nuget}\n`);
if (existsSync('/etc/apt')) system('/etc/apt/apt.conf.d/79download-cache', `Acquire::http::Proxy "${url}";\nAcquire::https::Proxy "DIRECT";\n`);
if (process.platform === 'linux' && existsSync('/run/systemd/system') && spawnSync('docker', ['--version']).status === 0) {
  const file = '/etc/docker/daemon.json';
  const settings = existsSync(file) ? JSON.parse(spawnSync('sudo', ['cat', file], {encoding: 'utf8'}).stdout) : {};
  system(file, JSON.stringify({...settings, 'registry-mirrors': [url]}));
  spawnSync('sudo', ['systemctl', 'reload', 'docker'], {stdio: 'inherit'});
}

// A download past this process has to fail, or nobody would notice it. These names stay reachable, because others need
// them: git and GitHub's actions, and the package sources that apt reads over https.
const open = new Set(['github.com', 'codeload.github.com', 'raw.githubusercontent.com', 'packages.microsoft.com', 'dl.google.com']);
const closed = process.env.CI_CACHE_STRICT === 'false' ? [] : [...hosts.filter(host => !open.has(host)), 'release-assets.githubusercontent.com'];
const names = process.platform === 'win32' ? join(process.env.SystemRoot, 'System32', 'drivers', 'etc', 'hosts') : '/etc/hosts';
if (closed.length) system(names, '\n' + closed.map(host => `0.0.0.0 ${host}\n:: ${host}\n`).join(''), true);

// On Linux the name service can say which hosts a job asked for. report.mjs compares them with direct.json.
if (closed.length && process.platform === 'linux' && existsSync('/run/systemd/resolve') && root) {
  const asked = openSync(join(dir, 'names.ndjson'), 'a');
  spawn('sudo', ['resolvectl', 'monitor', '--json=short'], {detached: true, stdio: ['ignore', asked, output], env: {...process.env, RUNNER_TRACKING_ID: ''}}).unref();
}
console.log(process.env.CI_CACHE_PASSWORD ? 'Downloads go through the download cache.' : 'No password here: downloads come from their sources.');
