# Link requests that you wrote as sentences
<!-- navigation {"group":"data"} -->

Write each request as a plain sentence. Compile visits the service, finds the values that change and links them for you to review. Install MiniPerf with `npm install -g @maxoperf/miniperf` and use Node.js 22.16 or later (not 23).

## Write sentences and let compile link the responses

Describe the requests in plain sentences. Name each URL and the status you expect. No ids, `allow` block or recordings are needed. A sentence that names a URL permits that origin, GET and the write method its verb states (create, submit or POST allow POST).

```yaml
version: 1
execution: [{executor: http, scenario: shop, concurrency: 100, rampUp: 1m}]
scenarios:
  shop:
    steps:
      - ai: Create an order at http://127.0.0.1:8787/orders and expect 201
      - ai: Check that order at http://127.0.0.1:8787/orders/lookup and expect 200
      - ai: {mode: runtime, instruction: The order is paid}
```

### Preview the load offline

From the repository root or the directory containing the unpacked [examples](https://miniperf.io/assets/miniperf-examples.zip), check [shop.yaml](../../examples/performance/api-load/shop.yaml) without contacting the target or an AI provider.

The file [`shop.yaml`](../../examples/performance/api-load/shop.yaml):

<!-- file: examples/performance/api-load/shop.yaml -->
```yaml
# Preview only: miniperf plan examples/performance/api-load/shop.yaml --explain
# 100 users need 100 runtime AI checks, above the limit of 30 decisions per run.
# For a live trial, set concurrency to 1, remove rampUp and check the plan again.
# Verify the compile and runtime providers first. An installed agent may be selected.
# Approve charges and sharing of instructions, URLs and response data. Use demo data.
# Compile sends real POST and GET probes and writes a local lock. Each frozen run
# creates orders, calls AI per user and saves results under .miniperf/results/.
# Start the target: node examples/performance/api-load/server.mjs
# Compile: miniperf compile examples/performance/api-load/shop.yaml --correlate
# Review shop.lock.yaml before running the one-user test.
# Run: miniperf run examples/performance/api-load/shop.yaml --frozen
version: 1
execution: [{executor: http, scenario: shop, concurrency: 100, rampUp: 1m}]
scenarios:
  shop:
    steps:
      - ai: Create an order at http://127.0.0.1:8787/orders and expect 201
      - ai: Check that order at http://127.0.0.1:8787/orders/lookup and expect 200
      - ai: {mode: runtime, instruction: The order is paid}
reporting:
  - module: passfail
    criteria:
      - fail > 0%
```

```sh
miniperf plan examples/performance/api-load/shop.yaml --explain
```

The plan shows one runtime AI check per user. **100 users need 100 decisions, above the shared limit of 30 decisions per run.** Stop here for an offline preview. For a live trial, change `concurrency` to `1` and remove `rampUp` in your copy of `shop.yaml`. Repeat the plan and verify one user and one decision.

### Review traffic and data sharing before compiling

Use only an authorized test service and disposable data. Compilation is traffic-free by default. With explicit `--correlate`, it sends real GET and POST probes, which create orders on the local server. It writes `shop.lock.yaml` beside the project. A run creates more orders and writes local results under `.miniperf/results/`.

Check [both AI providers](choose-provider.md#set-your-ai-provider-once) and approve the data transfer and possible charges first. MiniPerf can select a provider automatically from environment variables, saved settings or an installed agent. The compiler can send instructions, full URLs including query values, statuses and filtered response excerpts. Even with `--frozen`, each user asks the runtime provider to judge the order response.

**Protect recordings separately.** With `--save-recordings FILE`, MiniPerf reserves a new file before probing and refuses to overwrite an existing one. It replaces scalar values under credential-like JSON keys such as `token`, `password` and `apiKey` with `[redacted]`. Full URLs, other fields and non-JSON bodies can remain intact. This filter applies only to the saved file. Link detection uses the original bodies and provider evidence has separate filtering. Keep secrets and personal data out of URLs and responses. Inspect recordings before reuse or sharing, keep them out of source control and delete them when finished.

### Compile the one-user test

Stop your previous test service if it still uses port 8787. In one terminal, start the in-memory order service.

```sh
node examples/performance/api-load/server.mjs
```

In a second terminal, compile the edited project. Before probing, MiniPerf prints the methods and paths to standard error. It skips link-local and cloud metadata addresses, never follows redirects and discards response bodies over 32 KiB.

```sh
miniperf compile examples/performance/api-load/shop.yaml --correlate
```

Compile writes one request per sentence to the lock, taking the status from "expect 201". When a request needs a value an earlier response returned, compile looks for the link on the first run.

1. It sends the compiled requests to the origins your sentences name, in order. A request that fails with an unexpected status, such as a 400 saying `missing query parameter ref`, goes to the compile provider with that error and the earlier responses. The provider names the parameter and the response field that fills it.
2. It sends the whole sequence a second time with the proposed link.
3. The rule-based detector keeps the link only when the value is a unique public string that differs between the two runs and was returned by an earlier same-origin request. Anything else is not linked, and compile prints a warning naming the step.

```text
Compiled 3 steps
Sent 5 probe requests to the origins your sentences name to link responses
Linked steps[0] → steps[1]: $.orders[0].id → query ref
```

The lock records the link on the requests themselves (`extract` on the producer, `query: {ref: '${orders}'}` on the consumer), so the frozen run sends a fresh id each iteration. Probing sends real GET and POST requests, at most two passes plus one retry per linked step. A step that is not GET or POST, or sends form data, is not probed.

- <a id="no-correlate"></a>`--correlate` (no value) opts in to live probing, including for a project whose lock is already compiled. Without it, nothing is probed, so the former opt-out flag was removed. Compilation can still use a provider.
- `--correlate visits.json` links from recordings you supply instead of probing. Each visit is an array of `{id, url, status, body}` in step order. Use the compiled step id (`steps[0]`, `steps[1]`) or the default `step-1`, `step-2`.
- `--save-recordings FILE` keeps the recordings compile made, in that same format.
- To review a link before accepting it, use `miniperf plan` and [`compile --approve-correlation`](correlation.md#approve-a-mapping-and-run-it) on explicit `request` steps.
- The lock's `outputHash` covers each request but excludes its links. Open `examples/performance/api-load/shop.lock.yaml` and check the target and both sides of the link. If either is missing, fix the mapping before running.

### Run after reviewing the lock

Confirm the project still specifies one user. Only continue if you approve the live requests and runtime AI charges.

```sh
miniperf run examples/performance/api-load/shop.yaml --frozen
```

Check for one completed iteration and zero failures. Stop the order server with Ctrl+C to discard the test orders.
