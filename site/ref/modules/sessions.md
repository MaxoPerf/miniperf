# Browser sessions

A session provider decides where a browser comes from and how its session is leased and closed. Without one, a journey starts a local browser itself.

| Where the browser runs | Parts | How to select |
| --- | --- | --- |
| This machine | `installed`, `download` | `miniperf browser serve NAME`, then `--browser-endpoint ENV` |
| A browser you run | `attach` | `browser.cdp`, `browser.wsEndpoint` or the Node SDK |
| A cloud grid, journeys and Selenium | `browserstack`, `lambdatest` | `browser.provider` or `modules.selenium.provider` |
| A cloud grid, journeys | `browserbase` | `browser.provider` |
| WebDriver only, Selenium | `saucelabs`, `appium` | `modules.selenium.provider` |

The default is no provider. Session providers take the short name only, for example `browser.provider: browserstack`, not `miniperf:browserstack`.

```yaml
# part of a file
browser:
  name: chrome
  provider: browserstack
  capabilities: {os: windows}
  credentialsRef: env:BROWSERSTACK_USER_AND_KEY
```

See [test in several browsers](../../guides/browser-sessions.md) for the Node session manager, pause, takeover and remote session control.
