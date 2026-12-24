# Test in several browsers
<!-- navigation {"group":"browser"} -->

Compare the same scenario across browsers. Review what each session records before sharing its results.

## Split users across browsers

Use one execution row per browser when the counts differ. Save this as `books.yaml`. The library fixture at port 41417 must be running.

<!-- file: books.yaml -->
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

For a Playwright journey, choose `chrome`, `chromium`, `firefox`, `webkit`, or `msedge`. The name `edge` selects `msedge`. Duplicate channels, Firefox mobile emulation, and CDP on non-Chromium engines fail during planning, before any steps run. For a remote Playwright session, use a `ws://` or `wss://` endpoint and omit local launch options. The plan checks compatibility offline. The runner verifies the browser version after connecting. A `--browser-endpoint` or `--browser-cdp` connection is one browser, so a scenario with several browsers fails during planning, before any connection opens.

Choosing `webkit` runs Playwright’s WebKit build. The Journey planner rejects `safari` with “Safari requires a WebDriver session”. To test Safari on macOS, MiniPerf accepts `browser: safari` in a [generated Selenium scenario](https://miniperf.io/library/ref-executor-selenium.html#inputs-and-prerequisites). Enable Remote Automation and run one visible user with the system `safaridriver`. macOS qualification is pending.

When a browser times out during startup, check whether the message names a local launch or a remote connection. Verify the installed browser or the remote endpoint first. Set `browser.timeout` to a duration such as `30s` for a slow environment. This also changes the default action timeout.

## Manage browser sessions from Node

`BrowserSessionManager` from `@maxoperf/miniperf` leases a browser and hands out its endpoint. Point `browser.wsEndpoint` (or `browser.cdp` for an attached Chromium) at that endpoint to run a journey in it.

```js
import {BrowserSessionManager, downloadedSessionProvider} from '@maxoperf/miniperf';

const sessions = new BrowserSessionManager([downloadedSessionProvider()]);
const signal = new AbortController().signal;
console.log(await sessions.discover('downloaded', signal));
const session = await sessions.launch('downloaded', {browser: 'firefox', leaseMs: 600_000}, signal);
try {
  await sessions.pause(session.id);
  console.log(sessions.inspect(session.id).state); // paused
  await sessions.resume(session.id);
} finally {
  await sessions.close(session.id);
}
```

`installedSessionProvider()` starts the Chrome or Edge on this machine. `downloadedSessionProvider()` starts Playwright builds and can `install` them. `attachedSessionProvider(browser, endpoint)` uses a browser someone else runs and leaves it running on close. A session launched by either of the first two supports `pause`, `takeover` and `resume`. Pause holds everything clients send, so their commands wait until `resume` and can time out if the pause outlasts their timeout. The browser and its pages keep running. Takeover holds clients the same way while you use the window, so it needs `headless: false`. An attached browser refuses both, because MiniPerf does not own its connections.

Each session reports `protocols`. A launched session speaks the Playwright protocol. Ask a Chrome, Edge or Chromium launch for `cdp: true` (`--cdp` on `browser serve`) to get a `cdpEndpoint` for `browser.cdp` as well. Pause holds both. The browser then also listens on a loopback debugging port that other local processes can find, so leave it off unless you need it. An attached HTTP endpoint speaks Chrome DevTools, and an attached WebSocket endpoint is taken to be a Playwright server. For a WebDriver client such as Selenium, ask a Chrome or Chromium launch for `webdriver: true` (`--webdriver` on `browser serve`). MiniPerf starts `chromedriver` from `MINIPERF_CHROMEDRIVER` or `PATH`, and the session returns `webdriver.endpoint` and the `webdriver.capabilities` to create a WebDriver session with, which attaches to the same browser. The driver must match the browser's major version. Pause holds WebDriver commands too. Edge needs `msedgedriver` named by the same variable. Firefox and WebKit sessions offer no WebDriver. The Journey YAML runner connects over Playwright. A requested `version` must match the browser exactly, and an attached browser refuses `version` and `headless`. For an existing fleet or third-party session, use [remote discovery](#control-an-existing-remote-session).

Anyone who reaches an endpoint controls that browser. Do not log it on a shared host or forward its port.

| `SessionError` code | Meaning | What to do |
| --- | --- | --- |
| `unsupported` | The provider cannot do this, or does not offer the browser | Check `report()` |
| `unavailable` | No such provider, or the browser is not installed | Run the install command in the message |
| `lease-expired` | The lease ended and the browser was closed | Launch a new session |
| `closed` | The session was closed | Launch a new session |
| `state` | The change is not allowed from the current state | Call `inspect` first |
| `unknown-session` | This manager never launched the ID | Use the ID returned by `launch` |

When you cancel a local WebDriver launch, MiniPerf stops the driver even if it is still starting. Closing a launched WebDriver session waits for the driver process to exit. If you call `close()` or `closeAll()` while cleanup is running, both calls wait for the same result. This also applies when lease expiry started the cleanup.

A late success reply to `pause`, `takeover` or `resume` cannot reopen a session. If the session has expired, the pending call rejects with `lease-expired`. If you closed it or the provider reused its ID, the call rejects with `closed`. Provider failures pass through unchanged. Launch a new session if needed and keep endpoint URLs private.

A journey whose session expires or closes fails with `browser disconnected`. Check its effects before retrying.

From a terminal, `miniperf browser list` shows the local browsers, `miniperf browser install firefox` downloads a Playwright build, and `miniperf browser serve chrome --lease 10m` prints the endpoint and keeps the browser open until the lease ends or you press Ctrl+C. Add `--version VERSION` to refuse any other browser version, or `--headed` to show the window. While it serves, type `inspect`, `pause`, `takeover`, `resume` or `close` and press Enter.

An MCP server started with `--allow-browser-debug` offers the same through `browser_session`. Its sessions close when the server stops.

## Control an existing remote session

These commands require a MiniPerf with `browser sessions` in `miniperf browser --help` and a compatible provider. Use the existing [local Node provider](#manage-browser-sessions-from-node) for local browsers.

For MaxoPerf, open a saved test's private browser preview as an editor. Set these environment variables for the same account and run. Supply the bearer token through a trusted secret manager. Keep it out of YAML, command arguments, output and version control.

| Variable | Value |
| --- | --- |
| `MINIPERF_FLEET_SESSIONS_URL` | Trusted HTTPS API origin plus `/v1/ai-steps/browser-sessions` |
| `MINIPERF_FLEET_SESSIONS_ACCOUNT_ID` | Account that owns the test |
| `MINIPERF_FLEET_SESSIONS_RUN_ID` | Fleet run ID for this preview |
| `MINIPERF_FLEET_SESSIONS_TOKEN` | Bearer credential for the preview owner |

```sh
miniperf browser sessions fleet list
```

Check the returned `sessions` array. The `playwright`, `cdp` and `webdriver` booleans in `protocols` describe each session independently. They do not grant permission to attach. Fleet sessions also report the viewport width and height in CSS pixels and the lease expiry in Unix milliseconds. If a listed lease has expired, refresh discovery before choosing a session. Connection URLs and credentials stay with the provider. Set `SESSION` to an ID from the list before choosing a command.

```sh
miniperf browser sessions fleet inspect "$SESSION"
miniperf browser sessions fleet pause "$SESSION"
miniperf browser sessions fleet takeover "$SESSION"
```

In a private preview, let any current compilation finish first. Pause blocks new compilation. Takeover allows a human to interact through the existing MaxoPerf preview. After checking the page, release control with `miniperf browser sessions fleet resume "$SESSION"`. To end the session, use `miniperf browser sessions fleet close "$SESSION"`. A close ends access for all clients. On an ownership error, check the account and run. If the original lease expires while a command is in flight, MiniPerf can confirm only a close, even if the provider extends the lease. After an unconfirmed change, inspect the provider state before issuing another command.

For an independent provider that implements this protocol, use `third-party` in place of `fleet` and the prefix `MINIPERF_THIRD_PARTY_SESSIONS_`. The account ID is optional for that provider. A raw CDP, WebDriver or Playwright endpoint cannot act as the sessions collection. The provider must implement run-scoped discovery and owner-checked actions. HTTP is allowed only on loopback for local adapters. Redirects are refused.

From Node, pass the trusted destination explicitly. Use `sessions.control(id, 'pause')` only after checking the session and its supported actions.

```js
import {remoteBrowserSessions} from '@maxoperf/miniperf';

const sessions = remoteBrowserSessions('fleet', {
  url: process.env.MINIPERF_FLEET_SESSIONS_URL,
  accountId: process.env.MINIPERF_FLEET_SESSIONS_ACCOUNT_ID,
  runId: process.env.MINIPERF_FLEET_SESSIONS_RUN_ID,
  token: process.env.MINIPERF_FLEET_SESSIONS_TOKEN
});
console.log(await sessions.discover());
```

MCP access requires `--allow-browser-debug` and an explicit `MINIPERF_FLEET_SESSIONS_ALLOW_MCP=1` or `MINIPERF_THIRD_PARTY_SESSIONS_ALLOW_MCP=1` in the server environment. Call `browser_session` with `{"provider":"fleet","action":"list"}`. Add `session` for one ID. Changes require `--allow-writes` and client confirmation for each action. Stopping MCP leaves remote sessions under provider control.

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

The file [`page-script.yaml`](../../examples/api/journey/page-script.yaml):

<!-- file: examples/api/journey/page-script.yaml -->
```yaml
# Limit the variables that page scripts can change
# The first script reads and updates quantity and sets the title. storeEval saves
# the title as summary. A later script resets quantity and deletes summary using
# separate permissions.
version: 1
browser: chrome
variables:
  quantity: "1"
scenarios:
  cart:
    steps:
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
          vars:
            read: [summary]
          expression: vars.summary === "Items 2"
      - scriptEval:
          vars:
            reset: [quantity]
            write: [summary]
          code: |
            vars.reset("quantity")
            delete vars.summary
      - assertEval:
          vars:
            read: [quantity, summary]
          expression: vars.quantity === "1" && !("summary" in vars)
```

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

## Follow a browser session control

For local WebDriver sessions, the launcher owns the driver until its status check succeeds. On cancellation or startup failure, the launcher waits for the driver to exit before returning the error. After startup, the session provider handles cleanup. It closes the relays and stops the driver and browser together. A driver that ignores the stop signal gets half a second before MiniPerf forces it to exit.

The manager removes the endpoints from the session record as soon as the lease ends or a caller closes the session. Concurrent close calls share the pending cleanup, including any error. Once cleanup settles, another close returns without calling the provider again.

The [browser session manager](#manage-browser-sessions-from-node) keeps a record for each lease. When a provider confirms a pause, takeover or resume, the manager checks that the original record still owns the ID and that its lease is live. This second check matters when a reply arrives before the expiry timer runs or after a provider reuses an ID. Close and expiry discard the endpoints before asking the provider to release the browser. A late reply cannot restore access or trigger a second release.

## Choose browsers for a run

The [library browser project](../../examples/api/journey/browsers.yaml) selects Firefox at the project level and a 720 × 800 viewport in the scenario. The scenario inherits Firefox. Use `browser.name` to switch one scenario to another browser or `browsers: [chromium, firefox]` on a scenario to run both. A command-line selection overrides the list for that run.

From the repository root, check the selected browsers before starting the fixture.

<!-- file: examples/api/journey/browsers.yaml -->
```yaml
# Set a Firefox viewport for a reservation
# The project selects Firefox. The library scenario supplies a 720 by 800 viewport,
# opens /record and clicks #reserve. The assertion tries the status ID before the
# output selector.
version: 1
browser: firefox
scenarios:
  library:
    browser:
      viewport: {width: 720, height: 800}
    steps:
      - go: http://127.0.0.1:41417/record
      - click: {css: "#reserve"}
      - assertText: {locators: [{by: id, value: status}, {by: css, value: "output"}], expected: Reserved}
```

```sh
miniperf plan examples/api/journey/browsers.yaml --json
miniperf doctor examples/api/journey/browsers.yaml --browsers chromium,firefox
```

If either executable is missing, install the matching Playwright builds with the command that `doctor` prints, for example `npx playwright-core@1.59.1 install chromium firefox`. Keep the version: another Playwright release downloads browser revisions that this build does not start. Playwright verifies these downloads itself and honors `HTTPS_PROXY`, `PLAYWRIGHT_DOWNLOAD_HOST` and `PLAYWRIGHT_BROWSERS_PATH`. On Linux, `npx playwright-core@1.59.1 install-deps webkit` installs system libraries and needs root. On a distribution that this Playwright release does not list, such as Ubuntu 26.04, set `PLAYWRIGHT_HOST_PLATFORM_OVERRIDE=ubuntu24.04-x64` for both the install and the run.

Start `node examples/api/journey/server.mjs` in a separate terminal and run the same project twice.

```sh
miniperf run examples/api/journey/browsers.yaml --json
miniperf run examples/api/journey/browsers.yaml --browsers chromium,firefox --json
```

Expect one completed iteration in the first run and two in the second. Each browser gets the configured number of users. Stop the fixture with Ctrl+C.

## Check the example

Run [browsers.yaml](../../examples/api/journey/browsers.yaml) from the directory containing `examples/`. Start `node examples/api/journey/server.mjs` in another terminal first.

The file [`browsers.yaml`](../../examples/api/journey/browsers.yaml):

<!-- file: examples/api/journey/browsers.yaml -->
```yaml
# Set a Firefox viewport for a reservation
# The project selects Firefox. The library scenario supplies a 720 by 800 viewport,
# opens /record and clicks #reserve. The assertion tries the status ID before the
# output selector.
version: 1
browser: firefox
scenarios:
  library:
    browser:
      viewport: {width: 720, height: 800}
    steps:
      - go: http://127.0.0.1:41417/record
      - click: {css: "#reserve"}
      - assertText: {locators: [{by: id, value: status}, {by: css, value: "output"}], expected: Reserved}
```

```sh
miniperf run examples/api/journey/browsers.yaml
```

[Compare the seven Books examples](../../examples/engines/load-lab/README.md#compare-the-seven-targets) · [MiniPerf browser reference](https://miniperf.io/library/ref-browser.html)
