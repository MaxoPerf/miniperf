# Cloud browser providers

Name a cloud grid in `browser.provider` and the journey runs in a browser that vendor allocates. MiniPerf adds no grid, device farm or billing: you bring your own vendor account.

```yaml
browser:
  name: chrome
  provider: browserstack
  capabilities: {os: windows}
  credentialsRef: env:BROWSERSTACK_USER_AND_KEY
```

Runnable example: [`examples/api/journey/cloud-provider.yaml`](../examples/api/journey/cloud-provider.yaml).

## Credentials

`credentialsRef` is `env:NAME`. The variable holds `<user>:<accessKey>` (Browserbase: `<apiKey>:<projectId>`). Errors name only `NAME`, never the value. The session endpoint embeds the credential, so treat it as a secret and keep it out of logs.

## Vendors

| `provider` | Journeys | Protocols | `capabilities.os` | `capabilities.region` | Browsers |
| --- | --- | --- | --- | --- | --- |
| `browserstack` | yes | Playwright, CDP, WebDriver | `windows`, `macos` | none | chromium, chrome, edge, firefox, webkit |
| `lambdatest` | yes | Playwright, CDP, WebDriver | `windows`, `macos` | none | chromium, chrome, edge, firefox, webkit |
| `browserbase` | yes | Playwright, CDP | `linux` | `us-west-2`, `us-east-1`, `eu-central-1`, `ap-southeast-1` | chromium, chrome |
| `saucelabs` | no, WebDriver only | WebDriver | `windows`, `macos` | `us-west-1`, `us-east-4`, `eu-central-1` | chrome, edge, firefox, safari |
| `appium` | no, WebDriver only | WebDriver | `android`, `ios` | none | chrome (Android), safari (iOS) |

A WebDriver-only vendor fails a journey with `capability-unsupported`. Use it as a functional-test provider.

## Failures

| Code | Cause |
| --- | --- |
| `auth-failed` | Missing or malformed credential variable, or vendor HTTP 401 or 403 |
| `quota-exceeded` | Vendor HTTP 402 or 429, or no free parallel session |
| `provider-unavailable` | Vendor HTTP 5xx, network error or the 20 s timeout |
| `capability-unsupported` | A browser, `os`, `region` or `device` outside the table, or any other vendor refusal |

Vendor error bodies are never shown.

## Boundaries

- Desktop browsers only. `capabilities.device` accepts `desktop`; real devices need the Appium adapter.
- No pricing or cost estimate: none of these vendors publishes a stable pricing API.
- BrowserStack, LambdaTest and Sauce Labs create the session when your client connects, so MiniPerf makes only a credential and capacity check beforehand and nothing to release afterwards. Browserbase allocates the session first and releases it on close.

## Appium

`provider: appium` allocates a WebDriver session on an Appium server you run or rent. It covers Android Chrome and iOS Safari mobile web, plus webviews. It is WebDriver only, so a journey that names it fails with `capability-unsupported`. Use it as a functional-test provider.

```yaml
browser:
  provider: appium
  browser: chrome            # chrome (Android) or safari (iOS)
  capabilities: {os: android, device: pixel-7}
  credentialsRef: env:APPIUM_SERVER_URL
```

`credentialsRef` points to a variable holding the `http(s)` server URL. Errors name only the variable, never its value. MiniPerf creates the session with `POST /session` and ends it with `DELETE /session/<id>` on close.

Native apps are out of scope. Any `app`, `bundleId`, `appPackage` or `appActivity` capability (with or without the `appium:` prefix) is refused with `capability-unsupported` before any call to the server. MiniPerf does not run a device farm.

## Selenium functional tests

Set `provider` and `credentialsRef` under `modules.selenium` to run a generated Selenium functional test on a Sauce Labs or Appium session. MiniPerf allocates the session when the test config is built, passes its endpoint and capabilities to `webdriver.Remote`, and releases it after the run. `provider` and `remoteUrl` are mutually exclusive. Vendor endpoints and capability keys are not verified against the live vendors.
