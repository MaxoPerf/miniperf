# Build a queue monitor with the MiniPerf SDK

A checkout request can succeed while orders wait too long in a queue. Build a local plugin that reads queue lag in milliseconds, then make the same successful request pass or fail a one-second limit. You’ll use two small files in place of a live queue so the result is repeatable.

## Create the project

Use Node.js 22.12 or later, npm and a POSIX shell. Install the CLI once or substitute `npx @maxoperf/miniperf` for `miniperf` throughout. Run the remaining commands from the new project directory.

```sh
npm install -g @maxoperf/miniperf
mkdir queue-lab
cd queue-lab
npm init -y
mkdir lag-reader
printf '%s\n' 'timeStamp,elapsed,label,responseCode,responseMessage,success' \
  '1000,25,checkout,200,OK,true' > input.jtl
printf '%s\n' 1000 > orders.txt
printf '%s\n' 1001 > returns.txt
```

The JMeter CSV records one successful checkout. Each text file contains one queue’s current lag. MiniPerf will replay the CSV and collect a fresh measurement on each run.

## Implement the source

Save this as `lag-reader/package.json`. The loader resolves the installed package by name and checks its version against the plugin manifest.

```json
{
  "name": "lag-reader",
  "version": "1.0.0",
  "type": "module",
  "exports": "./index.js"
}
```

Save the following as `lag-reader/index.js`. This JavaScript implementation follows the SDK’s `MonitorSourceFactory` contract and uses only Node’s built-in file reader. The schema limits the file choice to the two queues you created.

```js
import { readFile } from 'node:fs/promises'

export default {
  manifest: {
    id: 'lag-reader',
    packageVersion: '1.0.0',
    sdkVersion: '^0.1.0',
    hooks: [],
    sampleKinds: [],
    controls: [],
    capabilities: [],
    configSchema: {
      type: 'object',
      properties: { queue: { enum: ['orders', 'returns'] } },
      required: ['queue'],
      additionalProperties: false
    }
  },
  contributions: {
    monitorSources: {
      file: {
        create({ queue }) {
          return async signal => {
            const text = await readFile(queue + '.txt', {
              encoding: 'utf8',
              signal
            })
            const value = Number(text.trim())
            if (!/^\d+$/.test(text.trim()) || !Number.isSafeInteger(value)) {
              throw new Error('Expected queue lag in whole milliseconds')
            }
            return value
          }
        }
      }
    }
  }
}
```

Install the local package in the project. Review any plugin before installing or loading it. Plugin code runs in the CLI process with your operating system permissions. The monitor grant controls polling. Module imports can execute code before that check.

```sh
npm install ./lag-reader
```

## Include a reusable check

Create `queue.yaml` in the project root. The key `lag-reader:file` combines the manifest ID with the name under `monitorSources`. The host consumes the scheduling, logging and metric fields. Only `queue` reaches this plugin’s configuration schema.

```yaml
services:
  - module: monitoring
    'lag-reader:file':
      - queue: '${QUEUE_NAME}'  # Parameter supplied by the workload.
        label: queue
        metric: lag
        unit: milliseconds
        interval: 5s
        timeout: 1s
        logging: true          # Write monitor-queue-lag.csv.
    criteria:
      - source: queue          # Matches label, independent of the chosen file.
        metric: lag
        above: 1s              # Strictly greater than 1,000 ms.
        required: true
        policy: fail
```

Create `run.yaml` beside it. The shell selects a queue using `QUEUE`. MiniPerf binds that value to `QUEUE_NAME` and expands the parameter in the included file. Use nonsecret parameters here because MiniPerf saves the effective configuration.

```yaml
includedConfigs: [queue.yaml]
settings:
  plugins: [lag-reader]        # Installed npm package name.
  env:
    QUEUE_NAME: '$QUEUE'       # Set in each command below.
execution:
  - executor: external-results-loader
    dataFile: input.jtl
```

## Verify the grant and the limit

Run these commands individually in a shell that allows nonzero exits. Start without a grant. Expect exit 1 and a diagnostic naming the permission you need.

```sh
QUEUE=orders miniperf -n -o settings.artifactsDir=denied run.yaml
echo "$?"
```

Authorize the reviewed source for this run. The grant applies to every `lag-reader:file` entry. The orders queue sits exactly on the limit, so expect exit 0.

```sh
QUEUE=orders miniperf -n --allow-monitor lag-reader:file -o settings.artifactsDir=ok run.yaml
echo "$?"
cat ok/monitor-queue-lag.csv
```

Switch to returns. The new value exceeds the same limit by one millisecond. Expect **exit 3** even though the recorded checkout still succeeded.

```sh
QUEUE=returns miniperf -n --allow-monitor lag-reader:file -o settings.artifactsDir=bad run.yaml
echo "$?"
cat bad/monitor-queue-lag.csv
cat bad/miniperf-verdict.json
```

Look for `1001,milliseconds` in the CSV and `criterion_failed` in the verdict. Use fresh artifact directories when repeating the exercise.

## Check the boundary and missing data

The rule uses `above`, so the value exactly at the limit passes. To try the other cases, change the contents of `orders.txt` and repeat the authorized orders command with a fresh artifacts directory.

| Contents of `orders.txt` | Expected result | Why |
| --- | --- | --- |
| `999` | Pass | Below the one-second limit |
| `1000` | Pass | Exactly one second |
| `1001` | Fail | One millisecond over the limit |
| Empty file | Fail | The required measurement is missing |

For a missing value, check the CSV for the absence of a numeric observation. Returning zero from the reader would incorrectly report a healthy queue.

## Adapt the reader to a live queue

Keep the source name, label, unit and criterion. Replace the file read with a bounded read from your queue client. MiniPerf calls `create(config, { timeoutMs })` once per configured source. Return an asynchronous function that accepts an `AbortSignal` and resolves to one finite number. Pass the signal to the client and honor the deadline. If the client holds a connection, attach an asynchronous `close` method to the returned function to release it during shutdown.

MiniPerf takes an initial sample before the short replay finishes. Longer workloads repeat the poll after each interval without overlapping calls. Throw on a missing or invalid measurement.
