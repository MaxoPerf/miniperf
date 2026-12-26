/** ab, Siege and Tsung publish source only. MiniPerf builds them from pinned source (`scripts/build-classic`) and publishes the archives. */
export const classicVersions = { ab: '2.4.66', siege: '4.1.6', tsung: '1.8.0' } as const;
export type ClassicTool = keyof typeof classicVersions;

/** Where the archives of one `classic-builds` run live. */
export const classicRelease = { base: 'https://github.com/MaxoPerf/miniperf/releases/download', tag: 'tools-2026-12-26' };

/** SHA-256 of each published archive, keyed `<tool>-<os>-<arch>`. Only systems whose test is green belong here. */
export const classicBuilds: Readonly<Record<string, string>> = {
  'ab-darwin-arm64': '01a9bd58dfe8de4bf394e83a1bb17177a930c953a3e36b53594f58bf496e7587',
  'ab-darwin-x64': 'a7c92daa48c08346804fd851d287c64ad860273a4d973cf23611997c9f5e0ec4',
  'ab-linux-arm64': 'c1a595c588b964c5f2b91168b64087ad73fc4ba030c7bb47082b3bd6e756251d',
  'ab-linux-x64': '68139fb9824192c3c568f02f1bb82958a37150be1e6f317da2a542c36cf8d790',
  'ab-win32-x64': '7ef95cf8f25c74cc2b8961313268be3e2ee5107dfe4e85637fdf97a240e7d037',
  'siege-darwin-arm64': 'f08c2f1f52508a9a17fb93165285309c2b92ebfb120c4cf51eb9f27ae2ea152a',
  'siege-darwin-x64': 'deed220c9646311e889f0ba7a9bbfeb25c929b850c5b71a8fd98d0b350c7d804',
  'siege-linux-arm64': '7fb9efe4b5d2fe615e2123be3e93ec6bfccd2744fe2cc63e33f959787c4d7ca1',
  'siege-linux-x64': '5600f735be585e01474cba5f3f4a30721781ea4a1f4f71b87ca4943fadee906b',
  'siege-win32-x64': '687ccee30fbca223b53f757e673c14abbf65568fe271f9a8cb156ec065cff48f',
  'tsung-darwin-arm64': '662437db4fbf34a4c81b5c1576ce26f34edf126f5e4c9dbfbdd864441c014c44',
  'tsung-darwin-x64': '7f595bf9da9b4e3c9ff69f95382662eac936fa323d8a0fd6094037b3b338f8f5',
  'tsung-linux-arm64': 'b75fbd51c1ac1d625af436fe7b4a6f1ff51dbfb9a662a3480393babb6ec98d23',
  'tsung-linux-x64': '47a73d16d583d1403d982cb8d39e6bd68fecae112505062fd37933c14832a8f6',
  'tsung-win32-x64': 'c7188d3bb51b7ea5ea33ff2c78e85acd071b08f58f207fc2866ba1a03da4d0a8',
};
