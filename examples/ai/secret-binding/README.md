# Supply a bearer token without writing it into YAML

Use a disposable [repository checkout](https://github.com/MaxoPerf/miniperf) with Node.js 22.12 or later. Run `npm ci` and `npm run build` in the root first. The verifier generates a disposable token and starts a loopback API. It checks project and result files for the token.

```sh
node --test examples/ai/secret-binding/verify.test.mjs
```

Expect one passing check. To adapt this, bind SITE to an authorized API and CATALOG_TOKEN to a test token. A missing token must stop execution. Remove the disposable checkout after saving any results.

[Watch the secret-bound API test](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/example-secret-binding-catalog-yaml.gif) · [Full-size still](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/example-secret-binding-catalog-yaml.png)

## Project files

- [Send a bearer token that never enters the project, the lock or the results](catalog.yaml)

[All examples](../../README.md)
