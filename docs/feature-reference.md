# Feature reference

Generated from `docs/feature-matrix.json` and the tests it names. The fixture is the test file to run with `node --test`. The expected result is the title of the test that asserts it. A row marked gap has no asserting test yet and is not a support claim.

## commands

`miniperf check` on the fixture exits 0 and prints no diagnostics; `miniperf run` writes a results directory.

Concepts: `site/ref/cli.md#Choose a command`. Reference: `site/ref/cli.md`.

Failure recovery: `docs/errors.md`.

| Feature | How-to | Fixture | Expected result |
| --- | --- | --- | --- |
| `ai` | `agent-skill/SKILL.md` | `test/tier-commands-and-mcp-commands-e2e.test.mjs` | ai use picks the model that compile asks, and ai probe reports a bad reply |
| `assistant` | `docs/assistants.md` | `test/assistant-comparison.test.mjs` | comparison context is aggregate-only, distinct from selected summary and bound to approval |
| `bench` | `docs/bench.md` | `test/bench-run-cli.test.mjs` | H4 runtime-ai with a scripted provider reports matched decisions and cost from usage |
| `browser` | `site/guides/browser-sessions.md` | `test/journey-session-cli.test.mjs` | browser list reports each local browser and bad usage exits 2 |
| `check` | `agent-skill/SKILL.md` | `test/editor.test.mjs` | check reports position and exit status for CI |
| `ci` | `docs/ci.md` | `test/ci-end-to-end.test.mjs` | 1 healthy control: full run exits 0 with well-formed reports |
| `cloud` | `site/guides/cloud-monitoring.md` | `test/journey-cloud.test.mjs` | push binds the reviewed head sequence even when the previous content returns |
| `compile` | `agent-skill/SKILL.md` | `test/journey-freeze-cli.test.mjs` | project freeze previews the locked input and writes only the reviewed frozen copy |
| `connect` | `docs/connect.md` | `test/connect.test.mjs` | a journey runs through connect with scoped credentials and fails closed without them |
| `doctor` | `agent-skill/SKILL.md` | `test/journey-doctor.test.mjs` | doctor catches nested browser, provider and credential requirements before traffic |
| `flow` | `agent-skill/SKILL.md` | `test/editor.test.mjs` | flow extraction keeps the expanded plan and refuses an existing flow |
| `import` | `docs/executors.md` | `test/import-version-capture.test.mjs` | miniperf import records results, exports a portable report and re-imports it with equal outcomes |
| `init` | `docs/journeys.md` | `test/journey-cli.test.mjs` | init generates an executable browser or API starter without replacing a file |
| `inspect` | `site/ref/results.md` | `test/inspect-tier.test.mjs` | saved mixed tiers select exactly one histogram and keep retained exchanges in transaction scope |
| `jmx2yaml` | `docs/converters.md` | `test/converters.test.mjs` | converts an observed JMX thread group and dumps input |
| `judge` | `docs/judge-assertions.md` | `test/journey-judge-runtime.test.mjs` | miniperf judge calibrate prints the disagreement report through the CLI |
| `lsp` | `agent-skill/SKILL.md` | `test/editor.test.mjs` | language server diagnostics for  |
| `mcp` | `site/guides/mcp.md` | `test/assistant-comparison.test.mjs` | library and stdio MCP return the same opt-in aggregate comparison, retaining existing defaults |
| `monitor` | `site/guides/monitor-extension.md` | `test/monitor-extension-guide.test.mjs` | monitor extension guide installs the documented plugin and enforces a strict one-second limit |
| `plan` | `agent-skill/SKILL.md` | `test/journey-free-plan.test.mjs` | plan stays offline by default and --check-free sends one anonymous GET while summing local demand |
| `plugin` | `site/guides/extending.md` | `test/plugin-registry-cli.test.mjs` | search matches name and summary case-insensitively, and --kind filters |
| `project` | `agent-skill/SKILL.md` | `test/journey-freeze-cli.test.mjs` | project freeze previews the locked input and writes only the reviewed frozen copy |
| `record` | `agent-skill/SKILL.md` | `test/tier-commands-and-mcp-commands-e2e.test.mjs` | record turns a HAR into a project that repeats its requests |
| `run` | `packages/sdk/README.md` | `test/journey-cli.test.mjs` | native run ramps a finite cohort, bounds admission rate and drains users |
| `runtime` | `site/ref/cli.md` | `test/control-runtime-serve.test.mjs` | standalone k6 executes a compiled decision with no provider credentials |
| `sdk` | `packages/sdk/README.md` | `packages/sdk/test/monitor-conformance.test.mjs` | monitor checks enforce the selected grant, schema, version and bounded lifecycle |
| `secret` | `site/guides/bind-project.md` | `test/journey-secret-defaults.test.mjs` | secret set stores 0600, never prints, and a run uses it without --secret |
| `soapui2yaml` | `docs/converters.md` | `test/converters.test.mjs` | converts a SoapUI interface and writes default output |
| `swagger2yaml` | `docs/converters.md` | `test/converters.test.mjs` | converts Swagger 2 parameters with variables and rejects unknown versions |
| `tool` | `packages/sdk/README.md` | `test/plugin-tools.test.mjs` | packed CLI selects external installers in YAML and invokes namespaced commands with exact arguments |
| `watch` | `docs/editor.md` | `test/editor.test.mjs` | watch repeats the offline check after a save and stops on interrupt |

## mcpTools

The fixture server answers each tool with the output shape in the tool schema; unknown input returns an error code from docs/errors.md.

Concepts: `docs/assistants.md#Local assistant and MCP`. Reference: `agent-skill/references/tools.md`.

Failure recovery: `docs/errors.md`.

| Feature | How-to | Fixture | Expected result |
| --- | --- | --- | --- |
| `browser_session` | `site/guides/browser-sessions.md` | `test/journey-session-mcp.test.mjs` | MCP browser_session opens, pauses, resumes and closes a session that stops with the server |
| `cloud_apply` | `agent-skill/SKILL.md` | `test/journey-cloud.test.mjs` | MCP transfers immutable bundles and external summaries without revealing source or rerunning a test |
| `cloud_cancel` | `agent-skill/SKILL.md` | `test/journey-cloud.test.mjs` | cancel rechecks the approved receipt and mode in CLI, SDK and opt-in MCP |
| `cloud_compile` | `agent-skill/SKILL.md` | `test/journey-cloud.test.mjs` | MCP cloud compilation previews offline and requires exact human approval for each generation |
| `cloud_compile_status` | `agent-skill/SKILL.md` | `test/journey-cloud.test.mjs` | MCP cloud compilation status needs no write permission and cannot authorize generation |
| `cloud_preview` | `agent-skill/SKILL.md` | `test/journey-cloud.test.mjs` | MCP transfers immutable bundles and external summaries without revealing source or rerunning a test |
| `cloud_review` | `agent-skill/SKILL.md` | `test/journey-cloud.test.mjs` | MCP cloud_review exposes only saved launch metadata and binding names without write permission |
| `cloud_run` | `agent-skill/SKILL.md` | `test/journey-cloud.test.mjs` | MCP cloud_run requires a separate digest, exact CLI review and human approval for one billable submission |
| `cloud_sources` | `agent-skill/SKILL.md` | `test/journey-cloud.test.mjs` | MCP cloud_sources returns only the configured name, newest first and without source contents |
| `cloud_status` | `agent-skill/SKILL.md` | `test/journey-cloud.test.mjs` | read-only receipt lookup binds the actor destination, key and reviewed policy without a launch |
| `compilation_activate` | `agent-skill/SKILL.md` | `test/assistant-mcp.test.mjs` | agent activation binds the archive, workspace, client decision and exclusive backup |
| `compilation_compare` | `agent-skill/SKILL.md` | `test/assistant-mcp.test.mjs` | agent activation binds the archive, workspace, client decision and exclusive backup |
| `evidence_detail` | `agent-skill/SKILL.md` | `test/assistant-mcp.test.mjs` | explicitly enabled evidence detail returns only a bounded redacted snippet |
| `evidence_list` | `agent-skill/SKILL.md` | `test/assistant-mcp.test.mjs` | reads explicitly selected failed-exchange metadata without exposing raw bodies |
| `flow_compare` | `agent-skill/SKILL.md` | `test/assistant-mcp.test.mjs` | agent refreshes only the reviewed element and sees stamps without locator text |
| `flow_pin` | `agent-skill/SKILL.md` | `test/tier-commands-and-mcp-tools-e2e.test.mjs` | an agent pins a reviewed flow and the later edit no longer reaches the scenario |
| `flow_resolve` | `agent-skill/SKILL.md` | `test/assistant-mcp.test.mjs` | flow_resolve gives the agent source paths and mode precedence without prompt or directive text |
| `flow_rewrite` | `agent-skill/SKILL.md` | `test/assistant-mcp.test.mjs` | agent suggests a flow call and applies it only with a fresh revision and consent |
| `flow_suggest` | `agent-skill/SKILL.md` | `test/assistant-mcp.test.mjs` | agent suggests a flow call and applies it only with a fresh revision and consent |
| `free_runtime_allowance` | `agent-skill/SKILL.md` | `test/mcp-free-allowance.test.mjs` | allowance discovery is offline and each explicit call sends only an anonymous GET |
| `inspect_heal` | `docs/ai-compiler.md` | `test/cli-inspect-policy.test.mjs` | MCP inspect_policy and inspect_heal mirror the CLI and stay in the workspace |
| `inspect_policy` | `docs/ai-compiler.md` | `test/cli-inspect-policy.test.mjs` | MCP inspect_policy and inspect_heal mirror the CLI and stay in the workspace |
| `journey_ai_debug_control` | `agent-skill/SKILL.md` | `test/mcp-local-operator.test.mjs` | AI browser debug binds approval to the local vision model, isolates controls and limits decisions |
| `journey_ai_debug_start` | `agent-skill/SKILL.md` | `test/mcp-local-operator.test.mjs` | AI browser debug binds approval to the local vision model, isolates controls and limits decisions |
| `journey_ai_debug_status` | `agent-skill/SKILL.md` | `test/mcp-local-operator.test.mjs` | AI browser debug binds approval to the local vision model, isolates controls and limits decisions |
| `journey_compile` | `agent-skill/SKILL.md` | `test/assistant-mcp.test.mjs` | journey_compile expands shared HTTP steps for native export and recording review without exposing dependencies |
| `journey_debug` | `agent-skill/SKILL.md` | `test/mcp-local-operator.test.mjs` | journey debug runs only the approved GET projection and reports failed steps without bodies |
| `journey_debug_control` | `agent-skill/SKILL.md` | `test/mcp-local-operator.test.mjs` | scripted browser debug executes reviewed assets offline and blocks unlisted traffic |
| `journey_debug_snapshot` | `agent-skill/SKILL.md` | `test/mcp-local-operator.test.mjs` | scripted browser debug executes reviewed assets offline and blocks unlisted traffic |
| `journey_debug_start` | `agent-skill/SKILL.md` | `test/mcp-local-operator.test.mjs` | scripted browser debug executes reviewed assets offline and blocks unlisted traffic |
| `journey_debug_status` | `agent-skill/SKILL.md` | `test/mcp-local-operator.test.mjs` | scripted browser debug executes reviewed assets offline and blocks unlisted traffic |
| `journey_http_ai_debug` | `agent-skill/SKILL.md` | `test/mcp-http-ai-debug.test.mjs` | approved HTTP AI debug sends only masked evidence and returns counts to the client |
| `monitor_replay` | `agent-skill/SKILL.md` | `test/assistant-mcp.test.mjs` | monitor_replay returns aggregate verdicts only from one local workspace recording |
| `project_apply` | `agent-skill/SKILL.md` | `test/assistant-includes.test.mjs` | CLI author and external stdio MCP compile nested workspace inputs and bind approval to their contents |
| `project_compile` | `agent-skill/SKILL.md` | `test/mcp-project-compile.test.mjs` | project_compile is write-gated, digest-bound, approval-gated and writes only the lock |
| `project_create` | `agent-skill/SKILL.md` | `test/assistant-mcp.test.mjs` | agent creates a new journey with consent and never replaces an existing path |
| `project_freeze` | `agent-skill/SKILL.md` | `test/journey-freeze-mcp.test.mjs` | freeze approval identifies compiler-only exclusions without disclosing tool configuration |
| `project_freeze_preview` | `agent-skill/SKILL.md` | `test/journey-freeze-mcp.test.mjs` | freeze approval identifies compiler-only exclusions without disclosing tool configuration |
| `project_inspect` | `agent-skill/SKILL.md` | `test/journey-freeze-mcp.test.mjs` | read-only project_inspect previews frozen load workers without exposing or executing source |
| `project_manifest` | `agent-skill/SKILL.md` | `test/assistant-mcp.test.mjs` | workspace exchange previews omit contents, raw identifiers and evidence even with write access |
| `project_preview` | `agent-skill/SKILL.md` | `test/assistant-includes.test.mjs` | CLI author and external stdio MCP compile nested workspace inputs and bind approval to their contents |
| `project_tools` | `agent-skill/SKILL.md` | `test/assistant-mcp.test.mjs` | project_tools exposes offline signatures without importing code or forwarding project details |
| `project_validate` | `agent-skill/SKILL.md` | `test/agent-parity.test.mjs` | MCP validates dataset capacity without returning names or row contents |
| `results_explain` | `agent-skill/SKILL.md` | `test/assistant-comparison.test.mjs` | library and stdio MCP return the same opt-in aggregate comparison, retaining existing defaults |
| `results_export_preview` | `agent-skill/SKILL.md` | `test/assistant-mcp.test.mjs` | workspace exchange previews omit contents, raw identifiers and evidence even with write access |
| `results_import_preview` | `agent-skill/SKILL.md` | `test/mcp-import-preview.test.mjs` | results_import_preview summarizes a saved capture offline over stdio MCP and reports a bad path |
| `run_cancel` | `agent-skill/SKILL.md` | `test/mcp-local-operator.test.mjs` | operator drives a reviewed API journey through approved resize and cancel |
| `run_control` | `agent-skill/SKILL.md` | `test/mcp-local-operator.test.mjs` | operator drives a reviewed API journey through approved resize and cancel |
| `run_review` | `agent-skill/SKILL.md` | `test/mcp-local-operator.test.mjs` | operator drives a reviewed API journey through approved resize and cancel |
| `run_start` | `agent-skill/SKILL.md` | `test/mcp-local-operator.test.mjs` | operator drives a reviewed API journey through approved resize and cancel |
| `run_status` | `agent-skill/SKILL.md` | `test/mcp-local-operator.test.mjs` | operator drives a reviewed API journey through approved resize and cancel |

