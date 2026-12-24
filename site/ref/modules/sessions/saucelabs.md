# saucelabs session: run a Selenium test on Sauce Labs

Gives a generated Selenium test a Sauce Labs WebDriver session. Use it for functional tests on Sauce Labs browsers. Journeys cannot use it.

The example needs Python with Selenium, a Sauce Labs account and `SAUCE_USER_AND_KEY` set to `USER:ACCESS_KEY`. Replace the loopback URL with a test site the vendor can reach.

<!-- file: books.yaml -->
```yaml
modules:
  selenium:
    provider: saucelabs
    credentialsRef: env:SAUCE_USER_AND_KEY
    remoteCapabilities: {os: windows}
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
| `provider` | `saucelabs` | Selects the provider. |
| `credentialsRef` | `env:NAME`, required | Variable that holds `USER:ACCESS_KEY`. |
| `remoteCapabilities.os` | `windows` (default, Windows 11) or `macos` (13) | Operating system. |
| `remoteCapabilities.region` | `us-west-1` (default), `us-east-4` or `eu-central-1` | Data center. |

The scenario `browser` can be `chrome`, `edge`, `firefox` or `safari` at the provider, within what the Selenium executor generates.

## Limits and errors

| Error code | Cause |
| --- | --- |
| `auth-failed` | Missing or malformed credential variable, or HTTP 401 or 403 |
| `quota-exceeded` | HTTP 402 or 429, or no free parallel session |
| `provider-unavailable` | HTTP 5xx, network error or the 20s timeout |
| `capability-unsupported` | A browser, `os`, `region` or `device` the provider does not offer, or another refusal |

- WebDriver only. A journey with `browser.provider: saucelabs` fails with `capability-unsupported`.
- `provider` and `remoteUrl` are mutually exclusive.
- MiniPerf checks the credential and concurrency first. Endpoints are not verified against the live service.

## Related

- [Cloud browser providers](../../../../docs/cloud-providers.md)
- [Browser selection and options](ref-browser.html#browser-selection-and-options)
- [Selenium executor](ref-executor-selenium.html)
