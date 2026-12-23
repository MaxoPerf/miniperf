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
| Release qualification | `docs/distribution.md`, `docs/feature-matrix.json`, `.github/workflows/` | A passing local test is not a release qualification for another platform |

## Built-in plugin

`builtin-plugin.ts` holds every built-in part under the ID `miniperf`. A part whose shape differs from the public contract of its kind is a `HostPart` with one function, `load`. Only the built-in plugin can register one, and code that lists external plugins does not see it.

Some entries only complete the list, because the session handles these parts itself: the `passfail` service, the `console` and `maxoperf` reporters, the aggregators and the `local` provisioner. Their `create` throws.

Journey code registers only `journey/builtin-parts.ts` and `journey/builtin-providers.ts`, because it must not reach the Workload executors (`test/journey-native-purity.test.mjs`). The engine takes its parts from the registry once, before the first request.

`test/fixtures/mcp-surface.json` records the tools of the MCP server for each combination of options. After a deliberate change, write the result of `mcpSurface(createMcpServer)` from `test/fixtures/mcp-surface.mjs` to that file.

## Precedence

Later sources win: built-in defaults, then configuration files in the order given, then `-o path=value` overrides (`config.ts`). Mappings merge key by key and lists append. A key prefixed with `^` deletes, `~` replaces and `$` merges list items by position. `test/config-precedence.test.mjs` checks the order of defaults, files and overrides. Field defaults and schema version changes are listed in [schema fields](schema-fields.md). AI mode settings have their own scope order, described in [journeys](journeys.md).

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

Only public package exports are interfaces: `@maxoperf/miniperf`, `/sdk`, `/schemas` and `/editor`. File paths in this table are for contributors and can move between versions.

## Rules a change must keep

1. A schema change needs `npm run build` and `npm run check:schemas`. Schemas are additive.
2. A new feature needs an entry in `docs/feature-matrix.json`, a document that names it, and a test marked `// feature: area/name`.
3. A new CLI command must match its published help: `node scripts/ci/docs-commands.mjs dist/cli.js`.
4. CLI, SDK and MCP must stay in step: `npm run check:parity`.
5. Run `npm test` before opening a pull request. See `CONTRIBUTING.md` in the repository root.