## projectKeys

The fixture project compiles; an unknown key is rejected with the key name in the diagnostic.

Concepts: `site/ref/journey.md#Project and scenario keys`. Reference: `site/ref/journey.md`, `site/ref/workload.md`, `docs/schema-fields.md`.

Failure recovery: `docs/errors.md`.

| Feature | How-to | Fixture | Expected result |
| --- | --- | --- | --- |
| `ai` | `agent-skill/SKILL.md` | `test/tier-journey-keys-ai-e2e.test.mjs` | the narrowest ai mode decides which model gets the instruction |
| `baseURL` | `site/ref/journey.md` | `test/journey-base-url.test.mjs` | baseURL goes in front of addresses that start with one slash |
| `browser` | `site/ref/browser.md` | `test/tier-journey-keys-browser-e2e.test.mjs` | a scenario browser replaces single options of the project browser |
| `config` | `packages/sdk/README.md` | `test/tier-journey-keys-http-e2e.test.mjs` | <feature> fails the command |
| `datasets` | `site/guides/performance.md` | `test/api-native-datasets.test.mjs` | dataset columns bind into query parameters of the native plan |
| `directives` | `agent-skill/SKILL.md` | `test/tier-journey-keys-ai-e2e.test.mjs` | the model gets the guidance of every scope, broadest first |
| `driverVersion` | `site/guides/http-decisions.md` | `test/api-driver-pin.test.mjs` | a driver pin is exact, reaches every shard and is never dropped by a portable export |
| `execution` | `site/ref/utilities.md` | `test/tier-journey-keys-http-e2e.test.mjs` | <feature> fails the command |
| `headerRules` | `site/guides/login-session.md` | `test/journey-header-rules.test.mjs` | a headerRules change makes compiled steps stale, including variables in keys |
| `headers` | `site/guides/login-session.md` | `test/tier-journey-keys-http-e2e.test.mjs` | <feature> fails the command |
| `hooks` | `site/ref/journey.md` | `test/journey-hooks.test.mjs` | project lifecycle surrounds transaction and local hooks in declaration order |
| `instructions` | `site/guides/pinned-flows.md` | `test/tier-journey-keys-ai-e2e.test.mjs` | the model gets the guidance of every scope, broadest first |
| `mcp` | `site/guides/mcp.md` | `test/tier-journey-keys-http-e2e.test.mjs` | <feature> fails the command |
| `monitors` | `docs/journeys.md` | `test/journey-monitors.test.mjs` | command monitors need a grant and a stop policy ends the run before load |
| `name` | `site/guides/correlation.md` | `test/tier-journey-keys-http-e2e.test.mjs` | <feature> fails the command |
| `outputs` | `site/guides/engine-plugins.md` | `test/engine-plugin-load.test.mjs` | a scheduler, a data source and a CSV output agree with the server and the saved results |
| `pages` | `site/guides/page-map.md` | `test/assistant-mcp.test.mjs` | agent refreshes only the reviewed element and sees stamps without locator text |
| `plugins` | `site/guides/engine-plugins.md` | `test/engine-plugin-load.test.mjs` | a scheduler, a data source and a CSV output agree with the server and the saved results |
| `profiles` | `site/ref/journey.md` | `test/journey-variables.test.mjs` | configuration sets can be layered, profiled, overridden and explained |
| `reporting` | `site/ref/journey.md` | `test/journey-criteria.test.mjs` | native run evaluates the final criterion verdict |
| `scenarios` | `site/ref/workload.md` | `test/tier-journey-keys-http-e2e.test.mjs` | <feature> fails the command |
| `tools` | `docs/native-tools.md` | `test/tier-journey-keys-http-e2e.test.mjs` | <feature> fails the command |
| `variables` | `site/ref/journey.md` | `test/journey-variables.test.mjs` | user-specific variables support dependencies in either declaration order |
| `variablesLifetime` | `site/guides/user-data.md` | `test/assistant-mcp.test.mjs` | agent and SDK agree on frozen per-user variable lifetime |
| `version` | `docs/journeys.md` | `test/tier-journey-keys-http-e2e.test.mjs` | <feature> fails the command |
| `workspace` | `site/guides/pinned-flows.md` | `test/journey-guidance.test.mjs` | workspace defaults and explicit step overrides are explained and invalid inputs fail before inference |

## executionKeys

The fixture execution compiles; an unsupported value is rejected before any traffic.

Concepts: `site/ref/journey.md#Execution and pacing`. Reference: `site/ref/journey.md`, `site/ref/workload.md`, `docs/schema-fields.md`.

Failure recovery: `docs/errors.md`.

| Feature | How-to | Fixture | Expected result |
| --- | --- | --- | --- |
| `arrivalRate` | `site/guides/pace-users.md` | `test/tier-journey-keys-schedule-e2e.test.mjs` | executionKeys/ |
| `browser` | `site/ref/browser.md` | `test/journey-browser-allocation.test.mjs` | one AI lock binds every authored browser choice while changes to user counts preserve it |
| `concurrency` | `docs/executors.md` | `test/tier-journey-keys-schedule-e2e.test.mjs` | executionKeys/ |
| `driver` | `agent-skill/SKILL.md` | `test/tier-journey-keys-ai-e2e.test.mjs` | executor http sends the requests itself or lets the driver send them |
| `duration` | `site/guides/pace-users.md` | `test/tier-journey-keys-schedule-e2e.test.mjs` | executionKeys/ |
| `executor` | `docs/executors.md` | `test/tier-journey-keys-ai-e2e.test.mjs` | executor http sends the requests itself or lets the driver send them |
| `holdFor` | `agent-skill/SKILL.md` | `test/tier-journey-keys-schedule-e2e.test.mjs` | executionKeys/ |
| `initialConcurrency` | `agent-skill/SKILL.md` | `test/tier-journey-keys-schedule-e2e.test.mjs` | executionKeys/ |
| `iterations` | `docs/executors.md` | `test/tier-journey-keys-schedule-e2e.test.mjs` | executionKeys/ |
| `rampUp` | `agent-skill/SKILL.md` | `test/api-native-ramp.test.mjs` | ramp-up is part of the reviewed schedule in either spelling |
| `rampWorkers` | `site/guides/pace-users.md` | `test/tier-journey-keys-schedule-e2e.test.mjs` | executionKeys/ |
| `scenario` | `site/guides/pinned-flows.md` | `test/tier-journey-keys-schedule-e2e.test.mjs` | executionKeys/ |
| `scheduler` | `site/guides/engine-plugins.md` | `test/engine-plugin-load.test.mjs` | a scheduler, a data source and a CSV output agree with the server and the saved results |

## scenarioKeys

The fixture scenario compiles; a misspelled key is rejected with the accepted spellings.

Concepts: `site/ref/journey.md#Project and scenario keys`. Reference: `site/ref/journey.md`, `site/ref/workload.md`, `docs/schema-fields.md`.

Failure recovery: `docs/errors.md`.

| Feature | How-to | Fixture | Expected result |
| --- | --- | --- | --- |
| `ai` | `agent-skill/SKILL.md` | `test/tier-journey-keys-ai-e2e.test.mjs` | the narrowest ai mode decides which model gets the instruction |
| `browser` | `site/ref/browser.md` | `test/tier-journey-keys-browser-e2e.test.mjs` | a scenario browser replaces single options of the project browser |
| `browsers` | `agent-skill/SKILL.md` | `test/tier-journey-keys-browser-e2e.test.mjs` | an execution selects one browser and a scenario selects several |
| `directives` | `agent-skill/SKILL.md` | `test/tier-journey-keys-ai-e2e.test.mjs` | the model gets the guidance of every scope, broadest first |
| `flowSnapshot` | `site/guides/pinned-flows.md` | `test/tier-journey-keys-http-e2e.test.mjs` | <feature> fails the command |
| `headerRules` | `site/guides/login-session.md` | `test/journey-header-rules.test.mjs` | a headerRules change makes compiled steps stale, including variables in keys |
| `headers` | `site/guides/login-session.md` | `test/tier-journey-keys-http-e2e.test.mjs` | <feature> fails the command |
| `hooks` | `site/ref/journey.md` | `test/journey-hooks.test.mjs` | project lifecycle surrounds transaction and local hooks in declaration order |
| `instructions` | `site/guides/pinned-flows.md` | `test/tier-journey-keys-ai-e2e.test.mjs` | the model gets the guidance of every scope, broadest first |
| `load` | `docs/cli-reference.md` | `test/tier-journey-keys-browser-e2e.test.mjs` | load splits one scenario into HTTP users and browser users |
| `recordedResponses` | `README.md` | `test/tier-journey-keys-browser-e2e.test.mjs` | recordedResponses answer a deterministic run and a changed recording stops it |
| `requestHooks` | `site/guides/engine-plugins.md` | `test/engine-plugin-request.test.mjs` | a journey uses every request part for 2 users and 3 iterations, and samples agree with the server |
| `runtimeAi` | `docs/cli-reference.md` | `test/mixed-load-qualification.test.mjs` | 1 healthy mixed run: both pools, shared state, AI decisions and budget in one result |
| `steps` | `docs/journeys.md` | `test/tier-journey-keys-http-e2e.test.mjs` | <feature> fails the command |
| `thinkTime` | `agent-skill/SKILL.md` | `test/api-native-think-time.test.mjs` | think time comes from the request or the scenario default |
| `transport` | `site/guides/engine-plugins.md` | `test/engine-plugin-request.test.mjs` | a journey uses every request part for 2 users and 3 iterations, and samples agree with the server |
| `variables` | `site/ref/journey.md` | `test/tier-journey-keys-http-e2e.test.mjs` | <feature> fails the command |
| `variablesLifetime` | `site/guides/user-data.md` | `test/tier-journey-keys-http-e2e.test.mjs` | <feature> fails the command |

## aiKeys

The fixture AI block compiles and the lock records source and answers; a stale lock stops the run.

Concepts: `site/ref/intent.md#Mode and guidance resolution`. Reference: `site/ref/intent.md`, `site/ref/journey.md`, `docs/schema-fields.md`.

Failure recovery: `docs/errors.md`.

| Feature | How-to | Fixture | Expected result |
| --- | --- | --- | --- |
| `action` | `agent-skill/SKILL.md` | `test/journey-compile.test.mjs` | low-level compiler rejects a null runtime action before scheduling inference |
| `ai_fallback` | `docs/ai-compiler.md` | `test/journey-heal-policy.test.mjs` | ai_fallback false and a heal object resolve |
| `allow` | `agent-skill/SKILL.md` | `test/api-native-actions.test.mjs` | <engine> sends reviewed follow-ups, types input and reuses a read value |
| `compiled` | `docs/journey-internals.md` | `test/tier-journey-keys-ai-e2e.test.mjs` | compiled steps run without a model |
| `data` | `site/guides/user-data.md` | `test/tier-journey-keys-ai-e2e.test.mjs` | data: synthetic lets the model invent the value |
| `directives` | `agent-skill/SKILL.md` | `test/http-runtime-actions.test.mjs` | HTTP runtime steps use optional and required tools with directives |
| `formInputs` | `agent-skill/SKILL.md` | `test/http-journey-compile.test.mjs` | HTTP formInputs must each be sent exactly once and synthetic data stays fictional |
| `heal` | `docs/ai-compiler.md` | `test/journey-heal-e2e.test.mjs` | renamed element: the second locator heals, receipt and inspect heal agree, assert has no heal |
| `input` | `site/guides/frozen-replay.md` | `test/journey-form-inputs.test.mjs` | freezes  |
| `instruction` | `agent-skill/SKILL.md` | `test/tier-journey-keys-ai-e2e.test.mjs` | the narrowest ai mode decides which model gets the instruction |
| `instructions` | `site/guides/pinned-flows.md` | `test/tier-journey-keys-ai-e2e.test.mjs` | the model gets the guidance of every scope, broadest first |
| `mode` | `site/guides/frozen-replay.md` | `test/tier-journey-keys-ai-e2e.test.mjs` | the narrowest ai mode decides which model gets the instruction |
| `tools` | `docs/native-tools.md` | `test/tier-journey-keys-ai-e2e.test.mjs` | a required lookup is in the evidence and an optional tool is offered with its description |

## toolKeys

The fixture tool declaration compiles; an undeclared tool call is refused at run time.

Concepts: `site/ref/journey.md#Tool declarations and calls`. Reference: `site/ref/journey.md`, `docs/schema-fields.md`, `packages/sdk/README.md`, `agent-skill/references/tools.md`.

Failure recovery: `docs/errors.md`.

