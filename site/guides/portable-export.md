# Package an exported API test
<!-- navigation {"group":"engines"} -->

Turn one API project into a package that runs on JMeter, k6, Locust or Gatling without MiniPerf. Start with [the export guide](native-api.md) to describe and check the requests.

## Package a deterministic JMeter test

Choose the output for the program that will read it. Standard native export writes `main.jmx` for direct use with JMeter and adds `correlation.groovy` when needed. Portable export writes one MiniPerf workload, `load.yaml`. Each compatible worker generates the JMX locally and stages its pinned helper for correlation.

Start with resolved HTTP requests and explicit statuses. Save this example as `reviewed.yaml`. Compilation and package inspection work offline. For runtime AI assertions, use the standard export and bridge instead.

```yaml
version: 1
execution:
  - executor: http
    scenario: orders
    concurrency: 2
    iterations: 3  # Three full visits per user
scenarios:
  orders:
    steps:
      - id: reserve
        request:
          method: POST
          url: http://127.0.0.1:8787/reserve
          status: 201
          extract:
            order: '$.orders[0].id'  # First order in this response
      - id: lookup
        request:
          url: http://127.0.0.1:8787/lookup
          query:
            ref: '${order}'  # Same origin, same visit
          status: 200
```

```sh
miniperf compile reviewed.yaml --executor jmeter --portable --output load-jmeter
cat load-jmeter/load.yaml
miniperf project pack load-jmeter/load.yaml --json
```

Review the schedule, destinations and extraction rule. For existing `extract-jsonpath`, `extractJsonpath` or `params` mappings, see the [correlation rules](correlation.md). Two users × three iterations × two requests gives a budget of 12 requests. To check the CLI output against the SDK, install `@maxoperf/miniperf` locally and run the following from the same directory.

```sh
node --input-type=module <<'JS'
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {compilePortableJmeter} from '@maxoperf/miniperf';

const yaml = await readFile('reviewed.yaml', 'utf8');
const {files, summary} = compilePortableJmeter(yaml);
assert.deepEqual(Object.keys(files), ['load.yaml']);
assert.equal(files['load.yaml'], await readFile('load-jmeter/load.yaml', 'utf8'));
console.log(summary.requests, 'planned requests');
JS
```

For a local run with JMeter and Java installed, start the modified store from the [array correlation exercise](correlation.md). Confirm that `/reserve` returns an `orders` array before running `miniperf -n load-jmeter/load.yaml`.

For MaxoPerf, replace the loopback URLs in the source with an authorized service reachable by every worker. Recompile to a fresh directory and check the new revision. Follow the [managed project handoff](cloud-scale.md) with the new `load.yaml` as the entry point. Push the reviewed revision, register it, then preview and authorize the run separately. Confirm that your deployment and worker release support portable JMeter API plans before launch. Local packaging alone cannot establish that support.

## Package the same test for Locust

Reuse `reviewed.yaml` from the JMeter example. Keep `executor: http` in the source and choose Locust at export. The fixed schedule gives each user three full visits. With two users and two requests per visit, the plan budgets 12 requests. Ordinary Locust `requests` lists count individual request slots instead.

```sh
miniperf plan reviewed.yaml --executor locust --portable
miniperf compile reviewed.yaml --executor locust --portable --output load-locust
cat load-locust/load.yaml
miniperf project pack load-locust/load.yaml --json
```

The SDK produces the same single file. Run this from the directory containing `reviewed.yaml` with the package installed locally.

```sh
node --input-type=module <<'JS'
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {compilePortableLocust} from '@maxoperf/miniperf';

const yaml = await readFile('reviewed.yaml', 'utf8');
const {files, summary} = compilePortableLocust(yaml);
assert.deepEqual(Object.keys(files), ['load.yaml']);
assert.equal(files['load.yaml'], await readFile('load-locust/load.yaml', 'utf8'));
console.log(summary.requests, 'planned requests');
JS
```

With Locust installed and the same modified store running, use `miniperf -n load-locust/load.yaml`. The worker generates the Python script, request data and correlation helper locally. Each lookup uses the first order ID from its own visit. Keep the fixed schedule free of overrides. To change it, edit the source and compile to a fresh directory.

For MaxoPerf, repeat the target and revision checks above with `load-locust/load.yaml`. Verify that the deployment supports portable Locust steps before registration. For a direct Python export or runtime AI assertions, omit `--portable` and follow the native instructions above.

## Package the same test for Gatling

Use the JMeter example’s `reviewed.yaml` unchanged. The portable export writes one `load.yaml` with the resolved requests, indexed extraction and same-origin query. These commands work offline.

```sh
miniperf plan reviewed.yaml --executor gatling --portable
miniperf compile reviewed.yaml --executor gatling --portable --output load-gatling
cat load-gatling/load.yaml
miniperf project pack load-gatling/load.yaml --json
```

With the SDK installed locally, compare the CLI and SDK output before running.

```sh
node --input-type=module <<'JS'
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {compilePortableGatling} from '@maxoperf/miniperf';

const yaml = await readFile('reviewed.yaml', 'utf8');
const {files, summary} = compilePortableGatling(yaml);
assert.deepEqual(Object.keys(files), ['load.yaml']);
assert.equal(files['load.yaml'], await readFile('load-gatling/load.yaml', 'utf8'));
console.log(summary.requests, 'planned requests');
JS
```

