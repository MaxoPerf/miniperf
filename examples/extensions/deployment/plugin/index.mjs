import { readFileSync } from 'node:fs';

const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));

// `sdkVersion` is the range of host SDKs this release was tested with. The host refuses any other.
export default {
  manifest: {
    id: 'acme.deploy', sdkVersion: '^0.1.0', packageVersion: version, configSchema: { type: 'object' },
    hooks: [], sampleKinds: [], controls: [], capabilities: [],
  },
  contributions: {},
};