| Feature | How-to | Fixture | Expected result |
| --- | --- | --- | --- |
| `args` | `packages/sdk/README.md` | `test/tier-journey-keys-http-e2e.test.mjs` | <feature> fails the command |
| `class` | `site/ref/journey.md` | `test/tier-journey-keys-browser-e2e.test.mjs` | a tool class gets the live page |
| `command` | `site/ref/modules.md` | `test/journey-tool-pins.test.mjs` | rejects missing declarations, missing dependencies and symlink escapes, including command scripts |
| `description` | `site/ref/journey.md` | `test/tier-journey-keys-ai-e2e.test.mjs` | a required lookup is in the evidence and an optional tool is offered with its description |
| `functions` | `site/guides/project-tools.md` | `test/api-native-actions.test.mjs` | <engine> sends reviewed follow-ups, types input and reuses a read value |
| `headers` | `site/guides/login-session.md` | `test/tier-journey-keys-http-e2e.test.mjs` | <feature> fails the command |
| `http` | `site/guides/native-api.md` | `test/tier-journey-keys-http-e2e.test.mjs` | <feature> fails the command |
| `inject` | `site/ref/journey.md` | `test/assistant-mcp.test.mjs` | project_tools exposes offline signatures without importing code or forwarding project details |
| `interpreter` | `site/ref/journey.md` | `test/tier-journey-keys-http-e2e.test.mjs` | <feature> fails the command |
| `mcp` | `site/guides/mcp.md` | `test/tier-journey-keys-http-e2e.test.mjs` | <feature> fails the command |
| `module` | `site/ref/modules.md` | `test/tier-journey-keys-http-e2e.test.mjs` | <feature> fails the command |
| `package` | `packages/sdk/README.md` | `test/journey-tool-pins.test.mjs` | package metadata and entry bytes are pinned without running the module |
| `python` | `docs/services-pip-install.md` | `test/tier-journey-keys-http-e2e.test.mjs` | <feature> fails the command |
| `timeoutMs` | `packages/sdk/README.md` | `test/tier-journey-keys-http-e2e.test.mjs` | <feature> fails the command |

## stepActions

Each action runs in the fixture journey and records one sample; a failed action records its verdict and stops the user.

Concepts: `site/ref/journey.md#Control flow and conditions`. Reference: `site/ref/journey.md`, `site/ref/intent.md`, `site/ref/browser.md`, `docs/schema-fields.md`.

Failure recovery: `docs/errors.md`.

| Feature | How-to | Fixture | Expected result |
| --- | --- | --- | --- |
| `ai` | `agent-skill/SKILL.md` | `test/tier-step-actions-control-e2e.test.mjs` | every control and request step reaches the server as written, and a failing one ends only its user |
| `assert` | `docs/runtime-assertion.md` | `test/tier-step-actions-control-e2e.test.mjs` | every control and request step reaches the server as written, and a failing one ends only its user |
| `assertEval` | `agent-skill/SKILL.md` | `test/tier-step-actions-browser-e2e.test.mjs` | every browser action has its effect on the page, and a step that cannot act fails alone |
| `assertPageContains` | `site/guides/frozen-replay.md` | `test/tier-step-actions-browser-e2e.test.mjs` | every browser action has its effect on the page, and a step that cannot act fails alone |
| `assertText` | `agent-skill/SKILL.md` | `test/tier-step-actions-browser-e2e.test.mjs` | every browser action has its effect on the page, and a step that cannot act fails alone |
| `assertTitle` | `site/ref/browser.md` | `test/tier-step-actions-browser-e2e.test.mjs` | every browser action has its effect on the page, and a step that cannot act fails alone |
| `assertValue` | `site/guides/frozen-replay.md` | `test/tier-step-actions-browser-e2e.test.mjs` | every browser action has its effect on the page, and a step that cannot act fails alone |
| `back` | `site/guides/request-hooks.md` | `test/journey-check-title-actions.test.mjs` | check ticks a box, dialog answers the next prompt and back and forward move through history |
| `call` | `site/guides/project-tools.md` | `test/tier-step-actions-control-e2e.test.mjs` | every control and request step reaches the server as written, and a failing one ends only its user |
| `check` | `site/guides/native-api.md` | `test/journey-check-title-actions.test.mjs` | check ticks a box, dialog answers the next prompt and back and forward move through history |
| `clearCookies` | `docs/executors.md` | `test/tier-step-actions-browser-e2e.test.mjs` | every browser action has its effect on the page, and a step that cannot act fails alone |
| `click` | `agent-skill/SKILL.md` | `test/tier-step-actions-browser-e2e.test.mjs` | every browser action has its effect on the page, and a step that cannot act fails alone |
| `closeWindow` | `site/ref/browser.md` | `test/journey-browser.test.mjs` | native actions share a page, isolate contexts, support frames, fallback and flush recording |
| `contextClick` | `docs/executors.md` | `test/tier-step-actions-browser-e2e.test.mjs` | every browser action has its effect on the page, and a step that cannot act fails alone |
| `decide` | `site/ref/journey.md` | `test/control-runtime.test.mjs` | a false decision survives a nested flow return and repeated reads |
| `dialog` | `site/ref/browser.md` | `test/journey-check-title-actions.test.mjs` | check ticks a box, dialog answers the next prompt and back and forward move through history |
| `doubleClick` | `docs/executors.md` | `test/tier-step-actions-browser-e2e.test.mjs` | every browser action has its effect on the page, and a step that cannot act fails alone |
| `download` | `site/guides/browser-sessions.md` | `test/tier-step-actions-browser-e2e.test.mjs` | screenshot and download leave private files, and no secret reaches the output |
| `drag` | `agent-skill/SKILL.md` | `test/journey-nested-map.test.mjs` | nested drag resolves both endpoints and scroll keeps its action options |
| `echoString` | `docs/executors.md` | `test/tier-step-actions-browser-e2e.test.mjs` | every browser action has its effect on the page, and a step that cannot act fails alone |
| `editContent` | `docs/executors.md` | `test/tier-step-actions-browser-e2e.test.mjs` | every browser action has its effect on the page, and a step that cannot act fails alone |
| `for-each` | `site/guides/request-hooks.md` | `test/tier-step-actions-control-e2e.test.mjs` | every control and request step reaches the server as written, and a failing one ends only its user |
| `forward` | `site/guides/request-hooks.md` | `test/journey-check-title-actions.test.mjs` | check ticks a box, dialog answers the next prompt and back and forward move through history |
| `go` | `site/guides/frozen-replay.md` | `test/tier-step-actions-browser-e2e.test.mjs` | every browser action has its effect on the page, and a step that cannot act fails alone |
| `grpc` | `docs/jmeter-grpc.md` | `test/tier-step-actions-control-e2e.test.mjs` | every control and request step reaches the server as written, and a failing one ends only its user |
| `hover` | `site/ref/browser.md` | `test/tier-step-actions-browser-e2e.test.mjs` | every browser action has its effect on the page, and a step that cannot act fails alone |
| `if` | `site/guides/loop-items.md` | `test/tier-step-actions-control-e2e.test.mjs` | every control and request step reaches the server as written, and a failing one ends only its user |
| `keys` | `site/ref/browser.md` | `test/tier-step-actions-browser-e2e.test.mjs` | every browser action has its effect on the page, and a step that cannot act fails alone |
| `maximizeWindow` | `docs/executors.md` | `test/tier-step-actions-browser-e2e.test.mjs` | every browser action has its effect on the page, and a step that cannot act fails alone |
| `mouseDown` | `docs/executors.md` | `test/tier-step-actions-browser-e2e.test.mjs` | every browser action has its effect on the page, and a step that cannot act fails alone |
| `mouseOut` | `docs/executors.md` | `test/tier-step-actions-browser-e2e.test.mjs` | every browser action has its effect on the page, and a step that cannot act fails alone |
| `mouseOver` | `docs/executors.md` | `test/tier-step-actions-browser-e2e.test.mjs` | every browser action has its effect on the page, and a step that cannot act fails alone |
| `mouseUp` | `docs/executors.md` | `test/tier-step-actions-browser-e2e.test.mjs` | every browser action has its effect on the page, and a step that cannot act fails alone |
| `openWindow` | `docs/executors.md` | `test/journey-browser.test.mjs` | native actions share a page, isolate contexts, support frames, fallback and flush recording |
| `pauseFor` | `docs/executors.md` | `test/tier-step-actions-browser-e2e.test.mjs` | every browser action has its effect on the page, and a step that cannot act fails alone |
| `plugin` | `site/guides/engine-plugins.md` | `test/engine-plugin-request.test.mjs` | a journey uses every request part for 2 users and 3 iterations, and samples agree with the server |
| `press` | `site/guides/frozen-replay.md` | `test/tier-step-actions-browser-e2e.test.mjs` | every browser action has its effect on the page, and a step that cannot act fails alone |
| `read` | `packages/sdk/README.md` | `test/tier-step-actions-browser-e2e.test.mjs` | every browser action has its effect on the page, and a step that cannot act fails alone |
| `reload` | `site/guides/request-hooks.md` | `test/tier-step-actions-browser-e2e.test.mjs` | every browser action has its effect on the page, and a step that cannot act fails alone |
| `repeat` | `site/guides/extract-values.md` | `test/journey-managed.test.mjs` | repeat counters write decimal strings, preserve the last value and preflight invalid bounds |
| `request` | `packages/sdk/README.md` | `test/tier-step-actions-control-e2e.test.mjs` | every control and request step reaches the server as written, and a failing one ends only its user |
| `resetVariables` | `site/guides/user-data.md` | `test/tier-step-actions-control-e2e.test.mjs` | every control and request step reaches the server as written, and a failing one ends only its user |
| `resizeWindow` | `docs/executors.md` | `test/tier-step-actions-browser-integration.test.mjs` | each browser action changes or reads the page and refuses what it cannot do |
| `screenshot` | `docs/executors.md` | `test/tier-step-actions-browser-e2e.test.mjs` | screenshot and download leave private files, and no secret reaches the output |
| `scriptEval` | `agent-skill/SKILL.md` | `test/tier-step-actions-browser-e2e.test.mjs` | every browser action has its effect on the page, and a step that cannot act fails alone |
| `scroll` | `site/ref/browser.md` | `test/journey-nested-map.test.mjs` | nested drag resolves both endpoints and scroll keeps its action options |
| `select` | `site/ref/browser.md` | `test/tier-step-actions-browser-e2e.test.mjs` | every browser action has its effect on the page, and a step that cannot act fails alone |
| `setCookie` | `docs/executors.md` | `test/journey-browser.test.mjs` | native actions share a page, isolate contexts, support frames, fallback and flush recording |
| `storeAttribute` | `docs/executors.md` | `test/tier-step-actions-browser-e2e.test.mjs` | every browser action has its effect on the page, and a step that cannot act fails alone |
| `storeCookie` | `agent-skill/SKILL.md` | `test/journey-browser.test.mjs` | native actions share a page, isolate contexts, support frames, fallback and flush recording |
| `storeEval` | `agent-skill/SKILL.md` | `test/journey-script-vars.test.mjs` | page script reads, changes, stores and resets named values with literal JavaScript |
| `storeStorage` | `docs/executors.md` | `test/tier-step-actions-browser-e2e.test.mjs` | every browser action has its effect on the page, and a step that cannot act fails alone |
| `storeString` | `site/ref/browser.md` | `test/tier-step-actions-browser-e2e.test.mjs` | every browser action has its effect on the page, and a step that cannot act fails alone |
| `storeText` | `docs/assistants.md` | `test/journey-browser.test.mjs` | native actions share a page, isolate contexts, support frames, fallback and flush recording |
| `storeTitle` | `site/ref/browser.md` | `test/journey-check-title-actions.test.mjs` | uncheck clears a box and storeTitle keeps the page title |
| `storeUrl` | `docs/executors.md` | `test/tier-step-actions-browser-e2e.test.mjs` | every browser action has its effect on the page, and a step that cannot act fails alone |
| `storeValue` | `site/guides/frozen-replay.md` | `test/journey-browser.test.mjs` | native actions share a page, isolate contexts, support frames, fallback and flush recording |
| `submit` | `site/guides/pinned-flows.md` | `test/tier-step-actions-browser-e2e.test.mjs` | every browser action has its effect on the page, and a step that cannot act fails alone |
| `switch` | `site/ref/journey.md` | `test/control-runtime.test.mjs` | HTTP switch chooses exactly each named case |
| `switchFrame` | `docs/executors.md` | `test/journey-browser.test.mjs` | native actions share a page, isolate contexts, support frames, fallback and flush recording |
| `switchWindow` | `docs/executors.md` | `test/tier-step-actions-browser-e2e.test.mjs` | every browser action has its effect on the page, and a step that cannot act fails alone |
| `transaction` | `docs/services.md` | `test/tier-step-actions-control-e2e.test.mjs` | every control and request step reaches the server as written, and a failing one ends only its user |
| `type` | `site/guides/frozen-replay.md` | `test/tier-step-actions-browser-e2e.test.mjs` | every browser action has its effect on the page, and a step that cannot act fails alone |
| `typeSecret` | `agent-skill/SKILL.md` | `test/tier-step-actions-browser-e2e.test.mjs` | every browser action has its effect on the page, and a step that cannot act fails alone |
| `uncheck` | `site/ref/browser.md` | `test/journey-check-title-actions.test.mjs` | uncheck clears a box and storeTitle keeps the page title |
| `upload` | `docs/executors.md` | `test/journey-cli.test.mjs` | upload resolves relative to YAML in a different directory |
| `use` | `site/guides/choose-provider.md` | `test/journey-flows.test.mjs` | scoped variable escapes are not interpreted as parameters and Use does not consume natural AI instructions |
| `wait` | `site/guides/frozen-replay.md` | `test/tier-step-actions-browser-e2e.test.mjs` | every browser action has its effect on the page, and a step that cannot act fails alone |
| `waitFor` | `site/guides/pack-requests.md` | `test/tier-step-actions-browser-e2e.test.mjs` | every browser action has its effect on the page, and a step that cannot act fails alone |
| `websocket` | `agent-skill/SKILL.md` | `test/journey-protocols.test.mjs` | journey steps run both protocols with variables, outcomes, bundles and the 1.20.0 schema |
| `while` | `site/ref/journey.md` | `test/control-runtime.test.mjs` | a true final while observation admits its last body then exhausts |

