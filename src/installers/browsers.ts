import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, open, readdir, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { downloadsDisabled, pathExecutable } from '../native-tools.js';
import { systemProgram } from './system-program.js';
import { extractArchive, PrerequisiteError } from '../tools.js';
import { runtimeProgram, runtimeVersions } from './pins-runtimes.js';
import type { ArchivePin } from './table.js';

const exec = promisify(execFile);

/** Chrome and its ChromeDriver are one pair, and so are Edge and msedgedriver: the driver must have the major version of the browser. geckodriver is for Firefox. */
export const browserVersions = { chrome: '159.0.8154.112', chromedriver: '159.0.8154.112', geckodriver: '0.37.1', firefox: '153.9.0esr', msedgedriver: '159.0.4402.72', edge: '159.0.4402.72' } as const;
export type BrowserTool = keyof typeof browserVersions;

type Sums = Record<string, string>;
// Chrome for Testing publishes no checksums. The digests were computed on the downloaded files.
const chromeSums: Sums = {
  'linux-x64': '6b10f4a9d82f26bff4c2ad4884f3ff955245de7cd8c9ec0745eee485fdd2f4eb', 'linux-arm64': 'e843c235a8544e90d5db31d8113d49b3cffc40e57e3701280791a455c2994b5d',
  'darwin-x64': '01d22a50096e9d46979845ec0b71ae54c2bc13334a474575ef7c7bd3f6c3a2dd', 'darwin-arm64': '5e17989f49537c43cc79c976d395f59fdae24d3e5c819922fd7ead662d9ad743',
  'win32-x64': '15213afbf51b58d415731ad42d53fac7e2151b534c4325c2b14c5899e9ca9f31',
};
const driverSums: Sums = {
  'linux-x64': '98c73c3882ea75f7783d6e746ce5e9d03e81132a28c40394e68a52859acd9fa2', 'linux-arm64': '2e8fe68aceaf8dbcb2333ea7340f94e7c1804cbab17cb425b14da5dba5ddf8af',
  'darwin-x64': 'a5e7b2b5ed907cffa6f0526fd6b5a242f9b81be1e844794e41e6d548676a5f48', 'darwin-arm64': '6f062480a6263d08979307e794abdc329db52bed031a4813d708dc12c46a4730',
  'win32-x64': '5fdd353de54a18eb904c0c5df5d98184e7db6725cc95bbfd1848cb2e6bf8c269',
};
// geckodriver publishes a digest for each file on its release page. One universal build serves both Mac processors.
const geckoFiles: Record<string, [string, string]> = {
  'linux-x64': ['linux64.tar.gz', 'e815130ea95983e162ae91843b48d3a3ce991735635fce83a647afde21e09f7e'],
  'linux-arm64': ['linux-aarch64.tar.gz', '8fd90b951422fbad5b56539fb344dff66eb3f986d615d8d6fde9f1f62dad610c'],
  'darwin-x64': ['macos.tar.gz', 'd02b3f7003f999caf90974a2ef5da0286c05d01cee19112c86846d759fdba4f5'],
  'darwin-arm64': ['macos-aarch64.tar.gz', 'd02b3f7003f999caf90974a2ef5da0286c05d01cee19112c86846d759fdba4f5'],
  'win32-x64': ['win64.zip', 'dfed9315abe8d2fbc1b6161a2ee8002452e79cf05ee92fdc653a4e26bc35edd8'],
};
const cft = { 'linux-x64': 'linux64', 'linux-arm64': 'linux-arm64', 'darwin-x64': 'mac-x64', 'darwin-arm64': 'mac-arm64', 'win32-x64': 'win64' } as const;
const chromeProgram = { linux: 'chrome', darwin: 'Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing', win32: 'chrome.exe' } as const;

