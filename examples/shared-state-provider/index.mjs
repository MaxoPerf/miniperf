// A namespaced counter shared by every instance in one process. Each instance releases its
// claim on shutdown, and the last release deletes the namespace so nothing outlives the run.
const spaces = new Map();
const manifest = {
  id: 'example-shared-state', packageVersion: '1.0.0', sdkVersion: '^0.1.0',
  configSchema: { type: 'object', required: ['namespace'], properties: { namespace: { type: 'string', minLength: 1 } }, additionalProperties: false },
  hooks: [], sampleKinds: [], controls: [], capabilities: [],
};

/** @type {import('@maxoperf/miniperf/sdk').LifecycleModule} */
export const counter = {
  create({ namespace }) {
    let space;
    return {
      prepare() {
        space = spaces.get(namespace) ?? { count: 0, users: 0 };
        space.users++;
        spaces.set(namespace, space);
      },
      async check(context) {
        context.signal.throwIfAborted();
        space.count++;
        await context.emit({ kind: 'state', timestamp: Date.now(), namespace, count: space.count });
        return true;
      },
      shutdown() {
        if (space && --space.users === 0) spaces.delete(namespace);
        space = undefined;
      },
    };
  },
};
export const namespaces = () => spaces.size;

/** @satisfies {import('@maxoperf/miniperf/sdk').Plugin} */
export default { manifest, contributions: { services: { counter } } };
