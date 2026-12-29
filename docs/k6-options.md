# k6 settings and metrics

Schedules, CSV input and measured values for k6 scripts and generated k6 requests. To run your first script, follow [Run k6 scripts](../site/guides/k6.md).

## Choose the k6 schedule

For a native k6 project, decide where to define the workload. Use `load-source: script` to keep scenarios, arrival rates and stages in JavaScript. This works even if the script imports its options. Save this project as `load.yaml` beside `work.js` and run `miniperf load.yaml` with k6 on your path. To run a script without YAML, use `miniperf run work.js`: the script's `options` apply.

```yaml
execution:
  - executor: k6
    scenario: checkout
    load-source: script
scenarios:
  checkout:
    script: work.js
```

```js
import http from 'k6/http';

export const options = {
  scenarios: {
    checkout: {executor: 'shared-iterations', vus: 2, iterations: 4}
  }
};

export default function () {
  http.get('http://127.0.0.1:8080/health');
}
```

Expect four requests in total. With script scheduling, remove execution-level load fields and native scheduling flags from `modules.k6.cmdline`. MiniPerf passes no load shortcuts. Native k6 configuration and environment variables still apply.

To take control from YAML, replace the execution block with this one. Expect twelve total iterations, with three virtual users sharing the work.

```yaml
execution:
  - executor: k6
    scenario: checkout
    load-source: yaml
    concurrency: 3
    iterations: 4
```

| YAML settings added to this execution | Native k6 arguments |
| --- | --- |
| None | `--vus 3 --iterations 12` |
| `hold-for: 5s` | `--vus 3 --duration 5s` |
| `ramp-up: 2s` and `hold-for: 5s` | `--stage 2s:3 --stage 3s:3` |

