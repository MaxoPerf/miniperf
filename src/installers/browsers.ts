import { execFile } from 'node:child_process';
import { cp, mkdtemp, readdir, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { PrerequisiteError } from '../tools.js';
import type { ArchivePin } from './table.js';

const exec = promisify(execFile);

/** Chrome and its ChromeDriver are one pair, and so are Edge and msedgedriver: the driver must have the major version of the browser. geckodriver is for Firefox. */
export const browserVersions = { chrome: '159.0.8154.112', chromedriver: '159.0.8154.112', geckodriver: '0.37.1', firefox: '153.9.0esr', msedgedriver: '159.0.4402.72' } as const;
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
  if (name === 'firefox') return firefoxPin(system, platform);
  if (name === 'geckodriver') {
    const [file, sha256] = geckoFiles[system]!;
    return { kind: 'archive', version, format: file.endsWith('.zip') ? 'zip' : 'tar.gz', links: true, check: 'geckodriver' + exe,
      archive: { url: `https://github.com/mozilla/geckodriver/releases/download/v${version}/geckodriver-v${version}-${file}`, sha256, file: `geckodriver-v${version}-${file}` } };
  }
  const part = cft[system as keyof typeof cft], file = `${name}-${part}.zip`;
  return { kind: 'archive', version, format: 'zip', links: true,
    check: name === 'chrome' ? chromeProgram[platform as keyof typeof chromeProgram] : 'chromedriver' + exe,
    archive: { url: `https://storage.googleapis.com/chrome-for-testing-public/${version}/${part}/${file}`, sha256: (name === 'chrome' ? chromeSums : driverSums)[system]!, file } };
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

/** The first file with this name below a folder. */
async function findFile(dir: string, name: string): Promise<string | undefined> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.isFile() && entry.name === name) return join(dir, name);
    if (entry.isDirectory()) { const found = await findFile(join(dir, entry.name), name); if (found) return found; }
  }
  return undefined;
}

/** Unpack Firefox into an empty stage folder. None of this needs administrator rights. */
export async function unpackFirefox(platform: string, archive: string, stage: string, signal?: AbortSignal): Promise<void> {
  const run = (file: string, args: string[]) => exec(file, args, { signal, timeout: 300_000 })
    .catch(error => { throw new PrerequisiteError(`${file} could not unpack Firefox: ${String((error as { stderr?: string }).stderr ?? error).slice(-300)}`, { cause: error }); });
  if (platform === 'linux') return void await run('tar', ['-xJf', archive, '-C', stage]);
  if (platform === 'win32') {
    // The full installer extracts its files without installing when given a folder.
    const scratch = join(stage, 'extracted');
    await run(archive, [`/ExtractDir=${scratch}`]);
    const program = await findFile(scratch, 'firefox.exe');
    if (!program) throw new PrerequisiteError('The Firefox setup program did not extract firefox.exe');
    await rename(dirname(program), join(stage, 'firefox'));
    return void await rm(scratch, { recursive: true, force: true });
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