/** The archive for one browser or driver on one system. A system without a build stops with its name before anything is fetched. */
export function browserPin(name: BrowserTool, platform: string = process.platform, arch: string = process.arch): ArchivePin {
  const system = `${platform}-${arch}`, version = browserVersions[name], exe = platform === 'win32' ? '.exe' : '';
  if (!(system in chromeSums)) throw new PrerequisiteError(`${name} has no build for ${platform === 'win32' ? 'windows' : platform}-${arch}. Use the container image.`);
  if (name === 'msedgedriver') return edgeDriverPin(system, platform);
  if (name === 'edge') return edgePin(system, platform);
  if (name === 'firefox') return firefoxPin(system, platform);
  if (name === 'geckodriver') {
    const [file, sha256] = geckoFiles[system]!;
    return { kind: 'archive', version, format: file.endsWith('.zip') ? 'zip' : 'tar.gz', links: true, check: 'geckodriver' + exe,
      archive: { url: `https://github.com/mozilla/geckodriver/releases/download/v${version}/geckodriver-v${version}-${file}`, sha256, file: `geckodriver-v${version}-${file}` } };
  }
  const part = cft[system as keyof typeof cft], file = `${name}-${part}.zip`;
  return { kind: 'archive', version, format: 'zip', links: true,
    check: name === 'chrome' ? chromeProgram[platform as keyof typeof chromeProgram] : 'chromedriver' + exe,
    ...(name === 'chrome' && platform === 'win32' && { unpack: unpackWindowsChrome }),
    archive: { url: `https://storage.googleapis.com/chrome-for-testing-public/${version}/${part}/${file}`, sha256: (name === 'chrome' ? chromeSums : driverSums)[system]!, file } };
}

/**
 * On Windows the sandbox of Chrome may not read an unpacked copy: its network process then dies at the start, and a page that is being
 * opened at that moment is lost without an error. The setup program inside the archive gives the sandbox the right to read the folder.
 */
export async function unpackWindowsChrome(archive: string, stage: string, signal?: AbortSignal): Promise<void> {
  await extractArchive(archive, stage, 'zip', signal, undefined, undefined, true);
  const dir = join(stage, 'chrome-win64');
  // It can end with an error although it did its work (Puppeteer sees the same), so its exit code decides nothing.
  await exec(join(dir, 'setup.exe'), [`--configure-browser-in-directory=${dir}`], { signal, timeout: 60_000 }).catch(() => signal?.throwIfAborted());
}

// Microsoft publishes no checksums for msedgedriver. The digests were computed on the downloaded files.
// Edge has no Linux build for arm64.
const edgeFiles: Record<string, [string, string, string]> = {
  'linux-x64': ['159.0.4402.72', 'edgedriver_linux64', '1d46794b8789149d55eb501cbd3f998e0390127507e7b1ad3789702d2b43528b'],
  'darwin-x64': ['159.0.4402.72', 'edgedriver_mac64', '97e60310b5adaca553a154d7950c4e0504a4204f33eece5dd7e6b23af1b4751f'],
  'darwin-arm64': ['159.0.4402.72', 'edgedriver_mac64_m1', 'acf7076c203a1749219eef3636c800de5afe8ad7d76c34ad03ba83ece209edf5'],
  'win32-x64': ['159.0.4402.72', 'edgedriver_win64', '4e9a4be8ea9aa455c3558bba8c9cf436d1b5ce72a01747d542b9671c6ab5a54b'],
};
function edgeDriverPin(system: string, platform: string): ArchivePin {
  const row = edgeFiles[system];
  if (!row) throw new PrerequisiteError(`msedgedriver has no build for ${platform === 'win32' ? 'windows' : platform}-${system.split('-')[1]}. Use the container image.`);
  const [version, file, sha256] = row;
  return { kind: 'archive', version, format: 'zip', check: platform === 'win32' ? 'msedgedriver.exe' : 'msedgedriver',
    archive: { url: `https://msedgedriver.microsoft.com/${version}/${file}.zip`, sha256, file: `${file}.zip` } };
}

