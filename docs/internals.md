# Contributor guide: how the pieces fit

Read [How a native journey runs](journey-internals.md) for the journey engine. This page shows the whole product and where to change things. Source paths are under `src/`.

## From command to artifacts

```text
miniperf CLI (cli.ts, run-cli.ts)
   │ options + YAML          config.ts, defaults.ts, schemas/
   ▼
plan.ts ── validates, expands, reports the workload without running it
   │
   ▼
executors/ ── one adapter per tool (k6, JMeter, Locust, Playwright, journey, replay)
   │ native samples
   ▼
consolidator (hdr.ts, consolidator-*.ts) ── histograms, percentiles, labels
   │                         │
   ▼                         ▼
criteria.ts, run-criteria.ts   artifacts.ts, evidence*.ts ── saved run directory
   │                         │
   ▼                         ▼
exit code, saved verdict     inspect.ts, terminal/, mcp.ts ── read it back
```

## Where agents and tools connect

```text
CLI ─┐
SDK ─┼─► the same planner, compiler and runner
MCP ─┘        │
              ├─► schemas (schemas/): every document is versioned
              └─► MaxoPerf reporter (optional, uploads after approval)
```

## Where each concern lives

| Concern | Source under `src/` | What it does and what to keep true |
| --- | --- | --- |
| YAML resolution | `config.ts`, `defaults.ts`, `yaml-spelling.ts`, `journey/yaml-keys.ts`, `journey/project.ts`, `journey/flows.ts` | Files and options merge, aliases resolve, nested flows expand before anything is planned |
| Compiler and plan | `journey/compile.ts`, `journey/dependencies.ts`, `journey/lock-writer.ts`, `plan.ts` | Planning sends no traffic. A lock records input and dependency digests and is replaced only when every selected scenario compiled |
| Worker scheduling | `scheduler.ts`, `journey/pacing.ts`, `journey/engine.ts`, `journey/worker-groups.ts` | The pacer admits virtual users per scenario. Iterations of one user are sequential |
| Virtual user isolation | `journey/engine.ts`, `journey/variables.ts`, `journey/shared-operations.ts` | Each user has its own cookie map, variable scope, tool registry and browser. Sharing is explicit |
| Driver adapters | `executors/`, `journey/http.ts`, `journey/browser.ts`, `journey/native-journey.ts` | One adapter per tool turns native output into common samples |
| AI evidence and receipts | `journey/provider.ts`, `journey/runtime.ts`, `journey/decision-budget.ts`, `evidence.ts` | Decisions are bounded per step and run, each runtime step emits a receipt, saved evidence is redacted and size limited |
| Tool registry | `tools.ts`, `journey/tools.ts`, `journey/tool-catalog.ts`, `journey/tool-pins.ts` | Tools are declared, listed and pinned by digest before use |
| Plugin registry | `plugin-register.ts`, `plugins.ts`, `builtin-plugin.ts`, `builtin-hosts.ts`, `journey/builtin-parts.ts`, `journey/builtin-providers.ts` | One function registers built-in and external parts. A new built-in part needs an entry, and a test compares the entries with the source |
| Process boundaries | `extension-worker.ts`, `mcp-plugin-worker.ts`, `provider-lifecycle.ts`, `plugin-trust.ts`, `stop-child.ts` | Plugin code runs behind a worker or child process boundary, not a security sandbox. Unsigned plugins need explicit opt-in |
| Telemetry | `journey/trace.ts`, `kpi-gauges.ts`, `monitor-recording.ts`, `workspace-apm.ts` | Run tags and monitors are optional and never copy request data into tags |
| Aggregation | `hdr.ts`, `consolidator-percentiles.ts`, `consolidator-filter.ts`, `mixed-output.ts` | Percentiles come from histograms. Do not average percentiles |
| Reporting | `artifacts.ts`, `results.ts`, `journey/local-report.ts`, `ldjson.ts`, `inspect.ts` | The saved run directory is the source of truth. Upload is optional |
| Distributed coordination | `journey/coordinator.ts`, `journey/worker-relay.ts`, `journey/shared-tls.ts` | One ordered stream per worker. Uncertain increments and dequeues are never replayed |
| Compatibility | `schemas/`, `scripts/check-schemas.mjs`, `cli-aliases.ts` | Schemas are additive. Old spellings and old documents keep working |
| Release qualification | `docs/releasing.md`, `docs/feature-matrix.json`, `.github/workflows/` | A passing local test is not a release qualification for another platform |

## Built-in plugin

`builtin-plugin.ts` holds every built-in part under the ID `miniperf`. A part whose shape differs from the public contract of its kind is a `HostPart` with one function, `load`. Only the built-in plugin can register one, and code that lists external plugins does not see it.

Some entries only complete the list, because the session handles these parts itself: the `passfail` service, the `console` and `maxoperf` reporters, the aggregators and the `local` provisioner. Their `create` throws.

Journey code registers only `journey/builtin-parts.ts` and `journey/builtin-providers.ts`, because it must not reach the Workload executors (`test/journey-native-purity.test.mjs`). The engine takes its parts from the registry once, before the first request.

`test/fixtures/mcp-surface.json` records the tools of the MCP server for each combination of options. After a deliberate change, write the result of `mcpSurface(createMcpServer)` from `test/fixtures/mcp-surface.mjs` to that file.

## Precedence

