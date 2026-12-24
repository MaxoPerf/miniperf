# browser executor: MiniPerf's own browser engine

Runs the steps of a journey in real browsers driven by MiniPerf through Playwright, one browser context per user. Use it to test a flow as a visitor sees it.

The example needs Google Chrome and `node examples/engines/load-lab/server.mjs`, a loopback server on port 8787.

<!-- file: books.yaml -->
```yaml
version: 1
execution:
  - scenario: books
    executor: browser
    concurrency: 1
    iterations: 1
scenarios:
  books:
    steps:
      - go: http://127.0.0.1:8787/?item=atlas
      - assertTitle: Books
      - assertText: {css: "#item", expected: atlas}
```

```sh
miniperf run books.yaml --output results
```

The summary shows one completed iteration and no failures. `miniperf doctor books.yaml` checks that the browser is installed.

## Settings

| Setting of the `execution` row | Type and default | Meaning |
| --- | --- | --- |
| `scenario` | name, required | Scenario from `scenarios`. |
| `executor` | `journey` (default), `http` or `browser` | `journey` also starts a browser for steps that need one. `browser` marks the row as a browser test, which keeps the run on one core and refuses `transport` and `requestHooks` plugins. |
| `driver` | unset | `playwright` is the built-in engine. With declared AI controls, `selenium`, `k6-browser` or `playwright` can run one Chrome or Chromium scenario with fixed iterations. |
| `browser` | browser name | Browser of this row. |
| `concurrency`, `rampUp`, `holdFor`, `duration`, `iterations`, `arrivalRate` | see [pacing](ref-scheduler-pacing.html) | `concurrency` counts users per browser. |

The project or scenario `browser` mapping sets `name` (default `chrome`), `headless` (true), `timeout` (15s), `viewport`, `device` and more. See [browser selection and options](ref-browser.html#browser-selection-and-options). Where the browser comes from is a [session provider](ref-session-installed.html).

## Limits and errors

- Names are `chrome`, `chromium`, `firefox`, `webkit` and `msedge` (`edge`). `safari` is refused: it needs a WebDriver session.
- `rampWorkers` does not work with browser steps.
- One machine holds far fewer browser users than HTTP users. Put HTTP users and browser users in separate rows to mix them.

## Related

- [Browser actions](ref-browser.html)
- [Test in several browsers](../../../guides/browser-sessions.md)
- [Example project: browser choices](../../../../examples/api/journey/browsers.yaml)
