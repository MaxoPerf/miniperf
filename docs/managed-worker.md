# How a managed worker runs a journey

What MaxoPerf passes to a worker, and how a worker resolves public values, secrets, resources and tunnels. Read this page when you change that contract.

## Bind a journey to a managed run

A supervisor can give each worker a run ID, a runner ID and a path to a version 1 scenario manifest. For a native journey, supply all three environment variables together. The Node SDK takes the same values explicitly in the `assignment` option. Ordinary local runs need none of them.

For a local contract check, save this as `assignment.json` next to a reviewed project whose only execution is `{scenario: shop, executor: http}`. The example IDs are synthetic.

```json
{
  "version": 1,
  "scenarios": [{
    "scenarioId": "scn-0000000001",
    "scenarioRef": "shop",
    "executor": "http",
    "executionIndex": 0,
    "artifactStem": "00-scn-0000000001"
  }]
}
```

<!-- file: shop.yaml -->
```yaml
version: 1
execution: [{executor: http, scenario: shop}]
scenarios:
  shop:
    steps:
      - request: http://127.0.0.1:8787/?item=atlas
```

```sh
MAXOPERF_RUN_ID=run-0000000001 \
MAXOPERF_RUNNER_ID=runner-0000000001 \
MAXOPERF_SCENARIO_MANIFEST=assignment.json \
miniperf run shop.yaml --frozen --json --output ./worker-1
```

```js
import { runJourney } from '@maxoperf/miniperf';

await runJourney('shop.yaml', {
  signal: AbortSignal.timeout(30000),
  directory: './worker-2',
  frozen: true,
  assignment: {
    runId: 'run-0000000001',
    runnerId: 'runner-0000000002',
    manifestPath: 'assignment.json'
  }
});
```

Use a fresh output directory per worker. Assign every execution once, using its zero-based position and the exact scenario name. The default executor is `journey`. Repeated references need distinct IDs. The two-digit filename prefix limits this format to 100 executions. A mismatch or a `--scenario` filter stops execution before compilation. Check the execution order and regenerate the assignment from the reviewed project.

### Follow a public binding into the worker

