# Bound runtime AI decisions to one order API

From the folder containing `examples/`, use the installed MiniPerf CLI. The first request compiles offline. Runtime decisions can send response details to a provider. Use only reviewed synthetic data and an approved model with a cost limit. Start `node examples/ai/http-runtime/server.mjs` on port 8787 in another terminal.

```sh
miniperf compile examples/ai/http-runtime/shop.yaml
```

Inspect shop.lock.yaml before running. For a connection error, stop other fixtures using port 8787 and restart this server. Discard the temporary lock after review. Stop the server with Ctrl+C and remove the disposable results.

[Watch the HTTP project compile](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/example-http-runtime-shop-yaml.gif) · [Full-size still](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/example-http-runtime-shop-yaml.png)

## Project files

- [Run HTTP steps with runtime AI decisions](shop.yaml)

[All examples](../../README.md)
