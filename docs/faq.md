# FAQ

## Can I use my own AI for compilation and runtime evaluation?

Yes. Use `codex`, `claude`, `cursor`, `agy`, a local model server or your own plugin, one per phase. Run `miniperf ai use codex` once (named AI profiles are listed in [inference providers](inference-providers.md), and the command of that agent must be installed), or set nothing and MiniPerf uses the first agent it finds on your `PATH` when a step needs AI.

## Why did my run fail?

The terminal prints each failed step with its file, line and cause, then every failure criterion with its value. Run `miniperf inspect` to see them again. In CI, the value found in a response is hidden. See [the example](result-diagnosis.md#why-did-my-run-fail).

## Can a test that passed before fail after this upgrade?

Yes, when a rule used `>=` or `<=` with a label, named a percentile such as `p97`, or names a label that never appears. A wrong `request` field, or `execution`, `scenarios` or `reporting` inside a profile, now stops `run` and `ci` before traffic. An unknown key stops them too, so run `miniperf check` after an update.

## Can I use my agent to author tests?

Yes. Start `miniperf mcp` and connect Codex, Claude Code, Cursor or Antigravity. You approve every write and run.

## Which engines can I use?

29 executors: JMeter, k6, Gatling, Locust and more for load; Playwright, Selenium, pytest and more for functional tests.

## Which protocols are supported?

HTTP, HTTPS, WebSocket, gRPC and browser journeys in Chrome, Chromium, Edge, Firefox and WebKit. Anything else needs a plugin.

## Can I convert between functional and performance tests?

Partly. One HTTP journey runs as a functional test, or as a load test once you add `concurrency`.

## Why does MiniPerf warn about runtime AI in my load test?

A runtime AI step asks a provider for a decision for every user and iteration, which slows the test and adds provider load. `plan` and `run` warn once above 10 users. Rewrite the check as a compiled step (`ai: "..."` or an explicit assert or request), run `miniperf compile`, then replay with `--frozen`. Set `MINIPERF_RUNTIME_AI_WARN_USERS` to change the threshold.

## How do I scale to millions of users in MaxoPerf?

Push the project with `miniperf cloud push` and run it on managed workers. One plan allows up to 10,000 concurrent users; beyond that, ask MaxoPerf for capacity.

## Does MiniPerf send data about my use?

One anonymous message when a command ends: the command, engines, a range of users and the result, without file names, addresses or error text. `MINIPERF_TELEMETRY=0`, `DO_NOT_TRACK=1` and `telemetry: false` in `~/.miniperf-rc` each turn it off. See [Usage data](telemetry.md).

## Does a project read my environment variables?

Not on its own. A `${secret.NAME}` value comes from `--secret NAME`, `.miniperf/secrets.env`, the store set with `miniperf secret set NAME`, or a hidden prompt on a terminal. The prompt may offer to use an environment variable of that name, and only if you answer yes.