// Mozilla publishes a SHA256SUMS file for each release. One universal macOS build serves both processors.
// The Windows setup program cannot be unpacked by a zip or tar reader, so each system has its own unpack step.
const firefoxFiles: Record<string, [string, string]> = {
  'linux-x64': ['linux-x86_64/en-US/firefox-153.9.0esr.tar.xz', '59d3245692ab4522bac50a8fe06d55e5783f95fe0bae9416bc93b113d3d8bc99'],
  'linux-arm64': ['linux-aarch64/en-US/firefox-153.9.0esr.tar.xz', '87a3d06b0737258f1722ec0453897a5a375ecd69f76aa0cee119e49b400dfdc4'],
  'darwin-x64': ['mac/en-US/Firefox%20153.9.0esr.dmg', '123e1a3c0da93281fb1e79d68102055861591c7ba05c1ee7322711aa16ef9b6e'],
  'darwin-arm64': ['mac/en-US/Firefox%20153.9.0esr.dmg', '123e1a3c0da93281fb1e79d68102055861591c7ba05c1ee7322711aa16ef9b6e'],
  'win32-x64': ['win64/en-US/Firefox%20Setup%20153.9.0esr.exe', '7d63bd167a5bd61fb3a2b3ce2e49f56c6f56a1a28472bb4284d63bfbefa002c0'],
};

/** The first file or folder with this name below a folder. */
async function findFile(dir: string, name: string): Promise<string | undefined> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name === name) return join(dir, name);
    if (entry.isDirectory()) { const found = await findFile(join(dir, entry.name), name); if (found) return found; }
  }
  return undefined;
}

/**
 * Unpack a tar archive into a folder. A `.tar.xz` needs the `xz` program, which a clean Linux machine often lacks and
 * MiniPerf never installs system-wide. Without it Python's `tarfile` reads the archive: the Python on PATH when it has
 * lzma, otherwise the pinned CPython of the MiniPerf cache. The archives are pinned by SHA-256 before they get here.
 */
export async function untar(archive: string, stage: string, what: string, signal?: AbortSignal): Promise<void> {
  const run = (file: string, args: string[]) => exec(file, args, { signal, timeout: 600_000 })
    .catch(error => { throw new PrerequisiteError(`${file} could not unpack ${what}: ${String((error as { stderr?: string }).stderr ?? error).slice(-300)}`, { cause: error }); });
  if (!archive.endsWith('.xz') || await pathExecutable('xz', process.env.PATH ?? '')) return void await run('tar', ['-xf', archive, '-C', stage]);
  let python = await systemProgram('python3', process.env.PATH ?? '');
  if (!python || !await exec(python, ['-I', '-c', 'import lzma, tarfile']).then(() => true, () => false)) {
    if (downloadsDisabled(process.env)) throw new PrerequisiteError(`${what} comes as a .tar.xz, and neither xz nor a Python with lzma is on PATH. Install xz-utils, or unset MINIPERF_DISABLE_DOWNLOADS so that MiniPerf can use its own Python`);
    // This runs inside the install of a browser, which holds the lock of the tools folder: the Python of the machine's cache is used if it
    // is there, and otherwise installed into a folder of its own (a second install into the locked one would wait for itself).
    const tools = dirname(dirname(stage)), own = runtimeProgram('cpython', join(tools, 'cpython', runtimeVersions.cpython));
    if (existsSync(own)) python = own;
    else {
      const { installEngine } = await import('./index.js');
      const [entry] = await installEngine('cpython', { toolsDir: join(tools, '.unpack'), signal });
      python = runtimeProgram('cpython', join(tools, '.unpack', 'cpython', entry!.version));
    }
  }
  const code = 'import sys, tarfile\nwith tarfile.open(sys.argv[1]) as t: t.extractall(sys.argv[2], **({"filter": "tar"} if hasattr(tarfile, "tar_filter") else {}))';
  await run(python, ['-I', '-c', code, archive, stage]);
}

