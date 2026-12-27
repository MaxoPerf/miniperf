# Compare p95 with an MCP budget
<!-- navigation {"testType":"Integration","executor":"MiniPerf SDK","difficulty":"Advanced","requires":["Node.js","MCP"],"location":"Local","format":"JavaScript"} -->

Use a disposable [repository checkout](https://github.com/MaxoPerf/miniperf) with Node.js 22.16 or later (not 23). Run `npm ci` and `npm run build` in the root first. Inspect [the read-only tool](index.js). The test exercises a local MCP server against synthetic result data.

```sh
node --test test/mcp-plugins.test.mjs
```

Expect an over-budget flag for a measured latency above budget. A missing p95 gives null. If the tool is unavailable, check the plugin permission. Remove the disposable checkout after saving any results.

[Watch an MCP exchange](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/mcp-api.gif) · [Full-size still](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/mcp-api.png)

The clip runs:

```sh
miniperf mcp --workspace . < rpc.jsonl | jq -r '.result.content[]?.text' | jq .
```

[Extending MiniPerf](https://github.com/MaxoPerf/miniperf/blob/main/site/guides/extending.md) · [All examples](../../README.md)
