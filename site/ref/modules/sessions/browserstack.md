# browserstack session: run a journey in a BrowserStack browser

Leases a desktop browser from BrowserStack for a journey, or a WebDriver session for a generated Selenium test. Use it to test on an operating system or browser you do not have, with your own account.

The example needs an account and `BROWSERSTACK_USER_AND_KEY` set to `USER:ACCESS_KEY`. It visits a loopback address, which a cloud browser cannot reach, so replace the URL with a public test site you may use or open a [tunnel](../../../guides/tunnels.md).

<!-- file: books.yaml -->
```yaml
version: 1
browser:
  name: chrome
  provider: browserstack
  capabilities: {os: windows}
  credentialsRef: env:BROWSERSTACK_USER_AND_KEY
scenarios:
  books:
    steps:
      - go: http://127.0.0.1:8787/?item=atlas
      - assertTitle: Books
```

```sh
miniperf check books.yaml
miniperf run books.yaml --output results
```

`check` contacts no vendor. `run` leases a cloud browser and closes the session at the end.

## Settings

| Setting under `browser` | Type and default | Meaning |
| --- | --- | --- |
| `provider` | `browserstack` | Selects the provider. Write the short name. |
| `credentialsRef` | `env:NAME`, required | Variable that holds `USER:ACCESS_KEY`. Errors name only the variable. |
| `name` | string, `chrome` | `chromium`, `chrome`, `msedge` (or `edge`), `firefox` or `webkit`. |
| `version` | string | Vendor browser version. |
| `capabilities.os` | `windows` (default) or `macos` (OS X) | Operating system. |
| `capabilities.region` | none | Region. |
| `capabilities.device` | `desktop` only | Real devices are not offered. |
| `capabilities.osVersion` | string | Vendor operating system version. |

## Limits and errors

| Error code | Cause |
| --- | --- |
| `auth-failed` | Missing or malformed credential variable, or HTTP 401 or 403 |
| `quota-exceeded` | HTTP 402 or 429, or no free parallel session |
| `provider-unavailable` | HTTP 5xx, network error or the 20s timeout |
| `capability-unsupported` | A browser, `os`, `region` or `device` the provider does not offer, or another refusal |

- The session is created when the client connects. MiniPerf first checks the credential and the free parallel sessions.
- Vendor endpoints and capability names are not verified against the live service.

## Related

- [Cloud browser providers](../../../../docs/cloud-providers.md)
- [Browser selection and options](ref-browser.html#browser-selection-and-options)
