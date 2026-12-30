<h1 align="center"><img src="https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/miniperf.svg" width="40" height="40" align="absmiddle" alt=""> MiniPerf</h1>
<p align="center"><sub>AI deterministic performance and functional tests for developers and agents</sub></p>

Run API, browser and load tests from YAML on your machine. Check each response, watch timings in the terminal and inspect the evidence when a request fails.

<p align="center">
  <a href="https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/hero.gif"><img src="https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/hero.gif" width="620" alt="The terminal shows a checkout error during a load ramp. Chrome then follows a guest checkout with the active instruction highlighted."></a>
</p>

The recording runs these commands, with `node site/record-inference.mjs` as a stand-in for the model:

<!-- file: examples/starter/hero/checkout-ramp.yaml -->
```yaml
# Start 25 users over 20 seconds and watch the MaxoMart checkout fail
# The local checkout confirms every order at low load. As users climb it slows down and returns
# errors. status and assert turn a 503, a 500 or a declined payment into a failed sample,
# and, because of the fail rule below, the user goes on to the next order.
# Start the target first: node examples/starter/hero/checkout-server.mjs
version: 1
execution:
  - executor: http
    scenario: checkout
    concurrency: 25   # Users at the end of the ramp.
    rampUp: 20s       # Users are added evenly over this time.
    holdFor: 8s       # Time at full load after the ramp.
scenarios:
  checkout:
    steps:
      - id: order
        request:
          url: http://127.0.0.1:8794/checkout?item=eco-handbook
          status: 200                          # 503 and 500 fail the step.
          assert: {contains: Order Confirmed!}   # A declined payment also fails.
reporting:
  - module: passfail
    criteria:
      - fail > 0%
```

<!-- file: examples/starter/hero/checkout-ai.yaml -->
```yaml
# Guide a visible Chrome through the MaxoMart guest checkout
# Same journey as examples/api/journey/checkout.yaml, with the recorded lock beside it, so each
# plain-language ai line replays as reviewed actions. The photo line (runtime) asks a model to
# look at the screenshot, so pass --runtime-provider, --runtime-model, --runtime-endpoint and
# --runtime-api-key-env, with --frozen to replay the reviewed lock.
# headless: false opens a real Chrome window. Add --break 1 --break 2 --break 4 --break 6 to pause
# before those steps (3 and 5 hold several actions) and press c to continue.
version: 1
name: MaxoMart guest checkout
browser: {name: chrome, headless: false, timeout: 15s, viewport: {width: 1280, height: 800}}
scenarios:
  guest:
    directives: [{file: maxomart.md}]
    steps:
      - go: https://demo.maxoperf.com/catalog?category=Books
      - Open Eco Handbook
      - Check the title and wait up to 15s for the photo
      - Verify the photo shows a person facing a mountain lake.
      - ai:
          instruction: Perform checkout
          data: synthetic
          directives: [Guest only, Verify $73.42]
      - storeText: {css: '[data-testid="order-id"]'}
        save: orderId
```

```sh
export AI_PROVIDER=local
export AI_MODEL=lake
export AI_ENDPOINT=http://127.0.0.1:41417/v1
miniperf run examples/starter/hero/checkout-ramp.yaml
miniperf run examples/starter/hero/checkout-ai.yaml --frozen --runtime-provider "$AI_PROVIDER" --runtime-model "$AI_MODEL" --runtime-endpoint "$AI_ENDPOINT" --break 1 --break 2 --break 3.1 --break 4 --break 5.1 --break 6
```

