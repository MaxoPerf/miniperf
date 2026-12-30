# Run a workload file on MaxoPerf

For one sample carried through push, secret binding, launch, console edit, pull, conflict and rerun, see [From a local project to a MaxoPerf run](maxoperf-walkthrough.md).

[Choose between MiniPerf and the MaxoPerf CLI](cli-boundaries.md). For setup outside MaxoPerf, [connect an assistant](../site/guides/mcp.md), [choose an AI provider](../site/guides/choose-provider.md), [configure your editor](editor.md), [read CI output](terminal.md#piped-and-ci-output) or [connect monitoring](../site/guides/monitoring.md).

Check the [MaxoPerf upload workflow](https://maxoperf.com/docs/academy/by-engine/miniperf-fundamentals/) and [managed executor catalog](https://maxoperf.com/docs/academy/by-engine/miniperf-executors-catalog/) for your deployment. For versioned projects, [transfer the files](../site/guides/exchange.md), [bind settings](../site/guides/bind-project.md), then [register the revision and approve a launch](../site/guides/launch.md). Uploading results from a completed local test sends measurements without starting another run.

For an existing private preview, see [Control a remote browser session](../site/guides/browser-sessions.md#control-an-existing-remote-session). This requires compatible versions of MiniPerf and the MaxoPerf API.

For a [managed AI decision review](../site/guides/approve-runtime.md#approve-managed-runtime-ai), the CLI and SDK bind the approved grant, inspected controls, synchronization requirement and launch key to one confirmation. Only the original runtime policy and ordinary launch fields go back to MaxoPerf. The server verifies the proof for the registered revision. A different review needs fresh approval.

Run your workload locally with `miniperf checkout.yml`. To use a saved MaxoPerf test, supply its test, project and workspace IDs on the command line. This keeps local runs independent of hosted credentials. Set `MAXOPERF_API_URL`, `MAXOPERF_ACCOUNT_ID` and `MAXOPERF_API_KEY` in your environment. Set `MAXOPERF_CONSOLE_URL` to your console origin to print a link when the API accepts a run.

<!-- file: checkout.yml -->
```yaml
execution:
  - scenario: checkout
    concurrency: 2
    holdFor: 1m
scenarios:
  checkout:
    requests:
      - https://shop.example.com/  # Your own site.
```

```sh
miniperf checkout.yml -o provisioning=maxoperf \
  -o modules.maxoperf.test-id=tst-0123456789 \
  -o modules.maxoperf.project-id=prj-0123456789 \
  -o modules.maxoperf.workspace-id=ws-0123456789
```

The first prompt lists the entrypoint, its SHA-256, file changes, saved load settings and locations. For YAML and JSON configurations, the CLI follows literal includes and lists the scenario scripts and data sources it finds in the same directory. Check their names and digests before approving. Use `modules.maxoperf.assets` to supply an explicit file list, including resources opened by engine code. The hosted upload API uses flat file names. Automatic discovery reports references that need a directory layout. Remote files outside that manifest stay in the test. The second prompt confirms starting the saved test. The CLI rechecks the reviewed state before each operation and prints the run ID after the platform accepts it. Piped input declines the prompts. Read `cost: unavailable` as an unknown price. Capacity and entitlement also depend on the platform.

To create a new uploaded test, omit `test-id` and supply `name`, `engine-kind`, `load-profile`, and either `location-plan` or `private-datacenter-id` under `modules.maxoperf`. The CLI asks for approval to create the test before it asks to apply files and start the run.

When MaxoPerf runs your test, the first worker of the run sends one anonymous usage message. Set `MINIPERF_TELEMETRY=0` or `DO_NOT_TRACK=1` in the environment variables of the test to stop it. See [Usage data](telemetry.md#tests-that-run-on-maxoperf).

## Cloud runs and result uploads from a workload file

`reporting: [maxoperf]`, `provisioning: cloud`, `-report`, `-cloud`, `-locations`, `-detach` and `-public` use MaxoPerf. Set `MAXOPERF_API_KEY`. The API origin is `MAXOPERF_API_URL`, or `https://app.maxoperf.com`. An `address` outside `maxoperf.com` that differs from `MAXOPERF_API_URL` is ignored with a message and receives no request.

Existing files keep working. A reporter name that is not built in, and names no plugin, uploads results when an API key is available and fails the run otherwise. So does a module whose class is named `*Uploader`. A module section under an unknown name that holds only the settings below is read as shared cloud and upload settings. A setting in `modules.maxoperf` wins over the same setting in `modules.cloud`.

A cloud upload leaves out `settings.env` entries that look like credentials: names starting with `MAXOPERF_`, names containing `TOKEN`, `SECRET`, `PASSWORD`, `CREDENTIAL` or `COOKIE`, names with a `KEY`, `PASS`, `PWD`, `PAT`, `AUTH`, `KEY_ID`, `API_ID` or `ACCESS_ID` part, and any entry whose value is the API key. The run lists the withheld names. A workload that depends on one of them needs another way to receive it in MaxoPerf.

Plugins stay on your machine. A workload that selects a plugin executor, reader, service, reporter, listener, aggregator or monitor source is rejected before `provisioning: cloud` or `provisioning: maxoperf` writes anything to MaxoPerf.

## Questions in a cloud test

A test with an AI question that has no `mode` is prepared on MaxoPerf with the same evidence as the visit of `miniperf compile` gives locally: a runner machine in the location of the test makes one visit with the same engine, and the AI chooses between a fixed rule and a live answer after it has seen every step of the visit. The start names the visit before it is made, because your steps run once against the target and a request in them can change data there. Start without the visit to keep the earlier choice, which sees no evidence. A frozen rerun, an uploaded lock and a test whose questions all have a mode make no visit and no AI call. Read [what the AI gets and how a probe stays safe](../site/guides/http-decisions.md#show-the-ai-the-whole-visit), including its residual risk.

### Settings

| Setting | With MaxoPerf |
| --- | --- |
| `token` | A MaxoPerf API key (`mpak_…`), else `MAXOPERF_API_KEY`. Any other token is ignored with a message, or fails the run when no MaxoPerf key exists. |
| `account` | Account ID or name, else `MAXOPERF_ACCOUNT_ID`, else your only account. |
| `workspace`, `project` | ID or name, else `MAXOPERF_WORKSPACE_ID` or `MAXOPERF_PROJECT_ID`, else your only one. A missing named project is created by runs and reports. Workspaces, accounts and keys are created in the console. |
| `test`, `test-id` | A test ID (`tst-…`) or name. Cloud runs create or update it. Links and numeric IDs fail. The default name is `MiniPerf Cloud Test`. |
| `locations`, `default-location` | A region (`us-east-1`), `aws:us-east-1`, or a private datacenter ID or name. `-locations` lists them. Executions in one test share one plan. |
| `locations-weighted: false` | Each value is that location's engine count. Otherwise one engine per location, and values are weights. |
| `detach`, `launch-existing-test`, `delete-test-files` | Same meaning as before. |
| `prepare-only`, `dump-locations` | Read-only lookup and listing. |
| `public-report` | Prints a public link that lasts one month, for cloud runs and uploaded local results. An anonymous upload is already public to anyone with its link. |
| `report-name` | Names the stored local results. MaxoPerf stores them as `<name>-results`. |
| `send-data: false` | No result upload. |
| `upload-artifacts` | Local artifacts are not uploaded, with a message. |
| `live` | `false` turns live results off. On by default for local runs with an API key. |
| `upload-evidence` | `true` attaches redacted failure samples to the stored report. Off by default. Needs an API key. |
| `timeout`, `check-interval` | Request timeout and status polling interval (default 5 seconds). |
| `send-interval`, `log-buffer-size`, `browser-open`, `artifact-upload-size-limit`, `data-address`, `test-type` | No effect, with a message. |
| `generate-failed-transactions` | `true` writes `failed_transactions.json` to the artifacts of a local run. |
| `dedicated-ips`, `send-report-email`, `cloud-mode` | Fail before the run. |
| `happysocks-address`, `send-monitoring`, `send-concurrency-metric`, `session-id`, `master-id`, `calibration-*` | Fail before the run. Unknown settings fail too. |

### Cloud runs

MiniPerf uploads a `miniperf-cloud.yml` without provider settings, plus the local files it references. Total users are the sum of execution `concurrency` (the `cloud` value in a per-provider map). A k6 scenario in the cloud needs a `script` file. A `requests` list runs locally only. When every execution has the same ramp-up, hold-for and iterations, the upload is one test with that load profile. With none of the three set, it runs one iteration.

A MaxoPerf test has one load profile, so executions that differ in any of the three become a Vario test. Each execution is saved as a test named `TEST [execution N]` with its own load and locations, and the Vario test `TEST` runs them together. This needs Vario tests on your plan, takes at most 20 executions, and evaluates failure criteria in each member. Workspace APM references are refused, and `test` must not already name a single test.

 A failed failure-criteria verdict exits 3, another failure or cancellation exits 1. Interrupting a run that is not detached stops it. `final-stats` prints the totals of the finished run and can export them with `dump-csv` and `dump-xml`.

A load project keeps `reporting` entries with `module: passfail`, and the runner evaluates them. Such a plan runs on one worker, so each rule judges the whole load. Other reporting modules are refused. Rules use the `transaction` tier unless they set `tier`, so a plan of plain requests needs `tier: request`.

### Local results

Results upload after the run, with per-second buckets, and the console link of the report is printed. With an API key no `account` setting is needed: the key names its account. No project source is uploaded. Local artifacts, logs and error bodies stay local unless you attach evidence.

The final report accepts journey and replay results, and request-level results from k6, JMeter, Locust, Gatling, ab, apiritif, Grinder, JUnit, Molotov, Mocha, pbench, Playwright, Robot, Selenium, Siege, TestNG, Tsung, Vegeta and WDIO. A native run with one engine, one scenario and only named request samples, without assertion failures, keeps its engine name. Every other native run uploads in the shape of loaded results, with its transactions, assertion failures and scenarios. When a run also has transactions, for example k6 beside Vegeta, a request whose engine reported no transaction for its label is counted as a transaction of its own. A stored report holds up to 50,000 time buckets, 100,000 timing bins and 8 MiB. A longer run uploads wider time buckets (2, 4, 8 seconds and so on) with the same totals and percentiles. An upload without an API key widens them to its smaller limits (see below). MiniPerf reads up to 128 MiB and 250,000 result rows and refuses more.

#### Live results

With an API key, a local run creates a live run in the chosen project and prints its console link with the first results. One batch a second is sent. Unlike the stored report, which holds hashes, live results include scenario and label names (redacted like the local result files). Live reporting never fails or slows the load test: if MaxoPerf refuses or ends the run, MiniPerf prints one warning and continues. Unsent batches are retried with the same ID, and the final report holds everything. MaxoPerf limits a live run to 4 hours, 100 distinct labels and 3 concurrent runs per account, and ends a run after 5 minutes without results. Results older than 4 hours, such as a replay of an old file, are not streamed. Criteria evaluated locally set the live run's verdict.

#### Without an API key

The report is uploaded anonymously and a link is printed. Anyone with the link can read it, and it expires after 24 hours. Only hashes and numbers are sent, at most 2 MiB and 10,000 buckets. A longer run uploads wider time buckets to fit; a report with too many labels for that is refused. A wider report has its own digest, so pass the printed one as `--digest` to `cloud evidence` after claiming it. A claim token is saved with owner-only permissions under `$XDG_STATE_HOME/miniperf/claims` (default `~/.local/state`). When MaxoPerf limits uploads, MiniPerf waits up to a minute as asked, else reports when to retry. There is no live view without a key.

### Stored reports

These commands preview first and act only with `--apply`. They take `--origin`, `--account`, `--project`, `--name` and `--token-env`. The upload prints the digest, name, project and account.

```sh
target=(--origin https://app.maxoperf.com --account acn-0123456789 --project prj-0123456789 --name checkout-results --token-env MAXOPERF_API_KEY)
miniperf cloud claim REPORT_DIGEST "${target[@]}" --apply
miniperf cloud share REPORT_DIGEST "${target[@]}" --expiry 1month --apply
miniperf cloud unshare REPORT_DIGEST "${target[@]}" --apply
miniperf cloud evidence RESULTS_DIRECTORY "${target[@]}"
miniperf cloud evidence RESULTS_DIRECTORY "${target[@]}" --apply --digest REPORT_DIGEST
```

`claim` also accepts the anonymous link. A new share link replaces the previous one; expiry is `1day`, `2weeks` (default), `1month` or `1year`. Reports uploaded against a pushed project revision need `--at REVISION`. `evidence` sends at most 200 samples and 1 MiB: status codes, messages of up to 1024 characters and response snippets of up to 4096. MiniPerf redacts secrets before sending and MaxoPerf redacts again, but redaction cannot recognise every private value, so check what your target returns. Each call replaces the attachment. Evidence is not part of public links.

The MCP `cloud_preview` and `cloud_apply` tools offer the same `share`, `unshare`, `claim` and `evidence` actions for the configured destination. `path` is the report digest, or the results directory for evidence.

### Move a project to another workspace

A project belongs to one workspace. To move its source, list the revisions with `miniperf cloud sources`, then pull each one you want to keep with `miniperf cloud pull --at REVISION`, oldest first. Push each pulled directory to a project in the other workspace, using `--base new` for the first and the previous revision for the next. Secrets travel as names only, so set them again where the new project runs. Uploaded reports stay with the old project. Upload the local results again if you need them there.
