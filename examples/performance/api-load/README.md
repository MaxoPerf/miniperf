# Correlate order IDs before a load test

From the folder containing `examples/`, use the installed MiniPerf CLI. Compilation can send order requests twice. A frozen run schedules 100 users and asks a model about payment for each user. Use only reviewed synthetic data and an approved model with a cost limit. Start `node examples/performance/api-load/server.mjs` on port 8787 in another terminal.

The file [`shop.yaml`](shop.yaml):

<!-- file: examples/performance/api-load/shop.yaml -->
```yaml
# Preview only: miniperf plan examples/performance/api-load/shop.yaml --explain
# 100 users need 100 runtime AI checks, above the limit of 30 decisions per run.
# For a live trial, set concurrency to 1, remove rampUp and check the plan again.
# Verify the compile and runtime providers first. An installed agent may be selected.
# Approve charges and sharing of instructions, URLs and response data. Use demo data.
# Compile sends real POST and GET probes and writes a local lock. Each frozen run
# creates orders, calls AI per user and saves results under .miniperf/results/.
# Start the target: node examples/performance/api-load/server.mjs
# Compile: miniperf compile examples/performance/api-load/shop.yaml --correlate
# Review shop.lock.yaml before running the one-user test.
# Run: miniperf run examples/performance/api-load/shop.yaml --frozen
version: 1
execution: [{executor: http, scenario: shop, concurrency: 100, rampUp: 1m}]
scenarios:
  shop:
    steps:
      - ai: Create an order at http://127.0.0.1:8787/orders and expect 201
      - ai: Check that order at http://127.0.0.1:8787/orders/lookup and expect 200
      - ai: {mode: runtime, instruction: The order is paid}
reporting:
  - module: passfail
    criteria:
      - fail > 0%
```

```sh
miniperf compile examples/performance/api-load/shop.yaml --correlate
```

Inspect shop.lock.yaml before running. For a connection error, stop other fixtures using port 8787 and restart this server. Discard the temporary lock after review. Stop the server with Ctrl+C and remove the disposable results.

[Preview the 100-user run and provider warning](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/example-api-load-shop-yaml.gif) · [Full-size still](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/example-api-load-shop-yaml.png)

The clip runs, from the folder that holds `examples`:

```sh
miniperf run examples/performance/api-load/shop.yaml --frozen --users 20 --runtime-provider local --runtime-model fixture --runtime-endpoint http://127.0.0.1:41417/v1
```

## Project files

- [Load test an order API and find the order ID automatically](shop.yaml)

[All examples](../../README.md)
