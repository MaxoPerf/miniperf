# MiniPerf examples

[Run your first local API check](api/first-run/README.md) with Node.js 22.16 or later (not 23) and npm. No browser, account or model is required.

Download the [repository ZIP](https://github.com/MaxoPerf/miniperf/archive/refs/heads/main.zip) for all projects and developer tests. Open the extracted folder containing `examples/`. Install the CLI with `npm install -g @maxoperf/miniperf`. Keep each project together with its fixtures. Read the setup instructions before running code or granting access.

[Extending MiniPerf](https://github.com/MaxoPerf/miniperf/blob/main/site/guides/extending.md) walks through SDK plugins and providers. The older paths shown in recordings still work for public inputs. Use the topic folders below for new work.

## Starter

- [Watch checkout failures during a load ramp](starter/hero/README.md)

## API

- [Check the first book in a local API response](api/first-run/README.md)
- [Chain requests and browser steps in the Books library](api/journey/README.md)

## Browser

- [Choose Firefox and override the viewport](browser/browser-selection/README.md)
- [Carry a login from HTTP to Chrome and back](browser/guided/README.md)
- [Reserve a book through a Chrome page object](browser/page-object/README.md)

## Performance and replay

- [Replay a failed checkout without traffic](performance/checkout/README.md)
- [Convert saved functional cases into JUnit XML](performance/functional-replay/README.md)
- [Shared state across virtual users](performance/shared-state/README.md)
- [Preview a mixed JMeter and k6 project](performance/mixed-load/README.md)
- [Correlate order IDs before a load test](performance/api-load/README.md)
- Deterministic browser replay: record a HAR with `miniperf record --from har`, then see `test/journey-record-compile-replay.test.mjs` for the full capture, baseline and drift flow.

## AI and credentials

- [Bound runtime AI decisions to one order API](ai/http-runtime/README.md)
- [Supply a bearer token without writing it into YAML](ai/secret-binding/README.md)
- [Route assistant text through a provider](ai/inference-provider/README.md)

## Engines

- [Compare CSV-driven load across engines](engines/load-lab/README.md)
- [Compile and run JUnit tests locally](engines/jvm-junit/README.md)
- [Run local pytest cases as transactions](engines/python-pytest/README.md)
- [ApacheBench exchange-v1](engines/apachebench/README.md)
- [Import a loopback Phantom workload](engines/phantom/README.md)

## Integrations

- [Preview local app and MCP permissions](integrations/connect/README.md)
- [Review an API journey before a managed run](integrations/maxoperf-walkthrough/README.md)
- [Correlate local requests with Graphite metrics](integrations/monitoring/README.md)
- [Compare p95 with an MCP budget](integrations/mcp-result-tools/README.md)

## Extensions

- [Measure local stock lookups with a plugin](extensions/extension/README.md)
- [Test a browser executor with a fake launcher](extensions/browser-provider/README.md)
- [Deploy a plugin and keep it compatible](extensions/deployment/README.md)
- [Share tools through a Git repository](extensions/git-library/README.md)
- [Check a prerequisite and monitor a queue](extensions/pipeline-plugin/README.md)
- [Check a CSV reader against valid and malformed rows](extensions/reader-plugin/README.md)
- [Test reporting, terminal panels and cleanup](extensions/reporter-panel-hook/README.md)
- [Read a provisioner secret from the environment](extensions/secret-provider/README.md)
- [Share a counter between service instances](extensions/shared-state-provider/README.md)
- [Authorize a read-only visual assertion](extensions/read-only-assertion/README.md)
- [Merge worker percentiles and evaluate a threshold](extensions/result-aggregator/README.md)
