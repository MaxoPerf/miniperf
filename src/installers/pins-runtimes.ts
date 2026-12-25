import { PrerequisiteError } from '../tools.js';
import type { ArchivePin } from './table.js';

/** Runtimes that MiniPerf installs for an engine that needs one. Each is a pinned archive for one system and processor. */
export const runtimeVersions = { cpython: '3.11.18', java: '17.0.21.1', dotnet: '8.0.428', java8: '8u514', maven: '3.9.9' } as const;
export type RuntimeName = keyof typeof runtimeVersions;

const systems = ['linux-x64', 'linux-arm64', 'darwin-x64', 'darwin-arm64', 'win32-x64'] as const;
export type RuntimeSystem = typeof systems[number];
const exe = (system: string, name: string) => system.startsWith('win32') ? name + '.exe' : name;

// python-build-standalone 20261215. The digests are from its SHA256SUMS file.
const pbs = 'https://github.com/astral-sh/python-build-standalone/releases/download/20261215/cpython-3.11.18%2B20261215-';
const pythonFiles: Record<RuntimeSystem, [string, string]> = {
  'linux-x64': ['x86_64-unknown-linux-gnu', 'ef9f5f57239a37e2b2cb0d8b46224e0d42726a6cf052eb66031674138bc35388'],
  'linux-arm64': ['aarch64-unknown-linux-gnu', '5600ee81f8844e91c346836cacb9bfd25fb049a1c7c39441388cb3db1040f442'],
  'darwin-x64': ['x86_64-apple-darwin', '7131faaefc67e6ac91fe6358c332997b1978e8bffc4d7f876f6c4cc9405b9be3'],
  'darwin-arm64': ['aarch64-apple-darwin', 'd9fcb9ccd4e3bc66bc775bdf595789bc5bd1a12716d2742a0f071e7f8502446f'],
  'win32-x64': ['x86_64-pc-windows-msvc', '5a58e2f6b1dae96d8c6494b9d6452ef428498a6513a6097a157a6569f7aeb489'],
};

// Eclipse Temurin 17. One JDK for JMeter 5.5 and 5.6.3, Gatling 3.9.5, Grinder, JUnit and TestNG (they need javac).
// The digests are from the .sha256.txt files of the release.
const temurin = 'https://github.com/adoptium/temurin17-binaries/releases/download/jdk-17.0.21.1%2B2/OpenJDK17U-jdk_';
const javaFiles: Record<RuntimeSystem, [string, string]> = {
  'linux-x64': ['x64_linux_hotspot_17.0.21.1_2.tar.gz', '0b0ac5eab6db6abaec68c9913bcddb31321e5da411c45073d520d9c125e6f7b4'],
  'linux-arm64': ['aarch64_linux_hotspot_17.0.21.1_2.tar.gz', '1d808f4b558e9de63d8ba3ead21ffc8b9de204894eff3c19d52c1480aa17cc58'],
  'darwin-x64': ['x64_mac_hotspot_17.0.21.1_2.tar.gz', '63a1469b52a8063a9f70e539f815093f3a33ef71e6f901b5f43545dbe4e72858'],
  'darwin-arm64': ['aarch64_mac_hotspot_17.0.21.1_2.tar.gz', '2a88ccb044a8fb00957be93245da6357c11b55717511509d147cbcc5d93b2109'],
  'win32-x64': ['x64_windows_hotspot_17.0.21.1_2.zip', 'eafba0944f777abdc74d5aad16049c9b5a1275b6ce99e2939ba9f7f3e6f08c87'],
};

// Grinder 3.11 refuses to start on Java 9 or newer, so it gets its own Java 8: Eclipse Temurin 8u514, and Azul Zulu 8 for Apple
// silicon (Temurin has no 8 build for it). The digests are from the .sha256.txt files of Temurin and the metadata API of Azul.
const temurin8 = 'https://github.com/adoptium/temurin8-binaries/releases/download/jdk8u514-b01/OpenJDK8U-jdk_';
const zulu8 = 'https://cdn.azul.com/zulu/bin/';
const java8Files: Record<RuntimeSystem, [string, string]> = {
  'linux-x64': ['x64_linux_hotspot_8u514b01.tar.gz', '27eda854481d20806d918b30cdd417c6bed4fd15882e24f3595dc8ae7fb5d095'],
  'linux-arm64': ['aarch64_linux_hotspot_8u514b01.tar.gz', '41e3284f630ba8d3543e7f7395ae433406bedff926c23ce70a97373aa8930f92'],
  'darwin-x64': ['x64_mac_hotspot_8u514b01.tar.gz', 'c365dded7ceab54c69de6834ba59ff9405c21731770bd929c19b82106e72c7fd'],
  'darwin-arm64': ['zulu8.98.0.201-ca-jdk8.0.514-macosx_aarch64.tar.gz', '792935f732653f5c4fd4cdc68e3ade65cb1fa1fda6b6769fc5dd8098b330b298'],
  'win32-x64': ['x64_windows_hotspot_8u514b01.zip', 'c26f8d03fdebd096851fd1affedf1bffea065073931caa898ea4af64d06e8a47'],
};

