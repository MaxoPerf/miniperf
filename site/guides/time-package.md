# Budget time for a packaged load test
<!-- navigation {"group":"cloud"} -->

A managed run needs a fixed end. Set the ramp, hold and drain so that every worker finishes inside the approved time.

## Package a timed native k6 script

Use a native `.js` file for a time-based load. This timed book lookup reuses the script and CSV above. Copy [k6.yaml](../../examples/engines/load-lab/k6.yaml) to `examples/engines/load-lab/timed.yaml` and replace its execution list with this one.

```yaml
execution:
  - executor: k6
    scenario: books
    loadSource: yaml
    concurrency: 4
    holdFor: 6s # Includes the ramp. Remove iterations entirely.
    rampUp: 2s
    files: [items.csv]
```

Use whole-second strings from `1s` to `864000s` for `holdFor`. The optional `rampUp` defaults to `0s` and cannot exceed either `86400s` or the hold. Keep the scenario to `script: k6.js`. Generated k6 request lists and portable HTTP exports still need iterations.

Pack from the directory containing `examples`. Replace `REVISION` with the full preview hash and choose a new output file.

Your `timed.yaml` looks like this:

<!-- file: timed.yaml -->
```yaml
execution:
  - executor: k6
    scenario: books
    loadSource: yaml # Required for a portable timed script.
    concurrency: 4
    holdFor: 6s # Total time. Omit iterations.
    rampUp: 2s  # Reach four readers, then hold for four more seconds.
    files: [items.csv]
scenarios:
  books:
    script: k6.js
```

```sh
miniperf project pack examples/engines/load-lab/timed.yaml --json
miniperf project pack examples/engines/load-lab/timed.yaml --revision REVISION --output timed.json
miniperf project inspect timed.json --revision REVISION --frozen --workers 2 --json
```

Expect `iterations: null` in the timed plan execution and `totalIterations: null` in each worker execution. Each worker gets two users, `durationMs: 6000` and `rampMs: 2000`. The ramp leaves four seconds at the target. Use observed results to count completed requests.

Before [registration](launch.md#register-and-launch-a-managed-revision), confirm timed k6 support on the target deployment. Check the script and all files, replace loopback with an authorized reachable target, then retest and repack. MaxoPerf placement allows up to 86,400 seconds **including overhead**. Leave time for startup and completion. Review the limit, user count and cost estimate before authorizing a launch.

## Time a portable HTTP request list

For JMeter, Locust or Gatling, choose an explicit executor and replace `iterations` with `holdFor`. Keep `concurrency`. Only Gatling in this group needs `loadSource: yaml`. Use whole seconds, for example `rampUp: 1s` and `holdFor: 3s`. Each worker runs the full four seconds. Check for `rampMs: 1000`, `durationMs: 4000` and `totalIterations: null` in the worker inspection.

Timed workers each cycle through their own copy of the CSV from row one. Use fixed iterations for predictable offsets. Gatling waits for the current request to finish at the deadline. Locust can cancel an active request per user. Budget extra time for setup and shutdown in the managed run limit. Use the [Gatling example](../../docs/gatling-generated.md#run-a-portable-request-list) to compare both schedules.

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
