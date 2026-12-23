# Build a queue monitor with the MiniPerf SDK

A checkout request can succeed while orders wait too long in a queue. Build a local plugin that reads queue lag in milliseconds, then make the same successful request pass or fail a one-second limit. You’ll use two small files in place of a live queue so the result is repeatable.

## Create the project

Use Node.js 22.12 or later, npm and a POSIX shell. Install the CLI once or substitute `npx @maxoperf/miniperf` for `miniperf` throughout. Run the remaining commands from the new project directory.

```sh
npm install -g @maxoperf/miniperf
mkdir queue-lab
cd queue-lab
npm init -y
miniperf sdk scaffold lag-reader --monitor
printf '%s\n' 'timeStamp,elapsed,label,responseCode,responseMessage,success' \
  '1000,25,checkout,200,OK,true' > input.jtl
printf '%s\n' 1000 > orders.txt
printf '%s\n' 1001 > returns.txt
```

The JMeter CSV records one successful checkout. Each text file contains one queue’s current lag. MiniPerf will replay the CSV and collect a fresh measurement on each run.

## Check the generated reader

Review `lag-reader/index.js` before loading it. The generated package exports a manifest and one source called `file`. Its schema accepts only `orders` or `returns`. It reads the corresponding text file in the working directory and rejects empty, negative or noninteger lag. Plugin imports execute with your operating system permissions even without a polling grant.

Pack the reader and install it alongside MiniPerf. The local installation supplies the public SDK and creates the lockfile the checker verifies. Use a MiniPerf build that lists `--monitor` in `miniperf sdk --help`.

```sh
npm pack ./lag-reader
npm install @maxoperf/miniperf ./lag-reader-0.1.0.tgz
miniperf sdk check node_modules/lag-reader/index.js --allow-monitor lag-reader:file
```

Look for `Conformance passed`. The checker reads `orders.txt` using the manifest’s example configuration, then calls the reader with an already cancelled signal. It requires a finite measurement and rejection of the cancelled call. To test another configuration, save `{"queue":"returns"}` in `valid.json` and add `--valid valid.json`. To test rejection, put `{"queue":"unknown"}` in `invalid.json` and add `--invalid invalid.json`.

## Include a reusable check

Create `queue.yaml` in the project root. The key `lag-reader:file` combines the manifest ID with the name under `monitorSources`. The host consumes the scheduling, logging and metric fields. Only `queue` reaches this plugin’s configuration schema.

```yaml
services:
  - module: monitoring
    replay: true               # Keep the observations for offline replay.
    'lag-reader:file':
      - queue: '${QUEUE_NAME}'  # Parameter supplied by the workload.
        label: queue
        metric: lag
        unit: milliseconds
        timeout: 1s
        logging: true          # Write monitor-queue-lag.csv.
    criteria:
      - source: queue          # Matches label, independent of the chosen file.
        metric: lag
        above: 1s              # Strictly greater than 1,000 ms.
```

Create `run.yaml` beside it. The shell selects a queue using `QUEUE`. MiniPerf binds that value to `QUEUE_NAME` and expands the parameter in the included file. Use nonsecret parameters here because MiniPerf saves the effective configuration.

<!-- file: run.yaml -->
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
QUEUE=orders miniperf -n --allow-unsigned-plugin -o settings.artifactsDir=denied run.yaml
echo "$?"
```

This local plugin is unsigned, so each run also needs the explicit `--allow-unsigned-plugin` opt-in. Published plugins are signed with the MaxoPerf root key or a trusted user key and need no opt-in. Authorize the reviewed source for this run. The grant applies to every `lag-reader:file` entry. The orders queue sits exactly on the limit, so expect exit 0.

```sh
QUEUE=orders miniperf -n --allow-unsigned-plugin --allow-monitor lag-reader:file -o settings.artifactsDir=ok run.yaml
echo "$?"
cat ok/monitor-queue-lag.csv
```

Switch to returns. The new value exceeds the same limit by one millisecond. Expect **exit 3** even though the recorded checkout still succeeded.

```sh
QUEUE=returns miniperf -n --allow-unsigned-plugin --allow-monitor lag-reader:file -o settings.artifactsDir=bad run.yaml
echo "$?"
cat bad/monitor-queue-lag.csv
cat bad/miniperf-verdict.json
```

Look for `1001,milliseconds` in the CSV and `criterion_failed` in the verdict. Run `miniperf monitor replay bad/monitor-replay.json` to reproduce exit 3 without loading the reader. Use fresh artifact directories when repeating the exercise.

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
