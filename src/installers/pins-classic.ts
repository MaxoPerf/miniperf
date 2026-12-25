/** ab, Siege and Tsung publish source only. MiniPerf builds them from pinned source (`scripts/build-classic`) and publishes the archives. */
export const classicVersions = { ab: '2.4.66', siege: '4.1.6', tsung: '1.8.0' } as const;
export type ClassicTool = keyof typeof classicVersions;

/** Where the archives of one `classic-builds` run live. */
export const classicRelease = { base: 'https://github.com/MaxoPerf/miniperf/releases/download', tag: 'tools-2026-12-25' };

/** SHA-256 of each published archive, keyed `<tool>-<os>-<arch>`. Only systems whose test is green belong here. */
export const classicBuilds: Readonly<Record<string, string>> = {
  'ab-darwin-arm64': '26e2d2a54ac7d6ab0ea2be829e6b018a53d36f6c4fcb8b0a15cadda8e738f451',
  'ab-darwin-x64': '84d636bca90f09ca3dee127130ca5d4cd14690dabceeedcdd91e4eb3d332c768',
  'ab-linux-arm64': 'b14c1a85dc2e43710eb3d52ad61d18b03e2d9bc9adaf415bf37f9587957f382b',
  'ab-linux-x64': '1e1439904bb3bb7b9acdb72296403c604f6d743b1769da4c59ac973b05616e5f',
  'ab-win32-x64': '36055b1f35efd5332c82fca6c15e99b8d84ba215cc3846db4e1aad9977bf0fda',
  'siege-darwin-arm64': 'c223efbfa28786413eb40ac7c54b7bd0ee59a194a41d7aaa8aeacdd8fd71f1ed',
  'siege-darwin-x64': 'af7fad620182ab55c81b4e83812afc365d4b90ce9576cf9c3df1f15bcb6a09fd',
  'siege-linux-arm64': 'e65425f73633d3a33a059730747bbc3537e01a4e4ed0d2f6048e63ff9bb4ce6a',
  'siege-linux-x64': 'b78eb14e20da1403ea2c340499c263fa3f968b69e1a7140bbab214b3378c5925',
  'siege-win32-x64': '1b18ad1ce0604467308ac2edaec946ea6b8e06df0455e7942355b430b9a3f1e6',
  'tsung-darwin-arm64': '2fd52572c45bb8086208bb532f408191aae1636611642123b32db60521fc3053',
  'tsung-darwin-x64': 'abc20c4337198268bd4161f362f6515f26e6e6bc1222edacdbdcd7877cb1a17a',
  'tsung-linux-arm64': '9ee8b9ffccd8f1597db7c7a9f65f3476954d5b9470087bab6e1a89983f50caea',
  'tsung-linux-x64': '1e4990765a2f7d6e5159f94b69c3f07c9e0c6338e8fbf8adadde1aa43b0b8fb9',
  'tsung-win32-x64': '30bfed37ddfe65ed5a0ae4e79a2e227e5590ab764f5b667d0ba480bbe6904ad1',
};
