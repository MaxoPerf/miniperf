<h1 align="center"><img src="https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/miniperf.svg" width="40" height="40" align="absmiddle" alt=""> MiniPerf</h1>
<p align="center"><sub>AI deterministic performance and functional tests for developers and agents</sub></p>

Run API, browser and load tests from YAML on your machine. Check each response, watch timings in the terminal and inspect the evidence when a request fails.

<p align="center">
  <a href="https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/hero.gif"><img src="https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/hero.gif" width="620" alt="The terminal shows a checkout error during a load ramp. Chrome then follows a guest checkout with the active instruction highlighted."></a>
</p>

The local test starts 25 users over 20 seconds. Users stop on failure, so at most 11 run at once. The browser recording pauses with `--break` at each instruction. The guidance panel is an overlay. GPT-4o checks the product photo through OpenRouter. [Full-size still](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/hero.png) · [Full-size video](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/hero.mp4) · [Try the Lab](https://miniperf.io/#lab)

<!-- release-notes -->

[Release notes](https://miniperf.io/releases/) · [GitHub downloads](https://github.com/MaxoPerf/miniperf/releases)

## Start with a URL

You need Node.js 22.12 or later and npm. Point this at an app you may load test:

```sh
npx @maxoperf/miniperf run http://localhost:3000 --users 10 --duration 30s
```

It runs ten users for 30 seconds and fails if any request fails. MiniPerf prints the path of the file it saved, such as `.miniperf/quick/localhost-3000.yaml`.

## Edit the file

Copy the saved file to `shop.yaml`. Add a check of the answer (`status`) and a [failure criterion](docs/failure-criteria.md) (`p95 of Home > 500ms`):

<!-- file: shop.yaml -->
```yaml
version: 1
baseURL: http://localhost:3000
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

## Install the MiniPerf CLI

`npx` needs no install. To type `miniperf` in place of `npx @maxoperf/miniperf`, install it once.

```sh
npm install -g @maxoperf/miniperf
miniperf --version
```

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
miniperf run examples/api/first-run/books.yaml --json
```

One iteration completed and none failed. The ID check happens inside the test. The summary gives the path to the saved evidence, shortened here.

```json
{"users":1,"completed":1,"failed":0,"directory":"…"}
```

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
