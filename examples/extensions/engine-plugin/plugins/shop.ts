// One part of every kind, in one project file. Review it, then run the journey with --trust-tools.
import { createHmac } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { request as plain } from 'node:http';
import { request as secure } from 'node:https';
import { setTimeout as sleep } from 'node:timers/promises';
import type { PluginContributions, TransportResponse } from '@maxoperf/miniperf/sdk';

export const contributions: PluginContributions = {
  // When users start: `size` users every `everyMs` milliseconds.
  schedulers: {
    waves: {
      schema: {
        type: 'object',
        properties: { everyMs: { type: 'number', minimum: 0 }, size: { type: 'integer', minimum: 1 } },
        examples: [{ everyMs: 1000, size: 2 }],
      },
      create({ everyMs = 1000, size = 1 }) {
        return {
          async admit(slot, iteration, { startsAtMs, signal }) {
            const wave = Math.floor(slot / Number(size)) + iteration - 1;
            await sleep(Math.max(0, startsAtMs + wave * Number(everyMs) - Date.now()), undefined, { signal });
            return true;
          },
        };
      },
    },
  },

  // How a request is sent. The header lets the shop log which client sent it.
  // The body stays as received, because the host decodes it.
  transports: {
    node: {
      create() {
        return {
          send({ url, method, headers, body, signal }) {
            return new Promise<TransportResponse>((resolve, reject) => {
              const open = url.startsWith('https:') ? secure : plain;
              const sent = { ...headers, 'x-shop-transport': 'node' };
              const outgoing = open(url, { method, headers: sent, signal }, response => {
                response.on('error', () => {});
                resolve({ status: response.statusCode!, headers: response.headers as TransportResponse['headers'],
                  body: response, discard: () => { response.destroy(); } });
              });
              outgoing.on('error', (error: NodeJS.ErrnoException) =>
                reject(error.code === 'ECONNREFUSED' ? Object.assign(error, { notSent: true }) : error));
              outgoing.end(body);
            });
          },
        };
      },
    },
  },

  // Change a request before each dispatch: sign the body.
  requestHooks: {
    sign: {
      schema: {
        type: 'object',
        required: ['key'],
        properties: { key: { type: 'string', minLength: 1 } },
        examples: [{ key: 'demo-key' }],
      },
      create({ key }) {
        return {
          beforeRequest(request) {
            request.headers['x-shop-signature'] = createHmac('sha256', String(key)).update(request.body ?? '').digest('hex');
          },
        };
      },
    },
  },

  // Read a value from a response. Undefined means it is missing.
  extractors: {
    'order-id': {
      extract(response) {
        try {
          return JSON.parse(response.body)?.id;
        } catch {
          return undefined;
        }
      },
    },
  },

  // Check a response: true passes, text is the reason for the failure.
  checks: {
    'in-stock': {
      check(response) {
        try {
          return JSON.parse(response.body)?.stock > 0 || 'out of stock';
        } catch {
          return 'response is not JSON';
        }
      },
    },
  },

  // A new step type. A real one would send the message to a queue.
  steps: {
    publish: {
      schema: {
        type: 'object',
        required: ['topic', 'message'],
        properties: { topic: { type: 'string' }, message: { type: 'string' } },
        examples: [{ topic: 'orders', message: 'order-1' }],
      },
      async run({ topic, message }, { signal }) {
        signal.throwIfAborted();
        return `${topic}:${message}`;
      },
    },
  },

  // Test data. The same index always gives the same row.
  dataSources: {
    users: {
      schema: { type: 'object', properties: { count: { type: 'integer', minimum: 1 } }, examples: [{ count: 10 }] },
      create({ count = 10 }) {
        return {
          length: Number(count),
          row(index) {
            return index < Number(count) ? { name: `user-${index + 1}` } : undefined;
          },
        };
      },
    },
  },

  // Receive results. MiniPerf still writes its own result files.
  listeners: {
    csv: {
      schema: { type: 'object', properties: { file: { type: 'string' } }, additionalProperties: false },
      create(options) {
        const { file } = options as { file?: string };
        const rows = ['step,outcome'];
        return {
          onSample(sample) {
            if (sample.sampleKind === 'request') rows.push(`${JSON.stringify(sample.stepLabel)},${sample.outcome}`);
          },
          async postProcess() {
            if (file) await writeFile(file, rows.join('\n') + '\n');
          },
        };
      },
    },
  },
};
