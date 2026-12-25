/** ab, Siege and Tsung publish source only. MiniPerf builds them from pinned source (`scripts/build-classic`) and publishes the archives. */
export const classicVersions = { ab: '2.4.66', siege: '4.1.6', tsung: '1.8.0' } as const;
export type ClassicTool = keyof typeof classicVersions;

/** Where the archives of one `classic-builds` run live. `tag` is empty until a build is published. */
export const classicRelease = { base: 'https://github.com/MaxoPerf/miniperf/releases/download', tag: '' };

/** SHA-256 of each published archive, keyed `<tool>-<os>-<arch>`. Only systems whose test is green belong here. */
export const classicBuilds: Readonly<Record<string, string>> = {};

/** Systems that have no build, and why. A key is `<tool>-<os>`. */
export const classicGaps: Readonly<Record<string, string>> = {
  'ab-win32': 'the Windows build of ApacheBench is not made yet',
  'siege-win32': 'Siege is written for POSIX systems and has no proven Windows build',
  'tsung-win32': 'Tsung ships no Windows release and has no proven Windows build',
};