// Apache Maven runs the Gatling build. Apache publishes SHA-512 only; each archive was checked against it and the SHA-256 was computed then.
// The ZIP is used on every system: the tarball lists one folder twice, which the extractor refuses.
const maven = 'https://archive.apache.org/dist/maven/maven-3/3.9.9/binaries/apache-maven-3.9.9-bin.';
const mavenSum = '4ec3f26fb1a692473aea0235c300bd20f0f9fe741947c82c1234cefd76ac3a3c';

// .NET SDK 8. Microsoft publishes SHA-512 only; each archive was checked against it and the SHA-256 was computed then.
const dotnet = 'https://builds.dotnet.microsoft.com/dotnet/Sdk/8.0.428/dotnet-sdk-8.0.428-';
const dotnetFiles: Record<RuntimeSystem, [string, string]> = {
  'linux-x64': ['linux-x64.tar.gz', '6f8b64ef9644b11bcab6748ebfec088d2ae4868df26204bb2354c3ada0f09cbe'],
  'linux-arm64': ['linux-arm64.tar.gz', '37fc9f2c95e02162d11dd5c9994c9bb2a12c5317b1a1a129ee5968205cc94285'],
  'darwin-x64': ['osx-x64.tar.gz', '6f6baf285598e2383a5dcd4e03f4559ba838e8b0bf1616ac1a776f66c026e871'],
  'darwin-arm64': ['osx-arm64.tar.gz', '4ce04ab524f2e176506a7dbaf72020f5198af032a8cf685573de3fa9c2bf236b'],
  'win32-x64': ['win-x64.zip', '3528049a139fa0e336e340c82c1266532f497a4ba439747eca647078691c49c5'],
};

/** The archive for one runtime on one system. A system without a build stops with its name before anything is fetched. */
export function runtimePin(name: RuntimeName, platform: string = process.platform, arch: string = process.arch): ArchivePin {
  const system = `${platform}-${arch}` as RuntimeSystem;
  if (!systems.includes(system)) throw new PrerequisiteError(`${name} has no build for ${platform === 'win32' ? 'windows' : platform}-${arch}. Use the container image.`);
  const file = (url: string, [part, sha256]: [string, string]) => ({ url: url + part, sha256, file: decodeURIComponent((url + part).split('/').at(-1)!) });
  const version = runtimeVersions[name];
  const format = system.startsWith('win32') ? 'zip' : 'tar.gz';
  if (name === 'cpython') return { kind: 'archive', version, format: 'tar.gz', links: true, archive: file(pbs, [pythonFiles[system][0] + '-install_only.tar.gz', pythonFiles[system][1]]), check: system.startsWith('win32') ? 'python.exe' : 'bin/python3' };
  if (name === 'maven') return { kind: 'archive', version, format: 'zip', links: true, archive: file(maven, ['zip', mavenSum]), check: 'boot/plexus-classworlds-2.8.0.jar' };
  if (name === 'java8') return { kind: 'archive', version, format, links: true, archive: file(system === 'darwin-arm64' ? zulu8 : temurin8, java8Files[system]), check: join(javaHomeSuffix(system), 'bin', exe(system, 'java')) };
  if (name === 'java') return { kind: 'archive', version, format, links: true, archive: file(temurin, javaFiles[system]), check: join(javaHomeSuffix(system), 'bin', exe(system, 'java')) };
  return { kind: 'archive', version, format, links: true, archive: file(dotnet, dotnetFiles[system]), check: exe(system, 'dotnet') };
}

/** Where the JDK home is inside the unpacked folder: macOS keeps it under Contents/Home. */
export const javaHomeSuffix = (system: string) => system.startsWith('darwin') ? 'Contents/Home' : '';
const join = (...parts: string[]) => parts.filter(Boolean).join('/');

/** The program that an installed runtime folder provides, for the system that runs it. */
export function runtimeProgram(name: RuntimeName, root: string, platform: string = process.platform): string {
  const win = platform === 'win32';
  const system = `${platform}-x64`;
  if (name === 'cpython') return join(root, win ? 'python.exe' : 'bin/python3');
  if (name === 'maven') return join(root, 'bin', win ? 'mvn.cmd' : 'mvn');
  if (name === 'java' || name === 'java8') return join(root, javaHomeSuffix(system), 'bin', win ? 'java.exe' : 'java');
  return join(root, win ? 'dotnet.exe' : 'dotnet');
}
