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

The clip runs, from the folder that holds `examples`:

<!-- file: examples/integrations/connect/journey.yaml -->
```yaml
# Use a local app and MCP resource through `miniperf connect`
# Each capability has its own origin and session credential. The secret header reaches
# the app listener, which removes it before forwarding. See docs/connect.md.
version: 1
headers:
  Miniperf-Session: "${secret.LIBRARY_TOKEN}"
mcp:
  servers:
    warehouse:
      tunnel: stock
      path: /mcp
      expectedVersion: "1.0.0"
tools:
  inventory:
    mcp: warehouse
    functions:
      policy:
        resource: warehouse://books/policy
scenarios:
  stock:
    steps:
      - request:
          url: "${tunnel.library}/record"
          status: 200
      - call: inventory.policy
        save: policy
      - assert: {expression: "policy === 'Reserve only books in stock.'"}
```

```sh
miniperf connect examples/integrations/connect/connect.yaml
miniperf run examples/integrations/connect/journey.yaml --trust-tools --tunnel library=LIBRARY --tunnel stock=STOCK --secret LIBRARY_TOKEN
```

## Project files

- [Expose one local app path and one MCP resource](connect.yaml)
- [Use a connected app and MCP resource from a journey](journey.yaml)

[All examples](../../README.md)
