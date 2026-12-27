# Compare CSV-driven load across engines

<!-- navigation {"aliases":["k6 HTTP","k6 browser"]} -->

Use the same two book IDs to check HTTP responses or the page a browser displays.

## Start the Books server

With Node.js 22.16 or later (not 23) and the MiniPerf CLI installed, start two terminals in the directory containing `examples/`. In the first, start the [Books server](server.mjs) and wait for `Books ready`.

```sh
node examples/engines/load-lab/server.mjs
```

## k6 HTTP

[Start the Books server](#start-the-books-server) if needed. In the second terminal, review [k6.js](k6.js) and run the following commands. MiniPerf can download k6 on first use. The script makes two local requests and MiniPerf saves results in `artifacts/k6`.

The file [`k6.yaml`](k6.yaml):

<!-- file: examples/engines/load-lab/k6.yaml -->
```yaml
# Drive a k6 script with YAML load settings
# The loadSource field gives YAML control of concurrency and iterations. One user
# makes two passes through k6.js. The script indexes items.csv with the current
# iteration number and checks the response body.
execution:
  - executor: k6
    scenario: books
    loadSource: yaml  # MiniPerf passes the load settings to the script.
    concurrency: 1
    iterations: 2     # One reader makes two lookups.
    # Timed alternative: remove iterations, set concurrency to 4 and uncomment both lines.
    # holdFor: 6s     # Total time, including the ramp.
    # rampUp: 2s      # Four seconds remain at the target load.
    files: [items.csv]  # Include the CSV when packaging this script.
scenarios:
  books:
    script: k6.js     # The script reads items.csv beside it.
reporting:
  - module: passfail
    criteria:
      - fail > 0%
```

```sh
miniperf -n -o settings.artifactsDir=./artifacts/k6 examples/engines/load-lab/k6.yaml
miniperf inspect ./artifacts/k6 --plain
```

Look for `atlas` and `novel` in the server log and two transactions with zero known failures. Restore [items.csv](items.csv) if either book is missing. The script also checks each response body. A failed check breaks its threshold even if the server returned 200.

[Watch k6 HTTP run both CSV rows](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/example-load-lab-k6-yaml.gif) · [Full-size still](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/example-load-lab-k6-yaml.png)

The clip runs:

```sh
miniperf k6.yaml
```

## Compare the seven targets

Select a setup guide in the first column. For the linked YAML files, replace `k6.yaml` in the [k6 HTTP command](#k6-http) with the chosen filename and use a fresh results directory. The table lists the versions used for local testing and the expected results. Each example uses the loopback server. A managed worker needs an authorized target it can reach and a compatible deployment. [Check packaging and worker limits](https://miniperf.io/library/guide-pack-requests.html#which-other-examples-can-i-upload) before transferring any files.

| Setup | Local example and expected result | Managed limit for this example |
| --- | --- | --- |
| [JMeter](https://miniperf.io/library/guide-jmeter.html) 5.6.3 and Java | [jmeter.yaml](jmeter.yaml) sends two requests on one thread. | Keep the CSV beside the generated request plan. Local live control stays on the client. |
| [k6 HTTP](https://miniperf.io/library/guide-k6.html) 0.54.0 | [k6.yaml](k6.yaml) checks both response bodies. | Keep `loadSource: yaml` and declare the CSV in `files`. |
| [k6 browser](#k6-browser) 0.54.0 and Chrome | The script below checks two rendered book IDs. | Workers reject this local schedule without declared limits and a browser grant. |
| [Gatling](https://miniperf.io/library/guide-gatling.html) 3.13.5, JDK and populated offline Maven repository | [gatling.yaml](gatling.yaml) sends six requests across two users. | Convert the feeder to a portable CSV request list. Check worker support. |
| [Locust](https://miniperf.io/library/guide-locust.html) 2.47.0 and Python | [locust.yaml](locust.yaml) repeats both lookups for 30 seconds. The count varies. | Replace the Python script with generated requests and a fixed schedule. |
| [Selenium](https://miniperf.io/library/guide-selenium.html) 4.37.0, local pytest environment, Chrome and matching driver | [selenium.yaml](selenium.yaml) runs two isolated Chrome cases. | This pytest suite runs locally. Recreate supported steps as a native journey. |
| [Playwright Test](https://miniperf.io/library/guide-playwright.html) 1.59.1 and matching Chromium | [playwright.yaml](playwright.yaml) runs two cases in separate processes. | This spec runs locally. Use a native journey for managed replay. |

## k6 browser

Use k6 0.54.0. MiniPerf installs the pinned Chrome when the machine has none. [Start the Books server](#start-the-books-server) if needed. From the directory containing `examples/`, run `node examples/engines/load-lab/server.mjs` in another terminal and wait for `Books ready`.

To run your own Chrome instead, set `K6_BROWSER_EXECUTABLE_PATH` to its absolute executable path. In a disposable copy of `examples/engines/load-lab/`, save this as `ui.js` beside the original [items.csv](items.csv).

```js
import { browser } from 'k6/browser';

const books = open('./items.csv').trim().split(/\r?\n/).slice(1);
export const options = {
  scenarios: {
    ui: {
      executor: 'shared-iterations', vus: 1, iterations: 2,
      options: { browser: { type: 'chromium' } },
    },
  },
};

export default async function () {
  const item = books[__ITER];
  const page = await browser.newPage();
  try {
    await page.goto('http://127.0.0.1:8787/?item=' + encodeURIComponent(item));
    const actual = await page.locator('#item').textContent();
    if (actual !== item) throw new Error('Unexpected book');
  } finally {
    await page.close();
  }
}
```

Save this as `ui.yaml` in the same folder. The script defines the browser and the load together. Adding a local YAML schedule would override the browser configuration, so MiniPerf rejects it.

<!-- file: ui.yaml -->
```yaml
execution:
  - executor: k6
    scenario: books
    loadSource: script
scenarios:
  books:
    script: ui.js
```

Run from the folder containing `ui.yaml`. Keep the server running. The browser visits the two local pages and MiniPerf writes results to `ui-out`.

```sh
miniperf -n -o settings.artifactsDir=ui-out ui.yaml
miniperf inspect ui-out --plain
```

Expect two completed iterations and exit code 0. Chrome can also request `/favicon.ico`. The lab has no icon, so that request can return 404 in the browser metrics even when both book checks pass.

To check failure reporting, replace `actual !== item` with `actual !== 'missing'` and use a new output directory. Expect a script error and a nonzero exit. Restore the comparison. When finished, stop the server with Ctrl+C and remove the disposable files.

This local YAML omits the peak concurrency and duration required for a managed script. A worker also rejects browser scenarios without explicit platform authorization. See [k6 schedule and worker checks](https://miniperf.io/library/docs-k6-options.html#choose-the-k6-schedule).

## Project files

- [Feed a generated Gatling test from a CSV file](gatling.yaml)
- [Check a book and an expected 404 with JMeter](jmeter-assertions.yaml)
- [Resize a JMeter test while recycling its data](jmeter-live.yaml)
- [Keep the workload definition in a JMX file](jmeter-script.yaml)
- [Generate a two-request JMeter workload](jmeter.yaml)
- [Change the size of a generated k6 test](k6-live.yaml)
- [Drive a k6 script with YAML load settings](k6.yaml)
- [Give each Locust reader a book list](locust.yaml)
- [Run two Playwright cases in isolated processes](playwright.yaml)
- [Turn CSV rows into isolated Selenium cases](selenium.yaml)

[All examples](../../README.md)
