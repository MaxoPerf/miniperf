# All engines with YAML examples

An engine runs the load or the tests. MiniPerf has its own HTTP and browser engines and adapters for the tools you already use.

In a Workload file, name the engine in `execution[].executor`. `miniperf:NAME` means the same as `NAME`, and a plugin engine is `plugin:NAME`. Without a name the default is `jmeter`, which `settings.default-executor` changes.

```yaml
# part of a file
execution:
  - {executor: k6, scenario: browse, concurrency: 2, holdFor: 30s}
```

In a `version: 1` journey, `executor` is `journey` (default), `http` or `browser`, all MiniPerf's own. `driver` sends an HTTP or browser journey with another tool.

| Engine family | Engines | Use it for |
| --- | --- | --- |
| MiniPerf's own | `http`, `browser` | Journeys written in YAML, without another tool |
| Load | `k6`, `jmeter`, `molotov`, `locust` | Load tests with these tools and their scripts |
| Test suite | `pytest`, `playwright`, `mocha`, `newman`, `robot`, `junit`, `testng`, `nunit`, `xunit`, `selenium`, `apiritif`, `wdio` | Existing functional test suites |
| Command line | `ab`, `gatling`, `siege`, `vegeta`, `tsung`, `grinder`, `external` | Benchmarks, Gatling simulations or any program |
| Remote (bridge) | `remote-jmeter`, `remote-junit`, `remote-pytest`, `remote-selenium`, `remote-playwright` | Runs through a [bridge](../../../docs/remote.md) |
| Replay | `external-results-loader` | Reading saved results again, with no load |

[Compare executors](../../../docs/executors.md) lists what each one measures. See [write an engine plugin](../../guides/extending.md) to add your own.
