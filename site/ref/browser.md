# Browser actions

Use these actions in a MiniPerf journey under `scenarios.<name>.steps`. The native driver uses Playwright. Each virtual user opens an isolated browser context on demand and keeps it across iterations. A browser matrix gives **each** browser the configured concurrency. Two users on two browsers can open four sessions.

Follow the [selector guide](guide-selectors.html) or open the [runnable browser example](examples-journey-browse-yaml.html). An action mapping uses the browser timeout of 15 seconds unless you set `browser.timeout` or a per-action `timeout`. The latter wins. For missing elements check the active frame before increasing the timeout.

## A complete browser journey

Save this as `books.yaml`. Start `node examples/api/journey/server.mjs` from the examples checkout. In a second terminal run `miniperf run books.yaml --json` with Chrome installed. Expect one completed iteration and zero failures.

```yaml
version: 1
browser:
  name: chrome
  baseURL: http://127.0.0.1:41417
  timeout: 15s  # Default for launching and for individual actions.
scenarios:
  books:
    steps:
      - go: /record
      - assertTitle: Library
      - click: {role: button, name: Reserve book}
      - assertText: {css: "#status", expected: Reserved, timeout: 3s}
      - storeText: {css: "#status"}
        save: result  # A sibling of the action, available as ${result}.
```

Write one action per step. Known YAML keys accept camelCase or kebab-case, for example `assertText` or `assert-text`. Choose one spelling per key. Values such as `notvisible` and user-defined names keep their spelling. A flat step such as `{action: click, css: "#reserve"}` also works for direct selectors. Use the nested form throughout for page references. Quote selectors starting with `#` and quote numeric-looking input or expected text.

## Browser selection and options

Set `browser` to a name or an options mapping at project or scenario level. Scenario fields replace matching project fields, including entire nested mappings. A scenario `browsers: [chromium, firefox]` replaces the single name. CLI `--browsers chromium,firefox` overrides that list. All selected browsers use the same options. Check availability with `miniperf doctor books.yaml --browsers chromium,firefox`.

| Field under `browser` | Type | Behavior |
| --- | --- | --- |
| `name` | string | `chrome` by default. Also `chromium`, `firefox`, `webkit` and `msedge`. `edge` aliases `msedge`. Choose distinct channels. WebKit does not launch Safari. |
| `headless` | boolean | Defaults to `true` for local launches. Set `false` to watch a local browser. |
| `timeout` | duration | Defaults to `15s`. A step mapping can override it with `timeout`. |
| `baseURL` | absolute URL string | Base for relative `go` URLs. |
| `version` | nonempty string | Requires an exact browser version match after launch or connection. |
| `executablePath` | nonempty path string | Launch a local executable instead of selecting the installed channel. Requires trust. |
| `device` | string | Exact Playwright device descriptor name. Firefox rejects mobile emulation. |
| `viewport` | mapping | `{width: 1280, height: 720}` in pixels. Both positive integers. Overrides the device viewport. |
| `locale`, `timezone` | strings | Context locale and timezone, for example `en-GB` and `Europe/London`. |
| `permissions` | string list | Browser permissions, for example `[geolocation]`. Engine support varies. |
| `proxy` | mapping | Required `server` string and optional `username`, `password` and `bypass` strings. |
| `frameOrigin` or `frame-origin` | Exact HTTP or HTTPS origin | Restricts child-frame text input to this origin throughout the frame hierarchy. Use a value such as `http://127.0.0.1:41417` without a trailing slash. Requires journey-project 1.18.0. |
| `wsEndpoint` | URL string | Connect to a compatible Playwright server over `ws` or `wss`. Requires trust. |
| `provider` | provider name string | One of `browserstack`, `lambdatest` or `browserbase`. Lease a Playwright-capable cloud browser. Exclusive with `cdp` and `wsEndpoint`. `saucelabs` and `appium` are WebDriver-only and fail with `capability-unsupported`. |
| `capabilities` | string mapping | Provider session capabilities, for example `{browser: chrome, os: windows}`. Needs `provider`. |
| `credentialsRef` | `env:NAME` string | Environment variable holding the provider credential. Errors name only `NAME`. Needs `provider`. |
| `cdp` | URL string | Connect to Chromium over HTTP, HTTPS, WS or WSS. Requires trust. |
| `video`, `har`, `trace` | legacy path strings | For CLI replay use `recording` booleans. Combining these paths with a recording or artifact directory fails. |
| `recording` | mapping | Optional boolean fields `har`, `trace` and `video`. Requires trust. |