The project archive lists environment names. Values come from a separate [registration file](../site/guides/bind-project.md#register-public-environment-values). The registration, review, launch confirmation and receipt lookup use the same sorted map. The worker receives one canonical JSON string in `MAXOPERF_PUBLIC_ENV`. MiniPerf removes the variable before reading other bindings, validates the encoding and passes the map into the journey's `env` scope. A key such as `PATH` cannot change the worker's executable search path.

A matching supervisor can supply the public map alongside a [runtime broker grant](#use-the-supervisor-runtime-broker). The worker uses the map to resolve ordinary steps such as `go: "${env.SITE}/cart"` during frozen replay. Local `--env` and provider overrides cannot replace the assignment. Changing the map or the runtime policy invalidates the previous launch confirmation.

If an older archive omitted a bare condition operand such as `env.SITE` or `secret.PIN`, pack the source again. Check the names and approve the new revision. Projects that already listed every binding keep their revision.

After building, run `node --test test/journey-{cloud,frozen-env,public-env}.test.mjs` in Bash. The tests exercise registration and receipt checks, shared flows, tampered manifests and the managed CLI on a loopback server.

### Follow a workspace secret into the worker

A deterministic journey can use [workspace secret references](../site/guides/bind-project.md#register-workspace-secrets) on a matching MaxoPerf release. The archive declares names such as `CATALOG_TOKEN`. Registration maps those names to the IDs of secrets in the destination workspace. The review, launch confirmation and receipt lookup carry the same mapping. Secret values stay out of these records.

1. At worker launch, MaxoPerf checks authorization again. The supervisor uses the worker grant to obtain the current values for the approved IDs. A rotated secret retains its ID. Do not rely on the same credential version across launches.
2. The supervisor sends one compact JSON object through a private pipe or socket on child file descriptor 3. `MAXOPERF_SECRET_FD=3` identifies the descriptor. Secret values stay out of command arguments and environment variables.
3. The worker accepts a map of sorted names to nonempty strings without NUL characters. The encoded object must fit in **65,536 UTF-8 bytes**, including JSON punctuation and escaping. The writer must close its end after the JSON object. A trailing newline, duplicate key or read timeout prevents replay.
4. The frozen journey resolves `${secret.CATALOG_TOKEN}` from the delivered map. Public values such as `${env.SITE}` can arrive separately through `MAXOPERF_PUBLIC_ENV`. A managed secret grant cannot accompany a runtime AI broker grant.

If a worker cannot start, verify the approved IDs, workspace access and worker release. Check the descriptor setup and encoded byte count without logging the grant or payload. Setting `MAXOPERF_SECRET_FD` by hand does not create the private channel. For local replay, use `--secret NAME`.

### Verify a worker resource grant

The development supervisor can exercise a separately reviewed, fixed MCP resource read on one worker. Matching development releases allow [separately approved fixed resource reads](../site/guides/mcp-resources.md#approve-fixed-mcp-resource-reads) on one deterministic worker. The worker contract is internal. Keep it out of YAML, user CLI arguments, agent prompts and saved project configuration.

1. Inspect the frozen bytes and check `plan.permissions`, `plan.mcpResources` and the selected tunnel destinations. A complete review identifies every method, server version, worker use and required evaluation lookup. Only worker reads are eligible here.
2. The trusted supervisor supplies the reviewed resource digest alongside the project revision, canonical HTTPS origins, run ID, worker ID and expiry. MiniPerf consumes the private envelope once, checks the identity against the assignment and compares the bound origins and source revision before preparation.
3. After resolving the frozen lock, MiniPerf rechecks the revision and reconstructs the resource summary from the exact executable steps. A missing summary, changed digest, runtime evaluator, shared state coordinator, worker partition, secret binding, local override or expired grant stops the run. The grant deadline also bounds work in progress.
4. Only the per-user registry for those verified reads is enabled. Browser paths, scripts, hooks and arbitrary tools receive no extra authority. The server version and returned resource URI must still match. Direct steps and scheduled calls execute in order. A scheduled call retains its argument and method checks.

Run `node --test test/journey-resource-grant.test.mjs` after building the checkout. The HTTPS fixture needs OpenSSL. It verifies both reads, rejects substituted assignments before network access and checks that the result text stays out of console output. A matching digest does not authorize delivery to an AI provider.

### Follow a workspace tunnel into the worker

The frozen inspector lists required tunnel aliases under `plan.executions[].tunnels`. [Managed registration](../site/guides/bind-project.md#register-workspace-tunnels) maps each alias to a tunnel ID and HTTPS origin. The review, launch confirmation and receipt lookup use the same mapping. MaxoPerf verifies that the ID belongs to an active tunnel in the project's workspace and that its origin matches at registration, launch and worker bootstrap.

The supervisor passes the worker `MAXOPERF_TUNNEL_ORIGINS`. For a tunnel alias named `library`, the value is `{"library":"https://library.example"}`. This compact JSON object contains only aliases and origins, sorted by alias, with an 8,192-byte UTF-8 limit. The worker resolves `${tunnel.library}/choose` to `https://library.example/choose`. The supervisor does not need to pass tunnel credentials or start a tunnel client.

A deterministic worker can receive tunnel origins, public values and workspace secrets together. A worker with an approved runtime AI broker grant can receive tunnel origins and public values. It cannot receive a workspace secret grant. Local `--tunnel` and `--expose` options cannot override the assignment. Managed load plans accept none of these bindings.

In the [runtime library example](../site/guides/approve-runtime.md#review-a-tunnel-and-runtime-ai-together), `MAXOPERF_TUNNEL_ORIGINS` supplies the route and `MAXOPERF_PUBLIC_ENV` supplies the reader label. Neither changes the [runtime broker grant](#use-the-supervisor-runtime-broker). The worker checks the actual browser origin against the grant before sending evidence. A redirect can therefore succeed while the AI assertion fails authorization. Inspect the final destination and the approved policy separately.

The managed worker requires a broker for any runtime AI step in a journey with tunnel bindings. Local tunnel factories, provider overrides and debug callbacks are disabled. After building, run `node --test test/journey-tunnel-origins.test.mjs` to check the CLI and SDK restrictions, including rejection of secrets alongside the broker.

On Linux, install Chrome, OpenSSL and `certutil` (Ubuntu package `libnss3-tools`) to run the browser check. The fixture creates a temporary trust store in its own home directory. A port mismatch must stop evaluation before the browser sends evidence. An exact match permits one evaluation and its completion.

```bash
MINIPERF_TEST_CHROME="$(command -v google-chrome)" node --test test/journey-tunnel-broker.test.mjs
```

At launch, bootstrap, workspace secret retrieval and before dispatching runtime AI decisions, MaxoPerf checks tunnel presence through the same registry used by the console. If a tunnel disconnects, the broker can still record completion for work already dispatched. If bootstrap rejects a reference, compare the active workspace record with the reviewed ID and origin. A successful bootstrap cannot guarantee that the connection stays open or that the application behind the tunnel stays the same. Check the service and its access controls separately.

### Trace managed HTTP and browser requests

An authorized supervisor can supply a trace policy on the assignment. To reproduce it in the SDK, add this property inside the `assignment` object from [Bind a journey to a managed run](#bind-a-journey-to-a-managed-run) and choose a fresh output directory. Use a test endpoint you control.

```js
trace: {
  v: 1,
  samplePercent: 100,
  baggage: 'maxoperf.run_id=run-0000000001,maxoperf.test_id=tst-0000000001',
  tracestate: 'maxoperf=run-0000000001',
  dynatraceTest: 'SI=MaxoPerf;LTN=Checkout'
}
```

The managed CLI reads the same object as JSON from `MAXOPERF_TRACE_HEADERS`. The run ID must match the assignment. Omit the policy to turn tagging off. Sampling controls the W3C sampled bit. At zero percent, requests still carry correlation fields. Omit `dynatraceTest` unless the target needs `X-Dynatrace-Test`.

A supplied `traceparent` retains ownership of its state. MiniPerf fills missing fields without overwriting existing values. A null HTTP header suppresses its automatic value. Each same-origin HTTP redirect gets a fresh generated context. Crossing origins disables injection for the rest of that redirect chain. Browser tagging is limited to the first origin, including subresources. Review each target URL before including run and test IDs in a request.

Inspect `apm-trace-applied.jsonl` in the worker output. The first row lists transports that attempted tagging. Each subsequent row identifies a transport that received a response after adding at least one header. A row cannot prove that every request was tagged or that an APM backend retained a span. The file contains no header values. This policy covers native journey traffic. Separate load executors need their own instrumentation.

## Use the supervisor runtime broker

This Linux worker integration is for operators testing a pinned MiniPerf release. Use [managed runtime approval](../site/guides/approve-runtime.md#approve-managed-runtime-ai) with the matching MaxoPerf API.

For a synchronized group, each worker has its own supervisor and broker credential. Fleet checks that every grant describes the same approved step catalog. Workers consume a single decision budget in MaxoPerf and use the same release timestamp to schedule load.

Each supervisor launches one frozen worker with its run ID, runner ID and scenario manifest. It supplies a private Unix socket and one handshake secret through `MAXOPERF_RUNTIME_AI_SOCKET` and `MAXOPERF_RUNTIME_AI_HANDSHAKE`. The CLI removes the handshake and socket settings from the process environment before starting a browser. Keep both out of YAML, saved configurations and logs. The signed HTTP credential stays in the supervisor.

1. For each runtime visit MiniPerf opens a connection. It presents the handshake, browser ID and [step ID](../site/guides/loop-items.md#match-runtime-decisions-to-yaml). It checks the returned run, runner, action, operation and exact page origin before sending an observation. A wildcard anywhere in the origin list invalidates a MiniPerf grant. For `type`, the broker node must carry `input: worker`. For `read`, it must carry `variable: worker`. These internal markers keep input resolution and variable assignment in the frozen worker. Other operations accept neither field.
2. The supervisor receives masked screenshots and bounded metadata. It resolves the approved instruction on the server. No local instruction text, typed value or read result travels in the decision request. Review visible page content for sensitive data. This version requires an empty variable reference list and disables tool and provider overrides. A browser observation lists at most 96 elements and 10,240 bytes of element JSON, the MaxoPerf limit. Later elements on a dense page are left out in local and managed runs alike.
3. A wait or scroll requests a new observation with a fresh attempt ID. All decisions share the same invocation ID and a 20-second deadline. A protected action acquires a shared lock on the supervisor fence. The supervisor removes the fence before draining active actions. The worker caps a managed click or fill at two seconds.
4. MiniPerf waits for a completion acknowledgment. If the broker cannot confirm delivery, the run fails with `RUNTIME_AI_RECEIPT_UNCONFIRMED`. Inspect the application and broker records before retrying. An earlier browser action might already have succeeded. A cancel or deadline during a decision closes the connection, so the run reports `RUNTIME_AI_CANCELLED` or `RUNTIME_AI_TIMEOUT` and sends no completion. MaxoPerf answers an uncertain verdict with `RUNTIME_AI_TARGET_UNCERTAIN`. An assertion reports it as `RUNTIME_AI_ASSERTION_UNCERTAIN`, as a local run does.

With `--platform-run`, the supervisor started the run itself and no review is bound to it. The same broker then also accepts these grants, and a reviewed run keeps every rule above:

- A node whose origin list is exactly `*`, for any site. A list of origins must still include the page origin and no `*`.
- Grant version 1 for `act` and `assert` steps. It has no `op` and no variable list. MiniPerf sends the older observation (no `editable` flag, the older roles, at most 64 elements) and reads the decision as a version 2 decision.
- Grant version 2 with a list of variable names, the real `input` of a `type` step and the variable name of a `read` step. MiniPerf types and saves from its own steps. It sends only the values of the listed variables, taken from the current user, in `values`.
- A value that is missing, holds a secret, is over 1,024 characters or makes the list exceed 2,048 bytes is never sent. The step ends with `RUNTIME_AI_EVIDENCE_UNAVAILABLE` before the first observation, and its completion is `capture_failed`.
- The step ID is the `id` of the step in the file, when it has one that fits the ID rules. Receipts carry the same ID.

Run `node --test test/journey-broker-platform.test.mjs` after building on Linux with `/usr/bin/flock` to check these rules against a local socket.

For the [public cart example](../site/guides/approve-runtime.md#combine-a-public-site-with-an-ai-assertion), the origin check uses the page's actual origin after navigation. The broker grant supplies the allowed origins independently of `SITE`. The worker sends neither the public environment map nor the tunnel map in its decision request. The request identifies the page origin. Values rendered on the page can still appear in the evidence. Keep secrets out of the map and review the destination before allowing evidence sharing.

Run `node --test test/journey-broker.test.mjs` after building on Linux with `/usr/bin/flock`. These checks use a local socket and exercise mismatched grants, response limits, concurrent lock exclusion and an unconfirmed receipt. Set `MINIPERF_TEST_CHROME` to an installed Chrome executable to include the loopback browser check. It tries a public URL with a mismatched origin first, then repeats the assertion with the correct origin. Only the approved origin should produce an evaluation request.

## What the managed inspector sends to the broker

Ordinary frozen inspection exposes step IDs, modes and source paths. An isolated inspector in the managed image also reads the reviewed instructions. It verifies the archive revision, restores the project and checks the compilation lock before deriving both views from the same expanded steps. Each occurrence of a shared flow gets its own step ID.

Managed instructions and directives must be static. Resolve public inputs in ordinary HTTP or browser steps. The private catalog contains the instruction with inherited directives. Keep it out of logs, result artifacts and user-facing inspection receipts. A type step carries the marker `input: worker` and a read step carries `variable: worker`. The worker resolves the actual text and destination from the frozen source. These markers never become form values or variable names in the journey.

Run `node --test test/journey-exchange.test.mjs` after building to check revision binding, repeated flows and separation of the two views. The internal inspector is available to the paired worker image. The registration proof binds the reviewed policy and archive. A changed policy requires a fresh registration.

## Managed supervisor contract

- Resolve a selected workspace integration and saved query to `monitors` source rows before launch, after checking workspace access. Rows name credentials only through `token-env`, `query-key-env` and `api-key-env`. Put the values in the environment of worker 0 alone, never in the project.
- Start every worker with the same project. Only partition 0 polls. Pass `--allow-monitor KIND` for each approved kind to that worker.
- Treat exit 3 from any worker as a failed verdict. A `stop` check ends only worker 0, so cancel the rest of the run. A lost worker 0 is not replaced: fail the run.
- Collect `monitor-results.json`, `monitor-*.csv` and, with `replay: true`, `monitor-replay.json` from worker 0.
- Plan collector load: 20 signals at a 20 ms interval (1,000 polls a second) used about a fifth of one core in the guarded benchmark, with no dropped polls. The test `test/monitor-distributed.test.mjs` fails above half a core. Slow signals poll at their own interval, and a slow source drops polls instead of queueing them.

## Ask for platform results

A host platform that collects the results itself sets two variables in the engine process environment. Local runs do not set them and behave as before.

- `MINIPERF_RESULT_PROFILE` asks for platform-style results. It accepts only `platform`. Unset or empty means off. Any other value stops the run with an error, so a typo never turns the profile off silently.
- `MINIPERF_REDACT_ENV` lists the names of variables, separated by commas, whose values are secret. The engine hides each value in its results, in any of the spellings listed under [results for a host platform](https://miniperf.io/library/ref-results.md#results-for-a-host-platform), which also says what stays visible. Longer values are hidden first. Names that are unset or empty add nothing.

With `MINIPERF_REDACT_ENV=PASS,TOKEN`, `PASS=p@ss word` and `TOKEN=abc`, the text `GET /x?pw=p%40ss%20word&t=abc` is written as `GET /x?pw=********&t=********`.
