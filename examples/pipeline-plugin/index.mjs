// A monitor source, a result aggregator, a sample listener and an installer in one plugin.
import { readFile, writeFile } from 'node:fs/promises';

/** Read the backlog of a queue from a file. An unreadable or non-numeric value fails the poll. */
const backlog = {
  create(config) {
    return async signal => {
      const text = (await readFile(config.file ?? 'lag.txt', { encoding: 'utf8', signal })).trim();
      const value = Number(text);
      if (!text || !Number.isFinite(value)) throw new Error('The backlog file does not hold a number');
      return value;
    };
  },
};

/** Both consumers see every event and write their report during post-processing. */
function consumer(add, report) {
  return {
    create(config) {
      const seen = [];
      return {
        check: () => false,
        onSample(event) { if (event.kind === 'observation') add(seen, event); },
        async postProcess() { await writeFile(config.output, report(seen) + '\n'); },
      };
    },
  };
}
const slowest = consumer((seen, { elapsedMs }) => { if (typeof elapsedMs === 'number') seen.push(elapsedMs); },
  seen => seen.length ? 'slowest ' + Math.max(...seen) + ' ms' : 'no samples');
const failures = consumer((seen, { outcome, label }) => { if (outcome !== 'passed') seen.push(label); },
  seen => 'failed ' + (seen.join(',') || 'none'));

/** Verify a local prerequisite with a real read. It never downloads, so it behaves the same offline. */
const schema = {
  async install(config, context) {
    context.signal.throwIfAborted();
    const { version } = JSON.parse(await readFile(config.file, { encoding: 'utf8', signal: context.signal }));
    if (version !== config.version) throw new Error('Expected schema ' + config.version + ', found ' + version);
  },
};

/** @satisfies {import('@maxoperf/miniperf/sdk').Plugin} */
export default {
  manifest: {
    id: 'pipeline', packageVersion: '1.0.0', sdkVersion: '^0.1.0',
    configSchema: { type: 'object' },
    hooks: ['onSample'], sampleKinds: ['observation'], controls: [], capabilities: [],
  },
  contributions: {
    monitorSources: { backlog },
    aggregators: { slowest },
    listeners: { failures },
    installers: { schema },
  },
};