Choose at most one remote transport. Omit both `headless` and `executablePath` for remote sessions. A connection opens a new context. Review endpoints, executables, scripts and files before enabling `--trust-tools`. That flag grants trust across the project.

Durations are positive numbers in **seconds** or strings using `ms`, `s`, `m`, `h` or `d`. Examples include `250ms`, `1.5s` and `1m30s`. The browser limit is 2,147,483,647 milliseconds.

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

## Selectors and fallback order

Use a selector directly, inside `target` or inside `selector`. Use only one targeting form. A string such as `"#reserve"` goes to Playwright's locator parser after named page resolution. A mapping takes one selector kind. The equivalent pair form is `{by: id, value: reserve}`. Use `target` to separate a selector's own `value` or `text` from input data.

| Selector | Match |
| --- | --- |
| `{css: "button.primary"}` | Explicit CSS. |
| `{xpath: "//button"}` | Explicit XPath. |
| `{role: button, name: Reserve book}` | Role with optional exact accessible name. Optional `elementId` also requires that DOM ID, starting with a letter followed by up to 63 letters, digits, underscores or hyphens. |
| `{label: Email}` | Exact associated label. |
| `{placeholder: Search}` | Exact placeholder. |
| `{testId: reserve}` | Playwright test ID, normally `data-testid`. |
| `{id: reserve}`, `{name: email}` | Exact HTML attribute. A `name` alongside `role` is the accessible name. |
| `{linktext: Catalogue}` | Link role and exact accessible name. In a `locators` list also the text of the link, whatever its case. |
| `{text: Reserved}` | Exact text under Playwright text matching rules. |
| `{element: book}` | Current node from an enclosing element loop in the same frame. |

```yaml
# A nonempty locators list gives a single action several candidates.
- click:
    locators:
      - {by: id, value: reserve}
      - {by: css, value: "button.primary"}
    timeout: 5s
```

- A single selector should identify a unique element. Multiple matches can cause a strict locator failure.
- Clicks and fills probe visible candidates in authored order. Clicks check enabled state, stability and hit testing. Fills require an editable, fillable target. MiniPerf never replays a dispatched interaction on another candidate.
- Other element actions and reads select the first attached match in authored order. An assertion mismatch stays on that choice. A passing alternative cannot hide the mismatch.
- Visibility waits consider all visible candidates. Presence waits consider all attached candidates. Negative waits require the matching set to clear. Clickability uses readiness probes.

## Page maps and element loops

Register page objects under the project-level `pages` mapping. Save this example as `library.yaml` beside `books.yaml`.

```yaml
# match helps live suggestions. Explicit references resolve through elements.
match:
  url: http://127.0.0.1:41417/record
  title: Library
elements:
  reserve: {role: button, name: Reserve book}
  status:
    locators:
      - {by: id, value: reservation-status}
      - {by: css, value: "output#status"}
```

Replace the project with this version to use the map.

```yaml
version: 1
pages: {library: library.yaml}
scenarios:
  books:
    steps:
      - go: http://127.0.0.1:41417/record
      - click: library.reserve
      - assertText: {target: library.status, expected: Reserved}
      - forEach: {elements: library.reserve}
        as: book
        steps:
          - storeText: {element: book}  # Read the original matched node.
            save: caption
```

Use static project-relative file paths. Keep map entries as selector mappings and supply input, timeouts and expected values on the action. An explicit `page.element` reference uses exactly two names. Missing elements of a registered page fail resolution. Use `{css: "library.reserve"}` to force literal CSS. The optional `match` metadata never navigates or asserts the page. Suggestions compare the origin, individual path segments and optional title, supporting case-insensitive `*` wildcards within segments and titles.