For local execution, start the modified store from the [array correlation exercise](correlation.md). Use a trusted JDK with `javac` and an already bootstrapped Maven wrapper with its populated offline repository. For example, set `GATLING_HOME` to an absolute path to the Gatling 3.13.5 Maven bundle and `JAVA_HOME` to a JDK 21 installation.

```sh
export MINIPERF_GATLING_PATH="${GATLING_HOME:?Set GATLING_HOME}/mvnw"
export MINIPERF_GATLING_MAVEN_REPOSITORY="$GATLING_HOME/.m2/repository"
export MINIPERF_GATLING_JAVA_HOME="${JAVA_HOME:?Set JAVA_HOME}"
miniperf -n load-gatling/load.yaml
```

MiniPerf generates the Java simulation and correlation helper locally. Two users repeat the two requests three times each, for a budget of 12 requests. Keep the fixed schedule free of overrides. Edit the source and recompile to change it. For direct Java export or runtime AI assertions, omit `--portable`. A successful package check establishes local validity only.

## Package a deterministic k6 test

Use `generated/reviewed.yaml` from the HTTP instruction example. The portable export puts the load schedule in `load.yaml` and embeds the correlation helper in `main.js` when needed. Keep both files together.

```sh
miniperf compile generated/reviewed.yaml --executor k6 --portable --output load
cat load/load.yaml
cat load/main.js
```

Use a target you control before running `miniperf load/load.yaml`. Each user runs the configured number of iterations. With three users and two iterations, a two-worker deployment assigns four iterations to one worker and two to the other. A slow user keeps its own two iterations. Change the source and recompile to adjust this schedule. Older portable v1 scripts retain their shared budget until recompiled. This export rejects runtime AI checks. Use the native runtime bridge above for those tests. Creating the files does not upload them or launch a MaxoPerf run.

## Export a portable JMeter API project

Start with `reviewed.yaml`, a resolved HTTP journey with explicit statuses and no runtime AI assertions. To create one workload for MiniPerf, use a fresh output directory.

```sh
miniperf compile reviewed.yaml --executor jmeter --portable --output load-jmeter
miniperf project pack load-jmeter/load.yaml --json
```

The SDK equivalent is `compilePortableJmeter(yaml)` from `@maxoperf/miniperf`. Its `files` mapping contains only `load.yaml`. Each assigned worker generates its JMX locally and stages the pinned correlation helper when needed. For example, `extract: {order: '$.orders[0].id'}` saves the first order ID for a later same-origin `query: {ref: '${order}'}`. See [indexed extraction and approval](correlation-cases.md#correlate-a-string-inside-a-json-array).

For direct JMeter use, omit `--portable` to generate `main.jmx` and any required companions. For managed execution, use the portable `load.yaml` in [project exchange](exchange.md#exchange-projects-with-maxoperf). Confirm the target is reachable and authorized, verify deployment and worker compatibility, then [register and review the exact revision](launch.md#register-and-launch-a-managed-revision) before launching. Compilation and local package review start no cloud work.

## Export a portable Locust API project

Reuse the same deterministic `reviewed.yaml` as for JMeter. The SDK equivalent is `compilePortableLocust(yaml)` from `@maxoperf/miniperf`.

```sh
miniperf compile reviewed.yaml --executor locust --portable --output load-locust
miniperf project pack load-locust/load.yaml --json
```

The only file to transfer is `load.yaml`. A compatible worker generates the Python script, request data and correlation helper locally. Use `miniperf -n load-locust/load.yaml` for local execution after reviewing the target. For a direct `locustfile.py` export, omit `--portable`.

Each user repeats the entire sequence, including indexed extraction and same-origin query reuse. Two users × three iterations × two requests budgets 12 requests. A standard Locust `requests` list with the same counts budgets six individual requests. Keep the portable schedule fixed without overrides. Edit the reviewed source and recompile to change the load. Check worker compatibility before [project exchange](exchange.md#exchange-projects-with-maxoperf).

Check the request counts with `miniperf inspect ARTIFACT_DIRECTORY --tier=request`. A status mismatch or failed extraction ends the current visit. The failed assertion retains the HTTP response code. With failed-exchange capture enabled, portable Locust omits the query string from the recorded URL to keep extracted IDs out of that field. Response bodies may still contain IDs. Review the evidence before sharing it.

## Export a portable Gatling API project

Use the same deterministic HTTP source as for JMeter and Locust. The SDK equivalent is `compilePortableGatling(yaml)` from `@maxoperf/miniperf`.

```sh
miniperf compile reviewed.yaml --executor gatling --portable --output load-gatling
miniperf project pack load-gatling/load.yaml --json
```

The single `load.yaml` preserves resolved request steps, indexed JSON extraction and same-origin query reuse. Each user repeats the entire sequence. Use fixed user and iteration counts without overrides. Change the source and regenerate the file to adjust the schedule.

For local execution, point `MINIPERF_GATLING_PATH` at a trusted, bootstrapped Maven executable, `MINIPERF_GATLING_MAVEN_REPOSITORY` at the populated offline repository and `MINIPERF_GATLING_JAVA_HOME` at a full JDK. Use absolute paths. See [Gatling setup](../../docs/gatling-generated.md). Review the target, then run `miniperf -n load-gatling/load.yaml`. MiniPerf generates Java locally. Portable Gatling reports request outcomes without failed-exchange bodies. Omit `--portable` for direct Java export. Local packaging does not verify managed execution support.
