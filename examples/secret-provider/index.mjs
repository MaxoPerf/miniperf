// Resolves a secret from an environment variable the host already holds. The value stays in
// memory and is never emitted: samples carry only the variable name and the value's length.
const manifest = {
  id: 'example-secret', packageVersion: '1.0.0', sdkVersion: '^0.1.0',
  configSchema: { type: 'object', required: ['env'], properties: { env: { type: 'string', pattern: '^[A-Z][A-Z0-9_]*$' } }, additionalProperties: false },
  hooks: [], sampleKinds: [], controls: [], capabilities: [],
};

/** @type {import('@maxoperf/miniperf/sdk').Provider} */
export const vault = {
  create(config) {
    // Workload hosts pass {plan, config}. A direct SDK caller can supply the options alone.
    const { env } = config.config ? config.config.modules['example-secret:vault'] : config;
    let value;
    return {
      async prepare({ signal }) {
        signal.throwIfAborted();
        value = process.env[env];
        if (!value) throw Error(`Secret ${env} is not set`);
      },
      async startup(context) {
        await context.emit({ kind: 'secret', timestamp: Date.now(), name: env, length: value.length });
      },
      check: () => true,
      // Drop the reference so a finished run holds no copy.
      shutdown() { value = undefined; },
    };
  },
};

/** @satisfies {import('@maxoperf/miniperf/sdk').Plugin} */
export default { manifest, contributions: { provisioners: { vault } } };
