# Run your first API test
<!-- navigation {"group":"setup","short":"First API test"} -->

Load a URL, turn the run into a file, then check that the Books API returns book 17 first. Everything runs on your own machine. You need Node.js 22.12 or later and npm. You can leave Chrome closed and skip account setup## Start with a URL

You need Node.js 22.12 or later and npm. Start the [Books server](#start-the-books-server) from the download below, or use an app you may load test.

```sh
npx @maxoperf/miniperf run http://127.0.0.1:41417/record --users 10 --duration 30s
```

It runs ten users for 30 seconds and fails if any request fails. MiniPerf prints the path of the file it saved, such as `.miniperf/quick/127.0.0.1-41417.yaml`.

## Edit the file

Copy the saved file to `shop.yaml`. Add a check of the answer (`status`) and a [failure criterion](../../docs/failure-criteria.md) (`p95 of Home > 500ms`):

<!-- file: shop.yaml -->
```yaml
version: 1
baseURL: http://127.0.0.1:41417
execution:
  - {scenario: quick, executor: http, concurrency: 10, duration: 30s}
scenarios:
  quick:
    steps:
      - request: {url: /record, status: 200}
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

The run exits 0 when every rule holds and 3 when one fails. All keys are in the [journey syntax](../../docs/journey-syntax.md).

## Put it in CI

Commit `shop.yaml` and run it in your pipeline:

```sh
npx @maxoperf/miniperf ci --tests shop.yaml
```

The app must be reachable from the CI job. See [MiniPerf in CI](../../docs/ci.md) for GitHub Actions, GitLab and reports.

.

## Install MiniPerf and get the files

In **terminal A**, start in an empty directory. Install the CLI once.

```sh
npm install -g @maxoperf/miniperf
miniperf --version
```

[Download the examples](https://miniperf.io/assets/miniperf-examples.zip) into this directory. The CLI installation alone doesn't create a project here. Unzip the file in place, keeping the folders together.

```sh
unzip miniperf-examples.zip
```

If you use a graphical extractor, open the folder that contains `examples/`. Use that same folder in both terminals.

## Start the Books server

In **terminal A**, start the [local server](../../examples/api/journey/server.mjs).

```sh
node examples/api/journey/server.mjs
```

Wait for `Library ready at http://127.0.0.1:41417`. Leave this terminal running. If the port is busy, stop your previous Books server before trying again.

## Check the first book

Open **terminal B** in the same folder. Open [books.yaml](../../examples/api/first-run/books.yaml) in your editor. The download already contains this test. If you're writing it yourself, save this as `examples/api/first-run/books.yaml`.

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

The request supplies the reader name the server expects. It must return HTTP 200. The [JSONPath assertion](https://miniperf.io/library/ref-journey.html#api-assertions-extraction-and-saved-responses) reads the first entry in the `books` array and checks that its numeric ID is 17. A successful response with a different first book would fail the test.

```sh
miniperf run examples/api/first-run/books.yaml --json
```

Look for this summary. The path is shortened here.

```json
{"users":1,"completed":1,"failed":0,"directory":"…"}
```

One user completed one iteration and zero iterations failed. The ID check ran inside the test. The summary counts iterations and tells you where MiniPerf saved the evidence.

## Reproduce a 401 and recover

Remove the `headers:` line and the indented `X-Reader: guest` line. Save the file and run the same command in terminal B. MiniPerf exits with code 3 and prints `Failure criterion 1 failed (fail>0%)` on standard error, because the file has the criterion `fail > 0%`. The server rejected the request before returning the book list. Without `--json`, the terminal also shows a block with the step, its file and line, and `status  expected 200, got 401`.

To inspect the failure, leave the header out and run once more. Use a fresh output directory named `failed` in terminal B's current folder.

```sh
miniperf run examples/api/first-run/books.yaml --json --output failed
```

After the expected nonzero exit, redirect the inspection to a fresh `failed.json` file. In an interactive terminal, `inspect` opens a dashboard by default. Redirecting its output saves JSON instead. Print just the summary with Node.js.

```sh
miniperf inspect failed --tier=request --filter=failed_assertion > failed.json
node -p "JSON.stringify(require('./failed.json').summary)"
```

Look for `"count":1` and `"responseCodes":{"401":1}` in the summary. That single failed request confirms the server refused the missing header.

Restore both lines with the original indentation and run again. Check for `"completed":1` and `"failed":0`. If the connection fails, check that terminal A still shows the ready message and that the URL matches the server.

Press **Ctrl+C** in terminal A to stop the server. Keep the results you need before deleting the ZIP and disposable example directory, including `failed/`, `failed.json` and `examples/api/first-run/.miniperf/`.

## Choose your next test

- **API**. [Pass the ID to a second request](api-data.md).
- **Load**. [Add users and a response time criterion](performance.md).
- **Browser**. [Compile and replay a reservation in Chrome](https://miniperf.io/library/guide-start.html).
- **AI**. [Choose which actions to compile or evaluate live](compilation.md).
- **Existing scripts**. [Choose an executor](https://miniperf.io/library/executors.html) or [import saved results](import-results.md).
- **Agents**. [Connect an assistant with MCP](mcp.md).

For automation, [check the exit status in CI](../../docs/terminal.md#piped-and-ci-output). For a managed run, [review what goes to MaxoPerf](../../docs/maxoperf.md) and choose an approved target the workers can reach. A worker's loopback address points to the worker itself.
