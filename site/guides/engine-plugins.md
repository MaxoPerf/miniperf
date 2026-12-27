# Write an HTTP engine plugin
<!-- navigation {"group":"extending"} -->

Replace any part of the built-in HTTP engine with one TypeScript file next to your journey. No package and no build are needed. These contracts are in preview and may change in a minor release. They run in local MiniPerf only, and a project file or a package that the journey names runs only after you allow it with `--trust-tools`.

A managed run refuses a journey that names engine plugins before it starts, with the message `Engine plugins run only in local MiniPerf. Remove plugins from the journey or run it locally.` The plan report of such a journey lists `plugins` among its `permissions` without loading any plugin file, so a service that reads the report can refuse the journey early.

You need Node.js 22.18 or later. Older versions load compiled JavaScript files only.

## Write a scheduler in one file

A scheduler decides when each user starts an iteration. Create one in an empty folder.

<!-- run -->
```sh
miniperf sdk scaffold ./plugins/burst.ts --kind scheduler
```

The file exports `contributions`, and its name without the extension is the plugin ID. The part inside is `waves`, so a journey names it `burst:waves`. Every `everyMs` milliseconds it lets `size` more users in. A user that is already in starts again with each new group. Save this journey next to the `plugins` folder.

<!-- file: journey.yaml -->
```yaml
version: 1
plugins: [./plugins/burst.ts]
execution:
  - scenario: browse
    concurrency: 6
    duration: 6s
    scheduler: {plugin: "burst:waves", with: {everyMs: 2000, size: 3}}
scenarios:
  browse:
    steps:
      - request: http://127.0.0.1:4173/
```

A scheduler needs a `duration`, because waiting is its job and only the end of the run can stop one that waits too long. Save a local server to send the requests to.

<!-- file: server.mjs -->
```js
import { createServer } from 'node:http';

createServer((request, response) => response.end('ok')).listen(4173, '127.0.0.1');
```

## Check it and run it

Start the server in one terminal.

<!-- serve -->
```sh
node server.mjs
```

In another, check the file against its contract, then run the journey.

<!-- run -->
```sh
miniperf sdk check ./plugins/burst.ts
```

<!-- output -->
```text
Engine part: burst:waves (schedulers passed)
Conformance passed
```

<!-- run -->
```sh
miniperf run journey.yaml --trust-tools
```

<!-- output -->
```text
✓ COMPLETED
Plugins: burst
```

The first three users start at once. After two seconds the other three join them, and all six start again every two seconds. To let each user run only once, return `false` from `admit` when `iteration` is above 1. `check` and `plan` never run plugin code. `sdk check` and `run` do, so read the file first. Without `--trust-tools` the run stops before any request.

<!-- run exit=1 -->
```sh
miniperf run journey.yaml
```

<!-- output -->
```text
miniperf: Plugin file ./plugins/burst.ts runs code from this project. Review it, then use --trust-tools.
```

## Every part

`miniperf sdk scaffold FILE.ts --kind KIND` writes a working file for each kind, and `miniperf sdk check FILE.ts` tests it.

| Part | `--kind` | Contribution | Journey key | You write |
| --- | --- | --- | --- | --- |
| When users start | `scheduler` | `schedulers` | `execution[].scheduler` | `admit` |
| How a request is sent | `transport` | `transports` | `scenarios.X.transport` | `send` |
| Change a request or response | `request-hook` | `requestHooks` | `scenarios.X.requestHooks` | `beforeRequest`, `afterResponse` |
| New step type | `step` | `steps` | `- plugin: id:name` | `run` |
| Read a value from a response | `extractor` | `extractors` | `extract.NAME` | `extract` |
| Check a response | `check` | `checks` | `assert[]` | `check` |
| Test data | `data-source` | `dataSources` | `datasets.X` | `row` |
| Receive results | `output` | `listeners` | `outputs[]` | `onSample` |