## pluginContributions

The packed plugin installs into a clean project and the host lists its contributions; a stale catalog digest fails before traffic.

Concepts: `packages/sdk/README.md#Contribution kinds`. Reference: `packages/sdk/README.md`.

Failure recovery: `docs/errors.md`.

| Feature | How-to | Fixture | Expected result |
| --- | --- | --- | --- |
| `aggregators` | `packages/sdk/README.md` | `test/sample-plugins.test.mjs` | YAML selects an installed aggregator and listener and drains both before returning |
| `executors` | `agent-skill/SKILL.md` | `test/plugin-faults.test.mjs` | a packed plugin tears down every role after a fault or a hung hook |
| `hooks` | `packages/sdk/README.md` | `test/plugin-hooks.test.mjs` | an installed plugin hook surrounds the journey phases in order |
| `inferenceProviders` | `docs/inference-providers.md` | `test/journey-provider-plugin.test.mjs` | SDK plugin provider compiles, decides on pixels and uses host tools |
| `installers` | `packages/sdk/README.md` | `test/install-aliases.test.mjs` | install-checker reports unknown names, aliases and plugin failures together without rewriting plugin config |
| `listeners` | `packages/sdk/README.md` | `test/shell-verdict.test.mjs` | SDK service and listener post-process observations reach final criteria, observers and saved KPIs |
| `mcpTools` | `packages/sdk/README.md` | `test/mcp-plugins.test.mjs` | installed developer package is opt-in and its stdio tool receives the selected result cohort |
| `monitorSources` | `packages/sdk/README.md` | `test/plugin-custom-metrics.test.mjs` | a packed plugin custom metric with its value, unit and labels reaches the monitoring report |
| `panels` | `docs/terminal.md` | `test/installed-panel.test.mjs` | installed views use the terminal selection, isolate blocking work and leave legacy context available |
| `provisioners` | `packages/sdk/README.md` | `test/plugin-faults.test.mjs` | a packed plugin tears down every role after a fault or a hung hook |
| `readers` | `packages/sdk/README.md` | `test/import-universal.test.mjs` | an installed reader plugin imports its own format with host-owned identity |
| `reporters` | `site/ref/modules.md` | `test/plugin-faults.test.mjs` | a packed plugin tears down every role after a fault or a hung hook |
| `services` | `docs/services.md` | `test/plugin-faults.test.mjs` | a packed plugin tears down every role after a fault or a hung hook |
| `tools` | `docs/native-tools.md` | `test/plugin-tools.test.mjs` | packed CLI selects external installers in YAML and invokes namespaced commands with exact arguments |

## executors

The fixture executes with exit 0 and a non-empty result table; a deliberate failure exits 1 and counts the failed sample.

Concepts: `site/ref/workload.md#Execution fields`. Reference: `site/ref/executors.json`.

Failure recovery: `docs/errors.md`.

| Feature | How-to | Fixture | Expected result |
| --- | --- | --- | --- |
| `ab` | `docs/apiritif-expressions.md` | `test/ab-exchanges.test.mjs` | native AB exchange-v1 preserves mixed per-request cohorts, evidence and connection reuse |
| `apiritif` | `docs/executors.md` | `test/apiritif-assertions.test.mjs` | CLI reports an assertion failure on HTTP 200 without persisting the expected runtime secret |
| `external` | `docs/executors.md` | `test/lint.test.mjs` | external validates its command without requiring a scenario |
| `external-results-loader` | `packages/sdk/README.md` | `test/import-matrix.test.mjs` | the published import format page is generated from this matrix |
| `gatling` | `docs/gatling-generated.md` | `test/api-portable-gatling.test.mjs` | portable Gatling publishes only resolved YAML and regenerates Java for each worker budget |
| `grinder` | `docs/executors.md` | `test/classic-grinder.test.mjs` | native Grinder records passing and failed instrumented tests |
| `jmeter` | `docs/jmeter-csv.md` | `test/api-portable-jmeter.test.mjs` | portable JMeter contains only resolved requests and regenerates the same native plan per shard |
| `junit` | `docs/executors.md` | `test/functional-outcome-matrix.test.mjs` | functional ${name}: pass, assertion and HTTP 500 cases survive into LDJSON, bins, merged percentiles and the passed view |
| `k6` | `site/guides/k6.md` | `test/tier-engines-run-e2e.test.mjs` | k6 browser: clicks through the shop and a failing criterion decides the exit code |
| `locust` | `site/guides/locust.md` | `test/api-portable-locust.test.mjs` | portable Locust sends only resolved YAML and regenerates Python for the assigned users |
| `mocha` | `docs/executors.md` | `test/mocha-case-cohort.test.mjs` | ordinary Mocha still executes shared suite hooks once around both cases |
| `molotov` | `docs/executors.md` | `test/adapter-outcome-matrix.test.mjs` | ${name}: passes, assertion and code failures survive into LDJSON, bins, merged percentiles and the passed view |
| `newman` | `docs/executors.md` | `test/newman-evidence.test.mjs` | Newman CLI applies environment and global exports, lists and maps to every iteration |
| `nunit` | `docs/dotnet-load.md` | `test/dotnet-control.test.mjs` | native  |
| `playwright` | `site/guides/playwright.md` | `test/functional-readers.test.mjs` | native XML and Playwright JSON share case and observation semantics |
| `pytest` | `docs/executors.md` | `test/pytest-options.test.mjs` | local pytest CLI runs only the selected keyword and marker across automatic workers |
| `remote-jmeter` | `docs/executors.md` | `test/remote.test.mjs` | remote JMeter uploads only named files, starts a fixed process, retries and drains JTL once |
| `remote-junit` | `docs/executors.md` | `test/remote-outcome-matrix.test.mjs` | ${name} and its replay: pass, assertion and HTTP 500 cases survive into LDJSON, bins, merged percentiles and the passed view |
| `remote-playwright` | `agent-skill/SKILL.md` | `test/import-remote-playwright.test.mjs` | replays the native journal once, preserves repeated timed leaves and includes final-only cases |
| `remote-pytest` | `agent-skill/SKILL.md` | `test/remote-outcome-matrix.test.mjs` | ${name} and its replay: pass, assertion and HTTP 500 cases survive into LDJSON, bins, merged percentiles and the passed view |
| `remote-selenium` | `agent-skill/SKILL.md` | `test/remote-outcome-matrix.test.mjs` | ${name} and its replay: pass, assertion and HTTP 500 cases survive into LDJSON, bins, merged percentiles and the passed view |
| `robot` | `docs/executors.md` | `test/functional-outcome-matrix.test.mjs` | functional ${name}: pass, assertion and HTTP 500 cases survive into LDJSON, bins, merged percentiles and the passed view |
| `selenium` | `site/guides/selenium.md` | `test/tier-engines-run-e2e.test.mjs` | <name>: runs its workload and a failing criterion decides the exit code |
| `siege` | `docs/executors.md` | `test/classic-siege.test.mjs` | native siege distinguishes successful and failed responses on one URL |
| `testng` | `docs/testng-source.md` | `test/java-archive.test.mjs` | TestNG CLI loads an explicitly selected source class from the requested JAR |
| `tsung` | `docs/executors.md` | `test/classic-tsung.test.mjs` | actual Tsung emits HTTP protocol observations from generated session |
| `vegeta` | `docs/executors.md` | `test/adapter-outcome-matrix.test.mjs` | ${name}: passes, assertion and code failures survive into LDJSON, bins, merged percentiles and the passed view |
| `wdio` | `docs/executors.md` | `test/wdio-assertion.test.mjs` | native Chrome WDIO retains case duration and isolates typed failures for duplicate titles |
| `xunit` | `docs/dotnet-load.md` | `test/dotnet-control.test.mjs` | native  |

## hookEvents

A subscribed plugin hook runs at the named event, and each before event is closed by its after event.

Concepts: `site/ref/journey.md#Plugin hook events`. Reference: `site/ref/journey.md`.

Failure recovery: `docs/errors.md`.