The local test starts 25 users over 20 seconds. Because of the `fail` rule, a failed step counts as a failed sample and the user goes on. The browser recording pauses with `--break` at each instruction. The guidance panel is an overlay. A local scripted stand-in answers the product photo check, so no model is called. [Full-size still](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/hero.png) · [Full-size video](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/hero.mp4) · [Try the Lab](https://miniperf.io/#lab)

<!-- release-notes -->

[Release notes](https://miniperf.io/releases/) · [GitHub downloads](https://github.com/MaxoPerf/miniperf/releases)

## Start with a URL

You need Node.js 22.16 or later (not 23) and npm. This tests our public demo store. Replace the address with an app you may load test:

```sh
npx @maxoperf/miniperf run https://demo.maxoperf.com --users 10 --duration 30s
```

It runs ten users for 30 seconds and fails if any request fails. MiniPerf prints the path of the file it saved, such as `.miniperf/quick/demo.maxoperf.com.yaml`.

## Edit the file

Copy the saved file to `shop.yaml`. Add a check of the answer (`status`) and a [failure criterion](docs/failure-criteria.md) (`p95 of Home > 500ms`):

<!-- file: shop.yaml -->
```yaml
version: 1
baseURL: https://demo.maxoperf.com
execution:
  - {scenario: quick, executor: http, concurrency: 10, duration: 30s}
scenarios:
  quick:
    steps:
      - request: {url: /, status: 200}
        label: Home
reporting:
  - module: passfail
    criteria:
      - fail > 0%
      - p95 of Home > 500ms
```

```sh
npx @maxoperf/miniperf run shop.yaml
```

The run exits 0 when every rule holds and 3 when one fails. All keys are in the [journey syntax](docs/journey-syntax.md).

## Put it in CI

Commit `shop.yaml` and run it in your pipeline:

```sh
npx @maxoperf/miniperf ci --tests shop.yaml
```

The app must be reachable from the CI job. See [MiniPerf in CI](docs/ci.md) for GitHub Actions, GitLab and reports.

## Connect a coding agent (MCP)

`miniperf mcp` is a local [Model Context Protocol](https://modelcontextprotocol.io/) (MCP) server. It lets Codex, Claude Code, Cursor and other MCP clients write, check, run and debug your tests. Add it to the MCP settings of your client:

```json
{
  "mcpServers": {
    "miniperf": {
      "command": "npx",
      "args": ["-y", "@maxoperf/miniperf", "mcp", "--workspace", "/absolute/path/to/project"]
    }
  }
}
```

The server starts read-only and needs no account. Writes and local runs need startup flags and your approval. Codex uses a TOML file instead. See [Test with your coding agent](docs/assistants.md) for each client and the flags.

## Install the MiniPerf CLI

`npx` needs no install. To type `miniperf` in place of `npx @maxoperf/miniperf`, install it once.

```sh
npm install -g @maxoperf/miniperf
miniperf --version
```

In a clone or the unzipped repository, write `npx @maxoperf/miniperf@latest`. Without `@latest`, npm takes the folder for the package and finds no command.

MiniPerf sends one anonymous message about the command when it ends, which `MINIPERF_TELEMETRY=0` turns off. See [usage data](docs/telemetry.md).

MiniPerf also runs your JMeter, k6, Gatling and Locust tests. See [load executors](docs/executors.md).

## Check the first book

**Terminal A** · Start in an empty folder. [Download the repository ZIP](https://github.com/MaxoPerf/miniperf/archive/refs/heads/main.zip), unzip it and open the extracted folder containing `examples/`. If you already have a checkout, use its root.

```sh
unzip miniperf-main.zip
cd miniperf-main
node examples/api/journey/server.mjs
```

Wait for `Library ready at http://127.0.0.1:41417`. Leave the server running.

<!-- file: examples/api/first-run/books.yaml -->
```yaml
# Check that the library returns the expected first book.
version: 1
headers:
  X-Reader: guest
scenarios:
  browse:
    steps:
      - request:
          url: http://127.0.0.1:41417/api/books
          status: 200
          assertJsonpath:
            - {jsonpath: "$.books[0].id", expectedValue: 17}
reporting:
  - module: passfail
    criteria:
      - fail > 0%
```

**Terminal B** · Open the same extracted folder. [books.yaml](https://github.com/MaxoPerf/miniperf/blob/main/examples/api/first-run/books.yaml) sends `X-Reader: guest` to `/api/books`. It expects HTTP 200 and checks that `$.books[0].id` equals **17**.

```sh
miniperf run examples/api/first-run/books.yaml
```

The dashboard shows one transaction and no failures. The ID check happens inside the test. Press **Q** to close it. The path to the saved results stays in the terminal.

To see a failure, remove both `headers:` and `X-Reader: guest` from the YAML and run again. The server returns **401**, the `fail > 0%` criterion fails and the run exits 3. Restore both lines with their original indentation and rerun. Press **Ctrl+C** in terminal A and remove the disposable download and extracted folder when you have finished with the results.

## When a run fails

The terminal names the step, file, line and cause, then lists every failure criterion with its value. `miniperf inspect` opens the last run, `--compare` shows the change from the run before, and `--html report.html` writes a page that opens offline. [Why did my run fail?](docs/result-diagnosis.md#why-did-my-run-fail)

## Explore MiniPerf

[Get started](https://github.com/MaxoPerf/miniperf/blob/main/examples/api/first-run/README.md) · [Guides](https://github.com/MaxoPerf/miniperf/blob/main/docs/journeys.md) · [Reference](https://github.com/MaxoPerf/miniperf/blob/main/site/ref/cli.md) · [Examples](https://github.com/MaxoPerf/miniperf/blob/main/examples/README.md) · [Integrations](https://github.com/MaxoPerf/miniperf/blob/main/docs/maxoperf.md)

- Write a step as a plain sentence. See [sentences that work](https://github.com/MaxoPerf/miniperf/blob/main/docs/sentences.md) and [how AI reads your page and acts](https://github.com/MaxoPerf/miniperf/blob/main/site/guides/compilation.md#how-ai-reads-your-page-and-acts), including what is sent. `--no-share-page` turns sharing off.
- [Compile a reusable order decision](https://github.com/MaxoPerf/miniperf/blob/main/examples/ai/flow-control/README.md#compile-the-decision-once) and replay it without runtime inference.
- [Choose a branch with AI](https://github.com/MaxoPerf/miniperf/blob/main/site/guides/http-decisions.md#choose-a-branch-with-ai) using a synthetic order and a local evaluator.
- [Replay a failed checkout offline](https://github.com/MaxoPerf/miniperf/blob/main/site/ref/results.md#replay-a-recorded-run-offline) or [run a live HTTP test](https://github.com/MaxoPerf/miniperf/blob/main/site/ref/workload.md#run-a-live-http-test).
- Check [logs](https://github.com/MaxoPerf/miniperf/blob/main/site/ref/cli.md#logging), [package defaults](https://github.com/MaxoPerf/miniperf/blob/main/site/ref/workload.md#defaults-from-an-installed-package) and [plugin trust](https://github.com/MaxoPerf/miniperf/blob/main/site/ref/operator.md#plugin-trust).
- [Extending MiniPerf](https://github.com/MaxoPerf/miniperf/blob/main/site/guides/extending.md) covers the SDK, plugins and providers. Start with `miniperf sdk scaffold measured-plugin --typescript`.
- [Capture once, replay deterministically](https://github.com/MaxoPerf/miniperf/blob/main/agent-skill/SKILL.md): `miniperf record --from har FILE --output FILE`, then `miniperf run FILE --deterministic --baseline main`. A rerun serves recorded responses, freezes the clock and randomness, and exits 3 when a step screenshot or a recorded response drifts. Add `--update-baseline` to accept a change. Without `recordedResponses` the run prints a notice and keeps the live network. `--from session` and `--from openapi` import saved events and OpenAPI examples. A step's `visualIgnore` selectors are masked from its screenshot.
- Use the [agent skill](https://github.com/MaxoPerf/miniperf/blob/main/agent-skill/SKILL.md) or [contribute](https://github.com/MaxoPerf/miniperf/blob/main/CONTRIBUTING.md).
