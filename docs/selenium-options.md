# Selenium settings and generated scripts

What MiniPerf generates for a Selenium scenario, and how your own Selenium scripts report steps and test data. To run your first test, follow [Run Selenium tests](../site/guides/selenium.md).

Generated journeys and Python suites accept `concurrency`, `iterations`, `rampUp` and `holdFor`. Each user runs each repeat in its own pytest process and browser, with fresh variables. `holdFor` starts after `rampUp`, and journeys already running then are allowed to finish. With `iterations` as well, the first limit reached ends the run. `throughput` and `steps` are rejected. A Python suite with `runner: pytest` runs once as a whole suite instead. It takes `concurrency` but rejects `iterations` above 1, `rampUp` and `holdFor`.

## Branches, loops, frames and windows

Generated Selenium uses Chrome by default. Set `browser: firefox` in the scenario for Firefox. Point `modules.selenium.geckodriverPath` (or `geckodriver.path`) and `firefoxBinary` at local executables when they are not on the default path. Failed response capture and the proxy recorder require Chrome. Firefox and Safari report when capture is unavailable. Set `browser: edge` for Microsoft Edge, with its options under `ms:edgeOptions`.

For **Safari on macOS**, enable Remote Automation for Safari and install pytest and Selenium. Run the [cart example](#capture-the-viewport-after-a-fallback-click) with `miniperf cart.yaml -o scenarios.cart.browser=safari -o modules.selenium.headless=false`. The generated Selenium test opens a visible window through `/usr/bin/safaridriver`. Use one user per Mac. Set `modules.local.capacity: 1` to run multiple Safari scenarios in sequence. Omit Chrome and Firefox paths, vendor capabilities and `noSandbox`. On other operating systems the run fails before launching a worker. Safari qualification on macOS is pending. Playwright’s `webkit` remains a separate browser choice.

```yaml
# part of a file
scenarios:
  shop:
    browser: firefox
    variables: {mode: express}
    requests:
      - url: http://127.0.0.1:8000/
        actions:
          - loop: page
            start: 1
            end: 3
            do: ['go(http://127.0.0.1:8000/page/${page})']
          - if: "'${mode}' === 'express'"
            then: ['clickByID(express)']
            else: ['clickByID(standard)']
          - foreach: row
            locators: [{css: li.item}]
            do: ['clickByElement(row)']
          - switchFrame(payment)
          - typeSecretByID(card): '${card}'
          - switchFrame(relative=top)
          - openWindow(http://127.0.0.1:8000/terms)
          - closeWindow()
          - switchWindow(0)
```

- `if` takes a JavaScript expression evaluated in the page, with `then` and an optional `else`.
- `loop` counts from `start` to `end` inclusive. `step` defaults to 1 and may be negative. The loop variable stays readable as `${page}`.
- `foreach` visits every element matched by the first locator that matches. `byElement` targets the current element, and `[{byElement: row}, {css: button}]` searches inside it. `waitForByElement(row, visible)` waits on that element. `foreach` does not accept `shadow` locators.
- `switchFrame` accepts a name, `index=N`, `id=...`, `relative=parent` or `relative=top`. `switchWindow` accepts nothing (newest), an index, a window name or `win_ser_NAME`.
- `drag` (`source`, `target`), `resizeWindow(width,height)`, `maximizeWindow()`, `clearCookies()`, `echoString(text)` and `typeSecret` are available. Page dialogs use `assertDialog(alert|confirm|prompt): message`, `answerDialog(alert|confirm|prompt): value` and `alert: OK` or `alert: Dismiss`. Place `answerDialog` after a `go` and before the step that opens the dialog. Use `'#Ok'` for an alert, `'#Ok'` or `'#Cancel'` for a confirm and the text to enter for a prompt. `alert` handles a dialog that has no queued answer. `scriptEval("code")`, `assertEval("expression")`, `storeEval(name): expression` and `editContentByID(id): text` are accepted as shorthand. A scenario with `typeSecret` withholds variable-derived labels and failure details, and its literal text is masked in saved configuration and logs. Values under `variables` are saved as written unless their name looks sensitive, such as `password` or `token`.
- `default-address` prefixes relative request URLs. `think-time` pauses at the end of each transaction and is part of its measured time. `capabilities` are passed to the browser. All `goog:chromeOptions` entries reach Chrome, including `args`, `binary`, `prefs`, `excludeSwitches`, base64 `extensions` and `mobileEmulation`. `moz:firefoxOptions` accepts `args`, `binary` and `prefs`; other keys are rejected before launch.

Generated Selenium scenarios accept native pointer actions (`doubleClick`, `contextClick`, `mouseDown`, `mouseUp`, `mouseMove`, `mouseOver`, and `mouseOut`), `submit`, `keys`, and `pauseFor`. For example, `doubleClickByID(canvas)` double-clicks the named element and `pauseFor(150ms)` waits within the measured transaction. Use `keysByID(field): KEY_BACKSPACE` to send a WebDriver key without clearing the input. The structured action form uses the same locator list as `click`.

`loopOverData`, `include-scenario`, `transaction` and `set-variables` blocks are rejected before launch.

For generated Selenium steps, use an ordered locator list. For example, these checks verify two separate elements.

```yaml
actions:
  - type: assertText
    locators: [{by: id, value: renewal}, {by: css, value: "output.status"}]
    param: Renewed
  - type: assertText
    locators: [{by: id, value: tier}, {by: css, value: ".plan"}]
    param: Annual
```

You can combine `{by: css, value: ".plan"}` and older `{id: tier}` entries. Reads and assertions keep the first attached match, even if its text is wrong. When multiple targets are listed, clicks and typing skip hidden or disabled controls. A dispatched click is never repeated. A negative wait requires all alternatives to clear the condition. Keep shadow paths separate from ordinary alternatives.

## Capture the viewport after a fallback click

On a local test page with a cart button, try the ID first and a CSS selector second. Replace the URL with your page and save this as `cart.yaml`. Run `miniperf cart.yaml` with Chrome, ChromeDriver, pytest and Selenium installed.

```yaml
execution:
  - executor: selenium
    scenario: cart
modules:
  selenium:
    headless: true
scenarios:
  cart:
    browser: Chrome
    requests:
      - label: Open cart
        url: http://localhost:8080/books  # Your test page.
        actions:
          - type: click
            locators:  # First ready match wins. Only one click is sent.
              - {id: cart}
              - {css: "button.cart"}
          - screenshot(cart.png)  # Capture before the assertion.
          - assertTitle(Cart)
```

Look for `cart.png` under `selenium-screenshots-*` in the run artifacts. Use `screenshot` for an automatic name. Choose unique PNG filenames without directories. A named screenshot inside `loop` or `foreach` is saved as `cart.png`, `cart-2.png` and so on. An assertion stops the remaining actions in its transaction. Set `skipOnFailure: true` on the scenario to skip later transactions as well. To apply this to all generated browser journeys, set `modules.apiritif.skipOnFailure` to true. A scenario can override the default with `skipOnFailure: false`. Screenshots include visible page data. Use a test account and review captures before sharing.

## Selenium flow markers

For a generated Chrome journey, set `generateFlowMarkers: true` in the scenario or in `modules.selenium`. A scenario setting overrides the module setting. Each executed transaction sends a start and stop WebDriver marker. Native Apiritif action handlers registered in that worker thread receive the same session and lifecycle, including the test-data iteration when one is present.

With markers enabled, when `skipOnFailure: true` stops a journey, each remaining transaction sends a start and a skipped stop to the registered action handlers. The browser receives no command for those transactions. They contribute zero hits, errors and latency observations. An error in one handler while reporting a skipped case leaves the remaining handlers active.

This example enables markers for all generated Chrome scenarios and stops checkout after its first failure.

```yaml
modules:
  selenium:
    headless: true
    generateFlowMarkers: true
execution:
  - executor: selenium
    scenario: checkout
scenarios:
  checkout:
    skipOnFailure: true
    requests:
      - label: Open cart
        url: https://example.com/
        actions: ["assertTitle(Example Domain)"]
      - label: Review
        url: https://example.com/review
```

You can also write `generate-flow-markers`, `skip-on-failure`, `chrome-binary`, `driver-path` and `no-sandbox`. Choose one spelling per option in each mapping. Leave browser sandboxing enabled unless your environment requires a specific override.

## Selenium test data publication

Generated Selenium journeys can publish and un-publish test data at the HTTP(S) endpoint in `settings.masterPublishUrl`. The spellings `master-publish-url` and `master_publish_url` also work. Use the structured action with a literal helper call.

```yaml
actions:
  - type: rawCode
    param: "do_testdata_orchestration('publish', 'accounts', 'checkout', True)"
  - type: rawCode
    param: "do_testdata_orchestration('un-publish', 'accounts', 'checkout')"
```

Each publish creates a session UUID. Un-publish uses the most recent session for the same entity and target in that journey. The target defaults to the empty string and is then omitted from the POST. The optional fourth argument requests the browser thread’s current data row, including zero. A standalone generated journey starts at iteration zero. A missing endpoint, an unpaired un-publish, a transport error or an HTTP error fails the transaction. Supply any signed endpoint through the run configuration. Only literal strings and booleans are accepted in this helper call.

## Selenium CSV data sources

For generated Selenium journeys, `dataSources` accepts local CSV filenames and mappings. A mapping accepts `path`, `delimiter`, `variableNames`, `encoding`, `quoted` and `loop`. A header supplies names by default. Setting `variable-names: 'id,name'` makes the first record data. Later sources override same-named fields from earlier sources and the scenario's initial variables.

```yaml
execution:
  - executor: selenium
    scenario: checkout
    concurrency: 2
    iterations: 3
scenarios:
  checkout:
    data-sources:
      - path: accounts.csv
        delimiter: ','
        loop: false
    requests:
      - label: Account
        url: 'http://127.0.0.1:8080/accounts/${id}'
```

With two workers, the first reads records 0, 2 and 4 and the second reads records 1, 3 and 5. Each worker stops before opening its next browser when any finite source runs out. Each executed row gets a fresh browser journey. Markers and publication use the worker's zero-based iteration, so both first journeys have iteration 0. Load mode loops by default. Functional mode stops on exhaustion by default.

Use `tab` or `\t` for a tab delimiter. Automatic delimiter detection covers comma, semicolon and tab. Explicitly configure other single-character separators and the encoding for legacy files. The reader accepts UTF-8 by default and BOM-identified UTF-16. Write `quoted: true` for quoted data with unquoted column names. Files must be regular local files of at most 16 MiB each, with unique names and a consistent column count. Feeder scheduling supports fixed concurrency and iteration counts.

A missing CSV fails native setup once for each scheduled worker iteration, before Chrome opens. In load mode these are failed transaction samples. With the default reporting policy the run exits 0. A triggered `fail>0` criterion exits 3. In functional mode the same setup errors appear as failed functional cases and contribute zero performance samples.

If a source has a header and zero data records, the run opens no browser. An initially exhausted source produces zero observations.

Generated Chrome journeys can read a reserved `${MAXOPERF_RUNTIME__NAME}` from the worker environment in action text or a scenario variable. A missing name fails execution. The worker withholds failed HTTP exchange details for journeys that reference these values.

In structured browser actions, `scriptEval`, `assertEval` and `storeEval` preserve an authored expression and encode its substituted data. `editContent` preserves literal markup and inserts substituted values as text. `openWindow` opens an HTTP(S) URL and selects the new window. These actions require a locally trusted journey and are unavailable with a managed assertion host. The `maxoperfVar` operations `storeUrl` and `reset` read the current URL (or a named query parameter) and restore iteration-start variables named in `maxoperf-start-variable-names`. A reset removes newly assigned variables and preserves dataset variables.

## Reuse a browser value in generated Selenium

The classic Selenium executor uses structured actions. This fragment assumes a test page containing a checkout link. The locator list tries the ID first and the CSS selector second. Replace the URL with a test site you control.

```yaml
execution:
  - executor: selenium
    scenario: shop
scenarios:
  shop:
    maxoperfAutoWait: 2  # Seconds to wait for readiness before an interaction.
    requests:
      - label: Open checkout
        url: https://shop.example/cart
        actions:
          - type: maxoperfVar
            value: null  # The operation and output name belong in param.
            param:
              op: storeAttribute
              attribute: href
              variable: checkoutUrl
              locators: [{id: checkout}, {css: 'a.checkout'}]
          - type: go
            param: '${checkoutUrl}'  # Reuse the value in this iteration.
```

| Operation | Fields in `param` alongside `op` |
| --- | --- |
| `storeStorage` | `area` (`local` or `session`), `key`, `variable` |
| `storeCookie` | `cookie`, `variable` |
| `setCookie` | `cookie`, `value` |
| `storeAttribute` | `locators`, `attribute`, `variable` |

These operations and `maxoperfSensitiveVariables` enable conservative masking of substituted label values, suppress detailed failure text and disable browser network body capture. Keep credentials out of URLs. Automatic waits also retry read-only title, text and value checks. A dispatched click runs once. Locator fallback resolves a missing element. A mismatched assertion on an element already found fails on that element.
