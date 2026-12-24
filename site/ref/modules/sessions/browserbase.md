# browserbase session: run a journey in a Browserbase browser

Creates a Browserbase session, connects to it over the Chrome DevTools Protocol and releases it on close. Use it for a journey on a hosted Chromium with your own account.

The example needs an account and `BROWSERBASE_KEY_AND_PROJECT` set to `API_KEY:PROJECT_ID`. It visits a loopback address, which a cloud browser cannot reach, so replace the URL with a public test site you may use or open a [tunnel](../../../guides/tunnels.md).

<!-- file: books.yaml -->
```yaml
version: 1
browser:
  name: chrome
  provider: browserbase
  capabilities: {os: linux}
  credentialsRef: env:BROWSERBASE_KEY_AND_PROJECT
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
| `provider` | `browserbase` | Selects the provider. Write the short name. |
| `credentialsRef` | `env:NAME`, required | Variable that holds `API_KEY:PROJECT_ID`. Errors name only the variable. |
| `name` | string, `chrome` | `chromium` or `chrome`. |
| `version` | string | Not sent to the vendor. |
| `capabilities.os` | `linux` | Operating system. |
| `capabilities.region` | `us-west-2`, `us-east-1`, `eu-central-1` or `ap-southeast-1` | Region. |
| `capabilities.device` | `desktop` only | Real devices are not offered. |

## Limits and errors

| Error code | Cause |
| --- | --- |
| `auth-failed` | Missing or malformed credential variable, or HTTP 401 or 403 |
| `quota-exceeded` | HTTP 402 or 429, or no free parallel session |
| `provider-unavailable` | HTTP 5xx, network error or the 20s timeout |
| `capability-unsupported` | A browser, `os`, `region` or `device` the provider does not offer, or another refusal |

- No WebDriver, so a Selenium test cannot use it.
- Vendor endpoints and capability names are not verified against the live service.

## Related

- [Cloud browser providers](../../../../docs/cloud-providers.md)
- [Browser selection and options](ref-browser.html#browser-selection-and-options)
