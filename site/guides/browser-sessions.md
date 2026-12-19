# Run a browser matrix and inspect a session
<!-- navigation {"short":"Run a browser matrix and inspect a session","group":"browser"} -->

Compare the same scenario across browsers. Review what each session records before sharing its results.

## Split users across browsers

Use one execution row per browser when the counts differ. Save this as `books.yaml`. The library fixture at port 41417 must be running.

```yaml
execution:
  # Three users total. Both rows use the same steps.
  - {scenario: library, browser: chrome, concurrency: 2}
  - {scenario: library, browser: firefox} # One user by default.
scenarios:
  library:
    steps:
      - go: http://127.0.0.1:41417/record
      - click: {css: "#reserve"}
      # Try the ID first, then the output element.
      - assertText:
          locators: [{by: id, value: status}, {by: css, value: output}]
          expected: Reserved
```

```sh
miniperf plan books.yaml --json
miniperf doctor books.yaml
miniperf run books.yaml --frozen
```

The plan lists two rows. A row selects one browser name and inherits the project and scenario options, including the viewport. Keep `--browsers` and scenario `browsers` out of this split. Each of those options assigns the same count to every browser. Use a reader that supports journey-project 1.19.0. Compile the full split once with `miniperf compile books.yaml` for AI steps. Changing a browser selection requires a new compilation. Changing the number of users alone keeps the same decisions. Live compilation accepts a single execution and browser.

Choose `chrome`, `chromium`, `firefox`, `webkit`, or `msedge`. The name `edge` selects `msedge`. Duplicate channels, Firefox mobile emulation, and CDP on non-Chromium engines fail during planning, before any steps run. For a remote Playwright session, use a `ws://` or `wss://` endpoint and omit local launch options. The plan checks compatibility offline. The runner verifies the browser version after connecting. WebKit does not certify Safari. `safari` is refused during planning with "Safari requires a WebDriver session"; MiniPerf has no WebDriver Safari path. A `--browser-endpoint` or `--browser-cdp` connection is one browser, so a scenario with several browsers fails during planning, before any connection opens.

When a browser times out during startup, check whether the message names a local launch or a remote connection. Verify the installed browser or the remote endpoint first. Set `browser.timeout` to a duration such as `30s` for a slow environment. This also changes the default action timeout.

## Manage browser sessions from Node

`BrowserSessionManager` from `@maxoperf/miniperf` leases a browser and hands out its endpoint. Point `browser.wsEndpoint` (or `browser.cdp` for an attached Chromium) at that endpoint to run a journey in it.

```js
import {BrowserSessionManager, downloadedSessionProvider} from '@maxoperf/miniperf';

const sessions = new BrowserSessionManager([downloadedSessionProvider()]);
const signal = new AbortController().signal;
console.log(await sessions.discover('downloaded', signal));
const session = await sessions.launch('downloaded', {browser: 'firefox', leaseMs: 600_000}, signal);
console.log(session.endpoint); // loopback only
await sessions.close(session.id);
```

`installedSessionProvider()` starts the Chrome or Edge on this machine. `downloadedSessionProvider()` starts Playwright builds and can `install` them. `attachedSessionProvider(browser, endpoint)` uses a browser someone else runs and leaves it running on close. A session launched by either of the first two supports `pause`, `takeover` and `resume`. Pause holds everything clients send, so their commands wait until `resume` and can time out if the pause outlasts their timeout. The browser and its pages keep running. Takeover holds clients the same way while you use the window, so it needs `headless: false`. An attached browser refuses both, because MiniPerf does not own its connections.

Each session reports `protocols`. A launched session speaks the Playwright protocol. Ask a Chrome, Edge or Chromium launch for `cdp: true` (`--cdp` on `browser serve`) to get a `cdpEndpoint` for `browser.cdp` as well. Pause holds both. The browser then also listens on a loopback debugging port that other local processes can find, so leave it off unless you need it. An attached HTTP endpoint speaks Chrome DevTools, and an attached WebSocket endpoint is taken to be a Playwright server. For a WebDriver client such as Selenium, ask a Chrome or Chromium launch for `webdriver: true` (`--webdriver` on `browser serve`). MiniPerf starts `chromedriver` from `MINIPERF_CHROMEDRIVER` or `PATH`, and the session returns `webdriver.endpoint` and the `webdriver.capabilities` to create a WebDriver session with, which attaches to the same browser. The driver must match the browser's major version. Pause holds WebDriver commands too. Edge needs `msedgedriver` named by the same variable. Firefox and WebKit sessions offer no WebDriver, and journeys themselves always run over Playwright. A requested `version` must match the browser exactly, and an attached browser refuses `version` and `headless`. MiniPerf ships no fleet or third-party provider. Implement `BrowserSessionProvider` to add one.

Anyone who reaches an endpoint controls that browser. Do not log it on a shared host or forward its port.

