# Monitor MiniPerf runs in MaxoPerf

A local health check answers whether your machine could reach the service at one point in time. A scheduled MaxoPerf test repeats an approved workload from managed runners. The run dashboard shows what those runners observed. To find out what happened inside the service, compare that dashboard with application performance monitoring (APM) data.

## Start with one local check

Install the [MiniPerf preview](#preview), unpack the [example projects](assets/miniperf-examples.zip) and start the [library server](../../examples/journey/server.mjs) from the directory containing `examples`.

```sh
node examples/journey/server.mjs
```

In another terminal in the same directory, run the [readiness check](../../examples/journey/retry.yaml).

```sh
miniperf run examples/journey/retry.yaml --output library-health --json
```

Expect `"users":1`, `"completed":1` and `"failed":0`. The request expects HTTP 200 from `/record`. It allows up to three attempts on selected temporary errors, so a passing iteration can include retries. The process ends after this check. Stop the server with Ctrl+C.

## Choose where the measurements come from

| Goal | Action | Where to look |
| --- | --- | --- |
| Share evidence from your machine | Preview `miniperf cloud upload-results` against the matching uploaded project revision. Review the report before applying the transfer. | **Local results** on the project shows the external summary. Uploading it starts no runners. |
| Measure from a managed location | [Register and launch a reviewed revision](#cloud) on a compatible MaxoPerf deployment. | Open the resulting run ID in MaxoPerf. |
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

## Schedule a recurring check

In the owning project, open the saved MiniPerf test and select **Schedules**. You need permission to run the test.

1. Under **New cron schedule**, enter a name, timezone and five-field expression. For example, `0 9 * * 1-5` runs at 09:00 on weekdays in the selected timezone.
2. Choose **Review schedule**. Check the upcoming times, approved revision, destinations, users and any runtime AI or MCP permissions. Each occurrence generates traffic and can incur charges.
3. If authorized, approve the recurring load and choose **Save schedule**. After the first scheduled time, check for a new run ID and samples from the expected location.

Use **Disable** to stop future launches. Create a new schedule to change timing or restart a disabled MiniPerf schedule. Review a new revision separately before scheduling it.

## Verify the alert path

**MaxoPerf currently stores workspace alert rules and maintenance windows without evaluating them.** A scheduled check can fail without opening a workspace incident. **Send test** checks the notification route. It does not exercise a threshold.

For active threshold alerts, use an evaluator in your monitoring system. First confirm that it receives the run metric or marker you intend to use. Test delivery to a designated test destination. For a recurring check, also monitor missing runs so a skipped launch cannot look like zero failures.
