# Frequently asked questions

## Can I use my own AI for compilation and runtime evaluation?

Yes. Use `codex`, `claude`, `cursor`, `agy`, a local model server or your own plugin, one per phase. Run `miniperf ai use codex` once (or save a named AI profile with `miniperf ai use NAME --provider KIND` and select it with `--provider NAME`), or set nothing and MiniPerf uses the first agent it finds on your `PATH` when a step needs AI.

## Can I use my agent to author tests?

Yes. Start `miniperf mcp` and connect Codex, Claude Code, Cursor or Antigravity. You approve every write and run.

## Which engines can I use?

29 executors: JMeter, k6, Gatling, Locust and more for load; Playwright, Selenium, pytest and more for functional tests.

## Which protocols are supported?

HTTP, HTTPS, WebSocket, gRPC and browser journeys in Chrome. Anything else needs a plugin.

## Can I convert between functional and performance tests?

Partly. One HTTP journey runs as a functional test, or as a load test once you add `concurrency`.

## Why does MiniPerf warn about runtime AI in my load test?

A runtime AI step asks a provider for a decision for every user and iteration, which slows the test and adds provider load. `plan` and `run` warn once above 10 users. Rewrite the check as a compiled step (`ai: "..."` or an explicit assert or request), run `miniperf compile`, then replay with `--frozen`. Set `MINIPERF_RUNTIME_AI_WARN_USERS` to change the threshold.

## How do I scale to millions of users in MaxoPerf?

Push the project with `miniperf cloud push` and run it on managed workers. One plan allows up to 10,000 concurrent users; beyond that, ask MaxoPerf for capacity.

## Does a project read my environment variables?

Not on its own. A `${secret.NAME}` value comes from `--secret NAME`, `.miniperf/secrets.env`, the store set with `miniperf secret set NAME`, or a hidden prompt on a terminal. The prompt may offer to use an environment variable of that name, and only if you answer yes.
