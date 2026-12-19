# Carry a login from HTTP to Chrome and back

Use a disposable [repository checkout](https://github.com/MaxoPerf/miniperf) with Node.js 22.12 or later. Run `npm ci` and `npm run build` in the root first. Use Chrome and Python 3. Review the local tool scripts first. The verifier starts temporary loopback fixtures, runs the tools and writes results under a temporary directory.

```sh
node --test examples/browser/guided/verify.test.mjs
```

Expect two passing checks. Rejected cookies and wrong tool answers must fail the inner runs. If Chrome is unavailable set `MINIPERF_TEST_CHROME` to its executable. The separate secrets example requires an authorized API and test token. Remove the disposable checkout after saving any results.

[Watch the session cross the browser boundary](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/example-guided-session-transfer-yaml.gif) · [Full-size still](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/example-guided-session-transfer-yaml.png)

## Project files

- [Hand a session cookie between HTTP and the browser](session-transfer.yaml)
- [Call Python, command and HTTP functions from a journey](tool-sources.yaml)
- [Send a token without writing it into the project](secrets.yaml)

[All examples](../../README.md)
