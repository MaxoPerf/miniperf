# Run the same JMeter and k6 plan locally and on MaxoPerf

Start with five virtual users. JMeter runs the catalog request six times and k6 runs the purchase request four times. Both send a GET to `/record`. You can check the ten requests locally, inspect the split across workers and review exactly which files will leave your machine.

Use the [MiniPerf CLI](https://miniperf.io/library/guide-install.html), Java and Bash. Start from the MiniPerf checkout. The cloud steps require a compatible MaxoPerf deployment, project editor and test runner access, available quota and a worker image certified for distributed JMeter and k6 runs.

## Run the two executors together

Start the [library server](../../examples/api/journey/server.mjs) in one terminal.

```bash
node examples/api/journey/server.mjs
```

In another terminal, copy [group.yaml](../../examples/performance/mixed-load/group.yaml) and [purchase.js](../../examples/performance/mixed-load/purchase.js) into a fresh directory. Keep the two files together.

The file [`group.yaml`](../../examples/performance/mixed-load/group.yaml):

<!-- file: examples/performance/mixed-load/group.yaml -->
```yaml
# Split a mixed workload across two workers
# The catalog request uses three JMeter users. The purchase script uses two k6
# users. Both executions specify two iterations. The script reads TARGET from its
# environment.
execution:
  - scenario: catalog
    concurrency: 3
    iterations: 2
  - scenario: purchase
    executor: k6
    concurrency: 2
    iterations: 2
    env:
      TARGET: http://127.0.0.1:41417
scenarios:
  catalog:
    requests:
      - url: http://127.0.0.1:41417/record
        label: Browse
  purchase:
    script: purchase.js
reporting:
  - module: passfail
    criteria:
      - fail > 0%
```

```bash
set -euo pipefail
mkdir mixed
cp examples/performance/mixed-load/group.yaml mixed/group.yaml
cp examples/performance/mixed-load/purchase.js mixed/purchase.js
miniperf -n -o settings.defaultExecutor=jmeter \
  -o settings.artifactsDir=./local-results mixed/group.yaml
miniperf inspect ./local-results --plain
```

Look for `catalog (jmeter)` with six transactions, `purchase (k6)` with four and zero failures. The catalog row relies on the default executor. The `-n` flag skips system and user settings, so the command supplies JMeter explicitly. The k6 script reads `TARGET` from its execution row.

**Choose a destination before uploading.** Loopback reaches the machine running each executor. To run the same bytes in both places, use a test service you control that your machine and the managed workers can both reach. In `mixed/group.yaml`, change both occurrences of `http://127.0.0.1:41417` to that service's HTTPS origin. Keep `/record` on the catalog URL. Repeat the local command with a fresh results directory and check the service logs. Stop the local fixture with Ctrl+C.

For a service behind a firewall, see the guide to testing a private service. Named tunnel bindings are available to journeys. Portable load plans require directly reachable URLs.

## Check the exact file set and split

```bash
miniperf project pack mixed/group.yaml --json
```

Expect two assets, `group.yaml` and `purchase.js`. Check their contents for private data. Set `REVISION` to the full top-level revision hash, then inspect the frozen bundle. These commands start no traffic.

```bash
miniperf project pack mixed/group.yaml --revision "$REVISION" --output mixed.json
miniperf project inspect mixed.json --revision "$REVISION" --frozen --workers 2 --json
```

| Worker | JMeter users | k6 users | Total iterations |
| --- | ---: | ---: | ---: |
| 0 | 2 | 1 | 6 |
| 1 | 1 | 1 | 4 |

Each worker gets a share of each scenario. The smaller scenario has two users, so `--workers 3` fails. More workers divide the existing load. To increase the number of users, edit `concurrency` in the YAML, test again and review the new revision. JMeter loops twice per thread. k6 shares each worker's iteration budget across its users.

### Which other examples can I upload?

Try `miniperf project pack FILE.yaml --json` first. The same packaging check runs during `cloud push`. A failure here stops the upload before registration. A successful pack checks the file format and referenced assets. MaxoPerf still checks the worker image, placement and account limits.

The [load lab](../../examples/engines/load-lab/server.mjs) uses a separate YAML per executor. Keep the lab's local files intact.

| Lab file | What to change in a separate portable copy |
| --- | --- |
| [jmeter.yaml](../../examples/engines/load-lab/jmeter.yaml) | Keep the generated requests and `dataSources`. Change the loopback origin in the absolute URL and retain `?item=${item}`. Omit `defaultAddress` for this substitution. JMX and live control stay local. |
| [k6.yaml](../../examples/engines/load-lab/k6.yaml) | Keep `loadSource: yaml` and `files: [items.csv]` on the execution. Change the loopback URL inside [k6.js](../../examples/engines/load-lab/k6.js). Choose a service that returns the item ID in the HTML expected by the script. |
| [Generated k6 lookups](k6.md#use-one-csv-row-per-k6-iteration) | Keep `loadSource: yaml` on the execution and `dataSources: [books.csv]` on the scenario. Omit `dataOffset`. Managed workers advance one row per iteration. |
| [locust.yaml](../../examples/engines/load-lab/locust.yaml) | Replace the Python script and live timing with [generated requests](../../examples/performance/mixed-load/locust.yaml), concurrency and either iterations or a [time budget](#time-a-locust-or-gatling-request-list). For [CSV lookups](locust.md#search-a-catalog-with-one-csv-row-per-request), use `dataSources: [items.csv]` and `?item=${csv.item}`. Omit `dataOffset` and verify the Locust worker capability. |
| [Gatling](../../examples/engines/load-lab/gatling.yaml) | Use a [flat request list](gatling.md#pack-a-generated-gatling-request-list) with `loadSource: yaml`, concurrency, [a time budget](#time-a-locust-or-gatling-request-list) or iterations, `dataSources: [items.csv]` and `/?item=${csv.item}`. Remove local feeder settings, assertions, cache and think time options. Verify the worker supports Gatling CSV. |
| [Playwright](../../examples/engines/load-lab/playwright.yaml) and [Selenium](../../examples/engines/load-lab/selenium.yaml) | These executor scripts run locally. Reauthor supported browser or HTTP behavior as a native journey for managed replay. |

The JMeter and native k6 lab plans can be packed as supplied for offline inspection. Each uses one user, so inspect with `--workers 1`. The [data file](../../examples/engines/load-lab/items.csv) must sit beside the YAML. Each worker receives the complete file and reads it independently. With more than one worker, the same book can appear on each worker. The lab server listens only on loopback. Review the changed target and repack before uploading.

Use `execution` and `scenarios` at the root. A [JMeter terminal session](../../docs/journeys.md#package-a-jmeter-terminal-session) also requires exactly `modules: {jmeter: {protocolHandlers: {rte: rte}}}`. Keep local tool settings outside this file. Managed load plans cannot use runtime AI, workspace secret references, tunnel references or public environment bindings.

## Budget time for JMeter

Choose a time budget when you want to measure throughput over a period. Save this example as `timed.yaml`. One second of ramp followed by three seconds at the target gives **four seconds on every worker**. Allow extra time for JVM startup and results delivery when setting the MaxoPerf run limit.

<!-- file: timed.yaml -->
```yaml
execution:
  - executor: jmeter # Name the engine explicitly for timed requests
    scenario: catalog
    concurrency: 4 # Two users on each of two workers
    rampUp: 1s
    holdFor: 3s # Begins after ramp-up
scenarios:
  catalog:
    requests:
      - url: https://shop.example/books # Replace with an authorized target before running
        label: Books
```

These commands only read and package the plan. Copy the revision from the first command into both remaining commands.

```sh
miniperf project pack timed.yaml --json
miniperf project pack timed.yaml --revision REVISION --output timed.json --json
miniperf project inspect timed.json --revision REVISION --frozen --workers 2 --json
```

Check both workers for `durationMs: 4000`, `rampMs: 1000` and `totalIterations: null`. The duration limits the run. The server response time determines how many requests complete. To use CSV data, follow the [JMeter guide](jmeter.md#package-the-generated-requests) and enable recycling if the data should last for the whole run.

## Time a Locust or Gatling request list

Save `search.yaml` beside [items.csv](../../examples/engines/load-lab/items.csv). Use the same ramp plus hold as JMeter. Omit `iterations`. Start with explicit HTTP `requests`. Scripts and exported API `steps` cannot use this schedule.

<!-- file: search.yaml -->
```yaml
execution:
  - executor: locust # For Gatling use executor: gatling and uncomment the next line.
    # loadSource: yaml
    scenario: search
    concurrency: 4
    rampUp: 1s
    holdFor: 3s # Four seconds in total on each worker.
scenarios:
  search:
    dataSources: [items.csv] # Public data only. Each worker gets the entire file.
    requests:
      - url: http://127.0.0.1:8787/?item=${csv.item}
        label: Find book
```

Preview the package offline. Replace `REVISION` with the hash from the first command. Use a fresh archive name after switching engines.

```sh
miniperf project pack search.yaml --json
miniperf project pack search.yaml --revision REVISION --output search.json
miniperf project inspect search.json --revision REVISION --frozen --workers 2 --json
```

Expect two users per worker, `durationMs: 4000`, `rampMs: 1000` and `totalIterations: null`. Each worker starts with the first CSV row and cycles independently. [Locust](locust.md#search-a-catalog-with-one-csv-row-per-request) advances per request. [Gatling](gatling.md#pack-a-generated-gatling-request-list) advances per iteration and reuses the row throughout that iteration. For a single fixed URL, remove `dataSources` and replace `${csv.item}` with `atlas`.

Gatling stops starting requests at the shared deadline and waits for active requests to finish. Locust can cancel an active request per user. Compare completed samples with server arrivals when checking the final second.

Before a managed run, replace loopback with an authorized reachable target, repack and review the new revision. Confirm worker support for the engine, timing and CSV. Leave `dataOffset` and failed-exchange capture off for CSV.

## Budget time for a native k6 script

For a [timed k6 script](k6.md#run-a-timed-native-k6-script), use `loadSource: yaml` and `holdFor` without `iterations`. The ramp fits inside the hold. Two workers split the users and each runs the entire schedule. Check the duration and ramp in the frozen inspection. A timed workload has no fixed request budget.

MaxoPerf registration uses `--seconds` for the overall execution limit, at most 86,400 seconds. Leave room for startup, coordination and in-flight work to finish. A 24-hour hold leaves no margin. Longer holds can pack locally but cannot fit this managed limit.

Confirm that the target deployment and worker image support timed k6 scripts. Review the script, destination, worker count, time limit and estimated virtual user hours before approval. Obtain separate launch approval for the exact revision and placement. If the time limit is too short, change the schedule or registration and review it again.

## Upload and register without sending traffic

Set `MAXOPERF_ORIGIN` to the HTTPS API origin without a path. Supply `MAXOPERF_ACCOUNT_ID`, `MAXOPERF_PROJECT_ID` and a bearer token in `MAXOPERF_TOKEN` through your environment. Use a fresh project entry name. Keep the same Bash session for the remaining commands.

```bash
target=(--origin "$MAXOPERF_ORIGIN" --account "$MAXOPERF_ACCOUNT_ID"
        --project "$MAXOPERF_PROJECT_ID" --name mixed --token-env MAXOPERF_TOKEN)
miniperf cloud push mixed/group.yaml "${target[@]}" --json
```

Check the destination, `revision` and `base`. Only continue when the revision matches your inspected bundle and the base is `new`. For an existing entry review the changes with `miniperf cloud diff mixed/group.yaml "${target[@]}"` and use the preview's `--base "$BASE"` and `--base-sequence "$SEQUENCE"` instead of `--base new`.

```bash
miniperf cloud push mixed/group.yaml "${target[@]}" --apply --revision "$REVISION" --base new
save=(cloud register "${target[@]}" --revision "$REVISION" --region us-east-1
      --workers 2 --seconds 600 --key save-mixed-001 --output mixed.review.json)
miniperf "${save[@]}" --json
```

Check the region, two workers, 30-second synchronized start window and 600-second ceiling. Choose an available region and use fresh keys for each new registration and launch. To save the test, run the following command and keep its private review file outside the upload directory.

```bash
miniperf "${save[@]}" --apply
```

**For a weighted load**, use `--regions` in place of `--region` and `--workers`. Match the group order in [the frozen preview](k6.md#compare-weighted-worker-groups-offline). For example, an 11-user workload can use `--regions '[{"region":"us-east-1","count":2,"weight":2},{"region":"eu-west-1","count":1,"weight":1}]'` to allocate four, three and four users. Check every region, worker count and weight. A matching deployment must support all selected AWS regions. See [registration and SDK examples](../../docs/journeys.md#register-load-across-aws-regions).

If MaxoPerf exported a private placement file, use `--regions @regions.json` in the registration preview from the export directory. The file must contain the same JSON array, in order. Use a regular UTF-8 file up to 64 KiB with no symlinks or duplicate keys. Review the placement again if the file changes. Registration requires `--apply` and launch requires separate approval.

The MaxoPerf CLI can independently check the stored revision. Set `TEST_ID` to the registered test ID. Configure `MAXOPERF_API_KEY` for that CLI and use the same account and project.

```bash
export MAXOPERF_API_BASE="$MAXOPERF_ORIGIN"
maxoperf miniperf sources --project "$MAXOPERF_PROJECT_ID" --json
maxoperf miniperf review --project "$MAXOPERF_PROJECT_ID" --test "$TEST_ID" --json
```

## Approve one run

```bash
launch=(cloud run mixed.review.json "${target[@]}" --key run-mixed-001)
miniperf "${launch[@]}" --json
```

The preview reports `startsTest: false`. Check the destinations, revision and maximum spend. Five users for 600 seconds give an estimate of 0.8333 VU hours. Check account pricing separately. Set `CONFIRM` to this preview's `confirm` digest only after obtaining permission for the traffic and cost.

**The first command below starts billable load.** Use the second to recover a missing response. Keep the original key, review and destination. If `found` is false, check again before attempting another launch. A new key can duplicate traffic.

```bash
miniperf "${launch[@]}" --apply --authorize-load --confirm "$CONFIRM" --json
miniperf cloud status mixed.review.json "${target[@]}" --key run-mixed-001 --json
```

Open the returned run ID in MaxoPerf and compare counts, errors and latency with your local baseline. To stop early, preview cancellation. Review the run ID and set `STOP_CONFIRM` to the cancellation preview's own digest before applying.

```bash
stop=(cloud cancel mixed.review.json "${target[@]}" --key run-mixed-001 --mode graceful)
miniperf "${stop[@]}" --json
miniperf "${stop[@]}" --apply --confirm "$STOP_CONFIRM" --json
```

## Can I run 10 million concurrent users?

No. The current managed path cannot launch 10 million simultaneous virtual users. The example below estimates total request volume.

Distinguish total requests, requests per second and concurrent users. **A portable load plan accepts up to 100 execution rows and 10,000 concurrent users in total.** Each row requires positive integer concurrency. Use an iteration count except for timed [JMeter requests](#budget-time-for-jmeter), [Locust or Gatling requests](#time-a-locust-or-gatling-request-list) and [native k6 scripts](#budget-time-for-a-native-k6-script). Managed load registration supports one region or an ordered set of AWS regions and a 1 to 86,400 second execution limit. Worker count cannot exceed the smallest scenario’s concurrency. Plan quotas, active runs, per-worker limits and available capacity can lower these ceilings.

For one request per iteration, 600 JMeter users and 400 k6 users with 10,000 iterations each budget 10 million requests. That arithmetic gives no throughput guarantee. At a sustained 1,000 requests per second the workload would need about 2 hours 47 minutes, well beyond the example's ten-minute cap. Redirects, script branches, failures and time limits change the actual counts.

Start with a small approved run. Increase one dimension at a time. At each step compare completed requests with target logs, watch generator saturation and service errors, and stop at your agreed thresholds. Repack, register and approve each changed plan. Take the required rate, regions, duration, observed per-worker capacity and cost ceiling to MaxoPerf for capacity planning before committing to that target.