Later sources win: built-in defaults, then configuration files in the order given, then `-o path=value` overrides (`config.ts`). Mappings merge key by key and lists append. A key prefixed with `^` deletes, `~` replaces and `$` merges list items by position. `test/config-precedence.test.mjs` checks the order of defaults, files and overrides. Field defaults and schema version changes are listed in [schema fields](schema-fields.md). AI mode settings have their own scope order, described in [flows](../site/guides/flows.md#trace-shared-instructions-and-ai-mode).

## Hook order

Lifecycle hooks are declared per scope and run around the scenario, iteration, step and request phases (`journey/hooks.ts`). Cleanup events run after failures too: `onFailure` or `onCancel` first, then `teardown`. Plugin hooks subscribed to the same event run in priority then id order (`plugin-hooks.ts`). A hook must tolerate being called once during cancellation.

## Process boundaries

```text
MiniPerf run process
 ├── virtual users (async tasks, private state)
 ├── browser process per user ── page, context
 ├── extension worker / MCP plugin worker ── plugin code
 ├── native tool child processes (k6, JMeter, Locust, Gatling)
 └── coordinator socket ── other worker machines (distributed runs only)
```

Only public package exports are interfaces: `@maxoperf/miniperf`, `/sdk`, `/schemas` and `/editor`. File paths in [Where each concern lives](#where-each-concern-lives) are for contributors and can move between versions.

## Rules a change must keep

1. A schema change needs `npm run build` and `npm run check:schemas`. Schemas are additive.
2. A new feature needs an entry in `docs/feature-matrix.json`, a document that names it, and a test marked `// feature: area/name`.
3. A new CLI command must match its published help: `node scripts/ci/docs-commands.mjs dist/cli.js`.
4. CLI, SDK and MCP must stay in step: `npm run check:parity`.
5. Run `npm test` before opening a pull request. See `CONTRIBUTING.md` in the repository root.

## From native records to the wire

The k6 reader uses native HTTP duration points. The JMeter reader reads timings, response codes, assertion failures and success flags from JTL. Each adapter associates the native result with a scenario and emits an observation with its elapsed time and verdict. Generated k6 requests and supported JMeter results can also supply a failed exchange. Original-body availability depends on the native format and capture configuration.

For example, consider 19 successful transactions at 10 ms and one HTTP 503 at 800 ms in a single second. The first 19 could come from k6 and the last from JMeter. The writer emits separate rows per executor and scenario. The following is the blended JMeter label row for this illustrative population.

```json
{"schema_version":1,"timestamp":1700000000,"scenario_id":"cart","scenario_ref":"checkout","executor":"jmeter","source_kind":"kpi","label":"GET checkout","sample_kind":"transaction","step_label":"","outcome":"all","count":1,"sum_rt_ms":800,"sumsq_rt_ms":640000,"min_rt_ms":800,"max_rt_ms":800,"rt_hist":{"800":1},"throughput":1,"succ":0,"fail":1,"avg_rt":0.8,"stdev_rt":0,"elapsed":800}
```

The same population also has an outcome-specific row with `outcome: "failed_error_code"`. The writer produces a `COMBINED` label for consumers that need scenario totals. Adding blended rows to outcome rows, or `COMBINED` to its request labels, would count the same work twice. Transaction, request and step populations are independently selectable.

A failed operation can have a measured duration and a known verdict even when its cause is unknown. The blended row includes that failure in `fail`. When every verdict in the bucket is known, the writer can emit the complete `passed` histogram. Filtering by a failure class requires a complete classification in that bucket. A saved report still retains the known part of each class. For example, if three Selenium transactions with the same label in one second record a pass, an assertion failure and a runtime error, the summary counts two failures. One is an assertion failure and one remains unclassified. A sample with an unknown verdict makes the passed-only selection unavailable for its scope.

Local saved reports use the optional `outcome_segments` field from `scenario-kpi@1.1.0` for a partially classified, measured bucket. The blended row keeps numeric `schema_version: 1`. Each embedded segment carries its outcome, count, moments and weighted millisecond histogram. A reader that understands only 1.0.0 can inspect the complete blended result and report the segmented selection as unavailable. Copying that KPI line preserves the denominator and the measured segments together. Fully classified buckets keep the original version 1 rows.

Managed transport uses ordinary version 1 blended and outcome rows. Replaying a saved report for a managed run materializes complete measured outcome populations. A managed transport capture with partial classification needs a current standalone reader. Replaying that capture locally writes the backwards-compatible saved representation. A historical subset that does not cover its outcome can be retained locally. A managed export of that subset reports an explicit error because a v1 transport row denotes the whole outcome.

During inspection, matching blended `succ` and `fail` counts can prove an empty passed population or identify a wholly passed bucket. Inspection can also recover a mixed bucket’s passed histogram by subtracting complete failure histograms when they account for every failure. An exact success count can survive without any retained distribution for those successes. Inspection then shows the count and an unavailable percentile. Runner, label, scenario, tier and time boundaries are kept separate during this check.

A native input that uses the literal label `COMBINED` can represent a standalone population. A named label and a literal `COMBINED` in the same one-second scope collide with the rollup key. The writer rejects that collision.

## Mixed native and replayed samples

A reporter counts each live sample and each independent retained population once. Influx points identify a transaction by label and second, so matching observations from different executors share one weighted point. An independent retained `COMBINED`-only partition contributes its own interval.

A pending replay row reserves its executor, scenario and second. Other partitions can publish while criteria wait for the complete second. When newly measured and replayed KPI rows share that scope, the local writer records the current runner's existing identity on its measurements and preserves the replayed identity. The optional `runner_id` is cataloged in `scenario-kpi@1.2.0` and `scenario-error@1.1.0`. Absent or null means unpartitioned history. The numeric wire discriminator stays 1. A supervised managed run has one outer runner identity, so complete compatible histograms, counts and moments are merged before forwarding. The writer reports an explicit error for overlapping rows that claim the same runner, ambiguous combined-only and named managed partitions, or managed metrics whose aggregation is unknown. The version 1 timing-unavailable sidecar cannot distinguish independent runners at the same marker identity, so the writer rejects that collision before writing the affected population.
