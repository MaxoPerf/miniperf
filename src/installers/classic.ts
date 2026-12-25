import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { PrerequisiteError } from '../tools.js';
import { classicBuilds, classicGaps, classicRelease, classicVersions, type ClassicTool } from './pins-classic.js';
import type { ArchivePin } from './table.js';

const exe = (tool: string, os: string) => os === 'win32' ? `${tool}.exe` : tool;

/** The pin of one tool on this system, or an error that says why there is none and what to do instead. */
export function classicPin(tool: ClassicTool, os = process.platform as string, arch = process.arch as string, release = classicRelease, builds = classicBuilds): ArchivePin {
  const version = classicVersions[tool], key = `${tool}-${os}-${arch}`, sha256 = builds[key];
  if (!sha256 || !release.tag) {
    const why = classicGaps[`${tool}-${os}`] ?? (release.tag ? `no build for ${os}/${arch} has been published` : 'no build has been published yet');
    throw new PrerequisiteError(`${tool} has no MiniPerf build for ${os}/${arch}: ${why}. Run the test in a Linux container instead: `
      + `docker run --rm -it -v "$PWD":/work -w /work node:24 bash, then miniperf --install-tools ${tool} --tools-dir /tools. `
      + `Or install ${tool} yourself and set MINIPERF_${tool.toUpperCase()}_PATH.`);
  }
  const file = `${tool}-${version}-${os}-${arch}.tar.gz`;
  return { kind: 'archive', version, format: 'tar.gz', archive: { url: `${release.base}/${release.tag}/${file}`, sha256, file }, check: `bin/${exe(tool, os)}` };
}

/** The copy that `--install-tools` put under `MINIPERF_TOOLS_DIR`, if any. */
export function classicInstalled(tool: ClassicTool, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const dir = env.MINIPERF_TOOLS_DIR;
  const path = dir && join(dir, tool, classicVersions[tool], 'bin', exe(tool, process.platform));
  return path && existsSync(path) ? path : undefined;
}
