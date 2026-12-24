# Scale a test on MaxoPerf

Start with five virtual users. JMeter runs the catalog request six times and k6 runs the purchase request four times. Both send a GET to `/record`. You can check the ten requests locally, inspect the split across workers and review exactly which files will leave your machine.

Use the [MiniPerf CLI](https://miniperf.io/library/guide-installation.html), Java and Bash. Start from the MiniPerf checkout. The cloud steps require a compatible MaxoPerf deployment, project editor and test runner access, available quota and a worker image certified for distributed JMeter and k6 runs.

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

Distinguish total requests, requests per second and concurrent users. **A portable load plan accepts up to 100 execution rows and 10,000 concurrent users in total.** Each row requires positive integer concurrency. Use an iteration count except for timed [JMeter requests](time-package.md#budget-time-for-jmeter), [Locust or Gatling requests](time-package.md#time-a-locust-or-gatling-request-list) and [native k6 scripts](time-package.md#budget-time-for-a-native-k6-script). Managed load registration supports one region or an ordered set of AWS regions and a 1 to 86,400 second execution limit. Worker count cannot exceed the smallest scenario’s concurrency. Plan quotas, active runs, per-worker limits and available capacity can lower these ceilings.

For one request per iteration, 600 JMeter users and 400 k6 users with 10,000 iterations each budget 10 million requests. That arithmetic gives no throughput guarantee. At a sustained 1,000 requests per second the workload would need about 2 hours 47 minutes, well beyond the example's ten-minute cap. Redirects, script branches, failures and time limits change the actual counts.

Start with a small approved run. Increase one dimension at a time. At each step compare completed requests with target logs, watch generator saturation and service errors, and stop at your agreed thresholds. Repack, register and approve each changed plan. Take the required rate, regions, duration, observed per-worker capacity and cost ceiling to MaxoPerf for capacity planning before committing to that target.
