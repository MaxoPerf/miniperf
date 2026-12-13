# Record local workload traffic as JMX

Select `proxy2jmx` to record an owned Linux or Windows workload using the BlazeMeter recorder API. Use a dedicated recording account. Preparation stops an already active account recorder and clears its previous recording. Miniperf then starts the recorder, runs the workload, and stops the recorder during teardown.

```yaml
services:
  - module: proxy2jmx
    simpleOutput: checkout.simple.jmx
    smartOutput: checkout.smart.jmx
modules:
  proxy2jmx:
    token: ${RECORDER_API_TOKEN}
execution:
  - executor: pytest
    scenario: checkout
scenarios:
  checkout:
    script: test_checkout.py
```

Set `simpleOutput` and `smartOutput` on a service to override the module defaults. The spellings `simple-output`, `smart-output` and `run-at` also work. Choose one spelling per option in each mapping. For example, `-o services.0.smartOutput=review.jmx` changes the first service's Smart JMX file for one run.

The service reads `token` and `address` from its module settings, falling back to `modules.blazemeter`. The default API address is `https://a.blazemeter.com`. Use HTTPS for the API, or HTTP on loopback. Recorder discovery supports existing unauthenticated proxies and requests a new one when discovery returns null. A credential-protected proxy is refused. The service skips a mismatched `runAt`.

For workloads other than generated Selenium journeys, the recorder address is supplied as `http_proxy`, `https_proxy`, `HTTP_PROXY`, `HTTPS_PROXY` and in `CHROMIUM_USER_FLAGS` for functional, k6, JMeter, Locust and Molotov workload children. The client must honor these variables or explicitly select that address. Existing `NO_PROXY` exclusions still apply. The session, sibling services, and tool acquisition use their ordinary environments. Other adapters reject recorder selection. Use an owned account and coordinate runs across independent CLI processes because the API exposes an account-wide recorder.

## Record a generated Selenium journey

Keep the service and recorder module above. Replace the execution and scenario with the following blocks. Use your own destination, substitute installed executable paths and supply the token outside the project.

```yaml
execution:
  - executor: selenium
    scenario: checkout
    iterations: 1
scenarios:
  checkout:
    browser: Chrome
    requests:
      - label: Open checkout
        url: http://checkout.example.test/
        actions: ["assertTitle(Checkout)"]
```

Add the following entry alongside `proxy2jmx` under `modules`. On Linux use the corresponding executable paths.

```yaml
  selenium:
    command: 'C:\tests\Scripts\pytest.exe'
    chromeBinary: 'C:\Program Files\Google\Chrome\Application\chrome.exe'
    driverPath: 'C:\tools\chromedriver.exe'
    headless: true
```

Use a matched Chrome and ChromeDriver and install Selenium in the pytest environment. Run `miniperf -n checkout.yml`. Confirm that both plans contain the expected HTTP sampler. Chrome normally bypasses loopback destinations. Choose a hostname reachable from the recorder.

MiniPerf adds the recorder directly to Chrome's launch arguments. It excludes local ChromeDriver commands from the recording path. The browser uses Chrome's proxy bypass rules. On Windows the generated pytest worker joins a kill-on-close Job Object before starting ChromeDriver. A failed job assignment stops startup. The generated journey keeps its real test outcome and closes the driver during teardown. The installed browser and driver stay in place. For a script that starts its own browser, configure the proxy in that script using the workload environment.

## Collect the plans

Successful completion and Ctrl-C retrieve both files. Other failures and SIGTERM stop the recorder and skip conversion. Each file is written only after the peer returns a complete JMX XML document. A failure retrieving Smart JMX leaves an already completed simple JMX available. Relative output paths resolve from the project directory. Default files use `generated_<scenario>.simple.jmx` and `generated_<scenario>.smart.jmx` for a single named scenario. Multiple executions use `generated`. Downloads must refer to the configured API origin. The service refuses redirects and cross-origin credential forwarding.

Local verification covers the API sequence, a native pytest HTTP workload and direct replay of both downloaded plans with JMeter 5.6.3. The generated Selenium test sends Chrome through a loopback proxy and checks both plans. TLS interception, macOS integration and real hosted conversion remain unqualified. The service does not install a certificate authority.
