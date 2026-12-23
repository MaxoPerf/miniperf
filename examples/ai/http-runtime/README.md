# Bound runtime AI decisions to one order API

From the folder containing `examples/`, use the installed MiniPerf CLI. Compiling the first request needs an AI provider, set up once with `miniperf ai use`. Runtime decisions can send response details to a provider. Use only reviewed synthetic data and an approved model with a cost limit. Start `node examples/ai/http-runtime/server.mjs` on port 8787 in another terminal.

The file [`shop.yaml`](shop.yaml):

<!-- file: examples/ai/http-runtime/shop.yaml -->
```yaml
# Start server.mjs, then set up a provider with miniperf ai use, compile this file once and run it frozen with a runtime provider.
execution:
  - executor: http
    scenario: shop
scenarios:
  shop:
    steps:
      # Compile asks your AI provider once and saves the request in shop.lock.yaml.
      - ai:
          instruction: GET http://127.0.0.1:8787/orders and expect 200
          allow: {origins: ["http://127.0.0.1:8787"]}
      - ai:
          mode: runtime
          action: act
          instruction: Open the newest order
          allow: {origins: ["http://127.0.0.1:8787"], methods: [GET], calls: 1}
      - ai: {mode: runtime, action: read, instruction: the order id}
        save: orderId
      - ai: {mode: runtime, instruction: The order is paid}
```

```sh
miniperf compile examples/ai/http-runtime/shop.yaml
```

Inspect shop.lock.yaml before running. For a connection error, stop other fixtures using port 8787 and restart this server. Discard the temporary lock after review. Stop the server with Ctrl+C and remove the disposable results.

[Watch the HTTP project compile](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/example-http-runtime-shop-yaml.gif) · [Full-size still](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/example-http-runtime-shop-yaml.png)

The clip runs, from the folder that holds `examples`:

```sh
miniperf run examples/ai/http-runtime/shop.yaml --runtime-provider local --runtime-model local-model --runtime-endpoint http://127.0.0.1:1234/v1
```

## Project files

- [Run HTTP steps with runtime AI decisions](shop.yaml)

[All examples](../../README.md)