Use named targets for pointer actions, form actions, element reads, element waits, `assertText` and `assertValue`. Both drag endpoints and `forEach.elements` accept names. Use direct iframe selectors for `switchFrame`. Inside `ai.compiled`, named targets are available for `click`, `type`, `storeText`, `storeValue`, `assertText`, `assertValue`, `wait` and `press` under the stricter compiled action rules below.

`forEach.elements` accepts one selector or a list. The first selector gets the browser timeout. Fallbacks check the current DOM immediately. The loop snapshots all nodes of the first matching selector in document order. Zero matches skip the body. Wait explicitly if a match is mandatory. Detached nodes cannot be used for interactions. A replacement node with the same selector does not inherit the binding.

Inspect `pageUses` with `miniperf plan books.yaml --explain --json`. For a pinned scenario, preview a targeted locator refresh with `miniperf project pin-flows books.yaml --scenario books --element library.status`. Review the new locator and revision before applying and recompiling.

## Navigation, tabs and frames

The examples in the tables are individual step mappings. Prefix each with `- ` inside a YAML step list.

| Example | Effect |
| --- | --- |
| `go: /record` | Navigate the current page and select its main frame. Supports HTTP, HTTPS and `about:blank`. |
| `back: true`, `forward: true`, `reload: true` | Traverse history or reload the active page. |
| `openWindow: /record` | Open and activate a new tab. Relative URLs resolve against the current page. |
| `switchWindow: 0` | Activate a tab by zero-based index in the current context and return to its main frame. |
| `switchWindow: receipt` | Activate the window that the page named `receipt` (its `window.name`). |
| `closeWindow: true`, `closeWindow: 1`, `closeWindow: receipt` | Close the current, indexed or named tab. Closing the active tab selects the first remaining tab. Closing the last tab leaves an empty one in its place. |
| `resizeWindow: {width: 900, height: 700}` | Set viewport size in pixels. Use positive integers. |
| `maximizeWindow: true` | Size the viewport to the available screen dimensions. |
| `switchFrame: "index=0"` | Select a child iframe or frame by zero-based index in the current frame. |
| `switchFrame: "name=payment"` | Select an iframe or frame by its name attribute. |
| `switchFrame: {css: "iframe.checkout"}` | Resolve a frame element by direct selector and enter its content frame. |
| `switchFrame: parent`, `switchFrame: default` | Move up one frame or return to the main frame. |
| `dialog: {mode: accept, prompt: Ada}` | Arm a one-shot handler **before** the triggering step. Optional prompt text is a string. Use `dialog: dismiss` to cancel. |

Element actions, storage reads and page scripts use the selected frame. URL and title reads refer to the current tab.

An action that opens another page in the same tab, such as a click on a link, ends when that page has loaded. It waits at most the step's timeout. A page that never finishes loading does not fail the step, and the next check looks at what is there. A download or an HTTP 204 or 205 answer opens no page, so there is nothing to wait for.

