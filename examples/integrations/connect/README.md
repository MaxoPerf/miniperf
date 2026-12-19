# Preview local app and MCP permissions

From the folder containing `examples/`, use the installed MiniPerf CLI. Preview access before granting it. Actual connections require the Books server, the warehouse MCP fixture and explicit consent.

```sh
miniperf connect examples/integrations/connect/connect.yaml
```

Check the library path and stock resource. The preview grants neither and needs no cleanup. If a capability is missing, check its name before using `--allow`. Stop any approved sessions and fixtures with Ctrl+C.

[Watch the permission preview](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/example-connect-connect-yaml.gif) · [Full-size still](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/example-connect-connect-yaml.png)

## Project files

- [Expose one local app path and one MCP resource](connect.yaml)
- [Use a connected app and MCP resource from a journey](journey.yaml)

[All examples](../../README.md)