| Feature | How-to | Fixture | Expected result |
| --- | --- | --- | --- |
| `afterAggregate` | `site/ref/journey.md` | `test/plugin-hook-matrix.test.mjs` | a packed plugin sees every phase pair opened and closed in nesting order, then teardown last |
| `afterBranch` | `site/ref/journey.md` | `test/plugin-hook-matrix.test.mjs` | a packed plugin sees every phase pair opened and closed in nesting order, then teardown last |
| `afterBrowser` | `site/ref/journey.md` | `test/plugin-hook-matrix.test.mjs` | a packed plugin sees the compile question, the browser session, navigation and each opened page |
| `afterCompile` | `site/ref/journey.md` | `test/plugin-hook-matrix.test.mjs` | a packed plugin sees every phase pair opened and closed in nesting order, then teardown last |
| `afterDecision` | `site/ref/journey.md` | `test/plugin-hook-matrix.test.mjs` | a packed plugin sees each runtime AI step as an Inference pair inside its Decision pair |
| `afterExport` | `site/ref/journey.md` | `test/plugin-hook-matrix.test.mjs` | a packed plugin sees every phase pair opened and closed in nesting order, then teardown last |
| `afterInference` | `site/ref/journey.md` | `test/plugin-hook-matrix.test.mjs` | a packed plugin sees each runtime AI step as an Inference pair inside its Decision pair |
| `afterIteration` | `site/ref/journey.md` | `test/plugin-hook-matrix.test.mjs` | a packed plugin sees every phase pair opened and closed in nesting order, then teardown last |
| `afterLine` | `site/ref/journey.md` | `test/plugin-hook-matrix.test.mjs` | compiling sees the project load, the compile and each AI line once |
| `afterLoad` | `site/ref/journey.md` | `test/plugin-hook-matrix.test.mjs` | a packed plugin sees every phase pair opened and closed in nesting order, then teardown last |
| `afterLoop` | `site/ref/journey.md` | `test/plugin-hook-matrix.test.mjs` | a packed plugin sees every phase pair opened and closed in nesting order, then teardown last |
| `afterLoopItem` | `site/ref/journey.md` | `test/plugin-hook-matrix.test.mjs` | a packed plugin sees every phase pair opened and closed in nesting order, then teardown last |
| `afterNavigation` | `site/ref/journey.md` | `test/plugin-hook-matrix.test.mjs` | a packed plugin sees the compile question, the browser session, navigation and each opened page |
| `afterPage` | `site/ref/journey.md` | `test/plugin-hook-matrix.test.mjs` | a packed plugin sees the compile question, the browser session, navigation and each opened page |
| `afterQuestion` | `site/ref/journey.md` | `test/plugin-hook-matrix.test.mjs` | a packed plugin sees the compile question, the browser session, navigation and each opened page |
| `afterReport` | `site/ref/journey.md` | `test/plugin-hook-matrix.test.mjs` | a packed plugin sees every phase pair opened and closed in nesting order, then teardown last |
| `afterRequest` | `site/ref/journey.md` | `test/plugin-hook-matrix.test.mjs` | a packed plugin sees every phase pair opened and closed in nesting order, then teardown last |
| `afterResolve` | `site/ref/journey.md` | `test/plugin-hook-matrix.test.mjs` | a packed plugin sees every phase pair opened and closed in nesting order, then teardown last |
| `afterRun` | `site/ref/journey.md` | `test/plugin-hook-matrix.test.mjs` | a packed plugin sees every phase pair opened and closed in nesting order, then teardown last |
| `afterSample` | `site/ref/journey.md` | `test/plugin-hook-matrix.test.mjs` | a packed plugin sees every phase pair opened and closed in nesting order, then teardown last |
| `afterScenario` | `site/ref/journey.md` | `test/plugin-hook-matrix.test.mjs` | a packed plugin sees every phase pair opened and closed in nesting order, then teardown last |
| `afterSession` | `site/ref/journey.md` | `test/plugin-hook-matrix.test.mjs` | a packed plugin sees the compile question, the browser session, navigation and each opened page |
| `afterStep` | `site/ref/journey.md` | `test/plugin-hook-matrix.test.mjs` | a packed plugin sees every phase pair opened and closed in nesting order, then teardown last |
| `afterTool` | `site/ref/journey.md` | `test/plugin-hook-matrix.test.mjs` | a packed plugin sees every phase pair opened and closed in nesting order, then teardown last |
| `afterTransaction` | `site/ref/journey.md` | `test/plugin-hook-matrix.test.mjs` | a packed plugin sees every phase pair opened and closed in nesting order, then teardown last |
| `afterUser` | `site/ref/journey.md` | `test/plugin-hook-matrix.test.mjs` | a packed plugin sees every phase pair opened and closed in nesting order, then teardown last |
| `afterValidate` | `site/ref/journey.md` | `test/plugin-hook-matrix.test.mjs` | a packed plugin sees every phase pair opened and closed in nesting order, then teardown last |
| `afterWorker` | `site/ref/journey.md` | `test/plugin-hook-matrix.test.mjs` | a packed plugin sees every phase pair opened and closed in nesting order, then teardown last |
| `beforeAggregate` | `site/ref/journey.md` | `test/plugin-hook-matrix.test.mjs` | a packed plugin sees every phase pair opened and closed in nesting order, then teardown last |
| `beforeBranch` | `site/ref/journey.md` | `test/plugin-hook-matrix.test.mjs` | a packed plugin sees every phase pair opened and closed in nesting order, then teardown last |
| `beforeBrowser` | `site/ref/journey.md` | `test/plugin-hook-matrix.test.mjs` | a packed plugin sees the compile question, the browser session, navigation and each opened page |
| `beforeCompile` | `site/ref/journey.md` | `test/plugin-hook-matrix.test.mjs` | a packed plugin sees every phase pair opened and closed in nesting order, then teardown last |
| `beforeDecision` | `site/ref/journey.md` | `test/plugin-hook-matrix.test.mjs` | a packed plugin sees each runtime AI step as an Inference pair inside its Decision pair |
| `beforeExport` | `site/ref/journey.md` | `test/plugin-hook-matrix.test.mjs` | a packed plugin sees every phase pair opened and closed in nesting order, then teardown last |
| `beforeInference` | `site/ref/journey.md` | `test/plugin-hook-matrix.test.mjs` | a packed plugin sees each runtime AI step as an Inference pair inside its Decision pair |
| `beforeIteration` | `site/ref/journey.md` | `test/plugin-hook-matrix.test.mjs` | a packed plugin sees every phase pair opened and closed in nesting order, then teardown last |
| `beforeLine` | `site/ref/journey.md` | `test/plugin-hook-matrix.test.mjs` | compiling sees the project load, the compile and each AI line once |
| `beforeLoad` | `site/ref/journey.md` | `test/plugin-hook-matrix.test.mjs` | a packed plugin sees every phase pair opened and closed in nesting order, then teardown last |
| `beforeLoop` | `site/ref/journey.md` | `test/plugin-hook-matrix.test.mjs` | a packed plugin sees every phase pair opened and closed in nesting order, then teardown last |
| `beforeLoopItem` | `site/ref/journey.md` | `test/plugin-hook-matrix.test.mjs` | a packed plugin sees every phase pair opened and closed in nesting order, then teardown last |
| `beforeNavigation` | `site/ref/journey.md` | `test/plugin-hook-matrix.test.mjs` | a packed plugin sees the compile question, the browser session, navigation and each opened page |
| `beforePage` | `site/ref/journey.md` | `test/plugin-hook-matrix.test.mjs` | a packed plugin sees the compile question, the browser session, navigation and each opened page |
| `beforeQuestion` | `site/ref/journey.md` | `test/plugin-hook-matrix.test.mjs` | a packed plugin sees the compile question, the browser session, navigation and each opened page |
| `beforeReport` | `site/ref/journey.md` | `test/plugin-hook-matrix.test.mjs` | a packed plugin sees every phase pair opened and closed in nesting order, then teardown last |
| `beforeRequest` | `site/ref/journey.md` | `test/plugin-hook-matrix.test.mjs` | a packed plugin sees every phase pair opened and closed in nesting order, then teardown last |
| `beforeResolve` | `site/ref/journey.md` | `test/plugin-hook-matrix.test.mjs` | a packed plugin sees every phase pair opened and closed in nesting order, then teardown last |
| `beforeRun` | `site/ref/journey.md` | `test/plugin-hook-matrix.test.mjs` | a packed plugin sees every phase pair opened and closed in nesting order, then teardown last |
| `beforeSample` | `site/ref/journey.md` | `test/plugin-hook-matrix.test.mjs` | a packed plugin sees every phase pair opened and closed in nesting order, then teardown last |
| `beforeScenario` | `site/ref/journey.md` | `test/plugin-hook-matrix.test.mjs` | a packed plugin sees every phase pair opened and closed in nesting order, then teardown last |
| `beforeSession` | `site/ref/journey.md` | `test/plugin-hook-matrix.test.mjs` | a packed plugin sees the compile question, the browser session, navigation and each opened page |
| `beforeStep` | `site/ref/journey.md` | `test/plugin-hook-matrix.test.mjs` | a packed plugin sees every phase pair opened and closed in nesting order, then teardown last |
| `beforeTool` | `site/ref/journey.md` | `test/plugin-hook-matrix.test.mjs` | a packed plugin sees every phase pair opened and closed in nesting order, then teardown last |
| `beforeTransaction` | `site/ref/journey.md` | `test/plugin-hook-matrix.test.mjs` | a packed plugin sees every phase pair opened and closed in nesting order, then teardown last |
| `beforeUser` | `site/ref/journey.md` | `test/plugin-hook-matrix.test.mjs` | a packed plugin sees every phase pair opened and closed in nesting order, then teardown last |
| `beforeValidate` | `site/ref/journey.md` | `test/plugin-hook-matrix.test.mjs` | a packed plugin sees every phase pair opened and closed in nesting order, then teardown last |
| `beforeWorker` | `site/ref/journey.md` | `test/plugin-hook-matrix.test.mjs` | a packed plugin sees every phase pair opened and closed in nesting order, then teardown last |
| `onCancel` | `site/ref/journey.md` | `test/plugin-hook-matrix.test.mjs` | a run cancelled while a request is in flight reports onCancel, not onFailure, and ends with teardown |
| `onFailure` | `site/ref/journey.md` | `test/plugin-hook-matrix.test.mjs` | a failing step drains every opened phase, then onFailure before afterRun and teardown, never onCancel |
| `onRetry` | `site/ref/journey.md` | `test/plugin-hook-matrix.test.mjs` | a packed plugin sees onRetry inside the retried request and onSkip inside the branch that skips |
| `onSkip` | `site/ref/journey.md` | `test/plugin-hook-matrix.test.mjs` | a packed plugin sees onRetry inside the retried request and onSkip inside the branch that skips |
| `teardown` | `site/ref/journey.md` | `test/plugin-hook-matrix.test.mjs` | a packed plugin sees every phase pair opened and closed in nesting order, then teardown last |

## workloadKeys

Each classic workload field loads under both spellings at its grammar position, and setting both is rejected before traffic.

Concepts: `site/ref/workload.md#Module and setting fields`. Reference: `site/ref/workload.md`, `site/ref/modules.md`, `site/ref/utilities.md`, `site/ref/results.md`, `site/ref/browser.md`.

Failure recovery: `docs/errors.md`.

| Feature | How-to | Fixture | Expected result |
| --- | --- | --- | --- |
| `account-id` | `site/ref/modules.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `additional-args` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `additional-classpath` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `api-key-env` | `site/ref/modules.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `apiritif` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `artifacts-dir` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `at-least` | `site/ref/modules.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `at-most` | `site/ref/modules.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `auto-assert-ok` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `auto-install` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `autodetect-xml` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `body-file` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `bridge-token` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `bridge-url` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `cache-dir` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `calibration-id` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `calibration-step-id` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `captureErrorBodies` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `caseIsolation` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `check-interval` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `chromeBinary` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `cli` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `cli-aliases` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `cloud` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `cloud-mode` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `cohort-control` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `compile-target-java` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `concurrent-pool-size` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `console-jar` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `consoleJar` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `content-encoding` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `credentialsRef` | `docs/cloud-providers.md` | `test/session-providers-appium.test.mjs` | U4 missing server URL names the variable and never a value |
| `criteria` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `data-address` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `data-file` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `data-file-pattern` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `data-format` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `data-format-version` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `data-offset` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `data-source` | `site/ref/modules.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `data-sources` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `datadog` | `site/ref/modules.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `dedicated-ips` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `default-address` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `default-empty` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `default-executor` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `default-location` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `delete-test-files` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `disable-native-api` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `downloads-disabled` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `driverPath` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `dump-csv` | `site/ref/modules.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `dump-locations` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `dump-xml` | `site/ref/modules.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `duplicates` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `dynatrace` | `site/ref/modules.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `elasticsearch` | `site/ref/modules.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `entity-selector` | `site/ref/modules.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `errors-file` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `exclude-categories` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `execution` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `exposure` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `extract-boundary` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `fail-on-error` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `failed-labels` | `site/ref/modules.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `firefoxBinary` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `follow-redirects` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `force-parent-sample` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `from-variable` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `gatling` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `gatling-groups` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `geckodriverPath` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `generate-flow-markers` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `group-by` | `site/ref/modules.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `hold-for` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `http-defaults` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `ignored-warnings` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `include-categories` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `include-timers` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `included-configs` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `influxdb` | `site/ref/modules.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `install-id` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `jar-name` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `java-home` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `java-path` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `jmeter` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `junit` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `junit-version` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `k6` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `k6-version` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `known-hosts` | `site/ref/modules.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `launch-existing-test` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `lint-and-exit` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `linter` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `live-control` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `load-segment` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `load-source` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `locations-weighted` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `locust` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `loki` | `site/ref/modules.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `master-id` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `match-no` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `maven-repository` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `max-age` | `site/ref/modules.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `max-gap` | `site/ref/modules.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `max-vus` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `maxoperf` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `maxoperf-auto-wait` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `maxoperf-sensitive-variables` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `maxoperf-start-variable-names` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `maxoperf-variables-lifetime` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `mime-type` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `mimir` | `site/ref/modules.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `miniperf-read-body-files` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `mocha` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `modules` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `molotov` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `new-relic` | `site/ref/modules.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `newman` | `site/ref/modules.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `noSandbox` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `nunit` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `orphan-timeout` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `password-env` | `site/ref/modules.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `phantom-full-log` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `playwright` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `plugin-timeout` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `plugins-dir` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `prepare-only` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `print-stacktrace` | `site/ref/modules.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `private-datacenter` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `prometheus` | `site/ref/modules.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `protocol-handlers` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `provider` | `docs/ai-compiler.md` | `test/tier-workload-keys-browser-e2e.test.mjs` | Selenium sends its journey to the configured WebDriver server |
| `proxy2jmx` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `public-report` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `pytest` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `python-path` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `query-key-env` | `site/ref/modules.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `ramp-up` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `ramp-up-exclude` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `random-order` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `rc-file` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `recorder` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `remote-jmeter` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `remote-junit` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `remote-os` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `remote-playwright` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `remote-pytest` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `remote-selenium` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `remoteCapabilities` | `site/ref/workload.md` | `test/selenium-provider-allocation.test.mjs` | appium provider allocates against the grid, yields remoteUrl/capabilities and releases once |
| `remoteUrl` | `docs/cloud-providers.md` | `test/selenium-provider-allocation.test.mjs` | appium provider allocates against the grid, yields remoteUrl/capabilities and releases once |
| `report-exclude-prefix` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `report-granularity` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `report-tests` | `site/ref/modules.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `reporting` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `requests` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `results-timeout` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `retrieve-resources` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `retrieve-resources-regex` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `reveal` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `robot` | `site/ref/modules.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `rte-config` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `rte-protocol` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `rte-server` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `run-at` | `site/ref/modules.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `run-items` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `sample-listeners` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `scenario` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `scenario-id` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `scenario-ref` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `scenarios` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `selenium` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `send-data` | `site/ref/modules.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `send-report-email` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `server-agent` | `site/ref/modules.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `services` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `session-id` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `settings` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `simple-output` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `skip-on-failure` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `smart-output` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `ssh` | `site/ref/modules.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `start-at` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `start-timeout` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `store-cache` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `store-cookie` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `summary-labels` | `site/ref/modules.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `test-case` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `test-duration` | `site/ref/modules.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `test-id` | `site/ref/modules.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `test-type` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `testClass` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `testFilter` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `testng` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `testng-xml` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `testngClasspath` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `think-time` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `time-field` | `site/ref/modules.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `token-env` | `site/ref/modules.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `upload-artifacts` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `upload-files` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `use-dns-cache-mgr` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `username-env` | `site/ref/modules.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `variable-names` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `vegeta` | `site/ref/modules.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `wait-for-file` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `working-dir` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |
| `xunit` | `site/ref/workload.md` | `test/workload-fields.test.mjs` | every classic workload field accepts both spellings at every grammar position and refuses both at once |

## modules

The fixture run reports the module output; a missing prerequisite fails with the install hint.

Concepts: `site/ref/modules.md#Select modules and understand defaults`. Reference: `site/ref/modules.md`, `site/ref/operator.md`, `site/ref/utilities.md`, `site/ref/results.md`.

Failure recovery: `docs/errors.md`.

