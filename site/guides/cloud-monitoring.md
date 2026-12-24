# Monitor managed runs

A local health check answers whether your machine could reach the service at one point in time. A scheduled MaxoPerf test repeats an approved workload from managed runners. The run dashboard shows what those runners observed. To find out what happened inside the service, compare that dashboard with application performance monitoring (APM) data.

## Start with one local check

Install the [MiniPerf CLI](https://miniperf.io/library/guide-installation.html), unpack the [example projects](https://miniperf.io/assets/miniperf-examples.zip) and start the [library server](../../examples/api/journey/server.mjs) from the directory containing `examples`.

```sh
node examples/api/journey/server.mjs
```

In another terminal in the same directory, run the [readiness check](../../examples/api/journey/retry.yaml).

The file [`retry.yaml`](../../examples/api/journey/retry.yaml):

<!-- file: examples/api/journey/retry.yaml -->
```yaml
# Retry temporary service failures with a fixed limit
# The request expects HTTP 200 from /record. The retry block allows three attempts
# in total and waits 200 milliseconds between attempts for 429, 502, 503 or 504.
# Compare elapsed with Latency in the saved request rows. Only elapsed includes
# the delay between attempts. Latency sums the waits for response headers.
version: 1
name: Check the library
scenarios:
  ready:
    steps:
      - request:
          url: http://127.0.0.1:41417/record
          status: 200
          retry:
            attempts: 3
            delayMs: 200
            statuses: [429, 502, 503, 504]
```

```sh
miniperf run examples/api/journey/retry.yaml --output library-health --json
```

Expect `"users":1`, `"completed":1` and `"failed":0`. The request expects HTTP 200 from `/record`. It allows up to three attempts on selected temporary errors, so a passing iteration can include retries. The process ends after this check. Stop the server with Ctrl+C.

## Choose where the measurements come from

| Goal | Action | Where to look |
| --- | --- | --- |
| Share evidence from your machine | Preview `miniperf cloud upload-results` against the matching uploaded project revision. Review the report before applying the transfer. | **Local results** on the project shows the external summary. Uploading it starts no runners. |
| Measure from a managed location | [Register and launch a reviewed revision](https://miniperf.io/library/guide-launch.html) on a compatible MaxoPerf deployment. | Open the resulting run ID in MaxoPerf. |
| Check the service repeatedly | Create a schedule for the registered test after one successful managed run. | Check each scheduled run and its runner status. |

Before registering, replace the loopback URL with an authorized target reachable from your chosen location. On a cloud worker, `127.0.0.1` refers to that worker. Review the target, traffic budget, bindings and cost again after the change.

If you lose a launch response, check the original receipt before attempting another launch. In Bash, use the same review file, launch key, project name, HTTPS API origin, account and project as the original request. Keep the bearer token in `MAXOPERF_TOKEN`.

```bash
miniperf cloud status "$REVIEW_FILE" --key "$LAUNCH_KEY" \
  --origin "$MAXOPERF_ORIGIN" --account "$ACCOUNT_ID" \
  --project "$PROJECT_ID" --name "$PROJECT_NAME" \
  --token-env MAXOPERF_TOKEN --json
```

When `found` is true, use `runId` and `status` to locate the run. A missing receipt can mean the launch is still pending. Recheck with the same key. A fresh launch key can start another billable run.

## Build a dashboard you can compare across runs

1. Open **Overview** and check sample counts, errors and the selected time range. A single readiness check gives you a verdict. Use a larger sample before drawing conclusions about p95.
2. Open **Metrics**, edit the dashboard and use **Add chart** for latency p95, throughput and error rate. Keep the same scenario, label, location, time range and outcome filters across charts. Compare the same sample type each time. A transaction can include multiple requests.
3. Save a user template for yourself or a workspace template for your team if you have permission. Choose the saved layout under **Template** on the next run.
4. If latency rises, inspect **Request stats** and **Errors** for the affected label. Check **Runner status** for worker failures, CPU and memory pressure. A missing health reading means no sample was available. Runner CPU measures the machine generating traffic.

## Compare with service metrics

Ask a workspace admin to connect Datadog, New Relic or Dynatrace SaaS under **APM integrations** using workspace secrets. Test the connection, attach it to the saved test and choose the metrics, run markers or server queries you need. Check the query credential separately if you want to import server metrics.

Open **APM** on a new run to verify delivery and inspect imported series. If request tagging is enabled, check which MiniPerf HTTP or browser runners confirmed it. The service must also capture the trace context for you to find its traces. An APM delivery error can coexist with a passing test.

For example, if checkout p95 rises while throughput falls, compare the affected interval with runner health and a service latency query. A busy runner and a slow application call for different follow-up tests.

## Fail a managed run on queue lag

MaxoPerf can judge up to eight enabled workspace APM checks after the workers finish. Save the query and criterion on the same MaxoPerf test. The backend reads Datadog, Dynatrace or New Relic using the workspace connection. Keep credentials out of the MiniPerf project. Local MiniPerf `services.monitoring` checks, replay files and request tracing are independent of this evaluation.

Use a disposable test for this example. The two request bodies below use YAML for comments. Send each as JSON with bearer authentication and `X-Account-Id`. On an existing test, first read both resources with GET and preserve the other attachments, queries and criteria, including existing criterion IDs. The writes replace their respective lists.

1. As a test editor, attach a Datadog connection with an API key and a query application key. Adding or changing a raw query also requires workspace admin access. Replace the sample integration ID and use a metric that reports milliseconds. Send `PUT /v1/tests/{testId}/apm`.

```yaml
attachments:
  - integrationId: wapm-012345abcd  # Use the connection in this test's workspace.
    sendMetrics: false
    sendMarkers: false
    tagRequests: false
    traceSamplePercent: 0
    queries:
      - key: queue_lag              # Unique within this attachment.
        label: Queue lag
        unit: ms                    # Declare the actual provider unit.
        query: 'max:queue.lag{queue:orders}'
```

2. Save the rule with `PATCH /v1/tests/{testId}`. The server assigns the new criterion ID. The signal ID is the saved query key, with 1–40 lowercase letters, digits or underscores.

```yaml
failureCriteria:
  - enabled: true
    signalKind: apm
    subject: apm-metric
    apmIntegrationId: wapm-012345abcd  # Match the attachment above.
    apmSignalId: queue_lag
    label: ANY                        # No request-label filtering.
    scope: { kind: global }
    evaluator: global-backend
    endOnly: true
    logic: null
    windowSeconds: null
    condition: '>'                    # Breach strictly above one second.
    threshold: 1000
    unit: ms
    action: continue                  # Evaluate after all workers stop.
    cooldownSeconds: 0
    severity: error
    status: failed
```

[Launch the reviewed MiniPerf test](https://miniperf.io/library/guide-launch.html). Admission checks the saved binding again and freezes the resolved query and workspace secret references. A missing or ambiguous attachment, missing query or incompatible unit blocks launch. Subsequent edits cannot retarget this run. The backend resolves the credentials and checks the destination when it reads the provider.

Attach each provider at most once and keep each attachment to ten queries. New Relic needs an account ID and query key. Dynatrace uses the query token when configured and otherwise uses its ingest token. Legacy UUID signal bindings, warning-only rules, early stops, rolling checks and per-scenario filters are unsupported for these managed APM checks.

| Saved query unit | Criterion unit | Interpretation |
| --- | --- | --- |
| `s`, `ms`, `us` | `s`, `ms` | Datadog and New Relic latency presets use seconds. Dynatrace uses microseconds. |
| `bytes`, `B`, `kB`, `MB` | `B`, `kB`, `MB` | Each size step uses 1,024. |
| `%`, `percent`, `percentage` | `%` | Supply percentage points. Convert ratios in the query. |
| `req/s`, `rps` | `req/s`, `rps` | Requests per second. |
| Empty string or `count` | `null` | Compare the raw number. |

The backend reads the frozen query directly for the interval from run start through the last worker stop, including both endpoints. Rules sharing a query reuse one read per evaluation attempt. The check compares all series and timestamps in the criterion unit. It uses the maximum for `>` and `>=`, the minimum for `<` and `<=`, and the first point that meets the failure condition for `=`, `==` or `!=`. Values are equal when the absolute difference is below `1e-9`. A single point outside that tolerance breaches `!=`.

For this example, 999 and 1,000 ms pass. One 1,001 ms point produces `breached` and a combined breach event. **Missing evidence fails an otherwise successful run.** An empty result, expired credentials, timeout, detected partial response, duplicate series/timestamp pair or out-of-window point produces `no-data` with zero matched samples and no fabricated breach event. Check the criterion in the run details and the executive summary. Only `ok` satisfies the rule. An unsettled check at the deadline also prevents a pass.

Keep the run interval positive and at most 24 hours. The read budget is at most 15 seconds, bounded by the remaining settlement time. Each query allows up to 2 MiB of decoded responses across pages and polls, 50,000 points and 1,024 series. Exceeding these limits makes evidence unavailable.

## Schedule a recurring check

In the owning project, open the saved MiniPerf test and select **Schedules**. You need permission to run the test.

1. Under **New cron schedule**, enter a name, timezone and five-field expression. For example, `0 9 * * 1-5` runs at 09:00 on weekdays in the selected timezone.
2. Choose **Review schedule**. Check the upcoming times, approved revision, destinations, users and any runtime AI or MCP permissions. Each occurrence generates traffic and can incur charges.
3. If authorized, approve the recurring load and choose **Save schedule**. After the first scheduled time, check for a new run ID and samples from the expected location.

Use **Disable** to stop future launches. Create a new schedule to change timing or restart a disabled MiniPerf schedule. Review a new revision separately before scheduling it.

## Verify the alert path

**MaxoPerf currently stores workspace alert rules and maintenance windows without evaluating them.** A scheduled check can fail without opening a workspace incident. **Send test** checks the notification route. It does not exercise a threshold.

For active threshold alerts, use an evaluator in your monitoring system. First confirm that it receives the run metric or marker you intend to use. Test delivery to a designated test destination. For a recurring check, also monitor missing runs so a skipped launch cannot look like zero failures.

## Judge a workspace APM query on MaxoPerf

With `provisioning: maxoperf`, a monitoring service can reference a connection of your MaxoPerf workspace and one of its queries instead of holding credentials. MiniPerf attaches the connection to the saved test, writes one end-of-run `failureCriteria` row per criterion and does not upload the reference. Each reference needs a numeric `above`, `below`, `at-least` or `at-most` criterion with `when: end`. MaxoPerf resolves the pair against the run's own workspace at admission. Local runs reject `workspace`. If the test already has attachments this upload would replace, MiniPerf stops and names the connection.

```yaml
services:
  - module: monitoring
    workspace:
      - label: api
        metric: p95
        integration: wapm-0123456789
        query: {key: latency, preset: latency_p95, service: checkout}
    criteria:
      - {source: api, metric: p95, above: 800, when: end}
```