| `SessionError` code | Meaning | What to do |
| --- | --- | --- |
| `unsupported` | The provider cannot do this, or does not offer the browser | Check `report()` |
| `unavailable` | No such provider, or the browser is not installed | Run the install command in the message |
| `lease-expired` | The lease ended and the browser was closed | Launch a new session |
| `closed` | The session was closed | Launch a new session |
| `state` | The change is not allowed from the current state | Call `inspect` first |
| `unknown-session` | This manager never launched the ID | Use the ID returned by `launch` |

A journey whose session expires or closes fails with `browser disconnected`. Check its effects before retrying.

From a terminal, `miniperf browser list` shows the local browsers, `miniperf browser install firefox` downloads a Playwright build, and `miniperf browser serve chrome --lease 10m` prints the endpoint and keeps the browser open until the lease ends or you press Ctrl+C. Add `--version VERSION` to refuse any other browser version, or `--headed` to show the window. While it serves, type `inspect`, `pause`, `takeover`, `resume` or `close` and press Enter.

An MCP server started with `--allow-browser-debug` offers the same through `browser_session`. Its sessions close when the server stops.

## Capture a browser session

Add this top-level setting to the project and run with `--trust-tools --output out` after reviewing the project.

```yaml
browser:
  recording:
    har: true
    trace: true
    video: true
```

For video, install the Playwright encoder with `npx playwright-core@1.59.1 install ffmpeg`. `doctor` reports it as missing, and a run stops before the browser starts without it. Each session writes under `out/user-N/session-*/`. The HAR contains request methods, origins, paths, response status and timing data. It omits query strings, cookies, headers and bodies. Paths can still identify users. Traces, screenshots and video can contain sensitive page content. Keep those files private.

Use `- screenshot: receipt.png` for a named capture. Use `- download: { css: '#receipt', file: receipt.pdf }` to click and save the resulting file in the private session directory. The name is a plain file name, an existing file is never replaced and `save` receives the size in bytes. Downloads require **journey-project 1.20.0** and `--trust-tools`. Use `- upload: { css: 'input[type=file]', file: fixtures/receipt.txt }` to pick a file. File uploads require literal paths inside the YAML project directory. Recompile after changing a file. File actions and page scripts require `--trust-tools`.

## Run reviewed page scripts

Use a page script when a browser action needs the page’s JavaScript context. Start with [a five-step cart example](../../examples/api/journey/page-script.yaml). It uses the initial blank tab in local Chrome. No server, provider or MaxoPerf account is required.

```sh
miniperf compile examples/api/journey/page-script.yaml --live --trust-tools --json
miniperf run examples/api/journey/page-script.yaml --frozen --trust-tools --json
```

Expect five steps, one completed iteration and zero failures. Both commands execute the scripts. Review the entire project before enabling `--trust-tools`. This permission also authorizes other trusted features in the project. Local permission does not grant hosted execution.

```yaml
- scriptEval:
    vars:
      read: [quantity]
      write: [quantity]
    code: |
      vars.quantity = Number(vars.quantity) + 1
      document.title = `Items ${vars.quantity}`
- storeEval:
    vars: {}
    expression: document.title
  save: summary
- assertEval:
    vars: {read: [summary]}
    expression: vars.summary === "Items 2"
```

With a `vars` mapping, the runner treats JavaScript as literal source. Pass values through `vars.name` instead of splicing values into code. An empty mapping gives the script no journey variables. Scripts without this mapping retain the earlier interpolation behavior during ordinary replay.

- `read` supplies only the named ordinary variables. The page can see their values. Keep credentials out of these lists. Accessing a missing value fails the step.
- `write` allows assignment and deletion. It grants no access to the previous value. Strings stay strings. Other JSON values become JSON text. Use `JSON.parse` to read structured data.
- `reset` allows `vars.reset("quantity")` to restore the current iteration’s starting value. With no arguments, `vars.reset()` restores all names on that list. A variable without a starting value becomes unset.
- A successful step commits changes for the current virtual user. With `variablesLifetime: virtualUser`, assignments and deletions persist until reset. A failed assertion discards variable changes. Browser side effects can still occur.

MaxoPerf exports static variable references for these three actions. Convert computed access such as `vars[key]` and embedded configuration placeholders to explicit names before export. Keep scripts separate from AI-generated actions. The MaxoPerf managed runner currently rejects projects requiring the browser script permission.

## Check the example

Inspect the plan for [browsers.yaml](../../examples/api/journey/browsers.yaml) from the directory containing `examples/`. The preview reads the project without starting traffic.

```sh
miniperf plan examples/api/journey/browsers.yaml --explain
```

Inspect the execution plan for browsers.yaml.

[MiniPerf browser reference](https://miniperf.io/library/ref-browser.html) · [Back to the learning paths](../../docs/journeys.md#choose-a-learning-path)
