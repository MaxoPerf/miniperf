# Preview local app and MCP permissions

From the folder containing `examples/`, use the installed MiniPerf CLI. Preview access before granting it. Actual connections require the Books server, the warehouse MCP fixture and explicit consent.

The file [`connect.yaml`](connect.yaml):

<!-- file: examples/integrations/connect/connect.yaml -->
```yaml
# Expose a local app and one MCP resource to a journey.
# Start both fixtures first:
#   node examples/api/journey/server.mjs
#   node examples/api/journey/warehouse-http.mjs
# Preview, then consent to each capability by name:
#   miniperf connect examples/integrations/connect/connect.yaml
#   miniperf connect examples/integrations/connect/connect.yaml --allow library --allow stock
version: 1
capabilities:
  library:
    app: http://127.0.0.1:41417
    paths: [/record]
    methods: [GET]
  stock:
    mcp: {url: "http://127.0.0.1:41419/mcp"}
    resources: ["warehouse://books/policy"]
```

```sh
miniperf connect examples/integrations/connect/connect.yaml
```

Check the library path and stock resource. The preview grants neither and needs no cleanup. If a capability is missing, check its name before using `--allow`. Stop any approved sessions and fixtures with Ctrl+C.

[Watch the permission preview](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/example-connect-connect-yaml.gif) · [Full-size still](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/example-connect-connect-yaml.png)

## Project files

- [Expose one local app path and one MCP resource](connect.yaml)
- [Use a connected app and MCP resource from a journey](journey.yaml)

[All examples](../../README.md)
