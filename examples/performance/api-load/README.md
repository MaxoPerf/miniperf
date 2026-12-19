# Correlate order IDs before a load test

From the folder containing `examples/`, use the installed MiniPerf CLI. Compilation can send order requests twice. A frozen run schedules 100 users and asks a model about payment for each user. Use only reviewed synthetic data and an approved model with a cost limit. Start `node examples/performance/api-load/server.mjs` on port 8787 in another terminal.

```sh
miniperf compile examples/performance/api-load/shop.yaml
```

Inspect shop.lock.yaml before running. For a connection error, stop other fixtures using port 8787 and restart this server. Discard the temporary lock after review. Stop the server with Ctrl+C and remove the disposable results.

[Preview the 100-user run and provider warning](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/example-api-load-shop-yaml.gif) · [Full-size still](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/example-api-load-shop-yaml.png)

## Project files

- [Load test an order API and find the order ID automatically](shop.yaml)

[All examples](../../README.md)
