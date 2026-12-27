# Read a provisioner secret from the environment
<!-- navigation {"testType":"Extension","executor":"MiniPerf SDK","difficulty":"Advanced","requires":["Node.js"],"location":"Local","format":"JavaScript"} -->

Use a disposable [repository checkout](https://github.com/MaxoPerf/miniperf) with Node.js 22.16 or later (not 23). Run `npm ci` and `npm run build` in the root first. The local tests use synthetic values. Workload hosts pass module settings through `config.modules["example-secret:vault"]`. A direct SDK caller can supply `{env}`.

```sh
node --test examples/extensions/secret-provider/verify.test.mjs
```

The sample reports only the variable name and length. If the variable is missing, preparation must fail. Never log the token. Remove the disposable checkout after saving any results.

[Watch a related bearer-token binding](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/example-secret-binding-catalog-yaml.gif) · [Full-size still](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/example-secret-binding-catalog-yaml.png)

The clip runs:

<!-- file: examples/ai/secret-binding/catalog.yaml -->
```yaml
# Send a bearer token that never enters the project, the lock or the results
# The token comes from the environment of the process: run with --env SITE --secret CATALOG_TOKEN.
version: 1
scenarios:
  catalog:
    steps:
      - request:
          method: GET
          url: "${env.SITE}/api/books"
          auth:
            bearer: "${secret.CATALOG_TOKEN}"
          status: 200
```

```sh
miniperf run catalog.yaml --env SITE --secret CATALOG_TOKEN
```

[Extending MiniPerf](https://github.com/MaxoPerf/miniperf/blob/main/site/guides/extending.md) · [All examples](../../README.md)
