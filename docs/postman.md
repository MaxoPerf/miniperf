# Run a Postman collection

Run an exported Postman collection with Newman and apply failure criteria to its requests.

## Run a Postman collection

Save your Postman collection as `orders.json`. In the collection, use `{{baseUrl}}/orders/{{orderId}}` as the request URL and set the `X-Region` header to `{{region}}`. Start your local API and save this configuration as `orders.yaml`.

```yaml
execution:
  - executor: newman
    scenario: orders
    iterations: 2
scenarios:
  orders:
    script: orders.json
    environment:
      baseUrl: http://127.0.0.1:8080
      orderId: '17'
    globals:
      - {key: region, value: west, enabled: true}
    timeout: 5s
    thinkTime: 250ms
```

Newman uses the nearest folder in the case label. A request named `read` under `Outer/Catalog` becomes `Catalog/read`. Root requests keep just their name. Older JSON reports without folder metadata keep the original request label.

Run `miniperf orders.yaml`. Newman repeats the collection twice, waits 250 milliseconds between requests and gives each request five seconds to finish. You can also write `think-time`. Use one spelling per scenario.

Both `environment` and `globals` accept a mapping, a list of Postman variable entries or a path to a local JSON export containing a `values` array. Use each variable name once per scope. Names stay literal, so `orderId` and `order-id` can hold different values. To use an export, replace the entire environment mapping with `environment: dev.postman_environment.json`. Resolve relative paths from the project directory.

The runner stages the two scopes in separate private files and removes them after the run. Use non-sensitive examples in YAML. Inline values may appear in effective configuration, and the collection can include resolved values in requests or reports. Check case verdicts separately from process exit. To fail a run on any failed assertion, add a `passfail` reporting rule with `criteria: ['fail>0']`.