With either explicit load source, remove native schedule flags such as `--vus`, `--stage`, `--duration` and `--iterations` from `modules.k6.cmdline`. Conflicts stop preparation before traffic starts. For this adapter the hold includes the ramp. The local adapter ignores iterations on a timed run and rounds durations down to whole seconds. A [portable timed script](../site/guides/time-package.md#package-a-timed-native-k6-script) requires exact seconds and rejects an iteration count. A positive duration below one second or a negative second stage fails before launch. The run log prints the schedule arguments MiniPerf generates and warns about ignored or rounded settings. YAML `throughput` and `steps` have no native shortcut. Define those profiles in the script and select script scheduling.

For a native script with no `load-source`, a literal `externally-controlled` anywhere in the entry file, even in a comment, leaves scheduling to k6. Otherwise MiniPerf uses YAML shortcuts, defaulting to one iteration per configured virtual user.

**k6 browser.** A script that imports `k6/browser` needs its own `options.scenarios`, which k6 discards when it receives load flags. MiniPerf passes none, and a local run stops if the execution also sets `concurrency`, `iterations`, `hold-for`, `ramp-up`, `throughput`, `steps`, `live-control` or `load-source: yaml`. Managed runs use `loadSource: script` as described below.

**Scripts without `k6/http`.** Each completed iteration is reported as one transaction named after its scenario. A script that imports `k6/http` and sends no request fails.

**Script errors.** Uncaught exceptions and rejected promises fail the run even though k6 exits with code 0.

**Checks, custom, browser and protocol metrics.** Every metric other than `http_reqs`, `http_req_duration` and `http_req_failed` is kept in `engine-metrics.ldjson` in the run's artifact directory. Each line is one second of one metric and tag set with `count`, `sum`, `min`, `max`, `last`, `nonzero` and a value histogram (`hist`). System tags such as `url` are dropped, web vital page names lose credentials, query and fragment, and values are redacted like other result text. The value of a tag named like a secret, such as `token`, `password`, `apiKey` or `authorization`, is masked. A run keeps 100 metric names, 200 series and 8 user tags of 128 characters; the rest is folded into an `__other__` series or dropped with one warning. MiniPerf pass/fail criteria cover request results only and reject a k6 metric name as an unsupported subject. Use [k6 thresholds](https://grafana.com/docs/k6/latest/using-k6/thresholds/) for those metrics.

**k6 version.** Set `k6Version: "2"` (or `"1"`) on an execution to require that major version. MiniPerf uses `modules.k6.path`, then `MINIPERF_K6_V2_PATH` (or `MINIPERF_K6_V1_PATH`), then the usual k6 lookup, and stops before traffic if the version found has another major. It does not download a different major for you.

**Script output files.** k6 writes `handleSummary` and similar files relative to its working directory, which is the project directory. Set `MINIPERF_SCRIPT_OUTPUT_DIR` to collect them elsewhere.

**Split a script schedule.** With `loadSource: script`, `loadSegment: 2/3` runs the second of three equal [k6 execution segments](https://grafana.com/docs/k6/latest/using-k6/k6-options/reference/#execution-segment), so three machines share one schedule. A segment with no VUs or iterations, for example the second of three workers for a one-VU script, succeeds with no requests and reports that in a diagnostic.

**Managed workers** (`MAXOPERF_RUN_ID` set) run the YAML load unless the execution says `loadSource: script`; a portable v2 script always gets the YAML `per-vu-iterations` scenario in place of its own. A script with an `externally-controlled` scenario keeps that executor when the YAML sets `holdFor`: k6 starts it with the YAML's users and time, and live user changes and pauses work. k6 2 no longer has this executor. Load flags in `modules.k6.cmdline` stop the run before traffic starts. With `loadSource: script`, `concurrency` is the declared peak VUs of the whole run and `holdFor` its declared duration. Before launch MiniPerf reads the schedule with `k6 inspect`, refuses more VUs than `concurrency` or a schedule longer than `holdFor` plus 30 seconds of graceful stop, and runs exactly the inspected scenarios. An `externally-controlled` scenario needs a `duration` above 0, because without one it never ends. `setupTimeout` and `teardownTimeout` are lowered to at most `holdFor` and never above k6's 60-second default, and `K6_SETUP_TIMEOUT` and `K6_TEARDOWN_TIMEOUT` stop the run. Every worker keeps the same `concurrency` and gets its own `loadSegment`. A `k6/browser` script needs `loadSource: script`, and the worker must set `MINIPERF_ALLOW_K6_BROWSER=1` after authorizing browser use. Browser launch settings such as `K6_BROWSER_EXECUTABLE_PATH` and `K6_BROWSER_ARGS` pass from the worker environment to k6.

For [weighted inspection](../site/guides/plan-workers.md#preview-weighted-worker-groups), MiniPerf divides the users of each execution among groups, then among their workers. For example, a group of two workers sharing seven k6 users at three iterations each gets budgets of 12 and 9 iterations. A timed script keeps the full schedule on each worker. Group weights apply only to offline planning.

### Preserve per-user API repetitions

Use `miniperf compile reviewed.yaml --executor k6 --portable --output load` for a deterministic HTTP journey such as [`reviewed.yaml`](../site/guides/portable-export.md#package-a-deterministic-jmeter-test). Keep `main.js` with `load.yaml`. The generated v2 script uses k6's `per-vu-iterations` executor. A fast user cannot consume another user's remaining iterations. A managed worker receives only its assigned users. For example, two workers sharing three users with two iterations each execute four and two iterations respectively.

Change the reviewed source and compile again to adjust concurrency or iterations. Conflicting schedule flags or environment variables stop the run. The older portable v1 script retains its original shared iteration budget. This change applies only to exports from HTTP journeys. Ordinary k6 scripts and YAML request lists retain their own scheduling rules.

### Include CSV input with a portable k6 script

The [book lookup](../examples/engines/load-lab/k6.yaml) puts `files: [items.csv]` on its k6 execution alongside `iterations`. Keep the script and CSV beside the YAML. The [script](../examples/engines/load-lab/k6.js) uses `open('./items.csv')` to read the declared file. Each virtual user starts its own row sequence and each worker has the entire dataset. Plan for duplicate rows across users and workers.

For a portable native script, set positive integer `concurrency`. Choose one schedule.

- **Counted.** Set positive integer `iterations`. Use `loadSource: yaml` or omit the key.
- **Timed.** Set `loadSource: yaml`, remove `iterations` and provide `holdFor`. An optional `rampUp` uses part of that time. In the [timed book lookup](../site/guides/time-package.md#package-a-timed-native-k6-script), four users with a 6s hold and a 2s ramp produce `--stage 2s:4 --stage 4s:4`.

Keep `loadSource: script` for local runs. Only native k6 scripts accept `files` in portable load projects. See [package review and remote target checks](../site/guides/pack-requests.md#package-csv-inputs-for-k6-and-jmeter).

### Count generated k6 requests

For a scenario with `requests`, each k6 iteration runs the entire list in order. With three virtual users and four configured iterations, the finite workload depends on the execution's load source.

| Generated k6 execution | Shared iterations | Requests with two URLs and no redirects | Portable |
| --- | ---: | ---: | --- |
| `load-source: yaml` | 12 | 24 | Yes |
| Omitted `load-source` | 4 | 8 | No |

Existing local generated workloads keep their global iteration budget. Check the multiplier before adding `load-source: yaml` for packaging. k6 shares the total across virtual users, so a faster user can complete more iterations than a slower one. Reserve `load-source: script` for a native script. Try the [loopback example and worker preview](../site/guides/pack-requests.md#package-generated-k6-requests).

For generated requests, `load-source: yaml` requires explicit positive integers for both counts. Remove `hold-for`, `ramp-up`, `throughput`, `steps`, `live-control` and `cohort-control`. Clear competing native schedules in `modules.k6.cmdline` and the environment, including `K6_VUS`, `K6_ITERATIONS`, `K6_DURATION` and `K6_CONFIG`, before retrying.

### Reuse one CSV row across generated k6 requests

Start `node examples/engines/load-lab/server.mjs` from the repository root. In another terminal, save `lookup.yaml` beside [items.csv](../examples/engines/load-lab/items.csv) and run `miniperf -n lookup.yaml` from that directory.

```yaml
execution:
  - executor: k6
    scenario: books
    loadSource: yaml # Use a fixed iteration budget.
    concurrency: 1
    iterations: 2
scenarios:
  books:
    defaultAddress: http://127.0.0.1:8787
    dataSources: [items.csv]
    requests:
      - /?q=${csv.item}
      - /?item=${csv.item} # Same row as the search above.
```

Check the server log for two requests with `atlas`, then two with `novel`. Generated k6 selects a row once per iteration across the worker’s users. The index wraps after the last row. To start locally with `novel`, set `dataOffset: 1` beside `dataSources`. Remove the offset before [packing the project](../site/guides/pack-requests.md#package-generated-k6-requests).

Use one adjacent public CSV with unique ASCII identifier headers. Keep the placeholder as a whole query value and let MiniPerf encode the raw cell. Leave live control and failed response body capture off. For example, the raw cell `C++` arrives as `?q=C%2B%2B` and `Maps & Trails` arrives as `?q=Maps%20%26%20Trails`.

## k6 HTTP metrics

A nonzero k6 exit fails the run after MiniPerf drains observations. Look for the native exit code and artifact directory in the error message. A failed HTTP response can still appear in a successful process. Set thresholds or failure criteria to enforce your policy.

Two HTTP 200 responses can still end in a failed run. For example, a threshold of `http_req_failed: ['rate<0']` is impossible to satisfy. MiniPerf exits with 1 and reports native k6 exit 99 for that threshold breach. Native exit 108 indicates a script abort. Check whether it happened in an iteration, during initialization, in setup or in teardown.

When the managed worker supports native exit reporting, check the failed worker’s details in MaxoPerf. With multiple workers, an iteration abort or threshold breach can yield a warning while other workers finish. An abort outside an iteration or in an unknown phase is fatal. Older workers may show only exit 1. Check the MiniPerf log for the native code.

The live reader uses each native HTTP duration point’s status and expected-response tag. For example, an explicitly accepted 418 contributes to both `rc418` and `succ`. A native error or an unexpected response contributes to `fail`. A missing verdict stays unavailable.

A nonempty scenario tag on a completed request establishes at least one active VU. Setup and teardown requests normally carry an empty scenario tag and have a floor of zero. The reader takes the greater of that floor and the first periodic `vus` measurement available from the same process and UTC second. Each controlled worker has its own single-VU process. The configured VU ceiling and the `vus_max` gauge describe capacity.

For CSV replay, retain the native header and the default Unix-second timestamp format. Each `http_reqs` point counts once. Duration values in milliseconds can contribute only to requests with the same timestamp and full set of tags. Missing or conflicting timings stay unavailable. The readers buffer recent seconds for correlation. Live criteria can use the request floor when a periodic observation has yet to arrive. Batch byte metrics do not identify individual HTTP requests.