| Feature | How-to | Fixture | Expected result |
| --- | --- | --- | --- |
| `android-emulator` | `docs/services.md` | `test/service-android-emulator.test.mjs` | Android emulator releases its owned processes on  |
| `appium` | `docs/services.md` | `test/service-appium.test.mjs` | real pinned Appium serves status and stops |
| `capturehar` | `docs/services.md` | `test/service-virtual-display.test.mjs` | registered local service aliases start real display and cloud-only services warn |
| `cloud` | `docs/journey-internals.md` | `test/cloud-cli-results.test.mjs` | attached cloud CLI retains the provider reports and refuses unsupported local evaluation before sending |
| `console` | `site/guides/compile-review.md` | `test/module-instances.test.mjs` | the last placement can exclude the merged console without restoring the implicit console |
| `consolidator` | `docs/results.md` | `test/consolidator-percentiles.test.mjs` | normal replay publishes configured percentile columns, XML, effective config, and a matching criterion |
| `final-stats` | `site/ref/modules.md` | `test/final-stats-functional-cloud.test.mjs` | cloud FinalStatus prints and dumps the totals of a finished run |
| `functional-consolidator` | `docs/results.md` | `test/final-stats-functional-cloud.test.mjs` | real pytest FinalStatus honors functional selection, case modes and available diagnostic traces |
| `influxdb-reporter` | `docs/services.md` | `test/service-influx.test.mjs` | Influx pings before execution, drains closed seconds, corrects late arrivals and flushes once |
| `install-checker` | `docs/services.md` | `test/install-preflight.test.mjs` | --install-tools runs only the installer even after shell and plugin services |
| `jmx-rampup` | `docs/services.md` | `test/service-jmx-rampup.test.mjs` | an authenticated property change grows a native JMX group from one to three only when it is property-bound |
| `junit-xml` | `docs/executors.md` | `test/workload-spelling.test.mjs` | JUnit and both final summary names resolve camelCase options without changing plugin data |
| `local` | `docs/connect.md` | `test/workload-resolution.test.mjs` | local throughput selects the authored provisioning key for direct and aliased load engines |
| `maxoperf` | `site/guides/native-api.md` | `test/maxoperf-provider.test.mjs` | a class naming an uploader selects the upload under any package prefix |
| `monitoring` | `docs/monitoring-server-agent.md` | `test/services.test.mjs` | local monitoring emits measured data and CSV without inventing unsupported metrics |
| `passfail` | `site/ref/modules.md` | `test/shell-verdict.test.mjs` | shell post-process inherits the cumulative verdict for  |
| `pip-install` | `docs/services-pip-install.md` | `test/pip-requirements.test.mjs` | pip-install checks installed distributions and delegates remaining literal arguments to real offline pip |
| `proxy2jmx` | `docs/services-proxy-recorder.md` | `test/proxy-recorder.test.mjs` | proxy2jmx creates a recorder, relays the workload with credentials and writes both plans |
| `screenshoter` | `docs/services.md` | `test/service-virtual-display.test.mjs` | registered local service aliases start real display and cloud-only services warn |
| `shellexec` | `docs/services.md` | `test/shell-verdict.test.mjs` | shell post-process inherits the cumulative verdict for  |
| `unpacker` | `docs/services-unpacker.md` | `test/service-unpacker.test.mjs` | earlier prepare hooks can supply a ZIP and later hooks receive its rewritten reference |
| `virtual-display` | `docs/services.md` | `test/service-virtual-display.test.mjs` | registered local service aliases start real display and cloud-only services warn |

## cliFlags

The flag changes the documented output or exit behaviour on the fixture; an unknown flag is rejected with the closest spelling.

Concepts: `site/ref/cli.md#Workload options`. Reference: `site/ref/options.json`.

Failure recovery: `docs/errors.md`.