The [browser recorder](../../site/guides/record-browser.md#start-from-a-browser) adds `switchFrame` steps for nested same-origin frames. Interacting with a cross-origin frame or a frame inside a shadow root prevents saving. Before replay, verify each frame destination and review the return to the main page.

## Pointer and form actions

| Example | Effect |
| --- | --- |
| `click: "#buy"`, `doubleClick: "#buy"`, `contextClick: "#buy"` | Primary, double or right click. |
| `hover: "#menu"`, `mouseOver: "#menu"` | Hover over the element. |
| `mouseOut: "#menu"` | Hover, then move the pointer to viewport coordinates (0, 0). |
| `mouseDown: "#handle"`, `mouseUp: "#slot"` | Hover over the selected target, then press or release the primary button. |
| `drag: {source: "#handle", target: "#slot"}` | Drag between selectors in the current frame. Either endpoint also accepts a bare selector list. |
| `scroll: "#footer"` | Scroll the element into view if needed. |
| `type: {label: Email, value: "reader@example.org"}` | Fill with a string, replacing the current value. An empty string clears the control. With `--trust-tools`, a file input takes the value as the project file to set, and `/dev/null` as an empty file. Write the name in the step: a variable is refused, because a page could have chosen it. A file outside the project folder is refused too. |
| `typeSecret: {css: "#password", value: "${secret.PASSWORD}"}` | Fill from a secret supplied with `--secret PASSWORD`. The page receives the value. Review any recordings. |
| `editContent: {css: ".editor", value: Draft}` | Fill an editable element, including a contenteditable region. |
| `press: {css: "#search", key: Enter}`, `keys: {css: "#search", key: "Control+A"}` | Press one Playwright key or chord on the target. |
| `keys: {css: "#search", text: "two books"}` | Type the words key by key. Give `key` or `text`, not both. |
| `select: {css: "#size", option: large}` | Select one option by string value or label. A matching visible text wins over another option with that value. |
| `check: "#agree"`, `uncheck: "#agree"` | Set the checked state on a compatible control. |
| `submit: "#order"` | Send a form, named by the form itself or by an element in it or tied to it. Outside a form, click the element. |
| `screenshot: receipt.png` | Capture the page in a new PNG or JPEG file. Requires trust. |
| `scriptEval: {code: "return document.title"}`, `storeEval: {expression: document.title}` | Run trusted JavaScript. See [script permissions](#scripts-and-recording). |
| `download: {css: "#receipt", file: receipt.pdf}` | Click the target and save the download. Requires journey-project 1.20.0, `--trust-tools` and a new filename without directories. |
| `upload: {css: "#file", file: "fixtures/book.txt"}` | Set a file input. If a button opens a file picker, target that button and set `chooser: true`. Use `files: [a.txt, b.txt]` for multiple files. Requires trust and literal paths inside the project. Recompile after editing files. |

For a fill with a `by` selector, write `type: {target: {by: name, value: email}, value: Ada}`. This keeps the selector value separate from the string to fill.

`type` and `typeSecret` fill a field at once. A page that reacts to single keys, such as a search box with suggestions, needs `keystrokes: true`:

```yaml
- type: {target: {label: Search}, value: "two books", keystrokes: true}
- keys: {target: {label: Search}, text: " in stock"}
```

With `keystrokes: true` a line end presses Enter. Date, time, color and range fields still get a valid value set. `keys` and `press` put the cursor at the end of a field that does not have the focus.

### Covered controls

`type`, `typeSecret`, `editContent`, `keys`, `press`, `select` and `submit` wait while something such as a loading screen covers the control. `keys` and `press`, and `submit` on a button, also wait while the control is hidden or disabled, except on a file input. `submit` on a form or a hidden input acts at once. The wait lasts up to 10 seconds, within the step's timeout. If the cover stays, the action is still tried.

## Waits and assertions

For an [AI condition](journey.md#poll-or-repeat-with-a-limit), write the question after `waitFor`, such as `{waitFor: "Is the summary visible?", maxAttempts: 3, timeout: 12s}`, with an explicitly approved vision provider. Each check takes a fresh observation in an isolated Chromium context. The built-in runner accepts Chrome (default), Chromium or Edge. Firefox, WebKit and any matrix containing either fail admission. For [native control exports](cli.md#native-ai-control-exports), select one Chrome or Chromium browser. Install the selected browser and, for Selenium, its matching ChromeDriver.

For selector waits, `wait` and `waitFor` accept the same target, optional `condition` and optional `timeout`. Use `pauseFor: 250ms` for a fixed delay. Prefer a positive wait for an application state over a fixed delay or a disappearance check that could pass before the indicator appears.

```yaml
# A readiness probe never submits the form.
- waitFor: {css: "#submit", condition: clickable, timeout: 5s}
- click: "#submit"
- wait: {css: "#receipt", condition: visible}
- assertText: {css: "#receipt", expected: Confirmed}
```

| Condition | Required state |
| --- | --- |
| `visible` (default) | A visible match. |
| `notvisible` | Hidden or absent. |
| `present` | Attached to the DOM, even when hidden. |
| `notpresent` | Detached or absent. |
| `clickable` | Enabled and passes a trial hover for stability and pointer access. |
| `notclickable` | No actionable target. A probe timeout alone cannot prove this. |

| Example | Comparison |
| --- | --- |
| `wait: {css: h1}`, `waitFor: {css: h1}` | Require an element. Checks visibility unless you select another condition above. |
| `pauseFor: 250ms` | Pause for a duration instead of waiting for a change. |
| `assertText: {css: h1, expected: Books}` | Required selector or named target and `expected` string. Collapse whitespace and trim both strings, then compare rendered inner text exactly. Optional `timeout` overrides `browser.timeout` (default `15s`). On timeout, check the [selector](guide-selectors.html) and the [expected page state](#a-complete-browser-journey). |
| `assert: {css: h1, text: Books}` | Compact CSS-only version of `assertText`. |
| `assertValue: {css: "#quantity", expected: "2"}` | Value of an input, list, button, option or output, using the same whitespace normalization. |
| `assertTitle: {expected: Library}` | Exact tab title, including whitespace. Also accepts `assertTitle: Library`. |
| `assertPageContains: {text: "sold out", ignoreCase: true, negate: true}` | Substring of the selected frame's rendered body text. Both booleans default to false. Use `match: regex` for a JavaScript regular expression string or `match: contains` for a literal substring. |
| `assertEval: {expression: "document.readyState === 'complete'", vars: {}}` | Evaluate once and require a truthy result. Requires trust. |
| `assertEval: {expression: "window.ready === true", timeout: 10s}` | Repeat until the result is truthy or the time ends. An unset variable fails at once. Requires trust. |

Text, value, title and page-content assertions poll for a match within the configured timeout. Reads and assertions after a change also allow a short DOM settling period. After navigation and many interactions MiniPerf checks pending fetch and XHR requests in the active frame for up to five seconds. Two capped waits disable that automatic request check for the session. Explicit waits still work. Timers, background workers and WebSockets may update the page later.

## Read, save and share state

Add `save: variableName` beside the action to retain its result. Reference it as `${variableName}` in a later step. Ordinary variables reset each iteration unless `variablesLifetime: virtualUser` is selected. Browser cookies and storage follow the browser session.

| Example | Result or effect |
| --- | --- |
| `read: {css: h1}`, `storeText: h1` | Rendered inner text. |
| `read: {css: a, attribute: href}`, `storeAttribute: {css: a, attribute: href}` | Attribute string or null. |
| `storeValue: "#quantity"` | Value of an input, list, button, option or output, as a string. |
| `storeTitle: true` | Current page title. |
| `storeUrl: true`, `storeUrl: {queryParam: item}` | Full URL or first matching query parameter, null if absent. |
| `storeStorage: {area: local, key: cart}` | Value or null from `local` or `session` storage. |
| `setCookie: {cookie: theme, value: dark}` | Add a cookie for the current page. Optional `url` sets a different destination explicitly. |
| `storeCookie: theme` | First matching cookie value for the current URL. An absent cookie returns no value. |
| `storeCookie: {cookie: theme, required: true}` | The same, but the step fails with `Cookie "theme" was not found` when it is absent. `storeUrl` with `queryParam`, `storeStorage` and `storeAttribute` also take `required: true`. |
| `clearCookies: true` | Clear cookies across this user's browser context. |
| `storeString: {value: Ready}`, `echoString: Ready` | Return a string for use with `save`. |

A value that `storeCookie`, `storeStorage` or a page script takes from cookies or web storage counts as secret: results, logs and reports show it as `[redacted]`. The same holds for a string or a script result made of a secret. The next steps use the real value.

On an API `request`, use `cookieTransfer: to-browser` to import response cookies into the browser, `from-browser` to send browser cookies with the API request or `both` for both directions. This does not transfer authorization headers or web storage.

Browser steps can carry sibling `headers` mappings. More specific headers override inherited values. Injection targets the first nonblank navigation origin and does not forward overrides across origins. Avoid transport headers. Browser overrides reject `Host`, `Connection`, `Content-Length`, `Transfer-Encoding`, `Cookie` and `Proxy-Authorization`.

## Scripts and recording

Use `scriptEval` for a JavaScript function body, `storeEval` for an expression result and `assertEval` for a truth check. All three require `--trust-tools`. With `vars`, the code is literal. Give the page only the ordinary variables it needs.

```yaml
# Grant write access without exposing other variables.
- scriptEval:
    vars: {write: [bookTitle]}
    code: "vars.bookTitle = document.title"
- storeEval:
    vars: {}
    expression: document.title
  save: title
- assertEval:
    vars: {read: [title]}
    expression: vars.title === document.title
```

`vars.read` allows reads, `vars.write` allows assignment and deletion, and `vars.reset` allows restoring named values to their iteration defaults. Use arrays of variable names. Variable changes commit only on success. A failed assertion cannot undo page changes. When `scriptEval`, or any script with `vars`, throws, the failure says `The page script threw:` and the thrown message, cut and with known secrets replaced. Other browser errors stay general, because their texts can hold typed values. Without `vars`, ordinary replay interpolates script strings. Keep credentials and untrusted input out of scripts.

```yaml
# Project options. File output requires --trust-tools and a private output directory.
browser:
  recording: {har: true, trace: true, video: true}
```

Run with `--trust-tools --output out` after review. Each session writes under `out/user-N/session-*/`. Use `browser.recording` booleans instead of top-level recording paths. Video needs the Playwright FFmpeg build. `network.har` keeps origins, paths, methods, status and timings while omitting queries, headers, cookies and bodies. Paths, `trace.zip` snapshots and video may still reveal sensitive information.

Use `screenshot: receipt.png` or `screenshot: {path: receipt.jpg, fullPage: true}` for a named capture. Choose a PNG or JPEG filename without directory components. Existing files are never overwritten. A name that is taken again in the same session is saved as `receipt-2.png`, `receipt-3.png` and so on. `screenshot: true` captures bytes without naming a file. All screenshot forms require trust.

## Browser action options

These keys belong inside the action or selector mapping. Dots show nesting. You can use either spelling of each key, once per mapping.

| Field | Values |
| --- | --- |
| `selector.testId` | String matching a Playwright test ID. Also accepts `test-id`. |
| `selector.elementId` | Optional DOM ID on a role selector. Also accepts `element-id`. |
| `assertPageContains.ignoreCase` | Optional boolean, false by default. Also accepts `ignore-case`. |
| `storeUrl.queryParam` | Name of the query parameter to read. Omit for the full URL. Also accepts `query-param`. |
| `screenshot.fullPage` | Optional boolean, false by default. Set to true for the entire scrollable page. Also accepts `full-page`. |
| `upload.chooser` | Optional boolean, false by default. With `true`, click the selected element and supply files to the picker it opens. |
| `upload.file`, `upload.path` | Project-relative file path for a single upload. `file` takes precedence. |
| `upload.files` | List of project-relative file paths. Takes precedence over the single-file options. |

## Limits inside compiled AI steps

`ai.compiled` accepts one supported action or a list of 1–40 actions. The full browser action list above applies to ordinary journey steps. Compiled alternatives use a narrower contract even when runtime mode is active.

| Supported actions | Constraints |
| --- | --- |
| `go` | Absolute HTTP or HTTPS URL without credentials, query or fragment. |
| `click`, `storeText`, `storeValue` | One CSS, role with name, label, test ID or text selector, or an ordered `locators` list. A read must be the only action and needs a parent `save`. |
| `type`, `assertText`, `assertValue` | Use `target` with a single selector, direct `css` or `locators`. Supply a string `value` for type or `expected` for assertions. |
| `press` | CSS or `locators` plus a string `key`. |
| `wait` | A supported target alone, or CSS or `locators` with both `condition` and `timeout`. Timed waits accept `visible`, `notvisible`, `present`, `notpresent` or `clickable` and a positive one-to-five-digit integer followed by `ms` or `s`. |
| `assertTitle`, `assertPageContains` | Use the mapping forms with `expected` or `text` respectively. |

Compiled fallback lists contain 1–100 pairs of `by` and `value`. Use `id`, `name`, `css`, `xpath` or `linktext`. Match the declared AI intent to the actions. A multi-action `act` sequence may mix interactions and assertions. A `type` intent must supply matching input. Remove the pin before choosing `compile-on-run`.
