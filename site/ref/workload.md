# Workload YAML

Use a classic workload to run a native test script, generate HTTP requests or replay saved results. Each entry in `execution` selects an engine, a scenario and a load profile. The engine determines what an iteration counts. For a versioned journey with `scenarios.<name>.steps`, use the journey format in a separate file.

Compare [Journey YAML and Workload YAML](ref-cli.html#choose-a-yaml-format). For a [load test](guide-performance.html), start with [a runnable JMeter project](examples-load-lab-jmeter-yaml.html). Keep scenario names, headers, payloads, engine IDs and third-party options literal. Choose one spelling per MiniPerf key. A conflicting pair fails even if the two values match.

## Smallest useful workload

Save this as `catalog.yaml`. Start an HTTP server you control on port 8080 that serves `/items` and `/stock`. With both endpoints responding directly, expect 12 requests across two users.

<!-- file: catalog.yaml -->
```yaml
execution:
  - executor: jmeter
    scenario: catalog
    concurrency: 2
    iterations: 3  # Each user runs the complete list three times.
scenarios:
  catalog:
    defaultAddress: http://127.0.0.1:8080
    headers:
      Accept: application/json
    requests:
      - url: /items
        label: Browse
      - url: /stock
        label: Check stock
        headers:
          X-Channel: local  # Only this request gets the extra header.
```

```bash
miniperf -lint catalog.yaml
miniperf catalog.yaml
miniperf -o execution.0.concurrency=1 -o execution.0.iterations=1 catalog.yaml
```

The first command lints the composed configuration. The second runs the test. The third sends one user through the list once. Linting checks structure and common spelling mistakes. Executor preparation also checks engine options, native dependencies and input files.

## Run a live HTTP test

Run an existing local HTTP service with the following `example.yml`. Set the URL to a service you control. The k6 adapter resolves its native executable from the configured tool path or the tool cache.

<!-- file: example.yml -->
```yaml
execution:
  - executor: k6
    scenario: checkout
    concurrency: 1
    iterations: 3
scenarios:
  checkout:
    requests:
      - label: health
        url: http://127.0.0.1:8080/health
reporting:
  - module: passfail
    criteria:
      - fail>0, continue as failed
```

```sh
miniperf -lint example.yml
miniperf example.yml
```

On an interactive terminal, press `f` to change the displayed outcome population and `e` to inspect available failure evidence. In CI, a triggered failure criterion returns exit code 3. See the [result format and worked example](../../docs/results.md).

## Top-level keys

| Key | Shape | Purpose and default |
| --- | --- | --- |
| `execution` | List of mappings | Define one entry per workload. [Choose an executor](ref-executors.html) and set [execution fields](#execution-fields). With bundled defaults, omitting `executor` selects JMeter. Use an explicit executor when skipping defaults. A single mapping works locally with a lint warning. Use a list for indexed overrides and mixed runs. |
| `scenarios` | Name to mapping | Reuse the same script or request list across executions. Names are literal and case sensitive. |
| `settings` | Mapping | Set run-wide defaults, output, environment and result processing. |
| `modules` | Module ID to mapping | Configure tools, providers, services and reporters. Use `modules.jmeter.path` for a binary or `modules.local.capacity` to cap active executions. |
| `provisioning` | Provider ID | Defaults to `local`. The classic `cloud` provider has its own integration. Use `miniperf cloud` commands to interact with MaxoPerf. |
| `locations`, `locationsWeighted` | Provider configuration | Select placement for a supporting provider. These keys do not distribute a local run. |
| `services` | List | Each entry is an ID or a mapping with `module`. The bundled list enables local monitoring. |
| `reporting` | List | Same entry shape as services. Bundled reporters are `final-stats` and `console`. Add `passfail` with `criteria` for [failure criteria](ref-results.html#passfail-rules). |
| `includedConfigs` | List of paths or URLs | Load additional documents after the positional inputs. |
| `cliAliases` | Name to mapping | Define reusable configuration patches selected with the workload file, such as `-smoke` or `--smoke`. |
| `cli.linter` | Mapping | Place `linter` under `cli`. Set `lintAndExit: true` to stop after linting. `ignoredWarnings` lists diagnostic IDs to suppress. |
| `version`, `installId` | Metadata | Recognized by the classic linter. A root `version` together with scenario `steps` selects journey handling. |
| `telemetry` | Boolean | `false` in `~/.miniperf-rc` turns [usage data](../../docs/telemetry.md) off. The key has no effect in any other file. |

## Run settings

These are the bundled defaults for a normal CLI invocation. Machine, package and personal files can change them.

| Key under `settings` | Value and behavior |
| --- | --- |
| `defaultExecutor` | `jmeter`. An explicit execution `executor` wins. With `-n`, supply one of these yourself. |
| `artifactsDir` | Path relative to the working directory or absolute. The default is a timestamped directory using `%Y-%m-%d_%H-%M-%S.%f`. Choose a fresh directory for each run. |
| `checkInterval` | Scheduler polling interval, default `100ms`. This controls how often MiniPerf checks running modules. |
| `env` | Name to scalar. The bundled mapping sets `OBJC_DISABLE_INITIALIZE_FORK_SAFETY` to `YES` as text. Use `null` to remove a variable. |
| `aggregator` | `consolidator` for performance metrics. `functional-consolidator` selects functional mode where supported. |
| `rampUpExclude` | Off by default. With the consolidator, use the longest configured ramp as the exclusion window. A positive local window requires JMeter or the external results loader throughout the run. |
| `captureErrorBodies` or `capture-error-bodies` | Boolean. Defaults on unless `settings.env.MAXOPERF_RUNNER_ERROR_BODY_CAPTURE` is set to a value other than `"1"`. Explicit boolean wins. Capture depends on engine support. Treat the results as sensitive. |
| `plugins` | List of installed plugin package names. Empty by default. Load only trusted code. |
| `sampleListeners` | List of module IDs to receive samples. Empty by default. |
| `bridgeUrl` | Fallback bridge URL for remote executors. An execution can supply its own `bridgeUrl`. |
| `masterPublishUrl` | Selenium variable publication endpoint. Also accepts the legacy `master_publish_url`. |

MiniPerf adds `MINIPERF_ARTIFACTS_DIR`, the run artifact directory, to this map. For a value from the shell, declare it in `settings.env` before using it elsewhere. MiniPerf resolves `$NAME` and `${NAME}` there against the process environment, then expands `${NAME}` in string values throughout the configuration using the declared map. Each step makes two passes. Undeclared placeholders can reach the engine unchanged. Keep JMeter variable names distinct from environment keys.

```yaml
# part of a file
# Overlay for catalog.yaml. Set CATALOG_ORIGIN in the shell before running.
settings:
  env:
    TARGET: "${CATALOG_ORIGIN}"
  captureErrorBodies: false
scenarios:
  catalog:
    defaultAddress: "${TARGET}"
```

Set `settings.artifactsDir` explicitly when another tool needs a predictable path. Give each run its own directory to preserve previous reports. Avoid credentials in workload files, command-line overrides, request labels and saved artifacts.

## File order and merging

MiniPerf reads YAML mappings, including JSON objects and multiple documents separated by `---`. It skips empty documents. Quote string values such as `"on"`, `"no"`, `"0123"` and clock times to avoid YAML 1.1 scalar conversion.

1. System files and installed packages that provide configuration defaults participate in filename order with the bundled `10-base-config.yml` defaults.
2. MiniPerf reads the personal settings file in your home directory, creating an empty mapping when absent. Use `-n` or `--no-system-configs` to skip this and the first layer, including bundled reporters, aliases and executor defaults.
3. Positional configuration files merge left to right. Generated shorthands follow in groups of URLs, then `.jmx` plans, then `.jtl` results. A positional HTTP URL starts a JMeter load profile with normal defaults. Use `includedConfigs` for a remote configuration.
4. Includes load in batches, with nested includes in the next batch. MiniPerf skips previously visited include paths. Local lookup starts in the working directory, then searches directories of loaded positional files. Relative includes from a remote document resolve against its URL. Only include trusted documents.
5. CLI aliases merge in selection order. Repeatable `-o` overrides apply last, in order, even when placed earlier on the command line. Environment expansion follows.

| Key in a later document | Effect |
| --- | --- |
| `settings` | Recursively merge mappings. Later scalars replace earlier values. |
| `execution` | Append list entries. Repeating an execution in a second file can double the traffic. |
| `$execution` | Merge matching list positions by zero-based index. Append additional positions and keep unmentioned entries. |
| `~reporting` | Discard the previous value before applying the new one. Use `~reporting: []` for no reporters. |
| `^services` | Delete the key. Its supplied value is ignored. |

Save the following as `profiles.yaml` and apply it alongside the catalog file. The overlay patches only the first execution. The alias selects an output folder. Keep the list modifier at the top level because merging the alias definition itself consumes nested modifiers. The second command overrides the iteration count again.

<!-- file: profiles.yaml -->
```yaml
$execution:  # Change the existing first entry in place.
  - concurrency: 1
    iterations: 1
cliAliases:
  smoke:
    settings:
      artifactsDir: ./smoke-results
```

```bash
miniperf catalog.yaml profiles.yaml -smoke
miniperf catalog.yaml profiles.yaml -smoke -o execution.0.iterations=2
```

## Defaults from an installed package

A package can contribute configuration files by shipping a JSON index at its package root. The host exports the machine filename for package authors. For example, a packaging step can write an index for a bundled YAML file.

```js
import {writeFileSync} from 'node:fs';
import {packageDefaultsIndex} from '@maxoperf/miniperf';

writeFileSync(packageDefaultsIndex, JSON.stringify(['defaults/30-team.yml']));
```

Include the index and its named documents in the published tarball. The CLI reads these files as base configuration without importing the package entrypoint. It searches visible npm installation directories from the current project and the runner, including scoped packages and workspace links. The nearest installation of each package name wins. Members must be regular files within the package. A malformed index is ignored, while a named missing file fails configuration loading.

System files live in `/etc/miniperf.d`, or `/usr/local/etc/miniperf.d` on macOS. The personal configuration is `~/.miniperf-rc`. Base documents merge in filename order. For the same filename, system files precede bundled defaults, followed by installed packages. The personal configuration, authored inputs and command-line overrides apply afterward. Use `--no-system-configs` to skip this discovery.

## Overrides and aliases

Use `-o PATH=VALUE` or `--option PATH=VALUE`. The value is parsed as YAML. Quote the whole argument in the shell to preserve inner quotes, braces and dollar signs. A dotted path separates keys and list indexes. Use a file overlay for literal keys containing dots.

| Argument | Result |
| --- | --- |
| `-o execution.0.holdFor=30s` | Assign a duration on the first execution. Remove its iteration limit separately if needed. |
| `-o 'execution.0.^iterations='` | Delete the iteration limit. |
| `-o 'execution.^1='` | Remove the second execution. |
| `-o 'reporting.-1=final-stats'` | Append a list item. Negative assignment indexes append. |
| `-o 'settings.env.FEATURE="off"'` | Keep the value as text. |
| `-o 'scenarios.catalog.*label=Browse'` | Replace matching descendant label values with literal text. This can combine distinct results under one label. |
| `-o 'reporting=[final-stats]'` | Replace the entire list in one assignment. |

Recognized wrapper keys accept camelCase and kebab-case. For example, `rampUp` and `ramp-up` refer to the same option across layers. Using both spellings in one mapping is an error. Preserve the exact spelling of scenario names, module IDs, HTTP headers, native request options, payload fields, tool properties and plugin keys.

Built-in aliases accept one or two dashes. Common choices are `-local`, `-sequential`, `-func`, `-lint` and `-install-tools`. The remaining bundled patches are `-gui`, `-cloud`, `-locations`, `-detach`, `-report` and `-public` for engine or provider options, and `-nolint`. Check engine support before using a patch. The current linter still runs with `-nolint`. With `-lint`, even a warning gives exit code 1.

## Execution fields

| Key | Meaning |
| --- | --- |
| `executor` | Module ID such as `jmeter`, `k6`, `locust`, `gatling`, `pytest` or `playwright`. |
| `scenario` | Name in `scenarios` or an inline mapping. The local CLI can also discover a script path here. Prefer an explicit `script` for linting. File replay can omit the scenario. |
| `scenarioId`, `scenarioRef` | Stable result ID and reference where supported. The local ID falls back to the scenario name or `execution-1`, `execution-2` and so on. Give repeated scenarios distinct IDs. |
| `concurrency` | Desired users or workers. Use a positive integer. Local plans can select the provider's entry from a mapping such as `{local: 2}`. |
| `iterations` | Count limit. Its unit depends on the executor and load source. |
| `rampUp`, `holdFor` | Durations for starting users and limiting runtime. See the engine table before combining them. |
| `throughput` | Target requests per second where supported. Generated JMeter and Gatling accept a local mapping such as `{local: 10}`. |
| `delay`, `startAt` | Add a delay to the wait until a local clock time such as `"14:30"` or `"2030-01-15 14:30:15"`. A past time contributes zero wait. Quote the time. YAML reads an unquoted `10:30` as a number, and MiniPerf refuses it. |
| `env` | Per-execution child environment for supporting engines. Use identifier names and scalar strings, numbers or booleans. |
| `loadSource` | For k6 select `yaml` or `script`. For a portable Gatling request list set `yaml`. Omit this key for local Gatling feeders and exported Gatling API steps. |
| `steps` | Numeric legacy pacing option. Native k6 warns and ignores positive values. Use script stages for k6. |
| `liveControl` or `live-control`, `cohortControl` or `cohort-control` | Opt into one supported local resizing mode. Set `maxVus` or `max-vus` at least as high as initial concurrency. |
| `distributed` | JMeter server selection for a distributed plan. |
| `master`, `workers` | Locust master mode and expected worker count. Master mode requires workers and excludes local live control. |
| `processes`, `failOnError` | Molotov process settings. Supply a native script and iterations or a hold duration. |
| `dataFile`, `dataFilePattern`, `dataFormat` | Select retained results for `external-results-loader`. Single-file readers may support `errorsFile`, `phantomFullLog`, `tail`, `waitForFile` and `resultsTimeout`. For completed reports across workers, use `manifest-v1`. A Locust master file uses `locust-workers`. |

Executions can overlap. Set `modules.local.sequential: true` for one active execution or `modules.local.capacity` for a positive whole-number limit. Zero or omitted capacity leaves the count uncapped. Capacity limits executions, while concurrency controls work inside each execution.

For a saved MiniPerf TestNG listener report, set `dataFormat: testng-tsv` and `dataFile: testng-results.tsv`. Use a completed copy with the final `complete` line. Look in `testng-*/` under the original run’s separate artifacts directory. The retained file omits exception messages and traces. The snapshot limit is 16 MiB and 100,000 events. Each case counts once, plus one transaction for each non-skipped case. See [Replay a saved TestNG report](guide-import-results.html#replay-a-saved-testng-report).

For a completed MiniPerf Locust master `samples.jsonl`, set `dataFormat: locust-workers` with one `dataFile`. Limits are 64 MiB per file, 8 MiB per line and 100,000 emitted KPI and error rows totaling up to 64 MiB. Omit `tail`, `dataFilePattern` and sidecars. For a manifest use the shared limits below.

Inspect the request tier. Counts use worker-reported epoch seconds without clock correction. Response time and byte totals are apportioned by count across those seconds. Individual timings and percentiles are unavailable. See [Replay Locust master reports](guide-merge-results.html#replay-locust-master-reports).

For completed remote runs, set the scenario’s `dataFile` to `cases.ndjson`. Keep the final report beside it. Both files together may contain up to 16 MiB, with up to 1 MiB per journal line and 100,000 emitted events. Each journal occurrence must match the final report. Omit `tail` and file patterns. See [Replay remote test cases](guide-import-results.html#replay-remote-test-cases).

| Scenario `dataFormat` | Required sibling | Reporting options |
| --- | --- | --- |
| `remote-pytest` | `report.xml` | Retains recorded pytest concurrency when present. |
| `remote-selenium` | `report.xml` | Uses the pytest delegate’s report. |
| `remote-playwright` | `report.json` | Match the original scenario’s optional `reportGranularity` (`auto`, `test`, `step`, `step-leaf`) and `reportExcludePrefix` (string). Step selection requires recorded step metadata. |

## Replay completed worker reports

Set `dataFormat: manifest-v1` and `dataFile` to a project-relative JSON index. Use `version: 1` and a `shards` array of 1–64 unique workers. Each entry requires a `worker` ID. Set `format` on each entry or provide a default on the index. Optional `offsetMs` adds an integer clock correction of up to one day in either direction.

Each worker needs exactly one input relative to the index directory.

| JSON field | Example | Read order |
| --- | --- | --- |
| `file` | `"east.csv"` | One completed report. |
| `files` | `["start.csv","end.csv"]` | Nonempty list in the given order. |
| `pattern` | `"nested/part-*.csv"` | ASCII lexical order. Use `*` only in the filename. Match visible names using `[A-Za-z0-9._-]`. A directory scan permits up to 4,096 entries. |

Segments form one byte stream per worker and may split a record. MiniPerf neither inserts separators nor removes duplicate rows or headers. Include only one header per CSV stream. See [Replay a split report](guide-merge-results.html#replay-a-split-report).

Choose a format from `manifest.formats` in `miniperf inspect --formats --json`. These include native snapshot formats such as `testng-tsv` plus `jmeter-csv`, `jmeter-xml`, `k6-json`, `k6-csv`, `ab-tsv`, `gatling-text` and `functional-ldjson`. See the [mixed JMeter and k6 example](guide-merge-results.html#combine-jmeter-csv-and-k6-json).

Include `phantom-phout` without full-log evidence. For `remote-pytest`, `remote-selenium` and `remote-playwright`, point `file` to `cases.ndjson`. Its required sibling counts as a second segment. Omit `tail`, `dataFilePattern`, optional sidecars and nested manifests.

Keep aggregate inputs (`locust-workers` and timed `miniperf-ldjson`) in a separate manifest. Use multiples of 1,000 for `offsetMs` and include KPI data in every worker. Each recorded runner must belong to a single worker. Use the standalone reader for untimed markers.

The index limit is 256 KiB. All workers share limits of 256 segments and 100,000 events. Each file counts as one segment, including every pattern match. Formats in `manifest.streaming.formats` share 4 GiB of input and 64 MiB of normalized events measured as UTF-8 JSON. Each non-XML text record can be up to 16 MiB. Other formats share 16 MiB of input.

## Load profiles by engine

Bare numbers mean seconds. Use `250ms`, `1.5s`, `2m30s`, `1h` or `1d` for explicit units. The shared parser accepts nonnegative durations. Adapters can require whole seconds or a positive total.

| Engine and input | Count and time behavior |
| --- | --- |
| Generated JMeter | One thread and one full loop by default. Iterations count loops per thread. Ramp and hold use whole seconds. A hold caps runtime at ramp plus hold. Without iterations, a positive ramp or hold selects timed looping. With iterations and just a ramp, threads finish their loops. |
| Native JMX | For local runs, `concurrency` scales enabled standard groups with literal thread counts. A 1 to 3 split becomes 2 and 8 for a target of 10. Groups round independently to the nearest integer with ties to even and at least one thread per positive group. Check warnings for a different total. Keep distributed concurrency, ramp, hold and throughput in the script. An iteration override patches enabled standard thread groups in a prepared copy, disables their schedulers and leaves nested loops intact. |
| Portable HTTP export to JMeter | One iteration is one pass through the resolved HTTP steps per user. Each worker builds its own JMX and uses a pinned helper for correlation. |
| Portable HTTP export to k6 | Scripts marked `MiniPerf portable k6 v2` keep the configured iterations per user. Each worker receives a share of the users. Recompile both files after editing the source schedule. Earlier v1 exports keep their shared count. |
| Generated k6 requests | With `loadSource: yaml`, explicitly set positive integer concurrency and iterations. Their product is the shared total. Omit timing, throughput, steps, control options and conflicting native flags or environment settings. Without a load source, iterations are already the shared total, default one. A hold can replace that count. |
| Native k6 | With `loadSource: script`, remove YAML load fields. With `yaml`, a finite run shares concurrency times iterations. A hold **includes** the ramp. A 2s ramp and 5s hold give 2s climbing and 3s steady. Local timed runs ignore iterations. Portable timed scripts reject them. With no source, the literal `externally-controlled` anywhere in the entry file selects script ownership. |
| Portable HTTP export to Locust | Each user repeats all resolved HTTP steps for every iteration. Keep the schedule fixed without overrides. |
| Local Locust HTTP request list | Concurrency times iterations limits individual client requests across users. A redirect chain consumes one slot. With no duration, the deadline is 10s. With no limits, budget one request per user. A positive ramp plus hold gives a deadline rounded down to seconds. The first limit reached wins. |
| Portable HTTP export to Gatling | Each user repeats the complete HTTP sequence. Use a fixed schedule without overrides. |
| Generated Gatling with `loadSource: yaml` | Each user repeats a flat request list. Set positive integer concurrency. Fixed runs require positive integer iterations with `concurrency × iterations ≤ 2,147,483,647`. For timed runs use ramp plus hold. Caching and redirect following are off. |
| Generated Gatling without `loadSource` | Defaults to one user and one full chain. Each user repeats its chain. A time cap is ramp plus hold. With a time cap and no iteration count, users repeat until the cap. HTTP caching can reduce network traffic. |
| Playwright and pytest | Playwright derives workers from concurrency and repeats each test concurrency times iterations. Pytest uses xdist for multiple workers. Module and class grouping can leave workers idle. |

For **two users, three iterations and two URLs**, generated JMeter, explicit YAML k6 and explicit YAML Gatling each plan 12 requests. Generated k6 with no load source plans six requests. Portable Locust and Gatling API steps also plan 12 requests. An ordinary Locust request list budgets six individual requests. These figures assume successful completion without redirects, retries, extra resources or caching.

For a timed JMeter run, replace the example's execution list using this overlay. With enough threads and a responsive server, the timer targets 10 requests per second during the hold.

```yaml
~execution:
  - executor: jmeter
    scenario: catalog
    concurrency: 4
    rampUp: 5s
    holdFor: 25s  # 30 seconds in total.
    throughput: 10
```

Generated local JMeter rounds positive rates to three decimal places and needs a positive whole-second schedule. Its timer excludes distributed and live-controlled runs. Generated Gatling uses whole requests per second and supports millisecond ramps. Locust rejects throughput. For native k6, put arrival rates in the script.

For local live control of generated JMeter or k6, use a positive hold, no iterations and `liveControl: {maxVus: 8}` with an appropriate initial concurrency. Generated k6 also supports finite `cohortControl` separately. Choose only one mode. Linux is the exercised platform. A requested change can take time while current work finishes.

## Weighted worker inspection

Choose one option when inspecting a frozen load bundle. Use `--workers N` to divide each execution evenly across workers or `--worker-groups` to divide users between groups first. If you have a [private placement file](guide-k6.html#reuse-a-private-placement-file), use `--regions @regions.json` instead. It accepts 2–100 ordered rows with a distinct AWS region, count and weight. Inspection uses the counts and weights locally. The summary omits destinations.

```sh
miniperf project inspect weighted.json --revision REVISION --frozen --worker-groups '[{"count":2,"weight":2},{"count":1,"weight":1}]' --json
```

| Field | Meaning |
| --- | --- |
| `count` | Positive integer. Total workers cannot exceed 10,000 or `plan.maxWorkers`. |
| `weight` | Relative share for the whole group. Supply a positive number up to 1,000,000. Fractions are valid. |
| `workers[].groupIndex` | Zero-based position in the supplied group list. |
| `workers[].index` | Worker number across all groups, starting at zero. |

Supply 1–100 groups with only `count` and `weight`. For each execution, MiniPerf rounds group shares down, then assigns leftover users in order of largest fractional remainder. Ties go to earlier groups. Within a group, workers split users evenly and earlier workers take the extras. Inspection fails if any worker would get zero users for any execution. Reduce that group’s worker count or increase its weight.

Use `previewLoadWorkers(plan, groups)` in the SDK with the same array of objects. The [11-reader example](guide-k6.html#compare-weighted-worker-groups-offline) shows how grouping changes rounding. Inspection is local and offline. To register the same distribution, [add an AWS region](guide-launch.html#register-load-across-aws-regions) to each group and pass the ordered array to `cloud register --regions`.

## Timed JMeter packages

Use an explicit `executor: jmeter` with HTTP `requests` and a positive integer `concurrency`. Choose `holdFor` instead of `iterations`. Omit `loadSource`. The optional `rampUp` precedes the hold and may be longer than it. Use whole-second strings. The hold must be at least one second, the ramp at most 86,400 seconds and the sum at most 864,000 seconds. The managed run deadline must cover the total plus startup and reporting time.

Frozen inspection shows the **sum** in `durationMs` and the ramp alone in `rampMs`. Each worker runs the entire schedule with its assigned users. See the [two-worker example](guide-time-package.html#budget-time-for-jmeter). Use fixed iteration counts for portable steps and terminal plans. Keep terminal scenarios out of packages containing timed JMeter requests.

## Timed Locust and Gatling packages

Use an explicit `executor: locust` or `executor: gatling` with a flat list of HTTP `requests` and positive integer `concurrency`. Gatling requires `loadSource: yaml`. Locust requires that key to be absent. Leave out `iterations`, `files`, `env`, scripts and API `steps`.

Use `holdFor: 3s` and optionally `rampUp: 1s` for a four-second run. As with JMeter, the hold follows the ramp. Write whole seconds with an `s` suffix and no leading zeroes. The hold is 1–864,000 seconds, the ramp 0–86,400 seconds and the sum at most 864,000 seconds. The aliases `hold-for` and `ramp-up` also work.

Even and weighted splits divide the users. Every worker runs the full schedule with `totalIterations: null`. A CSV is optional. Each worker starts at the first row and wraps independently. See the [timed CSV example](guide-time-package.html#time-a-locust-or-gatling-request-list).

## Timed native k6 packages

Use `executor: k6` and a scenario containing only `script`, naming an adjacent `.js` file. Put the schedule and any `files` declarations on the execution.

| Key | Portable timing rule |
| --- | --- |
| `loadSource` | Required value `yaml`. |
| `concurrency` | Positive integer. The load plan supports up to 10,000 users in total. |
| `holdFor` | Required. Whole-second string `1s` through `864000s`. |
| `rampUp` | Optional. Whole-second string `0s` through `86400s`, at most `holdFor`. Defaults to `0s`. |
| `iterations` | Omit entirely. Generated k6 request lists and portable k6 API exports still use counts. |

Use `60s` for one minute. Bare numbers, fractions, leading zeroes and other units fail packaging. The aliases `load-source`, `hold-for` and `ramp-up` also work. Choose one spelling per key.

Frozen inspection gives each worker the full `durationMs` and `rampMs`, a share of the users and `totalIterations: null`. A 6s hold with a 2s ramp leaves 4s at target load. The [managed time limit](guide-time-package.html#budget-time-for-a-native-k6-script) includes overhead and tops out at 24 hours. See the [timed example](guide-k6.html#run-a-timed-native-k6-script).

## Scenario fields

Choose `script` or `requests` for standard workloads. Portable JMeter, Locust and Gatling API projects use `steps` alone. Each adapter recognizes a subset of the fields below. A key passing lint does not guarantee that the selected engine implements it.

| Scenario key | Scope and default |
| --- | --- |
| `script` | Native script, suite, collection or plan path for the selected executor. Local discovery tries the working directory and then configuration directories. |
| `steps` | Portable JMeter, Locust or Gatling API scenario only. The ordered list contains resolved deterministic HTTP steps. Keep `script`, `requests` and other scenario keys out of this form. |
| `requests` | Nonempty ordered list for a generated scenario. A URL string is a GET request. |
| `defaultAddress` | Absolute HTTP or HTTPS base for relative URLs. With Locust use a single leading slash on relative paths. |
| `headers` | String values applied to generated HTTP requests. A request can override the same header case-insensitively. |
| `httpDefaults` or `http-defaults` | Set `standard` on a generated JMeter root HTTP scenario for 30s timeouts, three session managers and embedded resource downloads. Linked resources may target other hosts. Explicit values override this profile. |
| `timeout` | JMeter sets connect and response timeouts when supplied. Locust defaults to 30s. Gatling applies a scenario-wide timeout. |
| `thinkTime` | Optional pause. JMeter applies a constant timer before the sample. Locust and Gatling pause after the request. |
| `followRedirects`, `keepalive` | Default true in generated JMeter and Locust HTTP. Gatling accepts redirect configuration. |
| `retrieveResources` | Enable HTML resource retrieval in generated JMeter or Gatling. For JMeter, filter embedded URLs with `retrieveResourcesRegex` and set `concurrentPoolSize` to a positive integer (default 4). Disable downloads with `retrieveResources: false`. |
| `storeCache`, `storeCookie`, `useDnsCacheMgr` | JMeter root HTTP session managers, off unless individually enabled or selected by the standard profile. The DNS manager sets JVM DNS TTL to zero. Cache clears each iteration. Cookies persist across iterations. Gatling supports `storeCache` and enables caching by default. |
| `variables`, `properties` | JMeter initializes thread variables from scalar values. Properties configure the engine separately. Keep native property names literal. |
| `dataSources` | List of input files or source mappings. CSV options and assignment depend on the engine. |
| `dataOffset` | Zero-based starting row for local CSV requests. Defaults to 0. Supported by generated k6, fixed-iteration Gatling and Locust. |
| `protocol` | Generated JMeter defaults to HTTP. MQTT, gRPC and registered RTE handlers use their own sampler fields and prerequisites. |
| `forceParentSample` | JMeter transaction default, false. An individual transaction may override it. |
| `reportGranularity`, `reportExcludePrefix` | Playwright measurement selection and step filtering. Granularity accepts `auto`, `test`, `step` or `step-leaf`. |

## HTTP request fields

Generated k6 and Gatling with `loadSource: yaml` accept `requests`, `defaultAddress` and `headers` at scenario level, plus `dataSources` and a local `dataOffset` for CSV input. Omit `dataOffset` for timed Gatling and all portable projects. Keep the list flat and use a string body. Keep native request keys such as `think-time` in their exact spelling.

| Request key | Use |
| --- | --- |
| `url` | Required HTTP or HTTPS target. Use an absolute URL when there is no scenario base. |
| `method` | Defaults to GET. Locust and portable Gatling lists accept GET, POST, PUT, PATCH, DELETE, HEAD and OPTIONS. |
| `label` | Stable display name for result grouping. JMeter and k6 fall back to the authored URL. Portable Gatling requires unique labels and assigns missing ones by position, starting at `request-1`. Avoid embedding customer identifiers. |
| `headers` | Map of header names to strings. Quote numbers and boolean-like strings. |
| `body` | JMeter and k6 accept a string. For JSON, send serialized text and a matching content type. JMeter also accepts a mapping for forms or query fields. Locust accepts mappings too. Local Gatling without `loadSource` also supports JSON and form mappings. |
| `bodyFile` or `body-file` | Generated JMeter streams literal file bytes for POST, PUT, PATCH or DELETE when no inline body or uploads are set. GET ignores the file. Locust loads a local UTF-8 file when body is absent. Gatling reads a file only with `modules.gatling.miniperfReadBodyFiles: true`. |
| `uploadFiles` or `upload-files` | JMeter list of local `path`, form `param` and optional `mimeType` or `mime-type`. POST requires a name for each file and allows form fields. PUT uses only the first file with no name. Overrides `bodyFile`. |
| `contentEncoding` or `content-encoding` | Character encoding on a JMeter HTTP scenario or request. The request wins. Form fields default to UTF-8. |
| `protocol` | On a JMeter HTTP request, omit this or use `http` or `https`. The resolved URL supplies the scheme. `http` accepts HTTPS URLs without downgrading them. `https` rejects a plain HTTP URL. |
| `timeout`, `think-time`, `follow-redirects` | Override applicable scenario defaults for JMeter and Locust. Gatling supports per-request think time and redirects. |
| `keepalive` | Generated JMeter HTTP request override. |
| `assert` | Locust supports a list of checks using `subject`, `contains`, `not` and `regexp` on body, headers or HTTP code. Local Gatling without `loadSource` supports body and HTTP code. Local generated JMeter HTTP supports the checks below. |
| `extractBoundary` or `extract-boundary` | JMeter extracts text between two literal delimiters. See the example below. |
| `extract-regexp`, `extract-jsonpath`, `extract-css-jquery`, `extract-xpath` | JMeter response extractors. Map an output variable to an expression or detailed options. |

## JMeter forms and file uploads

Put these entries in a local JMeter scenario’s `requests` list. Set `defaultAddress` to an HTTPS server you control and place a public test file named `sample.bin` beside the workload.

```yaml
# A GET mapping becomes a query string.
- url: /search
  body: {q: "red & blue"}
- url: /orders
  method: POST
  body:  # UTF-8 application/x-www-form-urlencoded
    book title: "Café + A&B"
    page: 2
    note: ""
- url: /upload
  method: POST
  protocol: https  # Reject a plain HTTP target.
  headers: {Content-Type: application/octet-stream}
  bodyFile: sample.bin  # Send the file bytes unchanged.
```

Form names are literal and nonempty. Use one string, finite number or boolean per field. For example, the search request sends `/search?q=red+%26+blue`. An inline `body` mapping or string, even `""`, takes precedence over `bodyFile`.

For a file POST, omit `body` and use a literal path to an existing regular file. MiniPerf tries the project directory and then the configured search paths. JMeter streams the complete file without evaluating expressions inside it. Multipart fields and dynamic file paths are unsupported. Review paths before running converted plans.

## Generated JMeter HTTP assertions

Put `assert` on an individual request. JMeter evaluates every entry against that request’s response. A string entry searches the body as a regular expression.

```yaml
# One entry in scenarios.books.requests
- url: http://127.0.0.1:8787/?item=atlas
  label: Find atlas
  assert:
    - subject: http-code
      contains: 200
    - subject: headers
      contains: 'Content-Type: text/html'
      regexp: false
    - contains: ['<h1>Books</h1>', 'atlas']  # Both must appear.
      regexp: false
    - contains: 'out of stock'
      not: true
```

| Check key | Meaning |
| --- | --- |
| `subject` | `body` by default, `headers` for response headers or `http-code` for the HTTP status. |
| `contains` | Required. A nonempty string, finite number or nonempty list of either. Numbers become text. Each pattern must match. |
| `regexp` | Defaults to true for JMeter regular expression searches. Set false for literal substring searches. Use `'^200$'` for an exact code. |
| `whole` | Defaults to false. Set true to match the entire subject. For literal equality use `{subject: http-code, contains: 200, whole: true, regexp: false}`. |
| `not` | Defaults to false. With true, none of the listed patterns may match. |
| `assumeSuccess` or `assume-success` | Defaults to false. When enabled on any entry, clear the HTTP failure once before evaluating all checks. Pair it with an explicit status such as `{subject: http-code, contains: '^404$', assumeSuccess: true}`. |

The [runnable example](examples-load-lab-jmeter-assertions-yaml.html) adds a `passfail` rule to fail the run on a failed sample. Ordinary mismatch summaries use the subject instead of printing matched values. The generated plan and captured exchanges may still contain private data.

Frozen load bundles reject this request field. Portable JMeter API `steps` support an explicit `request.status` for exact status checks. They do not carry this body or header assertion list.

## Transactions, control flow and data

A transaction has a name and a nonempty `do` list. JMeter creates a transaction controller. Generated k6 and Locust walk its nested requests in order and report individual requests. The following JMeter overlay expects `/items` to return a JSON object with an `id`.

```yaml
# part of a file
scenarios:
  catalog:
    ~requests:  # Replace the earlier pair of requests.
      - transaction: Read item
        includeTimers: false
        do:
          - url: /items
            extract-jsonpath:
              itemId: {jsonpath: "$.id", match-no: 1}
          - url: "/items/${itemId}"  # Resolved by this JMeter thread.
            label: Item details
```

| Generated JMeter entry | Behavior |
| --- | --- |
| `transaction`, `do` | Optional `includeTimers` defaults false. `forceParentSample` overrides the scenario setting. |
| `if`, `then`, `else` | JMeter condition with a required then list and optional else list. |
| `loop`, `do` | Repeat a count, variable or `forever`. Bound indefinite loops with a duration. |
| `while`, `do` | Repeat while a native condition holds. |
| `once` | List of setup requests. At the top level, each JMeter thread runs the list on its first iteration. |
| `action`, `target` | Use `pause` with `pauseDuration` or `pause-duration`, for example `250ms`. Use `continue` to skip to the next iteration, `stop` to finish gracefully or `stop-now` to request an immediate stop. The default target is `current-thread`. Use `all-threads` for a test-wide stop. |
| `foreach`, `do` | Use `item in items` to iterate indexed variables such as `items_1`. |
| `include-scenario` | Invoke another named scenario. Recursive references fail. The root supplies global headers and thread variables. |
| `set-variables` | Assign a scalar mapping to the current thread. Right-hand sides are read before any values change. |

### Extract matches for a later request

For a response containing `sku=a;sku=b;`, this JMeter request list reads both values and then requests `/items/a` and `/items/b` in the same thread.

```yaml
- url: /source
  extractBoundary:
    sku:
      left: "sku="
      right: ";"
      matchNo: -1  # Store sku_1, sku_2 and any further matches.
- foreach: item in sku
  do:
    - url: "/items/${item}"  # Use one extracted value per request.
```

Boundary extraction requires nonempty `left` and `right`. The default `subject` is `body`. Other subjects are `body-unescaped`, `body-as-document`, `response-headers`, `request-headers`, `url`, `code` and `message`. Use `matchNo: 1` for the first match (default), `0` for a random match or `-1` for all. To read a thread variable use `scope: variable` with `fromVariable: source`. Use `default: ""` with `defaultEmpty: true` to clear the variable on a miss.

For JMeter extractors, `default` falls back to `NOT_FOUND`. Regex uses `regexp`, default capture group 1 and `match-no: 1`. JSONPath uses `jsonpath` and defaults to match 0. CSS uses `expression`, optional `attribute` and match 0. XPath uses `xpath` and match -1. Specify match 1 for the first result. With `scope: variable`, supply `from-variable`.

### CSV input

For JMeter CSV, use `dataSources` entries with `path`, optional `delimiter`, comma-separated `variableNames`, `quoted`, `loop` and `randomOrder`. Without explicit names the first row supplies them. A shared cursor allocates one row per thread iteration. Looping defaults on for load mode and off for functional mode. With `loop: false`, an exhausted file can stop a thread before its iteration budget. Random order needs the native plugin.

## JMeter terminal requests

Register `modules.jmeter.protocolHandlers: {rte: rte}` explicitly and use `executor: jmeter`. Set `protocol: rte` on the scenario. The [loopback walkthrough](docs-jmeter-protocols.html#jmeter-terminal-sessions) uses the installed CLI with synthetic screens.

| Location | Field | Usage |
| --- | --- | --- |
| Scenario | `rteServer` | Host and port, for example `127.0.0.1:2323`. |
| Scenario | `rteProtocol`, `rteConfig` | Required protocol name and connection settings. |
| `rteConfig` | `terminalType` or `terminal-type` | Required model. Local fixture pairs are `VT420` with `VT420-7`, `TN3270` with `IBM-3278-M2` and `TN5250` with `IBM-3179-2`. |
| `rteConfig` | `ssl` | Required. The sampler accepts `NONE`, `TLS` and legacy `SSLV3`. These local fixtures use `NONE` for plaintext. They do not exercise TLS. |
| `rteConfig` | `connectionTimeout` or `connection-timeout` | Optional connection deadline, for example `4s`. |
| Request | `rteAction` or `rte-action` | Required. Use `CONNECT`, `SEND_INPUT` and `DISCONNECT` in order. Give each action a distinct sample `label`. |
| Request | `label`, `url` | The sample name comes from `label`. Local JMX generation falls back to `url` and then `None`. Portable requests require a label. |
| Request | `attentionKey` or `attention-key` | For ENTER alone use `attentionKey: ENTER`. Omit `fields` or pass `[]`. For text input use a list such as `[{row: 4, column: 5, text: demo}]`. |
| Request | `fields` | Optional input list. Each entry supplies text and exactly one address using coordinates, a label or a tab count. |
| Request | `waitFor` or `wait-for` | Optional screen check, for example `{text: {regex: READY, timeout: 2s}}`. A timeout fails that sample. |
| `waitFor` | `text` | Match a screen expression. |
| `waitFor.text` | `regex`, `timeout` | Screen expression and maximum wait duration. Both are required for a portable text wait. |

Use camelCase or kebab-case once per key. The loopback sessions exercise ENTER and text waits. Local JMX generation also accepts these options. Keep them out of the portable profile.

| Location | Field | Usage |
| --- | --- | --- |
| `fields` | `text` | Enter a string or number at the chosen address. |
| `fields` | `row`, `column` | Supply both coordinates as nonnegative integers. |
| `fields` | `label` | Address the field by its label instead of coordinates. |
| `fields` | `tabs` | Address the field by a nonnegative tab count. Zero is valid. |
| `waitFor` | `sync` | Wait for synchronization up to a duration, for example `1m`. |
| `waitFor` | `cursor` | Wait for the cursor to reach a row and column. Use `"4,5"` or `{position: "4,5", timeout: 3s}`. |
| `waitFor.cursor` | `position`, `timeout` | In a mapping, give the required row and column as a comma-separated string and optionally limit the wait duration. |
| `waitFor` | `silent` | Wait for a quiet interval. Use a duration or a mapping with `stableTime`. |
| `waitFor.silent` | `stableTime` or `stable-time` | Duration without changes, for example `500ms`. |
| `waitFor.silent` | `timeout` | Optional maximum wait duration, for example `2s`. |
| `waitFor.text` | `searchArea` or `search-area` | Four coordinates in top, left, bottom, right order. |
| Request | `extractCursorPosition` or `extract-cursor-position` | Supply a `varname` prefix for the cursor coordinates. |
| Request | `extractFieldPosition` or `extract-field-position` | Supply a `varname` prefix and the following two fields. |
| `extractCursorPosition` | `varname` | Required prefix for the cursor position variables. |
| `extractFieldPosition` | `varname` | Required prefix for the field position variables. |
| `extractFieldPosition` | `basePosition` or `base-position` | Starting row and column, for example `"4,5"`. |
| `extractFieldPosition` | `fieldOffset` or `field-offset` | Offset from the starting position. |
| `extractXpath` result | `validateXml`, `ignoreWhitespace` | Optional booleans. Validation defaults to false and ignoring whitespace defaults to true. |
| `extractXpath` result | `useNamespaces`, `useTolerantParser` | Optional booleans, both false by default. |

### Portable terminal profile

Alongside `execution` and `scenarios` the root must contain exactly `modules: {jmeter: {protocolHandlers: {rte: rte}}}`. The alias `protocol-handlers` also works. Set positive integer concurrency and iterations. Omit `files`, `env` and `loadSource` for terminal executions. Use static values throughout.

| Field | Portable limits |
| --- | --- |
| `rteServer` | DNS hostname or IPv4 address followed by a colon and port 1–65535. |
| `rteConfig` | Include `ssl` (`NONE` or `TLS`) and `terminalType`. The only optional setting is `connectionTimeout`. |
| `terminalType` | VT420 accepts `VT420-7`. TN3270 accepts `IBM-3278-M2` through `IBM-3278-M5`, each with optional `-E`. TN5250 accepts `IBM-3179-2` or `IBM-3477-FC`. The fixture table above shows the models exercised locally. |
| `requests` | One CONNECT, one or more SEND_INPUT actions with `attentionKey: ENTER`, then one DISCONNECT. Omit `fields` or pass `[]` for each ENTER. Give each action a nonblank label of at most 256 characters without control characters. |
| `waitFor.text` | Optional on CONNECT and SEND_INPUT. Include both `regex` and `timeout`. The screen text must be 1–256 literal letters, numbers, spaces or characters from `_:/-`. |
| Timeouts | A positive integer followed by `ms`, `s` or `m`, up to five minutes. Examples include `300ms` and `4s`. |

Exclude other waits, extractors, scripts and failed-exchange capture. [Pack and inspect](../../docs/jmeter-protocols.md#package-a-jmeter-terminal-session) the frozen revision and verify `plan.jmeterRte: true` before registration on a compatible MaxoPerf deployment.

## CSV input for generated request lists

For generated k6, Gatling with `loadSource: yaml` or Locust, use scenario `dataSources: [books.csv]` or `data-sources: [books.csv]` beside `requests`. Each worker selects a zero-based row index using `(offset + i) % rowCount`. The engine determines when `i` advances.

| Field | Rules |
| --- | --- |
| File | One regular `.csv` file beside the YAML. UTF-8 with an optional BOM, comma separator, equal row widths. Skip blank lines. Local file limit 16 MiB. |
| Size | 1–100,000 data rows. At most 1,000,000 cells including the header. |
| Headers | Unique case-sensitive ASCII identifiers. Start with a letter or underscore, then use letters, digits or underscores. Exclude private names such as `email`, `phone` and `auth`, plus `constructor`, `prototype` and `__proto__`. |
| URL | Use at least one column and keep all query names public. Each reference must fill a whole query value, for example `/search?q=${csv.title}` under `defaultAddress`. Match header case exactly. MiniPerf encodes raw cells. Keep references out of paths, query names, labels, headers and bodies. |
| Local offset | `dataOffset` or `data-offset` accepts a nonnegative safe integer. Omit both for timed Gatling and when packing a portable project. |
| Restrictions | Local CSV runs disable failed-exchange capture and retain request observations. Managed runs reject `captureErrorBodies: true`. Omit recording proxies. Keep the CSV public. The package includes the entire file. |

### CSV input for generated k6 requests

Use `loadSource: yaml` on the execution, plus positive integer `concurrency` and `iterations`. Leave out `files`, durations, ramp, throughput, live control, cohort control and `modules.k6.cmdline`. Clear native scheduling variables such as `K6_ITERATIONS`. MiniPerf removes `K6_*` environment settings from the CSV runner. Users on each worker share a budget of `concurrency × iterations`. Here `i` is the worker’s iteration number starting at zero. Every request in one iteration uses the same row. Managed offsets count preceding workers’ iterations. See the [two-request example](guide-k6.html#use-one-csv-row-per-k6-iteration).

### CSV input for generated Gatling requests

Set `loadSource: yaml` (alias `load-source: yaml`), `concurrency` and either `iterations` or a [time budget](#timed-locust-and-gatling-packages). Keep default module settings. Omit scripts, `files`, throughput, live control and native feeder expressions. All requests in an iteration share a row. Here `i` counts iterations from zero across users on a worker. With fixed iterations the managed offset is the number of users assigned to earlier workers times the iteration count. Timed workers start at offset zero. Omit `dataOffset` when packing and verify `plan.gatlingCsv: true` in the frozen inspection. See [one and two workers](guide-gatling.html#pack-a-generated-gatling-request-list).

### CSV input for generated Locust requests

Omit Locust master mode. Here `i` counts client requests across all users on a worker, starting at zero. Each request consumes one row, even if it uses several columns. With fixed iterations, managed offsets count preceding workers’ request budgets. [Timed workers](#timed-locust-and-gatling-packages) start at offset zero. See the [catalog walkthrough](guide-locust.html#search-a-catalog-with-one-csv-row-per-request).

## Portable JMeter API projects

Use `miniperf compile reviewed.yaml --executor jmeter --portable --output load-jmeter` or the SDK function `compilePortableJmeter(yaml)`. The sole output is `load.yaml`. It carries the deterministic HTTP steps, including indexed string extraction such as `$.orders[0].id` and query reuse on the same origin. Edit the reviewed source and regenerate the workload. The execution row needs exactly `executor: jmeter`, `scenario` and positive integer `concurrency` and `iterations`. Runtime AI checks require the [standard native export](guide-native-api.html) with its bridge.

Preview the file list and revision with `miniperf project pack load-jmeter/load.yaml --json`. Use a compatible MaxoPerf deployment and worker image for [managed execution](guide-cloud-scale.html). Keep direct JMeter exports such as `main.jmx` and `correlation.groovy` separate from the portable workload.

## Portable Locust API projects

Use `miniperf compile reviewed.yaml --executor locust --portable --output load-locust` or `compilePortableLocust(yaml)`. The single `load.yaml` uses the same deterministic `steps` as portable JMeter. The execution row contains `executor: locust`, `scenario` and positive integer `concurrency` and `iterations`. Keep timing, throughput, live control, execution environment and native command-line overrides out of this fixed schedule. Omit Locust master and worker flags. Each worker generates its own Python files. Review `miniperf project pack load-locust/load.yaml --json` before transfer.

## Portable Gatling API projects

Use `miniperf compile reviewed.yaml --executor gatling --portable --output load-gatling` or `compilePortableGatling(yaml)`. The single `load.yaml` contains a scenario with resolved HTTP `steps`. The execution row contains `executor: gatling`, `scenario` and positive integer `concurrency` and `iterations`. Keep the default module settings and avoid schedule or execution environment overrides. Local execution generates Java and requires a trusted JDK, ready Maven executable and populated offline repository. See the [portable Gatling example](guide-portable-export.html#package-the-same-test-for-gatling).

## Module and setting fields

Every key below has two spellings. Write either `ramp-up` or `rampUp`. Setting both in one mapping is rejected before traffic starts. Names you choose, header names, environment variables, request bodies and plugin options are never converted.

### Run, service and reporter settings

| Field | Where | Meaning |
| --- | --- | --- |
| `plugin-timeout` | `settings` | How long an executor, reader or provisioner plugin check may take. Default `60s`. |
| `simple-output`, `smart-output` | `proxy2jmx` | Project-relative paths for the two scripts the recorder writes. The paths must differ. |
| `recorder` | `proxy2jmx` | Name or ID of an existing MaxoPerf proxy recorder. Without it one is created. |
| `private-datacenter` | `proxy2jmx` | Selects the private datacenter for a new recorder when more than one can host it. |
| `exposure` | `proxy2jmx` | Recorder exposure for a new recorder. Defaults to `gateway` when the site has one, otherwise `direct`. |
| `start-timeout` | `proxy2jmx` | How long to wait for the recorder to start. Default `300s`. |
| `reveal` | `proxy2jmx` | `true` records masked values such as `Authorization`. Needs workspace admin and is audited. |

### MaxoPerf cloud settings

These go under `modules.cloud` or `modules.maxoperf`.

| Field | Meaning |
| --- | --- |
| `default-location` | Location used when an execution names none. |
| `prepare-only` | `true` checks the account and project, then stops without running. |
| `dump-locations` | `true` lists the available locations without running. |
| `launch-existing-test` | `true` runs the saved MaxoPerf test. The local workload is not uploaded. |
| `delete-test-files` | `false` keeps remote files that a local run no longer has. |
| `public-report` | `true` creates a public report link that expires after one month. |
| `upload-artifacts` | Not supported. Only results are uploaded, and `true` prints a warning. |
| `report-name` | Names the stored local results as `NAME-results`. Also written `reportName`. |
| `generate-failed-transactions` | `true` writes `failed_transactions.json` to the artifacts of a local run. Also written `generateFailedTransactions`. |
| `upload-evidence` | `true` attaches redacted failure samples to the stored report and needs an API key. Also written `uploadEvidence`. |
| `data-address`, `test-type` | Accepted from older files and ignored with a message. |
| `cloud-mode`, `dedicated-ips`, `send-report-email`, `session-id`, `master-id`, `calibration-id`, `calibration-step-id` | No MaxoPerf counterpart. Rejected, because ignoring them would change what runs remotely. |

### Executor module settings

These go under `modules.<executor>`. `remote-*` stands for `remote-jmeter`, `remote-junit`, `remote-playwright`, `remote-pytest` and `remote-selenium`.

| Field | Executors | Meaning |
| --- | --- | --- |
| `cache-dir` | Managed tools | Directory for downloaded tools. |
| `downloads-disabled` | Managed tools | `true` refuses to download and uses only what is installed. |
| `java-path` | `jmeter` | Java executable to use. |
| `python-path` | `locust`, `molotov` | Python executable used to build the run environment. |
| `auto-install` | `locust`, `molotov` | Install the engine into a temporary environment on Linux, macOS and Windows. Default `true`; `false` requires an installed engine. |
| `disable-native-api` | `k6` | `true` turns off the k6 control API that live reporting reads. |
| `miniperf-read-body-files` | `gatling` | Boolean, default false. Enable only to [read request body files](../../docs/gatling-generated.md) from a trusted project. |
| `java-home` | `gatling` | Java installation. `MINIPERF_GATLING_JAVA_HOME` is the fallback. |
| `maven-repository` | `gatling` | Repository for Gatling libraries. Not accepted with Gatling 3.9.5. |
| `additional-classpath` | `gatling`, `junit`, `testng` | Extra JARs and class directories. |
| `bridgeToken` or `bridge-token` | `remote-*` | Token for the remote worker bridge. Keep it in the environment. |
| `orphan-timeout` | `remote-*` | A worker that hears nothing from this CLI for this long stops and removes its run. Whole seconds, default `120s`. |
| `remote-os` | `remote-*` | Only `linux` is accepted. `REMOTE_OS` is the fallback. |
| `chromeBinary`, `driverPath` | `selenium` | Chrome executable and its driver. |
| `firefoxBinary`, `geckodriverPath` | `selenium` | Firefox executable and its driver. |
| `remoteUrl`, `remoteCapabilities` | `selenium` | Run the generated test on an existing `http(s)` WebDriver server with these capabilities. Exclusive with `provider`. |
| `provider`, `credentialsRef` | `selenium` | Allocate a Sauce Labs or Appium session. See [cloud providers](../../docs/cloud-providers.md). |
| `noSandbox` | `selenium` | `true` starts the browser without its sandbox. Use only in a container that needs it. |
| `generate-flow-markers` | `selenium` | Adds markers that group generated steps into flows. |
| `skip-on-failure` | `selenium`, `apiritif` | Stop the rest of the scenario after a failed step. A scenario value wins. |
| `caseIsolation` | `playwright`, `mocha`, `pytest`, `selenium`, `apiritif` | `true` schedules each test case on its own. |
| `consoleJar` | `junit` | JUnit console launcher JAR. |
| `junit-version` | `junit` | `4` or `5`. |
| `testClass` | `junit`, `testng` | Class or `class#method` to run. |
| `testngClasspath` | `testng` | TestNG and its dependencies. |
| `autodetect-xml` | `testng` | Finds a `testng.xml` when none is named. Set `false` to disable. |
| `compile-target-java` | `junit`, `testng` | Java release for compiled sources. Default `1.8`. |
| `working-dir`, `jar-name` | `junit`, `testng` | Folder and JAR name for compiled sources. Defaults `classes` and `compiled.jar`. |
| `testFilter` | `nunit`, `xunit` | Test filter passed to the .NET runner. |

### Execution and scenario fields

| Field | Meaning |
| --- | --- |
| `load-segment` | The k6 part of a shared load that one worker runs, set when a load is split across workers. |
| `k6-version` | `1` or `2`, for a k6 execution. |
| `run-items` | JUnit class or `class#method` selectors. |
| `include-categories`, `exclude-categories` | JUnit tags to run or to skip. |
| `testng-xml` | Path to a TestNG suite file. |
| `rc-file` | Siege resource file. |
| `plugins-dir` | JMeter plugin directory, under `live-control` or `cohort-control`. |
| `test-case` | SoapUI test case to run from a project file. |
| `additional-args` | Extra pytest arguments. Needs whole-suite execution. |
| `console-jar` | JUnit console launcher for `remote-junit`. |
| `gatling-groups` | Groups replayed Gatling results. Needs a Gatling report. |
| `data-format-version` | Version of the replayed result format. |
| `duplicates` | `keep` or `skip` for repeated records in imported report shards. |
| `auto-assert-ok` | Apiritif scenario switch for the automatic success check. |
| `maxoperf-start-variable-names` | Selenium variables that receive values when a run starts. |
| `maxoperf-variables-lifetime` | Only `iteration` is accepted. |
| `maxoperf-sensitive-variables` | Selenium variable names whose values are treated as secret. |
| `maxoperf-auto-wait` | Selenium automatic wait in seconds. |

## Verify the effective run

Inspect the artifact directory printed at startup. The `merged` YAML and JSON dumps show the direct file and generated inputs. The `effective` dumps include configuration layers, aliases and overrides. Check the latest numbered dump for resolved paths and engine adjustments. When counts surprise you, check for appended execution entries, the chosen load source and inherited deadlines first.

```bash
miniperf -n -o cli.linter.lintAndExit=true catalog.yaml
miniperf project pack catalog.yaml --json
```

The isolated lint command uses the file's explicit executor. The pack command checks the narrower portable format for MaxoPerf and returns a revision and asset list. The catalog example packs successfully. A cloud worker resolves `127.0.0.1` on its own machine. Replace the loopback address with an authorized, reachable target and review the new revision and planned traffic before a cloud launch.

## Share a target across generated requests

For a portable JMeter, k6 or Locust request list, set `default-address` on the scenario to a lowercase HTTP or HTTPS origin with an optional port, such as `https://library.example:8443`. Leave off the trailing slash. Use paths like `/api/books` or absolute URLs on that same origin. Omit the setting for standalone absolute URLs and for portable script scenarios. See the [URL rules and loopback example](../guides/pack-requests.md#share-an-origin-across-requests).

## Built-in configuration

A normal CLI run loads the bundled module classes and CLI aliases before the machine, personal, and project configuration. The default executor is JMeter. Linux monitoring collects CPU, memory, network, disk, engine-loop and connection metrics. Use `-lint` to inspect the effective configuration in the artifact directory. Use `-n` to start with project inputs alone.

Local JMeter runs load four default properties into the JVM. The values for `jmeter.save.saveservice.autoflush`, `jmeter.save.saveservice.connect_time`, and `jmeterengine.force.system.exit` are `true`. The value for `summariser.name` is an empty string. Set these names as literal keys under `modules.jmeter.properties` to override them. The native adapter stages supported plugins selected by the workload or explicitly listed under `modules.jmeter.plugins`.
