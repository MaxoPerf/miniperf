# appium session: run a Selenium test on a mobile browser

Creates a WebDriver session on an Appium server you run or rent and gives it to a generated Selenium test. Use it for mobile web on Android Chrome or iOS Safari.

The example needs Python with Selenium, an Appium server with an Android device and `APPIUM_SERVER_URL` set to its `http` or `https` URL. The device must reach the tested address.

<!-- file: books.yaml -->
```yaml
modules:
  selenium:
    provider: appium
    credentialsRef: env:APPIUM_SERVER_URL
    remoteCapabilities: {os: android}
execution:
  - executor: selenium
    scenario: books
    iterations: 1
scenarios:
  books:
    browser: chrome
    requests:
      - url: http://127.0.0.1:8787/?item=atlas
        actions:
          - assertTitle(Books)
```

```sh
miniperf check books.yaml
miniperf books.yaml
```

`check` contacts no server. The run allocates the session, runs the generated Selenium test on it and releases it.

## Settings

| Setting under `modules.selenium` | Type and default | Meaning |
| --- | --- | --- |
| `provider` | `appium` | Selects the provider. |
| `credentialsRef` | `env:NAME`, required | Variable that holds the server URL. |
| `remoteCapabilities.os` | `android` with Chrome, `ios` with Safari | Must match the browser. |
| `remoteCapabilities.device` | string, unset | Sent as `appium:deviceName`. |

MiniPerf sends `POST /session` with `UiAutomator2` or `XCUITest` and ends it with `DELETE /session/ID`.

## Limits and errors

| Error code | Cause |
| --- | --- |
| `auth-failed` | Missing or malformed credential variable, or HTTP 401 or 403 |
| `quota-exceeded` | HTTP 402 or 429, or no free parallel session |
| `provider-unavailable` | HTTP 5xx, network error or the 20s timeout |
| `capability-unsupported` | A browser, `os`, `region` or `device` the provider does not offer, or another refusal |

- Browsers are `chrome` and `safari`. Native apps (`app`, `bundleId`, `appPackage`, `appActivity`) are refused before any call.
- WebDriver only. A journey with `browser.provider: appium` fails with `capability-unsupported`.
- The [`appium` service](ref-service-appium.html) is a different part: it starts a local server.

## Related

- [Cloud browser providers](../../../../docs/cloud-providers.md)
- [Browser selection and options](ref-browser.html#browser-selection-and-options)
- [Selenium executor](ref-executor-selenium.html)
