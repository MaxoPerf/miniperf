// Example reader plugin: imports a three-column CSV (label,elapsedMs,outcome) written by a hypothetical tool.
// The host owns scenario, executor and run identity; a reader only emits observations.
import {createReadStream} from 'node:fs';
import {createInterface} from 'node:readline';

const reader = {
  create(config) {
    return {
      // Called until it returns true. Stream the file so large inputs stay bounded.
      async check(ctx) {
        const base = Number(config['base-epoch-ms'] ?? 1710000000000);
        let row = 0;
        for await (const line of createInterface({input: createReadStream(config['data-file'])})) {
          if (!line.trim() || row++ === 0) continue; // skip blank lines and the header
          const [label, ms, outcome] = line.split(',');
          const elapsedMs = Number(ms);
          if (!label || !Number.isFinite(elapsedMs) || !['passed', 'failed_assertion', 'failed_error_code'].includes(outcome))
            throw new Error(`acme:csv line ${row}: expected label,elapsedMs,passed|failed_assertion|failed_error_code`);
          // Timestamps come from the file or a declared base; never from the wall clock.
          await ctx.emit({kind: 'observation', timestamp: base + (row - 2) * 1000, label, elapsedMs, outcome});
        }
        return true;
      },
    };
  },
};

export default {
  manifest: {id: 'acme', packageVersion: '1.0.0', sdkVersion: '^0.1.0', configSchema: {type: 'object'},
    hooks: [], sampleKinds: ['observation'], controls: [], capabilities: []},
  contributions: {readers: {csv: reader}},
};