| Feature | How-to | Fixture | Expected result |
| --- | --- | --- | --- |
| `accept-ambiguous` | `site/guides/correlation.md` | `test/api-correlation-cli.test.mjs` | numbered approval rejects duplicate review and visit keys before creating any files |
| `accept-correlation` | `site/guides/correlation.md` | `test/assistant-mcp.test.mjs` | indexed correlation metadata from stdio can be approved by CLI without exposing recorded orders |
| `account` | `site/guides/launch.md` | `test/journey-cloud.test.mjs` | preview, push, pull and sync preserve files, bind by name and reject overwrites |
| `allow` | `docs/connect.md` | `test/tier-flags-connect-e2e.test.mjs` | connect opens, publishes and registers only the capability that was named |
| `allow-browser-ai` | `docs/assistants.md` | `test/mcp-local-operator.test.mjs` | AI browser debug binds approval to the local vision model, isolates controls and limits decisions |
| `allow-browser-debug` | `docs/assistants.md` | `test/mcp-local-operator.test.mjs` | browser debug binds consent and revisions, pauses in a mixed native journey, and closes on EOF |
| `allow-browser-scripts` | `docs/assistants.md` | `test/mcp-local-operator.test.mjs` | scripted browser debug executes reviewed assets offline and blocks unlisted traffic |
| `allow-cloud` | `site/guides/launch.md` | `test/journey-cloud.test.mjs` | MCP cloud access requires a startup destination and independent write permission |
| `allow-cloud-cancel` | `docs/assistants.md` | `test/journey-cloud.test.mjs` | cancel rechecks the approved receipt and mode in CLI, SDK and opt-in MCP |
| `allow-cloud-run` | `site/guides/launch.md` | `test/journey-cloud.test.mjs` | MCP cloud_run requires a separate digest, exact CLI review and human approval for one billable submission |
| `allow-evidence-details` | `docs/assistants.md` | `test/assistant-mcp.test.mjs` | explicitly enabled evidence detail returns only a bounded redacted snippet |
| `allow-free-check` | `docs/assistants.md` | `test/mcp-free-allowance.test.mjs` | allowance discovery is offline and each explicit call sends only an anonymous GET |
| `allow-generated` | `site/guides/correlation.md` | `test/journey-twins.test.mjs` | compile-on-run review explains fresh approval and never recommends replaying a stale lock |
| `allow-http-ai` | `docs/assistants.md` | `test/mcp-http-ai-debug.test.mjs` | approved HTTP AI debug sends only masked evidence and returns counts to the client |
| `allow-local-run` | `docs/assistants.md` | `test/mcp-local-operator.test.mjs` | operator tools require explicit stdio opt-in and publish versioned tool inputs and outputs |
| `allow-monitor` | `site/ref/cli.md` | `test/journey-monitors.test.mjs` | command monitors need a grant and a stop policy ends the run before load |
| `allow-token` | `site/guides/pinned-flows.md` | `test/journey-flow-sources.test.mjs` | workspace flow versions and their nested pins are acquired with a bearer token |
| `allow-writes` | `docs/assistants.md` | `test/assistant-includes.test.mjs` | CLI author and external stdio MCP compile nested workspace inputs and bind approval to their contents |
| `api-key-env` | `site/guides/compile-review.md` | `test/journey-probe.test.mjs` | probe previews send nothing, explicit parallel probes bind both fresh responses |
| `api-key-header` | `site/guides/compile-review.md` | `test/journey-provider-plugin.test.mjs` | CLI compiles a journey lock through an installed plugin with a gateway header |
| `apply` | `site/guides/launch.md` | `test/journey-cloud.test.mjs` | preview, push, pull and sync preserve files, bind by name and reject overwrites |
| `approve-correlation` | `site/guides/correlation.md` | `test/assistant-mcp.test.mjs` | indexed correlation metadata from stdio can be approved by CLI without exposing recorded orders |
| `arg` | `site/guides/project-tools.md` | `test/journey-tool-add.test.mjs` | project tools add repeats --arg into the command argument list in order |
| `args` | `site/guides/project-tools.md` | `test/tool-workbench.test.mjs` | try calls one declared method only after trust |
| `as` | `site/guides/project-tools.md` | `test/journey-import-mcp.test.mjs` | select one workspace MCP server and grant only requested direct calls after reviewing both files |
| `ask` | `site/guides/compile-review.md` | `test/journey-live-compile.test.mjs` | closing the answer channel aborts compilation without an action or a lock |
| `at` | `site/guides/exchange.md` | `test/journey-cloud-review.test.mjs` | cloud review rejects invalid selectors and unrelated approval flags before sending credentials |
| `authorize-generation` | `site/guides/exchange.md` | `test/journey-cloud-compile.test.mjs` | cloud compile creates a separate copy and checks its receipt using the original key |
| `authorize-load` | `docs/cli-boundaries.md` | `test/journey-cloud-review.test.mjs` | cloud review rejects invalid selectors and unrelated approval flags before sending credentials |
| `backup` | `site/guides/frozen-replay.md` | `test/journey-activation.test.mjs` | refuse stale review, backup collision, partial drafts and source mismatch before replacing a lock |
| `base` | `site/guides/exchange.md` | `test/journey-cloud.test.mjs` | push binds the reviewed head sequence even when the previous content returns |
| `base-sequence` | `site/guides/exchange.md` | `test/journey-cloud.test.mjs` | push binds the reviewed head sequence even when the previous content returns |
| `baseline` | `docs/ci.md` | `test/ci-report.test.mjs` | baseline comparison tolerates a missing baseline |
| `break` | `docs/editor.md` | `test/editor-debug.test.mjs` | --break pauses on the nested step  |
| `browser` | `docs/assistants.md` | `test/journey-record.test.mjs` | record --browser and --executable choose the browser and --private keeps typed values out of the file |
| `browser-cdp` | `docs/connect.md` | `test/tier-flags-browser-e2e.test.mjs` | journeys share the visible browser that browser serve opened, over both transports |
| `browser-endpoint` | `docs/connect.md` | `test/tier-flags-browser-e2e.test.mjs` | journeys share the visible browser that browser serve opened, over both transports |
| `browsers` | `docs/journeys.md` | `test/tier-flags-journey-e2e.test.mjs` | plan, tools, record and compile write what their options select |
| `cdp` | `site/guides/browser-sessions.md` | `test/journey-session-local.test.mjs` | a session asked for cdp hands out a DevTools endpoint that pause also holds |
| `changed` | `site/guides/compile-review.md` | `test/journey-input-drift.test.mjs` | frozen replay rejects changed  |
| `check` | `site/guides/compile-review.md` | `test/journey-streaming.test.mjs` | streaming CLI check previews offline and requires exact generated steps over SSE |
| `check-free` | `site/guides/native-api.md` | `test/journey-free-plan.test.mjs` | plan stays offline by default and --check-free sends one anonymous GET while summing local demand |
| `check-updates` | `site/guides/pinned-flows.md` | `test/journey-flow-sources.test.mjs` | workspace flows keep their default mode and report newer versions |
| `command` | `site/guides/project-tools.md` | `test/journey-tool-add.test.mjs` | project tools add --command declares a command tool |
| `commit` | `site/guides/project-tools.md` | `test/journey-libraries.test.mjs` | a Git library is reviewed, vendored at its pinned commit and runs as an ordinary tool |
| `compile-api-key-env` | `site/guides/local-agents.md` | `test/journey-cli.test.mjs` | installed compiler uses only explicitly bound keys in split mode |
| `compile-api-key-header` | `site/guides/compile-review.md` | `test/journey-cli.test.mjs` | --compile-api-key-header sends the compile key in that header instead of bearer authorization |
| `compile-endpoint` | `site/guides/http-decisions.md` | `test/journey-cli.test.mjs` | split endpoints isolate keys, prompts, visual evidence and frozen replay |
| `compile-model` | `site/guides/local-agents.md` | `test/journey-cli.test.mjs` | split endpoints isolate keys, prompts, visual evidence and frozen replay |
| `compile-only` | `site/guides/choose-provider.md` | `test/ai-provider-defaults.test.mjs` | ai use stores 0600 names only, supports roles, show and reset |
| `compile-provider` | `site/guides/choose-provider.md` | `test/journey-cli.test.mjs` | split endpoints isolate keys, prompts, visual evidence and frozen replay |
| `compile-stream` | `site/guides/compile-review.md` | `test/journey-cli.test.mjs` | split endpoints isolate keys, prompts, visual evidence and frozen replay |
| `confirm` | `docs/assistants.md` | `test/journey-freeze-mcp.test.mjs` | assistant freeze requires explicit approval and a pinned revision, with no inference options |
| `connect` | `site/guides/project-tools.md` | `test/journey-import-editor-mcp.test.mjs` | import a workspace servers map and connect to the reviewed local script only on request |
| `cores` | `site/guides/pace-users.md` | `test/cores-acceptance.test.mjs` | S04: the same journey on 1, 2 and 4 cores, with fixed iterations, timed and at an arrival rate |
| `correlate` | `site/guides/correlation.md` | `test/api-autolink.test.mjs` | the CLI compiles sentences against a chat endpoint, links them and saves the recordings |
| `cost-per-request` | `site/guides/compile-review.md` | `test/journey-doctor.test.mjs` | doctor bounds runtime requests and cost, warns about agent capacity and validates plugin selection |
| `debug-asset` | `docs/assistants.md` | `test/mcp-local-operator.test.mjs` | scripted browser debug executes reviewed assets offline and blocks unlisted traffic |
| `descriptions` | `site/guides/project-tools.md` | `test/journey-tool-lifecycle.test.mjs` | the catalog shows declared descriptions and advertised output names |
| `deterministic` | `README.md` | `test/journey-deterministic-network.test.mjs` | --deterministic needs a browser scenario and its companions need --deterministic |
| `digest` | `site/guides/exchange.md` | `test/journey-cloud.test.mjs` | report preview and upload pin approved project and content, excluding private local evidence |
| `direction` | `site/guides/exchange.md` | `test/journey-cloud.test.mjs` | preview, push, pull and sync preserve files, bind by name and reject overwrites |
| `directive` | `site/guides/pinned-flows.md` | `test/journey-guidance.test.mjs` | plan and SDK expose nested origins, final mode and effective provider order without sending project data |
| `duration` | `docs/journeys.md` | `test/quick-run.test.mjs` | --users and --duration replace the load of a file |
| `element` | `site/guides/page-map.md` | `test/journey-flow-snapshots.test.mjs` | repair one referenced element inside a nested flow without adopting unrelated locator or page changes |
| `endpoint` | `site/guides/compile-review.md` | `test/assistant-hosted-cli.test.mjs` | BYO CLI sends a pinned preview only to the reviewed TLS endpoint |
| `env` | `site/guides/bind-project.md` | `test/tier-flags-journey-e2e.test.mjs` | a run takes only the values that its options name, and ci compares it with the named baseline |
| `evaluate-runtime` | `site/guides/loop-items.md` | `test/journey-live-runtime.test.mjs` | CLI separates visual evaluator from compiler and free admission contains only runtime steps |
| `evidence` | `docs/ci.md` | `test/ci-quarantine.test.mjs` | unquarantine with enough consecutive green runs removes the entry and appends evidence |
| `example` | `docs/assistants.md` | `test/journey-record-openapi.test.mjs` | record --from openapi turns the named example into one request step with intent |
| `executable` | `site/guides/record-browser.md` | `test/journey-record.test.mjs` | record --browser and --executable choose the browser and --private keeps typed values out of the file |
| `executor` | `site/guides/native-api.md` | `test/api-intent-cli.test.mjs` | documented HTTP intent compiles once and travels to all four exports offline |
| `expiry` | `docs/maxoperf.md` | `test/journey-cloud-review.test.mjs` | cloud share --expiry sets the lifetime of the public link and rejects an unknown one |
| `explain` | `site/guides/pinned-flows.md` | `test/http-journey-compile.test.mjs` | plan --explain lists the allowed destinations offline |
| `export` | `site/ref/cli.md` | `test/control-runtime-serve.test.mjs` | standalone k6 executes a compiled decision with no provider credentials |
| `expose` | `docs/assistants.md` | `test/tier-flags-connect-e2e.test.mjs` | run --expose publishes the local port and sends the journey through its address |
| `format` | `docs/ci.md` | `test/ci-report.test.mjs` | JUnit counts match children and a quarantined failure is skipped with its real failure kept |
| `frame-origin` | `site/guides/record-browser.md` | `test/journey-record-boundaries.test.mjs` | record rejects a frame origin that is not a bare HTTP(S) origin |
| `from` | `site/guides/project-tools.md` | `test/journey-import-codex-mcp.test.mjs` | imports a Codex config.toml server and leaves credential settings for review |
| `frozen` | `docs/journeys.md` | `test/tier-flags-journey-e2e.test.mjs` | a run takes only the values that its options name, and ci compares it with the named baseline |
| `function` | `site/guides/project-tools.md` | `test/tool-workbench.test.mjs` | add previews, writes a restricted declaration and keeps comments |
| `git` | `site/guides/project-tools.md` | `test/journey-libraries.test.mjs` | a Git library is reviewed, vendored at its pinned commit and runs as an ordinary tool |
| `headed` | `site/guides/browser-sessions.md` | `test/tier-flags-browser-e2e.test.mjs` | journeys share the visible browser that browser serve opened, over both transports |
| `help` | `site/ref/cli.md` | `test/inspect.test.mjs` | help and saved inspection do not initialize the run engine |
| `http` | `docs/cli-boundaries.md` | `test/tier-flags-journey-e2e.test.mjs` | plan, tools, record and compile write what their options select |
| `http-port` | `docs/assistants.md` | `test/mcp-http.test.mjs` | the MCP server answers over loopback HTTP only with the token, a local Host and no Origin |
| `http-token-env` | `docs/assistants.md` | `test/mcp-http.test.mjs` | the MCP server answers over loopback HTTP only with the token, a local Host and no Origin |
| `json` | `site/guides/bind-project.md` | `test/journey-live-compile.test.mjs` | CLI answers through JSON stdin without restarting the live session |
| `judge-api-key-env` | `docs/judge-assertions.md` | `test/journey-judge-runtime.test.mjs` | a journey judge step passes on a high score and writes the score row |
| `judge-endpoint` | `docs/judge-assertions.md` | `test/journey-judge-runtime.test.mjs` | a journey judge step passes on a high score and writes the score row |
| `judge-model` | `docs/judge-assertions.md` | `test/journey-judge-runtime.test.mjs` | a journey judge step passes on a high score and writes the score row |
| `judge-provider` | `docs/judge-assertions.md` | `test/journey-judge-runtime.test.mjs` | a journey judge step passes on a high score and writes the score row |
| `key` | `site/guides/launch.md` | `test/journey-cloud.test.mjs` | register a frozen revision and approve one exact launch with an account-scoped retry key |
| `lease` | `site/guides/browser-sessions.md` | `test/journey-session-cli.test.mjs` | browser serve hands out a usable endpoint and closes it when the lease ends |
| `library` | `site/guides/project-tools.md` | `test/journey-libraries.test.mjs` | a workspace library is downloaded from MaxoPerf with hash checks |
| `live` | `site/guides/compile-review.md` | `test/journey-live-compile.test.mjs` | ordered text checks keep page evidence private and two live clicks fail before traffic |
| `max-calls` | `site/guides/exchange.md` | `test/journey-cloud-compile.test.mjs` | cloud compile creates a separate copy and checks its receipt using the original key |
| `max-decisions` | `site/guides/approve-runtime.md` | `test/journey-cloud.test.mjs` | managed runtime partitions require synchronized placement and one reviewed group budget |
| `method` | `site/guides/project-tools.md` | `test/journey-import-mcp.test.mjs` | reject unsafe imports, credential forwarding, duplicate declarations and file aliases |
| `mode` | `docs/assistants.md` | `test/assistant-local-model.test.mjs` | <mode> native model drafts a bounded edit and reports measured failures and p95 through the CLI |
| `model` | `site/guides/compile-review.md` | `test/journey-doctor.test.mjs` | HTTP runtime checks require a model without requiring any browser installation |
| `module` | `site/guides/project-tools.md` | `test/tool-workbench.test.mjs` | add previews, writes a restricted declaration and keeps comments |
| `name` | `site/guides/exchange.md` | `test/journey-cloud-sources.test.mjs` | source history rejects name selectors and write options before sending credentials |
| `no-correlate` | `site/guides/correlation.md` | `test/api-autolink.test.mjs` | --no-correlate sends nothing while compiling |
| `no-quarantine` | `docs/ci.md` | `test/ci-quarantine.test.mjs` | ci writes reports, history and baseline; quarantine keeps exit 0; a failing run leaves the baseline alone |
| `no-share-page` | `site/guides/compile-review.md` | `test/journey-ai-gate.test.mjs` | a line that needs the page: without a terminal it stops with the command that compiles it |
| `offline` | `site/guides/services.md` | `test/journey-installed-replay.test.mjs` | a clean npm install replays the pinned and selectively recompiled flows offline in Chrome |
| `only` | `site/guides/pinned-flows.md` | `test/journey-freeze-cli.test.mjs` | project freeze rejects unrelated, incomplete or ambiguous options before reading the project |
| `origin` | `site/guides/launch.md` | `test/journey-cloud.test.mjs` | preview, push, pull and sync preserve files, bind by name and reject overwrites |
| `output` | `site/guides/native-api.md` | `test/journey-cloud.test.mjs` | preview, push, pull and sync preserve files, bind by name and reject overwrites |
| `package` | `site/guides/project-tools.md` | `test/tier-flags-journey-e2e.test.mjs` | plan, tools, record and compile write what their options select |
| `path` | `site/guides/project-tools.md` | `test/journey-libraries.test.mjs` | a Git library is reviewed, vendored at its pinned commit and runs as an ordinary tool |
| `plain` | `site/guides/import-results.md` | `test/terminal-plain.test.mjs` | a normal plain YAML run emits append-only results, its real verdict, and no TUI commands |
| `plugin` | `docs/assistants.md` | `test/mcp-plugins.test.mjs` | installed developer package is opt-in and its stdio tool receives the selected result cohort |
| `portable` | `docs/executors.md` | `test/api-intent-cli.test.mjs` | documented HTTP intent compiles once and travels to all four exports offline |
| `preview` | `site/guides/compile-review.md` | `test/journey-cli.test.mjs` | SDK and CLI share offline plans, partial compilation and frozen replay |
| `private` | `site/guides/record-browser.md` | `test/journey-record.test.mjs` | record --browser and --executable choose the browser and --private keeps typed values out of the file |
| `profile` | `site/ref/journey.md` | `test/journey-secret-pipe.test.mjs` | secret marker is removed before CLI parsing and never permits alternate inputs |
| `progress` | `site/guides/loop-items.md` | `test/journey-progress.test.mjs` | SDK and CLI explain compile decisions without echoing instructions |
| `project` | `site/guides/exchange.md` | `test/remote.test.mjs` | remote Playwright startup preserves the suite layout and selects exactly one spec, project and title |
| `project-revision` | `site/guides/exchange.md` | `test/journey-cloud.test.mjs` | frozen run pins the full project for CLI and agent uploads after a workspace edit |
| `provider` | `site/guides/compile-review.md` | `test/journey-doctor.test.mjs` | HTTP runtime checks require a model without requiring any browser installation |
| `public-env` | `site/guides/bind-project.md` | `test/journey-cloud.test.mjs` | register and review exact public bindings, then use them for launch and receipt lookup |
| `publish` | `docs/connect.md` | `test/tier-flags-connect-e2e.test.mjs` | connect opens, publishes and registers only the capability that was named |
| `publish-token` | `docs/connect.md` | `test/tier-flags-connect-e2e.test.mjs` | connect opens, publishes and registers only the capability that was named |
| `python` | `site/guides/project-tools.md` | `test/journey-tool-add.test.mjs` | project tools add --python declares the Python file as the tool source |
| `quarantine` | `docs/ci.md` | `test/ci-quarantine.test.mjs` | applyQuarantine never changes the exit code for a quarantined id and keeps others blocking |
| `region` | `site/guides/launch.md` | `test/journey-cloud.test.mjs` | managed runtime partitions require synchronized placement and one reviewed group budget |
| `regions` | `site/guides/launch.md` | `test/journey-worker-groups-cli.test.mjs` | inspects the same ordered placement used for registration without printing private regions |
| `register` | `docs/connect.md` | `test/tier-flags-connect-e2e.test.mjs` | connect opens, publishes and registers only the capability that was named |
| `repair` | `site/guides/correlation.md` | `test/api-correlation-drift.test.mjs` | plan --correlate FILE --repair prints the diff, exits 1 on drift and never writes the project |
| `reset` | `site/guides/choose-provider.md` | `test/ai-provider-defaults.test.mjs` | ai use stores 0600 names only, supports roles, show and reset |
| `resource-sha256` | `site/guides/bind-project.md` | `test/journey-resource-cloud.test.mjs` | cloud register and run show the exact resource digest and reject CLI overrides |
| `restore` | `site/guides/pinned-flows.md` | `test/journey-flow-snapshots.test.mjs` | restore nested workspace sources, repair a local page for one consumer and replay the packed project offline |
| `revision` | `site/guides/exchange.md` | `test/journey-cloud.test.mjs` | preview, push, pull and sync preserve files, bind by name and reject overwrites |
| `run` | `docs/connect.md` | `test/tier-flags-connect-e2e.test.mjs` | connect opens, publishes and registers only the capability that was named |
| `runtime-api-key-env` | `site/guides/local-agents.md` | `test/journey-cli.test.mjs` | split endpoints isolate keys, prompts, visual evidence and frozen replay |
| `runtime-api-key-header` | `site/guides/compile-review.md` | `test/journey-cli.test.mjs` | --runtime-api-key-header sends the runtime key in that header instead of bearer authorization |
| `runtime-budget` | `site/guides/native-api.md` | `test/api-native-flow-cli.test.mjs` | k6 runtime receives the same scoped instructions before and after removing source flows |
| `runtime-endpoint` | `site/guides/choose-provider.md` | `test/journey-cli.test.mjs` | split endpoints isolate keys, prompts, visual evidence and frozen replay |
| `runtime-mode` | `site/guides/approve-runtime.md` | `test/journey-cloud.test.mjs` | managed runtime partitions require synchronized placement and one reviewed group budget |
| `runtime-model` | `site/guides/compile-review.md` | `test/journey-cli.test.mjs` | split endpoints isolate keys, prompts, visual evidence and frozen replay |
| `runtime-only` | `site/guides/choose-provider.md` | `test/ai-provider-defaults.test.mjs` | ai use stores 0600 names only, supports roles, show and reset |
| `runtime-origin` | `site/guides/approve-runtime.md` | `test/journey-cloud.test.mjs` | managed runtime partitions require synchronized placement and one reviewed group budget |
| `runtime-provider` | `site/guides/choose-provider.md` | `test/journey-cli.test.mjs` | split endpoints isolate keys, prompts, visual evidence and frozen replay |
| `runtime-stream` | `site/guides/compile-review.md` | `test/journey-cli.test.mjs` | split endpoints isolate keys, prompts, visual evidence and frozen replay |
| `save-recordings` | `site/guides/correlation.md` | `test/api-autolink.test.mjs` | the CLI compiles sentences against a chat endpoint, links them and saves the recordings |
| `scenario` | `site/guides/pinned-flows.md` | `test/journey-activation.test.mjs` | preview, activate one scenario, verify its backup and roll back without inference |
| `seconds` | `site/guides/bind-project.md` | `test/journey-cloud.test.mjs` | managed runtime partitions require synchronized placement and one reviewed group budget |
| `secret` | `site/guides/bind-project.md` | `test/journey-secret-pipe.test.mjs` | secret marker is removed before CLI parsing and never permits alternate inputs |
| `secret-refs` | `site/guides/bind-project.md` | `test/journey-cloud.test.mjs` | cloud secret references bind IDs to registration, approval and receipt without resolving credentials |
| `send` | `site/guides/compile-review.md` | `test/journey-probe.test.mjs` | probe previews send nothing, explicit parallel probes bind both fresh responses |
| `server` | `site/guides/project-tools.md` | `test/journey-import-codex-mcp.test.mjs` | imports a Codex config.toml server and leaves credential settings for review |
| `share-evidence` | `site/guides/approve-runtime.md` | `test/journey-cloud.test.mjs` | managed runtime partitions require synchronized placement and one reviewed group budget |
| `share-page` | `site/guides/compile-review.md` | `test/journey-live-compile.test.mjs` | CLI compiles a fresh click and two checks with one local provider request |
| `show` | `site/guides/choose-provider.md` | `test/ai-provider-defaults.test.mjs` | ai use stores 0600 names only, supports roles, show and reset |
| `show-guidance` | `site/guides/pinned-flows.md` | `test/journey-guidance.test.mjs` | plan and SDK expose nested origins, final mode and effective provider order without sending project data |
| `show-source` | `site/guides/pinned-flows.md` | `test/journey-freeze-cli.test.mjs` | project freeze rejects unrelated, incomplete or ambiguous options before reading the project |
| `since` | `docs/ci.md` | `test/ci-selection.test.mjs` | a change inside one project dependency set selects only that project |
| `step` | `site/guides/compile-review.md` | `test/journey-flow-rewrite.test.mjs` | detaching the last pinned call removes the snapshot, and unpreservable calls fail |
| `steps` | `docs/editor.md` | `test/editor.test.mjs` | flow extraction keeps the expanded plan and refuses an existing flow |
| `stream` | `site/guides/compile-review.md` | `test/tier-flags-journey-e2e.test.mjs` | saved AI settings answer the phase that they were saved for, until they are reset |
| `strict-replay` | `site/ref/cli.md` | `test/control-clients.test.mjs` | strict replay identifies a nested flow without starting the target, driver or provider |
| `suggest-pages` | `site/guides/page-map.md` | `test/journey-live-compile.test.mjs` | live review matches declared page maps by URL, literal title and selector before label |
| `test` | `docs/journey-internals.md` | `test/journey-cloud-review.test.mjs` | cloud review recovers the registered review for a separate launch preview without starting load |
| `tests` | `docs/ci.md` | `test/ci-selection.test.mjs` | a change inside one project dependency set selects only that project |
| `token-dir` | `docs/connect.md` | `test/connect.test.mjs` | connect --token-dir chooses where the session credential files are written |
| `token-env` | `site/guides/exchange.md` | `test/journey-cloud.test.mjs` | preview, push, pull and sync preserve files, bind by name and reject overwrites |
| `trust-tools` | `site/ref/browser.md` | `test/tool-workbench.test.mjs` | try calls one declared method only after trust |
| `ttl` | `docs/connect.md` | `test/tier-flags-connect-e2e.test.mjs` | connect opens, publishes and registers only the capability that was named |
| `tunnel` | `site/guides/bind-project.md` | `test/journey-tunnels.test.mjs` | offline plans expose names only and CLI binds reviewed origins from the environment |
| `tunnel-refs` | `site/guides/bind-project.md` | `test/journey-resource-cloud.test.mjs` | cloud register and run show the exact resource digest and reject CLI overrides |
| `tunnel-token` | `docs/connect.md` | `test/connect.test.mjs` | a journey runs through connect with scoped credentials and fails closed without them |
| `type` | `docs/journeys.md` | `test/journey-cli.test.mjs` | init generates an executable browser or API starter without replacing a file |
| `unquarantine` | `docs/ci.md` | `test/ci-quarantine.test.mjs` | unquarantine with insufficient evidence throws exit 2 and leaves files byte-identical |
| `until` | `site/guides/compile-review.md` | `test/journey-cli.test.mjs` | SDK and CLI share offline plans, partial compilation and frozen replay |
| `update-baseline` | `README.md` | `test/journey-deterministic-network.test.mjs` | --deterministic needs a browser scenario and its companions need --deterministic |
| `url` | `docs/journeys.md` | `test/journey-cli.test.mjs` | a positional v1 step project uses the native run path and accepts run flags |
| `users` | `docs/journeys.md` | `test/quick-run.test.mjs` | --users and --duration replace the load of a file |
| `version` | `docs/journeys.md` | `test/journey-session-cli.test.mjs` | a requested version or headless option is refused, never ignored |
| `webdriver` | `site/guides/browser-sessions.md` | `test/journey-session-local.test.mjs` | a session asked for webdriver attaches a WebDriver client to the same browser, and pause holds it |
| `worker-groups` | `site/guides/k6.md` | `test/journey-worker-groups-cli.test.mjs` | inspects the same ordered placement used for registration without printing private regions |
| `worker-partition` | `docs/journey-internals.md` | `test/journey-managed.test.mjs` | two managed workers stripe global IDs and unique rows over odd plans without doubling traffic |
| `workers` | `site/guides/pack-requests.md` | `test/journey-locust-csv.test.mjs` | Locust CLI packs data-sources, inspects uneven workers and unpacks without disclosing CSV cells |
| `workspace` | `docs/assistants.md` | `test/assistant-comparison.test.mjs` | library and stdio MCP return the same opt-in aggregate comparison, retaining existing defaults |
| `write` | `docs/editor.md` | `test/tool-workbench.test.mjs` | add previews, writes a restricted declaration and keeps comments |

