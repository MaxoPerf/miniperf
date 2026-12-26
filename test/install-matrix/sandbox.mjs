// A machine that has only Node.js: a PATH of a few system tools, an environment rebuilt from a short list,
// an empty cache, and the packed package installed from its tarball.
import {execFile} from 'node:child_process';
import {access, chmod, constants, mkdir, readdir, stat, symlink, writeFile} from 'node:fs/promises';
import {delimiter, dirname, join} from 'node:path';
import {promisify} from 'node:util';

const exec = promisify(execFile);
const windows = process.platform === 'win32';

/** What must not be found: the tools that the installers have to bring themselves. */
export const hidden = ['java', 'javac', 'jar', 'mvn', 'python', 'python3', 'python3.11', 'py', 'pip', 'pip3', 'dotnet', 'google-chrome', 'google-chrome-stable',
  'chromium', 'chromium-browser', 'chrome', 'firefox', 'chromedriver', 'geckodriver', 'msedgedriver', 'mocha', 'newman', 'pytest', 'robot', 'locust',
  'molotov', 'k6', 'jmeter', 'vegeta', 'ab', 'siege', 'tsung', 'gatling', 'grinder', 'playwright', 'wdio', 'erl', 'gradle'];

/** The programs of /usr/bin on macOS that exist as placeholders, so that a machine without a JDK still has them on PATH. */
const macPlaceholders = ['java', 'javac'];

/** The same tools by pattern, with their versioned names (python3.12, java-17, chromium-browser). */
const hiddenName = name => hidden.includes(name) || /^(?:java|javac|jar|jshell|jlink|keytool|mvn|python|pip|dotnet|google-chrome|chromium|firefox|microsoft-edge|chromedriver|geckodriver|msedgedriver|tsung|erl|gradle)[-\d.]*(?:-.*)?$/.test(name);

const executable = async file => access(file, constants.X_OK).then(() => true, () => false);

/** The first program called `name` on `path`, or undefined. */
export async function find(name, path) {
  for (const dir of path.split(delimiter).filter(Boolean))
    for (const file of windows ? ['.exe', '.cmd', '.bat', ''].map(ext => join(dir, name + ext)) : [join(dir, name)])
      if (await executable(file) && (await stat(file)).isFile()) return file;
  return undefined;
}

/** `{env, home, cache, path}` of a new machine below `root`. */
export async function machine(root, extra = {}) {
  const home = join(root, 'home'), cache = join(root, 'cache'), tmp = join(root, 'tmp'), bin = join(root, 'bin');
  for (const dir of [home, cache, tmp, bin, ...(windows ? [join(home, 'AppData', 'Roaming'), join(home, 'AppData', 'Local')] : [])]) await mkdir(dir, {recursive: true});
  // System package tools run as another user (apt as _apt) and need to reach the temporary folder.
  await chmod(tmp, 0o1777);
  const node = dirname(process.execPath);
  let path;
  if (windows) {
    const win = process.env.SystemRoot ?? 'C:\\Windows';
    path = [node, join(win, 'System32'), win, join(win, 'System32', 'Wbem'), join(win, 'System32', 'WindowsPowerShell', 'v1.0')].join(delimiter);
  } else {
    // A folder of links to every program of the system folders except the hidden ones. Node and npm come from Node's own folder.
    for (const name of ['node', 'npm', 'npx', 'corepack']) {
      const file = await find(name, node);
      if (file) await symlink(file, join(bin, name)).catch(() => {});
    }
    const folders = process.platform === 'darwin' ? ['/usr/bin', '/bin', '/usr/sbin', '/sbin'] : ['/usr/local/sbin', '/usr/local/bin', '/usr/sbin', '/usr/bin', '/sbin', '/bin'];
    for (const folder of folders) for (const name of await readdir(folder).catch(() => []))
      if (!hiddenName(name)) await symlink(join(folder, name), join(bin, name)).catch(() => {});
    // Every stock Mac has java and javac in /usr/bin as placeholders that fail without a JDK. They stay on the PATH, as on a real Mac.
    if (process.platform === 'darwin') for (const name of macPlaceholders) await symlink(join('/usr/bin', name), join(bin, name)).catch(() => {});
    path = bin;
  }
  const keep = windows
    ? ['SystemRoot', 'windir', 'ComSpec', 'PATHEXT', 'SystemDrive', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramW6432', 'ProgramData', 'OS',
      'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'COMPUTERNAME']
    : ['LANG', 'LC_ALL', 'TERM'];
  // Network settings are not tools. The CI machines of GitHub also set JAVA_HOME, CHROMEWEBDRIVER and the like: none of that is kept.
  const network = ['HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'no_proxy', 'SSL_CERT_FILE', 'NODE_EXTRA_CA_CERTS'];
  const env = {};
  for (const key of [...keep, ...network]) if (process.env[key] !== undefined) env[key] = process.env[key];
  Object.assign(env, {PATH: path, HOME: home, USERPROFILE: home, XDG_CACHE_HOME: cache, TMPDIR: tmp, TEMP: tmp, TMP: tmp, DEBIAN_FRONTEND: 'noninteractive',
    ...(windows ? {APPDATA: join(home, 'AppData', 'Roaming'), LOCALAPPDATA: join(home, 'AppData', 'Local')} : {}), ...extra});
  return {env, home, cache, tmp, path};
}

/**
 * A tool that should be hidden but is found on the PATH of the machine. The Windows folder itself can hold the Python launcher
 * py.exe, and it has to stay on the PATH: MiniPerf never starts `py`.
 */
export async function leaks(path) {
  const found = [];
  for (const name of hidden.filter(name => !(windows && name === 'py') && !(process.platform === 'darwin' && macPlaceholders.includes(name)))) { const file = await find(name, path); if (file) found.push(file); }
  return found;
}

/** Installs the packed package into `root/project` the way a user does, with the registry for its dependencies. */
export async function install(root, tarballs, env) {
  const project = join(root, 'project');
  await mkdir(project, {recursive: true});
  await writeFile(join(project, 'package.json'), '{"private":true}');
  const npm = windows ? 'npm.cmd' : 'npm';
  await exec(await find(npm.replace('.cmd', ''), env.PATH) ?? npm, ['install', '--ignore-scripts', '--no-fund', '--no-audit', ...tarballs],
    {cwd: project, env, timeout: 600_000, shell: windows});
}

/** Every file below `dir`, relative, for a before and after comparison. */
export async function tree(dir, base = dir, out = []) {
  for (const entry of await readdir(dir, {withFileTypes: true}).catch(() => []))
    if (entry.isDirectory()) await tree(join(dir, entry.name), base, out);
    else out.push(join(dir, entry.name).slice(base.length + 1).replaceAll('\\', '/'));
  return out.sort();
}