/** Unpack a Debian package into a folder without root: an `ar` archive whose `data.tar.*` member holds the files. */
export async function unpackDeb(deb: string, stage: string, what: string, signal?: AbortSignal): Promise<void> {
  const file = await open(deb, 'r');
  try {
    const magic = Buffer.alloc(8);
    await file.read(magic, 0, 8, 0);
    if (magic.toString('latin1') !== '!<arch>\n') throw new PrerequisiteError(`The ${what} package is not a Debian package`);
    const header = Buffer.alloc(60);
    for (let at = 8; (await file.read(header, 0, 60, at)).bytesRead === 60;) {
      const size = Number(header.toString('latin1', 48, 58)), name = header.toString('latin1', 0, 16).trim().replace(/\/$/, '');
      const start = at + 60;
      at = start + size + size % 2;
      if (!/^data\.tar(?:\.(?:xz|gz|bz2))?$/.test(name)) continue;
      const data = join(stage, '.' + name), out = await open(data, 'w');
      try {
        const chunk = Buffer.alloc(1 << 20);
        for (let done = 0; done < size;) {
          const { bytesRead } = await file.read(chunk, 0, Math.min(chunk.length, size - done), start + done);
          if (!bytesRead) throw new PrerequisiteError(`The ${what} package is cut short`);
          await out.write(chunk, 0, bytesRead); done += bytesRead;
        }
      } finally { await out.close(); }
      try { await untar(data, stage, what, signal); } finally { await rm(data, { force: true }); }
      return;
    }
    throw new PrerequisiteError(`The ${what} package has no data archive`);
  } finally { await file.close(); }
}

/** Expand a macOS installer package without installing it and put the application into the stage folder (one folder deeper: the installer drops a single top folder). */
export async function unpackPkg(pkg: string, stage: string, app: string, signal?: AbortSignal): Promise<void> {
  const scratch = await mkdtemp(join(dirname(stage), '.expand-')), expanded = join(scratch, 'pkg');
  try {
    await exec('pkgutil', ['--expand-full', pkg, expanded], { signal, timeout: 600_000 })
      .catch(error => { throw new PrerequisiteError(`pkgutil could not expand ${app}: ${String((error as { stderr?: string }).stderr ?? error).slice(-300)}`, { cause: error }); });
    const found = await findFile(expanded, app);
    if (!found) throw new PrerequisiteError(`The installer package has no ${app}`);
    await mkdir(join(stage, 'app'), { recursive: true });
    await rename(found, join(stage, 'app', app));
  } finally { await rm(scratch, { recursive: true, force: true }); }
}