Run events need no key. A `hooks` contribution loads with its plugin from `plugins:`. The SDK guide describes [their events and what `run` receives](../../packages/sdk/README.md#hooks). A scheduler can also take live `throughput`, `properties` and `config-file` commands through its `control` member. Pause, resume, stop and the number of users stay with MiniPerf.

`--plugin FILE` or `--plugin PACKAGE` adds a plugin for one run without editing the journey. Repeat it to add more. A package named this way is resolved from the working folder, not from the journey's folder.

`create` runs once per `execution` row for schedulers, transports and request hooks, once per `datasets` entry for data sources, and once per `outputs` entry for outputs. All users share that instance. A step has no `create`, so one object serves the whole run. On [several cores](#several-cores) each thread has its own instances, except for outputs.

In a project whose `package.json` says `"type": "commonjs"`, name a plugin file `.mts` (or `.mjs`) instead of `.ts` (or `.js`).

The examples below are taken from the [engine plugin example](../../examples/extensions/engine-plugin/README.md), one file with one part of every kind. Each shows the part, then the line of the journey that names it. `contributions` holds them under the contribution name. A new file from `sdk scaffold` shows the import and the `export` around it.

### Scheduler

`slot` is the user's position in this `execution` row, from 0 to `concurrency` - 1. It is not the user id that steps and hooks get as `user`. `iteration` counts from 1. Return `true` to start the iteration or `false` to retire the user. Pass `signal` to everything you wait for.

<!-- excerpt: plugins/shop.ts -->
```ts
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
```

<!-- excerpt: journey.yaml -->
```yaml
scheduler: {plugin: "shop:waves", with: {everyMs: 500, size: 2}}
```

### Transport

`send` makes one request and returns the status, headers and the body bytes as received. MiniPerf decodes compression, follows redirects, keeps cookies, retries, signs and enforces timeouts and size limits. Set `notSent: true` on an error only when the request never left the process, because a write that fails otherwise counts as delivery unknown.

<!-- excerpt: plugins/shop.ts -->
```ts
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
```

<!-- excerpt: journey.yaml -->
```yaml
transport: {plugin: "shop:node"}
```

### Request hook

`transport` and `requestHooks` apply to HTTP `request` steps only. `websocket` and `grpc` steps bypass them, and `run` warns when a scenario has both.

`beforeRequest` changes the request it receives before every dispatch, including retries. A returned value is ignored. The origin and method cannot change, and a request without a body cannot gain one. `afterResponse` can change the headers and body of the final response. Plugins see repeated `set-cookie` headers as one value with a newline between the cookies.

<!-- excerpt: plugins/shop.ts -->
```ts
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
```

<!-- excerpt: journey.yaml -->
```yaml
requestHooks: [{plugin: "shop:sign", with: {key: demo-key}}]
```

### Extractor

Return the value, or `undefined` when it is missing, which fails the step. Extractors are synchronous. Put asynchronous work in a step or a request hook. Add `sensitive: true` next to `plugin` to mask the value.

<!-- excerpt: plugins/shop.ts -->
```ts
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
```

<!-- excerpt: journey.yaml -->
```yaml
extract: {order: {plugin: "shop:order-id"}}
```

### Check

Return `true` to pass, or the reason for the failure. Checks are synchronous. Checks and extractors receive `response` with `status`, `headers` (lower-case names), `body` (text) and `url`. Their second argument holds the `with` values, as in `check(response, options)`.

<!-- excerpt: plugins/shop.ts -->
```ts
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
```

<!-- excerpt: journey.yaml -->
```yaml
assert: [{plugin: "shop:in-stock"}]
```

`assert` and `extract` belong inside `request`, next to `url`.

### Step

`run` gets the resolved `with` values and returns what `save` stores. Honor `signal`. A step runs in the `Tool` hook phase, so `beforeTool` and `afterTool` hooks run for it too.

<!-- excerpt: plugins/shop.ts -->
```ts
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
```

<!-- excerpt: journey.yaml -->
```yaml
- plugin: shop:publish
  label: Publish order
  with: {topic: orders, message: "${order}"}
  save: receipt
```

### Data source

`row(index)` returns the row for a zero-based index, or `undefined` when there are no more. Give the same row for the same index. Set `length` when you know it, which `exhaustion: reuse` needs.

<!-- excerpt: plugins/shop.ts -->
```ts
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
```

<!-- excerpt: journey.yaml -->
```yaml
users: {plugin: "shop:users", with: {count: 1000}}
```

### Output

`onSample` receives every sample in order. A slow output makes users wait, so memory stays bounded. Journey runs do not call `check`, which the type requires. MiniPerf always writes its own result files as well.

<!-- excerpt: plugins/shop.ts -->
```ts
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
```

<!-- excerpt: journey.yaml -->
```yaml
- {plugin: "shop:csv", with: {file: orders.csv}}
```

## Built-in parts

MiniPerf's own parts form one plugin named `miniperf`, registered by the same code as yours. This command lists them, one kind and name per line. Three of the lines are shown here.

<!-- run -->
```sh
miniperf plugin list --built-in
```

The full list has the parts of journeys, the modules of [Workload files](https://miniperf.io/library/ref-modules.html), the AI and browser session providers, the report readers and the MCP tool areas.

<!-- output -->
```text
extractors  miniperf:jsonpath
schedulers  miniperf:pacing
transports  miniperf:http
```

| | Built-in plugin `miniperf` | Your plugin |
| --- | --- | --- |
| Loads | Always, without a `plugins` entry | When you name it under `plugins` or with `--plugin` |
| Permission | None | `--trust-tools` when the journey names it, and a signature for a package |
| A journey selects a part with | Its short form, such as `rampUp`, `extract: {id: $.id}` or `assert` | `{plugin: "id:name"}` |
| Works in | Every run | Local runs of the built-in engine |

Two built-in names also work in a journey, `miniperf:pacing` as the `scheduler` and `miniperf:http` as the `transport`. In the built-in engine they mean the same as leaving the key out, so you can switch back from your own part without other edits. They take no options.

<!-- file: default.yaml -->
```yaml
version: 1
execution:
  - scenario: browse
    concurrency: 2
    iterations: 1
    scheduler: {plugin: "miniperf:pacing"}
scenarios:
  browse:
    transport: {plugin: "miniperf:http"}
    steps:
      - request: http://127.0.0.1:4173/
```

<!-- run -->
```sh
miniperf run default.yaml
```

<!-- output -->
```text
✓ COMPLETED
```

Any other built-in journey part, such as `miniperf:jsonpath`, stops with a message that points to its short form. No plugin can use the ID `miniperf` or take over a built-in name.

## Several cores

A local run can [split its users over worker threads](pace-users.md#run-on-several-cores). Each thread loads the plugins again and creates its own schedulers, data sources, transports, request hooks, steps, extractors and checks, so module variables are not shared between users of different threads.

`create` receives `partition: {index, count}`. Each thread creates its own data source and asks it for different rows, so `row(index)` must give the same row for the same index in every partition. A scheduler gets the same start time in every thread and only its own users. Divide a total rate by `partition.count`, both at the start and in a live `throughput` command. A scheduler given `perSecond` admits `perSecond / partition.count` starts per second in each thread.

`outputs` run once, in the process that writes the results. A plugin with `hooks` keeps the run on one core. With a scheduler plugin `auto` stays at one core, so pass `--cores 2` once the scheduler divides its load.

## Options and errors

`with` holds the options of one use. Give a part a `schema` to check them before any request, and `schema.examples` so that `sdk check` has working values. `${secret.NAME}` and `${env.NAME}` work for every kind. Steps, extractors and checks also take journey variables. A mistake names the plugin and the place in the journey.

<!-- file: typo.yaml -->
```yaml
version: 1
plugins: [./plugins/burst.ts]
execution:
  - scenario: browse
    duration: 1s
    scheduler: {plugin: "burst:wave"}
scenarios:
  browse:
    steps:
      - request: http://127.0.0.1:4173/
```

<!-- run exit=1 -->
```sh
miniperf run typo.yaml --trust-tools
```

<!-- output -->
```text
miniperf: Unknown scheduler "burst:wave" at execution[0].scheduler (typo.yaml:6). Loaded: burst:waves
```

<!-- file: zero.yaml -->
```yaml
version: 1
plugins: [./plugins/burst.ts]
execution:
  - scenario: browse
    duration: 1s
    scheduler: {plugin: "burst:waves", with: {size: 0}}
scenarios:
  browse:
    steps:
      - request: http://127.0.0.1:4173/
```

<!-- run exit=1 -->
```sh
miniperf run zero.yaml --trust-tools
```

<!-- output -->
```text
miniperf: Invalid options for burst:waves at execution[0].scheduler (zero.yaml:6): /size must be >= 1
```

A plugin that throws fails the run with its name, the call and the same location. Secrets are removed from its error text.

## Share it as a signed package

MiniPerf checks the signature of an installed package. A package that the journey names under `plugins` also needs `--trust-tools`, because the signature does not cover what the package imports. A package that you name yourself with `--plugin` needs only its signature. The same `contributions` move into the default export beside a manifest. This script compiles your file with Node.js, writes the package and signs it with a new key. Keep the private key out of source control.

<!-- file: pack.mjs -->
```js
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

const files = {
  'burst.js': stripTypeScriptTypes(readFileSync('plugins/burst.ts', 'utf8')),
  'index.js': `import { contributions } from './burst.js';
export default {
  manifest: { id: 'burst', packageVersion: '1.0.0', sdkVersion: '^0.1.0', configSchema: { type: 'object' },
    hooks: [], sampleKinds: [], controls: [], capabilities: [] },
  contributions,
};
`,
  'package.json': JSON.stringify({ name: 'burst-pack', version: '1.0.0', type: 'module', main: 'index.js' }),
};

// The signature covers the path and content of every file in the package.
mkdirSync('burst-pack', { recursive: true });
const digest = createHash('sha256');
for (const name of Object.keys(files).sort()) {
  writeFileSync(`burst-pack/${name}`, files[name]);
  digest.update(`${name}\0${createHash('sha256').update(files[name]).digest('hex')}\n`);
}
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
writeFileSync('burst-pack/miniperf-plugin.sig', JSON.stringify({ signature: sign(null, digest.digest(), privateKey).toString('base64') }));
writeFileSync('burst.pub.pem', publicKey.export({ type: 'spki', format: 'pem' }));
writeFileSync('burst.key.pem', privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
```

Build the package, install it, and point the journey at it. `MINIPERF_PLUGIN_TRUSTED_KEYS` names the public keys you trust.

<!-- file: packaged.yaml -->
```yaml
version: 1
plugins: [burst-pack]
execution:
  - scenario: browse
    concurrency: 3
    duration: 1s
    scheduler: {plugin: "burst:waves", with: {everyMs: 500, size: 3}}
scenarios:
  browse:
    steps:
      - request: http://127.0.0.1:4173/
```

<!-- run -->
```sh
node pack.mjs
npm pack ./burst-pack
npm install ./burst-pack-1.0.0.tgz
MINIPERF_PLUGIN_TRUSTED_KEYS=burst.pub.pem miniperf run packaged.yaml --trust-tools
```

<!-- output -->
```text
✓ COMPLETED
Plugins: burst
```

Sign again after every change. [Plugin trust](https://miniperf.io/library/ref-operator.html#plugin-trust) lists the other ways to trust a key.

## Limits

- The contracts are in preview. An older MiniPerf answers `Invalid contribution kind`.
- A project file must be a regular file inside the journey folder. `.ts` files need Node.js 22.18 or later.
- Managed runs refuse engine plugins before loading them.
- A `driver` such as k6 or JMeter refuses every engine part and a non-empty `plugins` list.
- A browser scenario refuses `transport` and `requestHooks`, which page traffic would bypass. The other parts work there.
- Live compilation refuses scenarios with request plugins or plugin steps.
- `miniperf ci` has no `--trust-tools` and no `--plugin`, so it refuses a journey that names plugins.
- `close` must release every timer and connection that a part opened. MiniPerf reports a failed `close` as a warning.
- `create`, output calls and `close` have 60 seconds each. A transport, request hook or step stops with the timeout of its request or step, 30 seconds by default. `admit` can wait until the run ends. `extract`, `check` and `row` are synchronous, so no time limit can stop them.
- A project that uses a transport, request hooks, plugin steps, extractors or checks saves no failed request and response bodies.
- A passing `sdk check` cannot prove that a plugin is correct under load.

## Other executors

Engine plugins extend the built-in engine only. This is a known gap for the other executors. Use the plugins of each tool instead.

| Target | Engine plugins | Extend it with |
| --- | --- | --- |
| Playwright, built-in browser scenarios | Scheduler, data, outputs, steps, extractors, checks and hooks. No transport or request hooks | [Playwright](playwright.md) |
| k6 HTTP | Not supported | [k6](k6.md) |
| k6 browser | Not supported | [k6](k6.md) |
| JMeter | Not supported | [JMeter](jmeter.md) |
| Gatling | Not supported | [Gatling](gatling.md) |
| Locust | Not supported | [Locust](locust.md) |
| Selenium | Not supported | [Selenium](selenium.md) |
