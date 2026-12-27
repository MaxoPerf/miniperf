# Carry a login from HTTP to Chrome and back

Use a disposable [repository checkout](https://github.com/MaxoPerf/miniperf) with Node.js 22.16 or later (not 23). Run `npm ci` and `npm run build` in the root first. Use Chrome and Python 3. Review the local tool scripts first. The verifier starts temporary loopback fixtures, runs the tools and writes results under a temporary directory.

```sh
node --test examples/browser/guided/verify.test.mjs
```

Expect two passing checks. Rejected cookies and wrong tool answers must fail the inner runs. If Chrome is unavailable set `MINIPERF_TEST_CHROME` to its executable. The separate secrets example requires an authorized API and test token. Remove the disposable checkout after saving any results.

[Watch the session cross the browser boundary](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/example-guided-session-transfer-yaml.gif) · [Full-size still](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/example-guided-session-transfer-yaml.png)

The clip runs:

<!-- file: examples/browser/guided/session-transfer.yaml -->
```yaml
# Sign in over HTTP, hand the cookie to the browser, then send the browser cookies with an API call.
# The server address comes from SHOP_URL.
version: 1
browser: chrome
scenarios:
  visit:
    steps:
      - request: {url: "${env.SHOP_URL}/login", method: POST, cookieTransfer: to-browser}
      - go: ${env.SHOP_URL}/account
      - assertText: {locators: [{by: css, value: h1}], expected: Signed in}
      - request: {url: "${env.SHOP_URL}/whoami", cookieTransfer: from-browser}
execution:
  - scenario: visit
reporting:
  - module: passfail
    criteria:
      - fail > 0%
```

```sh
SHOP_URL=http://127.0.0.1:41418 miniperf run session-transfer.yaml --env SHOP_URL
```

## Project files

- [Hand a session cookie between HTTP and the browser](session-transfer.yaml)
- [Call Python, command and HTTP functions from a journey](tool-sources.yaml)
- [Send a token without writing it into the project](secrets.yaml)

[All examples](../../README.md)