// Microsoft publishes a SHA-256 for each Edge package in its release feed (edgeupdates.microsoft.com). The version matches msedgedriver.
// Windows ships Edge; Linux arm64 has no Edge build.
const edgeBrowserFiles: Record<string, [string, string]> = {
  'linux-x64': ['https://packages.microsoft.com/repos/edge/pool/main/m/microsoft-edge-stable/microsoft-edge-stable_159.0.4402.72-1_amd64.deb', '1cb6ff43d6bb9cb388353a1bc905a04c758bcb22a82aae6e7f1cef5ed8e159ea'],
  'darwin-x64': ['https://msedge.sf.dl.delivery.mp.microsoft.com/filestreamingservice/files/d3586723-8888-478a-885c-4655671a1ae1/MicrosoftEdge-159.0.4402.72.pkg', '3ff8715bf4d0b7ea3960369573da5990eae0b04023d90ec92b1db8de4f42fdd3'],
  'darwin-arm64': ['https://msedge.sf.dl.delivery.mp.microsoft.com/filestreamingservice/files/d3586723-8888-478a-885c-4655671a1ae1/MicrosoftEdge-159.0.4402.72.pkg', '3ff8715bf4d0b7ea3960369573da5990eae0b04023d90ec92b1db8de4f42fdd3'],
};
function edgePin(system: string, platform: string): ArchivePin {
  const row = edgeBrowserFiles[system];
  if (!row) throw new PrerequisiteError(platform === 'win32'
    ? 'Microsoft Edge is not installed. Windows ships Edge, and MiniPerf does not install it there: install or repair it from https://www.microsoft.com/edge and run again'
    : `Microsoft publishes no Edge for ${platform}-${system.split('-')[1]}: use Chrome or Firefox`);
  const [url, sha256] = row;
  const linux = platform === 'linux', file = url.split('/').at(-1)!;
  return { kind: 'archive', version: browserVersions.edge, format: 'tar.gz', links: true, archive: { url, sha256, file },
    check: linux ? 'opt/microsoft/msedge/msedge' : 'Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    unpack: (archive, stage, signal) => linux ? unpackDeb(archive, stage, 'Edge', signal) : unpackPkg(archive, stage, 'Microsoft Edge.app', signal) };
}

/** Unpack Firefox into an empty stage folder. None of this needs administrator rights. */
export async function unpackFirefox(platform: string, archive: string, stage: string, signal?: AbortSignal): Promise<void> {
  const run = (file: string, args: string[], extra: { windowsVerbatimArguments?: boolean } = {}) => exec(file, args, { signal, timeout: 300_000, ...extra })
    .catch(error => { throw new PrerequisiteError(`${file} could not unpack Firefox: ${String((error as { stderr?: string }).stderr ?? error).slice(-300)}`, { cause: error }); });
  if (platform === 'linux') return void await untar(archive, stage, 'Firefox', signal);
  if (platform === 'win32') {
    // The full installer has no option to only extract (its option list has none): it installs. It does so silently into a folder of the user's own,
    // which needs no administrator rights, and the options keep it from adding shortcuts, a service or a default-browser agent.
    // The installer reads a value with spaces only in quotes around the value itself, so the argument goes through as it is.
    const target = join(stage, 'firefox'), path = /\s/.test(target) ? `"${target}"` : target;
    await run(archive, ['/S', `/InstallDirectoryPath=${path}`, ...['TaskbarShortcut', 'DesktopShortcut', 'StartMenuShortcut', 'PrivateBrowsingShortcut', 'MaintenanceService', 'RegisterDefaultAgent']
      .map(option => `/${option}=false`)], { windowsVerbatimArguments: true });
    if (!existsSync(join(target, 'firefox.exe'))) throw new PrerequisiteError('The Firefox setup program did not install firefox.exe');
    return;
  }
  // macOS: mount the disk image read-only without a Finder window, copy the app, and always let go of the image.
  const mount = await mkdtemp(join(dirname(stage), '.mount-'));
  await run('hdiutil', ['attach', '-nobrowse', '-readonly', '-noautoopen', '-mountpoint', mount, archive]);
  try {
    const app = (await readdir(mount)).find(name => name.endsWith('.app'));
    if (!app) throw new PrerequisiteError('The Firefox disk image has no application');
    await cp(join(mount, app), join(stage, app), { recursive: true, verbatimSymlinks: true });
  } finally { await exec('hdiutil', ['detach', '-force', mount]).catch(() => undefined); await rm(mount, { recursive: true, force: true }); }
}

function firefoxPin(system: string, platform: string): ArchivePin {
  const [path, sha256] = firefoxFiles[system]!;
  return { kind: 'archive', version: browserVersions.firefox, format: 'tar.gz', links: true,
    check: platform === 'win32' ? 'firefox.exe' : platform === 'darwin' ? 'Contents/MacOS/firefox' : 'firefox',
    unpack: (archive, stage, signal) => unpackFirefox(platform, archive, stage, signal),
    archive: { url: `https://archive.mozilla.org/pub/firefox/releases/${browserVersions.firefox}/${path}`, sha256, file: decodeURIComponent(path.split('/').at(-1)!) } };
}

/** The driver that goes with a browser of this version. A major version without a pinned driver stops with the one MiniPerf knows. */
export function driverTool(browser: 'chrome' | 'edge' | 'firefox', version?: string): 'chromedriver' | 'msedgedriver' | 'geckodriver' {
  if (browser === 'firefox') return 'geckodriver';
  const tool = browser === 'chrome' ? 'chromedriver' : 'msedgedriver';
  const known = Number(browserVersions[tool].split('.')[0]), major = Number(version?.split('.')[0]);
  if (major !== known) throw new PrerequisiteError(`No ${tool} is known for ${browser} ${version ?? '(unknown version)'}: MiniPerf has ${tool} ${known} only. Use ${browser} ${known}, or set the driver path of the test.`);
  return tool;
}
