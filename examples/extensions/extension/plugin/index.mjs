import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

async function catalog(signal) {
  signal.throwIfAborted();
  const text = await readFile(new URL('./stock.json', import.meta.url), { encoding: 'utf8', signal });
  return JSON.parse(text);
}

async function digest(signal) {
  const data = await catalog(signal);
  return createHash('sha256').update(JSON.stringify(data)).digest('hex');
}

function stock(data, sku) {
  if (typeof sku !== 'string' || !Object.hasOwn(data, sku)) throw Error('Unknown SKU');
  const units = data[sku];
  if (!Number.isSafeInteger(units) || units < 0) throw Error('Invalid quantity');
  return units;
}

// A journey calls this named export, independently of the plugin's default export.
/** @type {import('@maxoperf/miniperf/sdk').JourneyTool<{sku: string}, number>} */
export async function quantity({ sku }, { hook, signal }) {
  if (hook?.scope !== 'loop' || hook.event !== 'beforeEach') throw Error('Expected a loop hook');
  return stock(await catalog(signal), sku);
}

const sample = { scenarioId: 'books', params: { sku: 'atlas', reads: 3 } };
const configSchema = {
  type: 'object',
  required: ['params'],
  examples: [sample],
  properties: {
    params: {
      type: 'object',
      additionalProperties: false,
      properties: {
        sku: { type: 'string', minLength: 1 },
        reads: { type: 'integer', minimum: 1, maximum: 20 },
        digest: { type: 'string', pattern: '^[a-f0-9]{64}$' },
      },
    },
  },
  // One manifest validates both the executor and the service. MiniPerf removes its own keys, such as
  // `module`, before validation, so the two shapes are told apart by their params.
  anyOf: [
    { properties: { params: { required: ['sku', 'reads'] } } },
    { properties: { params: { required: ['digest'] } } },
  ],
};

const lookup = {
  create({ scenarioId, scenarioName, params: { sku, reads } }) {
    let completed = 0;
    return {
      async prepare({ signal }) {
        stock(await catalog(signal), sku); // Check the fixture outside the measured interval.
      },
      startup({ signal }) {
        signal.throwIfAborted();
        console.log('Reading ' + sku);
      },
      async check({ signal, emit }) {
        const timestamp = Date.now();
        const started = performance.now();
        const units = stock(await catalog(signal), sku);
        const elapsedMs = performance.now() - started;
        await emit({
          kind: 'observation', sampleKind: 'transaction',
          timestamp, timestampMs: timestamp, elapsedMs,
          scenarioId, scenarioRef: scenarioName ?? scenarioId,
          executor: 'stock:lookup', label: 'Read catalog',
          outcome: units > 0 ? 'passed' : 'failed_assertion',
        });
        return ++completed === reads;
      },
      shutdown() {
        console.log('Stopped ' + sku);
      },
      postProcess() {
        console.log('Completed ' + completed + ' of ' + reads + ' reads');
      },
    };
  },
};

const guard = {
  create({ params }) {
    return {
      async startup({ signal }) {
        if (await digest(signal) !== params.digest) throw Error('Catalog changed');
        console.log('Catalog verified');
      },
      check() { return false; }, // Leave completion to the executor.
    };
  },
};

const fingerprint = {
  async run(args, { signal }) {
    if (args.length) return 2;
    console.log(await digest(signal));
    return 0;
  },
};

/** @satisfies {import('@maxoperf/miniperf/sdk').Plugin} */
export default {
  manifest: {
    id: 'stock', packageVersion: '1.0.0', sdkVersion: '^0.1.0', configSchema,
    hooks: ['prepare', 'startup', 'check', 'shutdown', 'postProcess'],
    sampleKinds: ['transaction'], controls: [], capabilities: [],
  },
  contributions: { executors: { lookup }, services: { guard }, tools: { fingerprint } },
};
