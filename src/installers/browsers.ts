import { PrerequisiteError } from '../tools.js';
import type { ArchivePin } from './table.js';

/** Chrome and its ChromeDriver are one pair: the driver must have the major version of the browser. geckodriver is for Firefox. */
export const browserVersions = { chrome: '159.0.8154.112', chromedriver: '159.0.8154.112', geckodriver: '0.37.1' } as const;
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