## errorCodes

The code appears with its retry guidance in docs/errors.md.

Concepts: `docs/errors.md#Error codes and safe retries`. Reference: `docs/errors.md`.

Failure recovery: `docs/errors.md`.

| Feature | How-to | Fixture | Expected result |
| --- | --- | --- | --- |
| `RUNTIME_AI_ACTION_UNCERTAIN` | `docs/errors.md` | `test/http-runtime-actions.test.mjs` | an oversized follow-up response fails |
| `RUNTIME_AI_ASSERTION_FALSE` | `docs/errors.md` | `test/api-native-broker.test.mjs` | k6 stops after a broker assertion failure and retains the failed runtime check |
| `RUNTIME_AI_ASSERTION_UNCERTAIN` | `docs/errors.md` | `test/http-journey-runtime.test.mjs` | HTTP journey records  |
| `RUNTIME_AI_ATTEMPTS_EXHAUSTED` | `docs/errors.md` | `test/control-runtime.test.mjs` | a true final while observation admits its last body then exhausts |
| `RUNTIME_AI_BROWSER_FAILED` | `docs/errors.md` | `test/tier-errors-k6-browser-unit.test.mjs` | a failed  |
| `RUNTIME_AI_BUDGET_EXCEEDED` | `docs/errors.md` | `test/journey-api-broker.test.mjs` | false assertions retain their KPI category and broker refusal codes survive provider wrapping |
| `RUNTIME_AI_CALL_BUDGET_EXCEEDED` | `docs/errors.md` | `test/api-native-actions.test.mjs` | <engine> sends reviewed follow-ups, types input and reuses a read value |
| `RUNTIME_AI_CANCELLED` | `docs/errors.md` | `test/api-runtime-bridge.test.mjs` | pending scopes are bounded, cancel before dispatch and cannot spend after expiry |
| `RUNTIME_AI_CONTROL_FAILED` | `docs/errors.md` | `test/tier-errors-runtime-e2e.test.mjs` | RUNTIME_AI_ |
| `RUNTIME_AI_CONTROL_PASSED` | `docs/errors.md` | `test/control-docs.test.mjs` | the guide runs the downloaded example, distinguishes false from failure and skips the other POST |
| `RUNTIME_AI_DECISION_INVALID` | `docs/errors.md` | `test/control-clients.test.mjs` | failed decision keeps a distinct terminal without inventing a value |
| `RUNTIME_AI_DECISION_LIMIT` | `docs/errors.md` | `test/mcp-local-operator.test.mjs` | AI browser debug binds approval to the local vision model, isolates controls and limits decisions |
| `RUNTIME_AI_DECISION_UNCERTAIN` | `docs/errors.md` | `test/control-uncertainty.test.mjs` | Insufficient evidence fails the decision and skips all branches |
| `RUNTIME_AI_EVIDENCE_UNAVAILABLE` | `docs/errors.md` | `test/http-journey-runtime.test.mjs` | HTTP journey records  |
| `RUNTIME_AI_FREE_ALLOWANCE_EXHAUSTED` | `docs/errors.md` | `test/journey-runtime.test.mjs` | an exhausted free allowance fails the step as RUNTIME_AI_FREE_ALLOWANCE_EXHAUSTED |
| `RUNTIME_AI_HOOK_FAILED` | `docs/errors.md` | `test/http-journey-runtime.test.mjs` | a throwing  |
| `RUNTIME_AI_INVALID_RESPONSE` | `docs/errors.md` | `test/control-docs.test.mjs` | offline inspection preserves failed control diagnostics and links each one to recovery guidance |
| `RUNTIME_AI_INVALID_STEP` | `docs/errors.md` | `test/journey-runtime.test.mjs` | rejects invalid modes, canceled steps and unsupported origins before inference |
| `RUNTIME_AI_MASK_OVERLAY_FAILED` | `docs/errors.md` | `test/tier-errors-k6-browser-unit.test.mjs` | a failed  |
| `RUNTIME_AI_NOT_AUTHORIZED` | `docs/errors.md` | `test/api-native-broker.test.mjs` | k6 aborts on broker refusal without retrying or contacting another evaluator |
| `RUNTIME_AI_OVERLOADED` | `docs/errors.md` | `test/api-runtime-queue.test.mjs` | a concurrency cap queues decisions and rejects overflow without calling the model |
| `RUNTIME_AI_PAGE_SNAPSHOT_FAILED` | `docs/errors.md` | `test/tier-errors-k6-browser-unit.test.mjs` | a failed  |
| `RUNTIME_AI_PROVIDER_REFUSED` | `docs/errors.md` | `test/journey-api-runtime.test.mjs` | one reservation per attempted call, including uncertainty, stale output and provider errors |
| `RUNTIME_AI_PROVIDER_UNAVAILABLE` | `docs/errors.md` | `test/http-journey-runtime.test.mjs` | HTTP journey records  |
| `RUNTIME_AI_QUEUE_TIMEOUT` | `docs/errors.md` | `test/api-runtime-queue.test.mjs` | queue wait spends the decision deadline and never passes late work |
| `RUNTIME_AI_RECEIPT_UNCONFIRMED` | `docs/errors.md` | `test/journey-api-broker.test.mjs` | unexpected decision or receipt fields cannot convert a failure to success |
| `RUNTIME_AI_REQUEST_DENIED` | `docs/errors.md` | `test/api-native-actions.test.mjs` | <engine> sends reviewed follow-ups, types input and reuses a read value |
| `RUNTIME_AI_REQUEST_FAILED` | `docs/errors.md` | `test/http-runtime-actions.test.mjs` | a follow-up request the server rejects is recorded as RUNTIME_AI_REQUEST_FAILED |
| `RUNTIME_AI_SAMPLED_OUT` | `docs/errors.md` | `test/api-runtime-queue.test.mjs` | sampling skips deterministically, only for a client that can be skipped, and never passes |
| `RUNTIME_AI_SCREENSHOT_FAILED` | `docs/errors.md` | `test/tier-errors-k6-browser-unit.test.mjs` | a failed  |
| `RUNTIME_AI_SOURCE_CHANGED` | `docs/errors.md` | `test/journey-live-runtime.test.mjs` | live evaluation gives a runtime step only its own tool grants and rejects a superseded click |
| `RUNTIME_AI_TARGET_CHANGED` | `docs/errors.md` | `test/http-journey-runtime.test.mjs` | a later HTTP assertion rejects an earlier response decision and records the failed check |
| `RUNTIME_AI_TARGET_UNCERTAIN` | `docs/errors.md` | `test/http-runtime-actions.test.mjs` | an uncertain provider reply to an HTTP act step fails as RUNTIME_AI_TARGET_UNCERTAIN |
| `RUNTIME_AI_TIMEOUT` | `docs/errors.md` | `test/api-runtime-bridge.test.mjs` | pending scopes are bounded, cancel before dispatch and cannot spend after expiry |
| `RUNTIME_AI_UNISOLATED_EVIDENCE` | `docs/errors.md` | `test/control-runtime.test.mjs` | mixed control project refuses unsafe legacy evidence before disclosing secrets |
| `RUNTIME_AI_VALUE_UNAVAILABLE` | `docs/errors.md` | `test/http-runtime-actions.test.mjs` | HTTP read refuses private, masked, structured and missing values |
| `comment_cut` | `docs/errors.md` | `test/journey-validate.test.mjs` | every invalid fixture is reported with its code, position and hint |
| `conflicting_yaml_keys` | `docs/errors.md` | `test/error-docs.test.mjs` | both spellings of one YAML key are refused as conflicting_yaml_keys |
| `criterion_target` | `docs/errors.md` | `test/journey-criteria.test.mjs` | native run evaluates the final criterion verdict |
| `dataset_exhausted` | `docs/errors.md` | `test/agent-parity.test.mjs` | MCP validates dataset capacity without returning names or row contents |
| `deterministic_precheck_failed` | `docs/errors.md` | `test/journey-judge-cross-surface.test.mjs` | a failed deterministic key returns deterministic_precheck_failed |
| `free_exhausted` | `docs/errors.md` | `test/free-api-runtime.test.mjs` | cancel insufficient admissions before returning a provider and offer reset and alternate provider |
| `invalid_action_sequence` | `docs/errors.md` | `test/error-docs.test.mjs` | an action sequence in runtime mode is refused as invalid_action_sequence |
| `invalid_criterion` | `docs/errors.md` | `test/journey-criteria.test.mjs` | every refused rule is reported at its own line, in text and mapping form |
| `invalid_profile` | `docs/errors.md` | `test/journey-validate.test.mjs` | every invalid fixture is reported with its code, position and hint |
| `invalid_request` | `docs/errors.md` | `test/journey-validate.test.mjs` | every invalid fixture is reported with its code, position and hint |
| `invalid_runtime_action` | `docs/errors.md` | `test/assistant-mcp.test.mjs` | agent rejects an invalid action in inherited runtime mode before granting a preview |
| `invalid_step_action` | `docs/errors.md` | `test/assistant-mcp.test.mjs` | planning and authoring reject unknown journey actions before approval without compiling AI |
| `score_regression` | `docs/errors.md` | `test/journey-judge-cross-surface.test.mjs` | a score drop past the baseline limit is score_regression on every surface |
| `tool_error` | `site/guides/project-tools.md` | `test/journey-tool-lifecycle.test.mjs` | tool failures carry a stable code and tool name, never peer text |
| `unknown_key` | `docs/errors.md` | `test/journey-validate.test.mjs` | every invalid fixture is reported with its code, position and hint |
