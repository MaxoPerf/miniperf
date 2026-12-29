# Compare p95 with an MCP budget
<!-- navigation {"testType":"Integration","executor":"MiniPerf SDK","difficulty":"Advanced","requires":["Node.js","MCP"],"location":"Local","format":"JavaScript"} -->

Use a disposable [repository checkout](https://github.com/MaxoPerf/miniperf) with Node.js 22.16 or later (not 23). Run `npm ci` and `npm run build` in the root first. Inspect [the read-only tool](index.js). The test exercises a local MCP server against synthetic result data.

```sh
node --test test/mcp-plugins.test.mjs
```

Expect an over-budget flag for a measured latency above budget. A missing p95 gives null. If the tool is unavailable, check the plugin permission. Remove the disposable checkout after saving any results.

Read a request budget from the MCP server without an agent. The guide [Load test with an agent](https://github.com/MaxoPerf/miniperf/blob/main/site/guides/agent-load.md) has the messages of `rpc.jsonl`:

```sh
miniperf mcp --workspace . < rpc.jsonl | jq -r '.result.content[]?.text' | jq .
```

[Extending MiniPerf](https://github.com/MaxoPerf/miniperf/blob/main/site/guides/extending.md) · [All examples](../../README.md)
