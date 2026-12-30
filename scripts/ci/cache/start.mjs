#!/usr/bin/env node
/**
 * Sends every download of a CI machine through our proxy, which stores it: see .github/actions/download-cache. The
 * machine redirects its web connections to forward.mjs and trusts the certificate of the proxy, so that no program needs
 * a setting. Without the password, as in a pull request from a fork, forward.mjs passes everything on to the sources.
 */
import {spawn, spawnSync} from 'node:child_process';
import {copyFileSync, appendFileSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {dirname, join} from 'node:path';
import {rootCertificates} from 'node:tls';
import {fileURLToPath} from 'node:url';

const here = dirname(fileURLToPath(import.meta.url)), {platform} = process;
const {hosts} = JSON.parse(readFileSync(join(here, 'config.json'), 'utf8'));
const {RUNNER_TEMP: temp, GITHUB_ENV: env} = process.env;
if (!temp || !env) throw Error('start.mjs changes the settings of the machine, so it runs only in GitHub Actions');
const dir = join(temp, 'download-cache'), port = 4460, url = `http://127.0.0.1:${port}`;
mkdirSync(dir, {recursive: true});

const root = platform === 'win32' || process.getuid() === 0;
function system(command, args, input) {
  const [file, ...rest] = root ? [command, ...args] : ['sudo', command, ...args];
  const {status, stderr, error} = spawnSync(file, rest, {input, encoding: 'utf8'});
  if (status !== 0) throw Error(`${command} ${args.join(' ')}: ${error ?? stderr}`);
}
/** Virtual machines redirect all connections. Windows cannot, and a container may not: there the names of the known sources lead here. */
const redirect = existsSync('/run/systemd/system') ? 'iptables' : platform === 'darwin' ? 'pf' : undefined;

// forward.mjs runs as a group of its own on Linux, and as root on macOS: its own connections are not redirected.
const forward = [process.execPath, join(here, 'forward.mjs'), join(dir, 'downloads.ndjson'),
  redirect === 'iptables' ? '0.0.0.0' : '127.0.0.1', String(port), ...(redirect ? [] : ['443', '80'])];
const group = '4873', keep = ['sudo', '--preserve-env=CI_CACHE_PASSWORD'];
const [file, ...args] = redirect === 'pf' ? [...keep, ...forward]
  : redirect ? [...keep, 'setpriv', '--reuid', String(process.getuid()), '--regid', group, '--clear-groups', ...forward] : forward;
// A web server that comes with the Windows machines holds port 80. Where it is missing, there is nothing to stop.
if (platform === 'win32') spawnSync('net', ['stop', 'W3SVC', '/y']);
const output = openSync(join(dir, 'forward.log'), 'a');
writeFileSync(join(dir, 'downloads.ndjson'), '');
// GitHub ends a step only when nobody holds its output any more, and it ends processes with its own marker.
spawn(file, args, {detached: true, stdio: ['ignore', output, output], env: {...process.env, RUNNER_TRACKING_ID: '', NODE_OPTIONS: ''}}).unref();
for (let i = 0;; i++) {
  if (await fetch(url + '/_ready').then(answer => answer.ok, () => false)) break;
  if (i === 50) throw Error('The download process did not start:\n' + readFileSync(join(dir, 'forward.log'), 'utf8'));
  await new Promise(done => setTimeout(done, 200));
}

// Trust the proxy: in the store of the system, and in a file for the programs that have a list of their own.
const ca = join(dir, 'ca.crt'), all = join(dir, 'all.crt');
copyFileSync(join(here, 'ca.crt'), ca);
writeFileSync(all, [...rootCertificates, readFileSync(ca, 'utf8')].join('\n'));
if (platform === 'win32') system('certutil', ['-addstore', '-f', 'Root', ca]);
else if (platform === 'darwin') system('security', ['add-trusted-cert', '-d', '-r', 'trustRoot', '-k', '/Library/Keychains/System.keychain', ca]);
else {
  system('cp', [ca, '/usr/local/share/ca-certificates/ci-cache.crt']);
  system('update-ca-certificates', []);
}
appendFileSync(env, [`CI_CACHE_CA=${ca}`, `NODE_EXTRA_CA_CERTS=${ca}`,
  ...['SSL_CERT_FILE', 'CURL_CA_BUNDLE', 'GIT_SSL_CAINFO', 'PIP_CERT', 'REQUESTS_CA_BUNDLE'].map(name => `${name}=${all}`), ''].join('\n'));

// Java has a list of its own in every installation, so Maven asks without encryption and forward.mjs adds it. Maven writes the id
// next to every file, and offline it accepts only files of an id that it knows.
mkdirSync(join(homedir(), '.m2'), {recursive: true});
writeFileSync(join(homedir(), '.m2', 'settings.xml'), `<settings><mirrors><mirror><id>central</id><mirrorOf>central</mirrorOf>
<url>http://repo.maven.apache.org/maven2</url></mirror></mirrors></settings>\n`);
// Docker can keep images only as a mirror of Docker Hub.
if (redirect === 'iptables' && spawnSync('docker', ['--version']).status === 0) {
  const file = '/etc/docker/daemon.json';
  const settings = existsSync(file) ? JSON.parse(spawnSync('sudo', ['cat', file], {encoding: 'utf8'}).stdout) : {};
  system('tee', [file], JSON.stringify({...settings, 'registry-mirrors': [url]}));
  system('systemctl', ['reload', 'docker']);
}

// Addresses that are not on the internet: this machine, private networks, Azure's own service and the ranges for examples.
const inside = ['0.0.0.0/8', '10.0.0.0/8', '127.0.0.0/8', '168.63.129.16/32', '169.254.0.0/16', '172.16.0.0/12', '192.0.2.0/24', '192.168.0.0/16', '198.18.0.0/15',
  '198.51.100.0/24', '203.0.113.0/24', '224.0.0.0/3'];
if (redirect === 'iptables') system('iptables-restore', ['--noflush'], `*nat
:DOWNLOADS - [0:0]
${inside.map(range => `-A DOWNLOADS -d ${range} -j RETURN`).join('\n')}
-A DOWNLOADS -p tcp -j REDIRECT --to-ports ${port}
-I OUTPUT -p tcp -m multiport --dports 80,443 -m owner ! --gid-owner ${group} -j DOWNLOADS
-I PREROUTING -i docker0 -p tcp --dport 80 -j DOWNLOADS
COMMIT
`);
else if (redirect === 'pf') {
  // The rules send a connection back to this machine, where the first one redirects it.
  const rules = join(dir, 'pf.conf');
  writeFileSync(rules, `table <inside> const { ${inside.join(', ')} }
rdr pass on lo0 inet proto tcp from any to !<inside> port { 80, 443 } -> 127.0.0.1 port ${port}
pass out quick inet proto tcp from any to <inside>
pass out route-to (lo0 127.0.0.1) inet proto tcp from any to any port { 80, 443 } user { != root } keep state
`);
  spawnSync('sudo', ['pfctl', '-e']); // fails when it is on already
  system('pfctl', ['-f', rules]);
} else {
  const names = platform === 'win32' ? join(process.env.SystemRoot, 'System32', 'drivers', 'etc', 'hosts') : '/etc/hosts';
  appendFileSync(names, '\n' + hosts.map(host => `127.0.0.1 ${host}\n`).join(''));
}
console.log(process.env.CI_CACHE_PASSWORD ? 'Downloads go through the download cache.' : 'No password here: downloads come from their sources.');
