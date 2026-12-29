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
| `browser` | `site/guides/browser-sessions.md` | `test/journey-session-cli.test.mjs` | serve pauses and resumes a session: held commands reach the browser only after resume |
| `check` | `agent-skill/SKILL.md` | `test/editor.test.mjs` | check reports position and exit status for CI |
| `ci` | `docs/ci.md` | `test/ci-end-to-end.test.mjs` | 1 healthy control: full run exits 0 with well-formed reports |
| `cloud` | `site/guides/cloud-monitoring.md` | `test/journey-cloud.test.mjs` | push binds the reviewed head sequence even when the previous content returns |
| `compile` | `agent-skill/SKILL.md` | `test/journey-freeze-cli.test.mjs` | project freeze previews the locked input and writes only the reviewed frozen copy |
| `connect` | `docs/connect.md` | `test/connect.test.mjs` | a journey runs through connect with scoped credentials and fails closed without them |
| `doctor` | `agent-skill/SKILL.md` | `test/journey-doctor.test.mjs` | doctor says how the engines get onto the machine |
| `flow` | `agent-skill/SKILL.md` | `test/editor.test.mjs` | flow extraction keeps the expanded plan and refuses an existing flow |
| `import` | `docs/native-reports.md` | `test/import-version-capture.test.mjs` | miniperf import records results, exports a portable report and re-imports it with equal outcomes |
| `init` | `docs/journeys.md` | `test/journey-cli.test.mjs` | init generates an executable browser or API starter without replacing a file |
| `inspect` | `site/ref/results.md` | `test/inspect-tier.test.mjs` | saved mixed tiers select exactly one histogram and keep retained exchanges in transaction scope |
| `jmx2yaml` | `site/ref/utilities.md` | `test/converters.test.mjs` | converts an observed JMX thread group and dumps input |
| `judge` | `docs/judge-assertions.md` | `test/journey-judge-runtime.test.mjs` | miniperf judge calibrate prints the disagreement report through the CLI |
| `lsp` | `agent-skill/SKILL.md` | `test/editor.test.mjs` | language server diagnostics for  |
| `mcp` | `site/guides/mcp.md` | `test/assistant-comparison.test.mjs` | library and stdio MCP return the same opt-in aggregate comparison, retaining existing defaults |
| `monitor` | `site/guides/monitor-extension.md` | `test/monitor-extension-guide.test.mjs` | monitor extension guide installs the documented plugin and enforces a strict one-second limit |
| `plan` | `agent-skill/SKILL.md` | `test/journey-free-plan.test.mjs` | plan stays offline by default and --check-free sends one anonymous GET while summing local demand |
| `plugin` | `site/guides/install-plugins.md` | `test/plugin-registry-cli.test.mjs` | search matches name and summary case-insensitively, and --kind filters |
| `project` | `agent-skill/SKILL.md` | `test/journey-freeze-cli.test.mjs` | project freeze previews the locked input and writes only the reviewed frozen copy |
| `record` | `agent-skill/SKILL.md` | `test/tier-commands-and-mcp-commands-e2e.test.mjs` | record turns a HAR into a project that repeats its requests |
| `run` | `packages/sdk/README.md` | `test/journey-cli.test.mjs` | native run ramps a finite cohort, bounds admission rate and drains users |
| `runtime` | `site/ref/cli.md` | `test/control-runtime-serve.test.mjs` | standalone k6 executes a compiled decision with no provider credentials |
| `sdk` | `packages/sdk/README.md` | `packages/sdk/test/monitor-conformance.test.mjs` | monitor checks enforce the selected grant, schema, version and bounded lifecycle |
| `secret` | `site/guides/bind-project.md` | `test/journey-secret-defaults.test.mjs` | secret set stores 0600, never prints, and a run uses it without --secret |
| `soapui2yaml` | `site/ref/utilities.md` | `test/converters.test.mjs` | converts a SoapUI interface and writes default output |
| `swagger2yaml` | `site/ref/utilities.md` | `test/converters.test.mjs` | converts Swagger 2 parameters with variables and rejects unknown versions |
| `tool` | `packages/sdk/README.md` | `test/plugin-tools.test.mjs` | packed CLI selects external installers in YAML and invokes namespaced commands with exact arguments |
| `watch` | `docs/editor.md` | `test/editor.test.mjs` | watch repeats the offline check after a save and stops on interrupt |

## mcpTools

The fixture server answers each tool with the output shape in the tool schema; unknown input returns an error code from docs/errors.md.

Concepts: `docs/assistants.md#Set up the MCP server and assistant`. Reference: `agent-skill/references/tools.md`.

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
| `inspect_heal` | `site/ref/intent.md` | `test/cli-inspect-policy.test.mjs` | MCP inspect_policy and inspect_heal mirror the CLI and stay in the workspace |
| `inspect_policy` | `site/ref/intent.md` | `test/cli-inspect-policy.test.mjs` | MCP inspect_policy and inspect_heal mirror the CLI and stay in the workspace |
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
| `project_write_preview` | `agent-skill/SKILL.md` | `test/from-words-mcp.test.mjs` | the MCP tool shows what words change and writes nothing |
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
| `baseURL` | `site/ref/journey.md` | `test/tier-journey-keys-http-e2e.test.mjs` | <feature> fails the command |
| `browser` | `site/ref/browser.md` | `test/tier-journey-keys-browser-e2e.test.mjs` | a scenario browser replaces single options of the project browser |
| `config` | `packages/sdk/README.md` | `test/tier-journey-keys-http-e2e.test.mjs` | <feature> fails the command |
| `datasets` | `site/guides/performance.md` | `test/tier-journey-keys-http-e2e.test.mjs` | <feature> fails the command |
| `directives` | `agent-skill/SKILL.md` | `test/tier-journey-keys-ai-e2e.test.mjs` | the model gets the guidance of every scope, broadest first |
| `driverVersion` | `site/guides/http-decisions.md` | `test/tier-journey-keys-http-e2e.test.mjs` | driverVersion lets k6 run at that version and stops any other before traffic |
| `execution` | `site/ref/utilities.md` | `test/tier-journey-keys-http-e2e.test.mjs` | <feature> fails the command |
| `headerRules` | `site/guides/login-session.md` | `test/tier-journey-keys-http-e2e.test.mjs` | <feature> fails the command |
| `headers` | `site/guides/login-session.md` | `test/tier-journey-keys-http-e2e.test.mjs` | <feature> fails the command |
| `hooks` | `site/ref/journey.md` | `test/tier-journey-keys-http-e2e.test.mjs` | <feature> fails the command |
| `instructions` | `site/guides/flows.md` | `test/tier-journey-keys-ai-e2e.test.mjs` | the model gets the guidance of every scope, broadest first |
| `mcp` | `site/guides/mcp.md` | `test/tier-journey-keys-http-e2e.test.mjs` | <feature> fails the command |
| `monitors` | `docs/journeys.md` | `test/journey-monitors.test.mjs` | command monitors need a grant and a stop policy ends the run before load |
| `name` | `site/guides/correlation-cases.md` | `test/tier-journey-keys-http-e2e.test.mjs` | <feature> fails the command |
| `outputs` | `site/guides/engine-plugins.md` | `test/tier-journey-keys-http-e2e.test.mjs` | <feature> fails the command |
| `pages` | `site/guides/page-map.md` | `test/tier-journey-keys-browser-e2e.test.mjs` | a page map names the element to click |
| `plugins` | `site/guides/engine-plugins.md` | `test/tier-journey-keys-http-e2e.test.mjs` | <feature> fails the command |
| `profiles` | `site/ref/journey.md` | `test/tier-journey-keys-http-e2e.test.mjs` | <feature> fails the command |
| `reporting` | `site/ref/journey.md` | `test/journey-criteria.test.mjs` | native run evaluates the final criterion verdict |
| `scenarios` | `site/ref/workload.md` | `test/tier-journey-keys-http-e2e.test.mjs` | <feature> fails the command |
| `tools` | `docs/native-tools.md` | `test/tier-journey-keys-http-e2e.test.mjs` | <feature> fails the command |
| `variables` | `site/ref/journey.md` | `test/tier-journey-keys-http-e2e.test.mjs` | <feature> fails the command |
| `variablesLifetime` | `site/guides/user-data.md` | `test/tier-journey-keys-http-e2e.test.mjs` | <feature> fails the command |
| `version` | `docs/journeys.md` | `test/tier-journey-keys-http-e2e.test.mjs` | <feature> fails the command |
| `workspace` | `site/guides/flows.md` | `test/tier-journey-keys-ai-e2e.test.mjs` | the model gets the guidance of every scope, broadest first |

## executionKeys

The fixture execution compiles; an unsupported value is rejected before any traffic.

Concepts: `site/ref/journey.md#Execution and pacing`. Reference: `site/ref/journey.md`, `site/ref/workload.md`, `docs/schema-fields.md`.

Failure recovery: `docs/errors.md`.

| Feature | How-to | Fixture | Expected result |
| --- | --- | --- | --- |
| `arrivalRate` | `site/guides/pace-users.md` | `test/tier-journey-keys-schedule-e2e.test.mjs` | executionKeys/ |
| `browser` | `site/ref/browser.md` | `test/tier-journey-keys-browser-e2e.test.mjs` | an execution selects one browser and a scenario selects several |
| `concurrency` | `docs/executors.md` | `test/tier-journey-keys-schedule-e2e.test.mjs` | executionKeys/ |
| `driver` | `agent-skill/SKILL.md` | `test/tier-journey-keys-ai-e2e.test.mjs` | executor http sends the requests itself or lets the driver send them |
| `duration` | `site/guides/pace-users.md` | `test/tier-journey-keys-schedule-e2e.test.mjs` | executionKeys/ |
| `executor` | `docs/executors.md` | `test/tier-journey-keys-ai-e2e.test.mjs` | executor http sends the requests itself or lets the driver send them |
| `holdFor` | `agent-skill/SKILL.md` | `test/tier-journey-keys-schedule-e2e.test.mjs` | executionKeys/ |
| `initialConcurrency` | `agent-skill/SKILL.md` | `test/tier-journey-keys-schedule-e2e.test.mjs` | executionKeys/ |
| `iterations` | `docs/executors.md` | `test/tier-journey-keys-schedule-e2e.test.mjs` | executionKeys/ |
| `onFailure` | `site/ref/journey.md` | `test/steps-load-behaviour.test.mjs` | a failure in the middle: later transactions and iterations run, exit 0 |
| `rampUp` | `agent-skill/SKILL.md` | `test/tier-journey-keys-schedule-e2e.test.mjs` | executionKeys/ |
| `rampWorkers` | `site/guides/pace-users.md` | `test/tier-journey-keys-schedule-e2e.test.mjs` | executionKeys/ |
| `scenario` | `site/guides/pinned-flows.md` | `test/tier-journey-keys-schedule-e2e.test.mjs` | executionKeys/ |
| `scheduler` | `site/guides/engine-plugins.md` | `test/tier-journey-keys-http-e2e.test.mjs` | <feature> fails the command |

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
| `headerRules` | `site/guides/login-session.md` | `test/tier-journey-keys-http-e2e.test.mjs` | <feature> fails the command |
| `headers` | `site/guides/login-session.md` | `test/tier-journey-keys-http-e2e.test.mjs` | <feature> fails the command |
| `hooks` | `site/ref/journey.md` | `test/tier-journey-keys-http-e2e.test.mjs` | <feature> fails the command |
| `instructions` | `site/guides/flows.md` | `test/tier-journey-keys-ai-e2e.test.mjs` | the model gets the guidance of every scope, broadest first |
| `load` | `docs/bench.md` | `test/tier-journey-keys-browser-e2e.test.mjs` | load splits one scenario into HTTP users and browser users |
| `recordedResponses` | `README.md` | `test/tier-journey-keys-browser-e2e.test.mjs` | recordedResponses answer a deterministic run and a changed recording stops it |
| `requestHooks` | `site/guides/engine-plugins.md` | `test/tier-journey-keys-http-e2e.test.mjs` | <feature> fails the command |
| `runtimeAi` | `docs/bench.md` | `test/tier-journey-keys-ai-e2e.test.mjs` | runtimeAi asks the model for the first users only |
| `steps` | `docs/journeys.md` | `test/tier-journey-keys-http-e2e.test.mjs` | <feature> fails the command |
| `thinkTime` | `agent-skill/SKILL.md` | `test/tier-journey-keys-http-e2e.test.mjs` | <feature> fails the command |
| `transport` | `site/guides/engine-plugins.md` | `test/tier-journey-keys-http-e2e.test.mjs` | <feature> fails the command |
| `variables` | `site/ref/journey.md` | `test/tier-journey-keys-http-e2e.test.mjs` | <feature> fails the command |
| `variablesLifetime` | `site/guides/user-data.md` | `test/tier-journey-keys-http-e2e.test.mjs` | <feature> fails the command |

## aiKeys

The fixture AI block compiles and the lock records source and answers; a stale lock stops the run.

Concepts: `site/ref/intent.md#Mode and guidance resolution`. Reference: `site/ref/intent.md`, `site/ref/journey.md`, `docs/schema-fields.md`.

Failure recovery: `docs/errors.md`.

| Feature | How-to | Fixture | Expected result |
| --- | --- | --- | --- |
| `action` | `agent-skill/SKILL.md` | `test/tier-journey-keys-ai-e2e.test.mjs` | an action list is an order for the model |
| `ai_fallback` | `site/ref/intent.md` | `test/tier-journey-keys-schema-unit.test.mjs` | <area>/ |
| `allow` | `agent-skill/SKILL.md` | `test/tier-journey-keys-ai-e2e.test.mjs` | allow limits the request that the model may make |
| `compiled` | `site/ref/journey.md` | `test/tier-journey-keys-ai-e2e.test.mjs` | compiled steps run without a model |
| `data` | `site/guides/user-data.md` | `test/tier-journey-keys-ai-e2e.test.mjs` | data: synthetic lets the model invent the value |
| `directives` | `agent-skill/SKILL.md` | `test/tier-journey-keys-ai-e2e.test.mjs` | the model gets the guidance of every scope, broadest first |
| `formInputs` | `agent-skill/SKILL.md` | `test/tier-journey-keys-ai-e2e.test.mjs` | formInputs and input reach the form but not the model |
| `heal` | `site/ref/intent.md` | `test/journey-heal-e2e.test.mjs` | renamed element: the second locator heals, receipt and inspect heal agree, assert has no heal |
| `input` | `site/guides/switch-modes.md` | `test/tier-journey-keys-ai-e2e.test.mjs` | formInputs and input reach the form but not the model |
| `instruction` | `agent-skill/SKILL.md` | `test/tier-journey-keys-ai-e2e.test.mjs` | the narrowest ai mode decides which model gets the instruction |
| `instructions` | `site/guides/flows.md` | `test/tier-journey-keys-ai-e2e.test.mjs` | the model gets the guidance of every scope, broadest first |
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
| `functions` | `site/guides/project-tools.md` | `test/tier-journey-keys-http-e2e.test.mjs` | <feature> fails the command |
| `headers` | `site/guides/login-session.md` | `test/tier-journey-keys-http-e2e.test.mjs` | <feature> fails the command |
| `http` | `site/guides/portable-export.md` | `test/tier-journey-keys-http-e2e.test.mjs` | <feature> fails the command |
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
| `assert` | `docs/api-runtime.md` | `test/tier-step-actions-control-e2e.test.mjs` | every control and request step reaches the server as written, and a failing one ends only its user |
| `assertEval` | `agent-skill/SKILL.md` | `test/tier-step-actions-browser-e2e.test.mjs` | every browser action has its effect on the page, and a step that cannot act fails alone |
| `assertPageContains` | `site/guides/switch-modes.md` | `test/tier-step-actions-browser-e2e.test.mjs` | every browser action has its effect on the page, and a step that cannot act fails alone |
| `assertText` | `agent-skill/SKILL.md` | `test/tier-step-actions-browser-e2e.test.mjs` | every browser action has its effect on the page, and a step that cannot act fails alone |
| `assertTitle` | `site/ref/browser.md` | `test/tier-step-actions-browser-e2e.test.mjs` | every browser action has its effect on the page, and a step that cannot act fails alone |
| `assertValue` | `site/guides/switch-modes.md` | `test/tier-step-actions-browser-e2e.test.mjs` | every browser action has its effect on the page, and a step that cannot act fails alone |
| `back` | `site/guides/request-hooks.md` | `test/journey-check-title-actions.test.mjs` | check ticks a box, dialog answers the next prompt and back and forward move through history |
| `call` | `site/guides/project-tools.md` | `test/tier-step-actions-control-e2e.test.mjs` | every control and request step reaches the server as written, and a failing one ends only its user |
| `check` | `site/guides/native-api.md` | `test/journey-check-title-actions.test.mjs` | check ticks a box, dialog answers the next prompt and back and forward move through history |
| `clearCookies` | `docs/selenium-options.md` | `test/tier-step-actions-browser-e2e.test.mjs` | every browser action has its effect on the page, and a step that cannot act fails alone |
| `click` | `agent-skill/SKILL.md` | `test/tier-step-actions-browser-e2e.test.mjs` | every browser action has its effect on the page, and a step that cannot act fails alone |
| `closeWindow` | `site/ref/browser.md` | `test/journey-browser.test.mjs` | native actions share a page, isolate contexts, support frames, fallback and flush recording |
| `contextClick` | `docs/errors.md` | `test/tier-step-actions-browser-e2e.test.mjs` | every browser action has its effect on the page, and a step that cannot act fails alone |
| `decide` | `site/ref/journey.md` | `test/control-runtime.test.mjs` | a false decision survives a nested flow return and repeated reads |
| `dialog` | `site/ref/browser.md` | `test/journey-check-title-actions.test.mjs` | check ticks a box, dialog answers the next prompt and back and forward move through history |
| `doubleClick` | `docs/errors.md` | `test/tier-step-actions-browser-e2e.test.mjs` | every browser action has its effect on the page, and a step that cannot act fails alone |
| `download` | `site/guides/browser-sessions.md` | `test/tier-step-actions-browser-e2e.test.mjs` | screenshot and download leave private files, and no secret reaches the output |
| `drag` | `agent-skill/SKILL.md` | `test/journey-nested-map.test.mjs` | nested drag resolves both endpoints and scroll keeps its action options |
| `echoString` | `docs/selenium-options.md` | `test/tier-step-actions-browser-e2e.test.mjs` | every browser action has its effect on the page, and a step that cannot act fails alone |
| `editContent` | `docs/selenium-options.md` | `test/tier-step-actions-browser-e2e.test.mjs` | every browser action has its effect on the page, and a step that cannot act fails alone |
| `for-each` | `site/guides/request-hooks.md` | `test/tier-step-actions-control-e2e.test.mjs` | every control and request step reaches the server as written, and a failing one ends only its user |
| `forward` | `site/guides/request-hooks.md` | `test/journey-check-title-actions.test.mjs` | check ticks a box, dialog answers the next prompt and back and forward move through history |
| `go` | `site/guides/switch-modes.md` | `test/tier-step-actions-browser-e2e.test.mjs` | every browser action has its effect on the page, and a step that cannot act fails alone |
| `grpc` | `docs/jmeter-grpc.md` | `test/tier-step-actions-control-e2e.test.mjs` | every control and request step reaches the server as written, and a failing one ends only its user |
| `hover` | `site/ref/browser.md` | `test/tier-step-actions-browser-e2e.test.mjs` | every browser action has its effect on the page, and a step that cannot act fails alone |
| `if` | `site/guides/loop-items.md` | `test/tier-step-actions-control-e2e.test.mjs` | every control and request step reaches the server as written, and a failing one ends only its user |
| `keys` | `site/ref/browser.md` | `test/tier-step-actions-browser-e2e.test.mjs` | every browser action has its effect on the page, and a step that cannot act fails alone |
| `maximizeWindow` | `docs/selenium-options.md` | `test/tier-step-actions-browser-e2e.test.mjs` | every browser action has its effect on the page, and a step that cannot act fails alone |
| `mouseDown` | `docs/journey-syntax.md` | `test/tier-step-actions-browser-e2e.test.mjs` | every browser action has its effect on the page, and a step that cannot act fails alone |
| `mouseOut` | `docs/journey-syntax.md` | `test/tier-step-actions-browser-e2e.test.mjs` | every browser action has its effect on the page, and a step that cannot act fails alone |
| `mouseOver` | `docs/journey-syntax.md` | `test/tier-step-actions-browser-e2e.test.mjs` | every browser action has its effect on the page, and a step that cannot act fails alone |
| `mouseUp` | `docs/journey-syntax.md` | `test/tier-step-actions-browser-e2e.test.mjs` | every browser action has its effect on the page, and a step that cannot act fails alone |
| `openWindow` | `docs/selenium-options.md` | `test/journey-browser.test.mjs` | native actions share a page, isolate contexts, support frames, fallback and flush recording |
| `pauseFor` | `docs/journey-syntax.md` | `test/tier-step-actions-browser-e2e.test.mjs` | every browser action has its effect on the page, and a step that cannot act fails alone |
| `plugin` | `site/guides/engine-plugins.md` | `test/engine-plugin-request.test.mjs` | a journey uses every request part for 2 users and 3 iterations, and samples agree with the server |
| `press` | `site/guides/frozen-replay.md` | `test/tier-step-actions-browser-e2e.test.mjs` | every browser action has its effect on the page, and a step that cannot act fails alone |
| `read` | `packages/sdk/README.md` | `test/tier-step-actions-browser-e2e.test.mjs` | every browser action has its effect on the page, and a step that cannot act fails alone |
| `reload` | `site/guides/request-hooks.md` | `test/tier-step-actions-browser-e2e.test.mjs` | every browser action has its effect on the page, and a step that cannot act fails alone |
| `repeat` | `site/guides/extract-values.md` | `test/journey-managed.test.mjs` | repeat counters write decimal strings, preserve the last value and preflight invalid bounds |
| `request` | `packages/sdk/README.md` | `test/tier-step-actions-control-e2e.test.mjs` | every control and request step reaches the server as written, and a failing one ends only its user |
| `resetVariables` | `site/guides/user-data.md` | `test/tier-step-actions-control-e2e.test.mjs` | every control and request step reaches the server as written, and a failing one ends only its user |
| `resizeWindow` | `docs/selenium-options.md` | `test/tier-step-actions-browser-integration.test.mjs` | each browser action changes or reads the page and refuses what it cannot do |
| `screenshot` | `docs/selenium-options.md` | `test/tier-step-actions-browser-e2e.test.mjs` | screenshot and download leave private files, and no secret reaches the output |
| `scriptEval` | `agent-skill/SKILL.md` | `test/tier-step-actions-browser-e2e.test.mjs` | every browser action has its effect on the page, and a step that cannot act fails alone |
| `scroll` | `site/ref/browser.md` | `test/journey-nested-map.test.mjs` | nested drag resolves both endpoints and scroll keeps its action options |
| `select` | `site/ref/browser.md` | `test/tier-step-actions-browser-e2e.test.mjs` | every browser action has its effect on the page, and a step that cannot act fails alone |
| `setCookie` | `docs/selenium-options.md` | `test/journey-browser.test.mjs` | native actions share a page, isolate contexts, support frames, fallback and flush recording |
| `storeAttribute` | `docs/selenium-options.md` | `test/tier-step-actions-browser-e2e.test.mjs` | every browser action has its effect on the page, and a step that cannot act fails alone |
| `storeCookie` | `agent-skill/SKILL.md` | `test/journey-browser.test.mjs` | native actions share a page, isolate contexts, support frames, fallback and flush recording |
| `storeEval` | `agent-skill/SKILL.md` | `test/journey-script-vars.test.mjs` | page script reads, changes, stores and resets named values with literal JavaScript |
| `storeStorage` | `docs/selenium-options.md` | `test/tier-step-actions-browser-e2e.test.mjs` | every browser action has its effect on the page, and a step that cannot act fails alone |
| `storeString` | `site/ref/browser.md` | `test/tier-step-actions-browser-e2e.test.mjs` | every browser action has its effect on the page, and a step that cannot act fails alone |
| `storeText` | `site/guides/agent-debugging.md` | `test/journey-browser.test.mjs` | native actions share a page, isolate contexts, support frames, fallback and flush recording |
| `storeTitle` | `site/ref/browser.md` | `test/journey-check-title-actions.test.mjs` | uncheck clears a box and storeTitle keeps the page title |
| `storeUrl` | `docs/selenium-options.md` | `test/tier-step-actions-browser-e2e.test.mjs` | every browser action has its effect on the page, and a step that cannot act fails alone |
| `storeValue` | `site/guides/switch-modes.md` | `test/journey-browser.test.mjs` | native actions share a page, isolate contexts, support frames, fallback and flush recording |
| `submit` | `site/guides/pinned-flows.md` | `test/tier-step-actions-browser-e2e.test.mjs` | every browser action has its effect on the page, and a step that cannot act fails alone |
| `switch` | `site/ref/journey.md` | `test/control-runtime.test.mjs` | HTTP switch chooses exactly each named case |
| `switchFrame` | `docs/selenium-options.md` | `test/journey-browser.test.mjs` | native actions share a page, isolate contexts, support frames, fallback and flush recording |
| `switchWindow` | `docs/selenium-options.md` | `test/tier-step-actions-browser-e2e.test.mjs` | every browser action has its effect on the page, and a step that cannot act fails alone |
| `transaction` | `docs/influxdb-reporter.md` | `test/tier-step-actions-control-e2e.test.mjs` | every control and request step reaches the server as written, and a failing one ends only its user |
| `type` | `site/guides/switch-modes.md` | `test/tier-step-actions-browser-e2e.test.mjs` | every browser action has its effect on the page, and a step that cannot act fails alone |
| `typeSecret` | `agent-skill/SKILL.md` | `test/tier-step-actions-browser-e2e.test.mjs` | every browser action has its effect on the page, and a step that cannot act fails alone |
| `uncheck` | `site/ref/browser.md` | `test/journey-check-title-actions.test.mjs` | uncheck clears a box and storeTitle keeps the page title |
| `upload` | `docs/jmeter-options.md` | `test/journey-cli.test.mjs` | upload resolves relative to YAML in a different directory |
| `use` | `site/guides/choose-provider.md` | `test/journey-flows.test.mjs` | scoped variable escapes are not interpreted as parameters and Use does not consume natural AI instructions |
| `wait` | `site/guides/frozen-replay.md` | `test/tier-step-actions-browser-e2e.test.mjs` | every browser action has its effect on the page, and a step that cannot act fails alone |
| `waitFor` | `docs/jmeter-protocols.md` | `test/tier-step-actions-browser-e2e.test.mjs` | every browser action has its effect on the page, and a step that cannot act fails alone |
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
| `installers` | `packages/sdk/README.md` | `test/plugin-tools.test.mjs` | packed CLI selects external installers in YAML and invokes namespaced commands with exact arguments |
| `listeners` | `packages/sdk/README.md` | `test/sample-plugins.test.mjs` | YAML selects an installed aggregator and listener and drains both before returning |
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
| `external` | `docs/executors.md` | `test/tier-engines-run-e2e.test.mjs` | external: runs its command and passes on the exit code of a failing one |
| `external-results-loader` | `packages/sdk/README.md` | `test/import-matrix.test.mjs` | the published import format page is generated from this matrix |
| `gatling` | `docs/gatling-generated.md` | `test/api-portable-gatling.test.mjs` | portable Gatling publishes only resolved YAML and regenerates Java for each worker budget |
| `grinder` | `docs/executors.md` | `test/classic-grinder.test.mjs` | native Grinder records passing and failed instrumented tests |
| `jmeter` | `docs/jmeter-csv.md` | `test/api-portable-jmeter.test.mjs` | portable JMeter contains only resolved requests and regenerates the same native plan per shard |
| `junit` | `docs/executors.md` | `test/functional-outcome-matrix.test.mjs` | functional ${name}: pass, assertion and HTTP 500 cases survive into LDJSON, bins, merged percentiles and the passed view |
| `k6` | `site/guides/k6.md` | `test/tier-engines-run-e2e.test.mjs` | k6 browser: clicks through the shop and a failing criterion decides the exit code |
| `locust` | `site/guides/locust.md` | `test/api-portable-locust.test.mjs` | portable Locust sends only resolved YAML and regenerates Python for the assigned users |
| `mocha` | `docs/executors.md` | `test/functional-outcome-matrix.test.mjs` | functional ${name}: pass, assertion and HTTP 500 cases survive into LDJSON, bins, merged percentiles and the passed view |
| `molotov` | `docs/executors.md` | `test/adapter-outcome-matrix.test.mjs` | ${name}: passes, assertion and code failures survive into LDJSON, bins, merged percentiles and the passed view |
| `newman` | `docs/executors.md` | `test/newman-evidence.test.mjs` | Newman CLI applies environment and global exports, lists and maps to every iteration |
| `nunit` | `docs/dotnet-load.md` | `test/dotnet-control.test.mjs` | native  |
| `playwright` | `site/guides/playwright.md` | `test/functional-readers.test.mjs` | native XML and Playwright JSON share case and observation semantics |
| `pytest` | `docs/executors.md` | `test/pytest-options.test.mjs` | local pytest CLI runs only the selected keyword and marker across automatic workers |
| `remote-jmeter` | `docs/native-reports.md` | `test/remote.test.mjs` | remote JMeter uploads only named files, starts a fixed process, retries and drains JTL once |
| `remote-junit` | `docs/native-reports.md` | `test/remote-outcome-matrix.test.mjs` | ${name} and its replay: pass, assertion and HTTP 500 cases survive into LDJSON, bins, merged percentiles and the passed view |
| `remote-playwright` | `agent-skill/SKILL.md` | `test/remote-outcome-matrix.test.mjs` | ${name} and its replay: pass, assertion and HTTP 500 cases survive into LDJSON, bins, merged percentiles and the passed view |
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

Each classic workload field has its effect at its grammar position under both spellings, and setting both is rejected before traffic.

Concepts: `site/ref/workload.md#Module and setting fields`. Reference: `site/ref/workload.md`, `site/ref/modules.md`, `site/ref/utilities.md`, `site/ref/results.md`, `site/ref/browser.md`.

Failure recovery: `docs/errors.md`.

| Feature | How-to | Fixture | Expected result |
| --- | --- | --- | --- |
| `account-id` | `site/ref/modules.md` | `test/tier-workload-keys-services-unit.test.mjs` | monitoring reads  |
| `additional-args` | `site/ref/workload.md` | `test/tier-engines-input-unit.test.mjs` | <id> uploads its files with the native worker command and refuses a wrong workload |
| `additional-classpath` | `site/ref/workload.md` | `test/tier-workload-keys-execution-unit.test.mjs` | run-items, categories, junit-version and additional-classpath select the JUnit tests |
| `api-key-env` | `site/ref/modules.md` | `test/tier-workload-keys-services-unit.test.mjs` | monitoring reads  |
| `apiritif` | `site/ref/workload.md` | `test/tier-workload-keys-modules-unit.test.mjs` | the settings of an executor come from its own section only |
| `artifacts-dir` | `site/ref/workload.md` | `test/tier-workload-keys-modules-unit.test.mjs` | aliases, included files and the output folder apply when a file is loaded |
| `at-least` | `site/ref/modules.md` | `test/monitor-registry.test.mjs` | inclusive thresholds, mean windows and end checks |
| `at-most` | `site/ref/modules.md` | `test/monitor-registry.test.mjs` | inclusive thresholds, mean windows and end checks |
| `auto-assert-ok` | `site/ref/workload.md` | `test/tier-workload-keys-scenario-unit.test.mjs` | auto-assert-ok removes the status check from the Apiritif script |
| `auto-install` | `site/ref/workload.md` | `test/tier-workload-keys-modules-unit.test.mjs` | a missing Python engine is installed on every system unless refused, with the chosen Python |
| `autodetect-xml` | `site/ref/workload.md` | `test/tier-workload-keys-execution-unit.test.mjs` | autodetect-xml decides whether the testng.xml next to the script is used |
| `body-file` | `site/ref/workload.md` | `test/tier-workload-keys-scenario-unit.test.mjs` | <key> reaches the JMeter plan |
| `bridge-token` | `site/ref/workload.md` | `test/tier-workload-keys-modules-unit.test.mjs` | bridge settings choose the worker and how long it waits |
| `bridge-url` | `site/ref/workload.md` | `test/tier-workload-keys-modules-unit.test.mjs` | a run waits, gives up and finds its bridge by its settings |
| `cache-dir` | `site/ref/workload.md` | `test/tier-workload-keys-execution-unit.test.mjs` | cache-dir is searched for a tool and downloads-disabled forbids to fetch it |
| `calibration-id` | `site/ref/workload.md` | `test/tier-workload-keys-services-unit.test.mjs` | settings that would change the remote run are found in an existing section and refused |
| `calibration-step-id` | `site/ref/workload.md` | `test/tier-workload-keys-services-unit.test.mjs` | settings that would change the remote run are found in an existing section and refused |
| `captureErrorBodies` | `site/ref/workload.md` | `test/tier-workload-keys-modules-unit.test.mjs` | captureErrorBodies decides whether failed exchanges are kept |
| `caseIsolation` | `site/ref/workload.md` | `test/tier-workload-keys-execution-unit.test.mjs` | caseIsolation dispatches single cases and needs the identity of the run |
| `check` | `site/ref/modules.md` | `test/tier-workload-keys-modules-unit.test.mjs` | each stage of shellexec takes its commands, and their options are checked |
| `check-interval` | `site/ref/workload.md` | `test/tier-workload-keys-modules-unit.test.mjs` | a run waits, gives up and finds its bridge by its settings |
| `chromeBinary` | `site/ref/workload.md` | `test/tier-workload-keys-modules-unit.test.mjs` | Selenium settings end in the generated journey |
| `cli` | `site/ref/workload.md` | `test/tier-workload-keys-modules-unit.test.mjs` | the linter follows its own settings and knows every top-level key |
| `cli-aliases` | `site/ref/workload.md` | `test/tier-workload-keys-modules-unit.test.mjs` | aliases, included files and the output folder apply when a file is loaded |
| `cloud` | `site/ref/workload.md` | `test/tier-workload-keys-modules-unit.test.mjs` | the settings of a provider, the recorder and shell commands come from their own section only |
| `cloud-mode` | `site/ref/workload.md` | `test/tier-workload-keys-services-unit.test.mjs` | settings that would change the remote run are found in an existing section and refused |
| `cohort-control` | `site/ref/workload.md` | `test/tier-workload-keys-execution-unit.test.mjs` | cohort-control limits its users and disable-native-api takes a boolean |
| `compile-target-java` | `site/ref/workload.md` | `test/tier-workload-keys-execution-unit.test.mjs` | run-items, categories, junit-version and additional-classpath select the JUnit tests |
| `concurrent-pool-size` | `site/ref/workload.md` | `test/tier-workload-keys-scenario-unit.test.mjs` | <key> reaches the JMeter plan |
| `console-jar` | `site/ref/workload.md` | `test/tier-engines-input-unit.test.mjs` | <id> uploads its files with the native worker command and refuses a wrong workload |
| `consoleJar` | `site/ref/workload.md` | `test/tier-engines-input-unit.test.mjs` | <name> turns its workload into native input and refuses a wrong one |
| `content-encoding` | `site/ref/workload.md` | `test/tier-workload-keys-scenario-unit.test.mjs` | <key> reaches the JMeter plan |
| `credentialsRef` | `docs/cloud-providers.md` | `test/session-providers-appium.test.mjs` | U4 missing server URL names the variable and never a value |
| `criteria` | `site/ref/workload.md` | `test/monitor-registry.test.mjs` | inclusive thresholds, mean windows and end checks |
| `data-address` | `site/ref/workload.md` | `test/tier-workload-keys-services-unit.test.mjs` | a cloud run follows  |
| `data-file` | `site/ref/workload.md` | `test/replay.test.mjs` | missing file and unmatched glob have bounded waits independent of results timeout |
| `data-file-pattern` | `site/ref/workload.md` | `test/replay.test.mjs` | execution pattern supersedes scenario file and waits for the lexical last match |
| `data-format` | `site/ref/workload.md` | `test/tier-workload-keys-execution-unit.test.mjs` | data-format and data-format-version must match the saved results |
| `data-format-version` | `site/ref/workload.md` | `test/tier-workload-keys-execution-unit.test.mjs` | data-format and data-format-version must match the saved results |
| `data-offset` | `site/ref/workload.md` | `test/tier-workload-keys-scenario-unit.test.mjs` | data-offset selects the first CSV row that generated k6 sends |
| `data-source` | `site/ref/modules.md` | `test/tier-modules-and-plugins-modules-unit.test.mjs` | junit-xml writes labels, functional cases or rules as test cases |
| `data-sources` | `site/ref/workload.md` | `test/tier-workload-keys-scenario-unit.test.mjs` | <key> reaches the JMeter plan |
| `datadog` | `site/ref/modules.md` | `test/tier-workload-keys-services-unit.test.mjs` | monitoring reads  |
| `dedicated-ips` | `site/ref/workload.md` | `test/tier-workload-keys-services-unit.test.mjs` | settings that would change the remote run are found in an existing section and refused |
| `default-address` | `site/ref/workload.md` | `test/tier-workload-keys-scenario-unit.test.mjs` | <key> reaches the JMeter plan |
| `default-cwd` | `site/ref/modules.md` | `test/tier-workload-keys-modules-unit.test.mjs` | each stage of shellexec takes its commands, and their options are checked |
| `default-empty` | `site/ref/workload.md` | `test/tier-workload-keys-scenario-unit.test.mjs` | <key> reaches the JMeter plan |
| `default-executor` | `site/ref/workload.md` | `test/tier-workload-keys-modules-unit.test.mjs` | each section of a workload lands in its part of the plan |
| `default-location` | `site/ref/workload.md` | `test/tier-workload-keys-services-unit.test.mjs` | a cloud run follows  |
| `delete-test-files` | `site/ref/workload.md` | `test/tier-workload-keys-services-unit.test.mjs` | a cloud run follows  |
| `disable-native-api` | `site/ref/workload.md` | `test/tier-workload-keys-execution-unit.test.mjs` | cohort-control limits its users and disable-native-api takes a boolean |
| `downloads-disabled` | `site/ref/workload.md` | `test/tier-workload-keys-execution-unit.test.mjs` | cache-dir is searched for a tool and downloads-disabled forbids to fetch it |
| `driverPath` | `site/ref/workload.md` | `test/tier-workload-keys-modules-unit.test.mjs` | Selenium settings end in the generated journey |
| `dump-csv` | `site/ref/modules.md` | `test/tier-workload-keys-services-unit.test.mjs` | final-stats options list failed labels, write totals and hide traces |
| `dump-locations` | `site/ref/workload.md` | `test/tier-workload-keys-services-unit.test.mjs` | a cloud run follows  |
| `dump-xml` | `site/ref/modules.md` | `test/results-long-run.test.mjs` | final stats of a folded run keep the whole duration and the transaction tier |
| `duplicates` | `site/ref/workload.md` | `test/tier-workload-keys-execution-unit.test.mjs` | duplicates decides whether an equal report counts twice |
| `dynatrace` | `site/ref/modules.md` | `test/tier-workload-keys-services-unit.test.mjs` | monitoring reads  |
| `elasticsearch` | `site/ref/modules.md` | `test/tier-workload-keys-services-unit.test.mjs` | monitoring reads  |
| `entity-selector` | `site/ref/modules.md` | `test/tier-workload-keys-services-unit.test.mjs` | monitoring reads  |
| `errors-file` | `site/ref/workload.md` | `test/replay.test.mjs` | a glob cannot select the errors sidecar as the main replay source |
| `exclude-categories` | `site/ref/workload.md` | `test/tier-workload-keys-execution-unit.test.mjs` | run-items, categories, junit-version and additional-classpath select the JUnit tests |
| `execution` | `site/ref/workload.md` | `test/tier-workload-keys-modules-unit.test.mjs` | each section of a workload lands in its part of the plan |
| `exposure` | `site/ref/workload.md` | `test/tier-workload-keys-modules-unit.test.mjs` | recorder settings choose the recorder, its site and the saved plans |
| `extract-boundary` | `site/ref/workload.md` | `test/tier-workload-keys-scenario-unit.test.mjs` | <key> reaches the JMeter plan |
| `fail-on-error` | `site/ref/workload.md` | `test/tier-workload-keys-execution-unit.test.mjs` | fail-on-error makes Molotov stop at the first failure |
| `failed-labels` | `site/ref/modules.md` | `test/tier-workload-keys-services-unit.test.mjs` | final-stats options list failed labels, write totals and hide traces |
| `firefoxBinary` | `site/ref/workload.md` | `test/tier-workload-keys-modules-unit.test.mjs` | Selenium settings end in the generated journey |
| `follow-redirects` | `site/ref/workload.md` | `test/tier-workload-keys-scenario-unit.test.mjs` | <key> reaches the JMeter plan |
| `force-parent-sample` | `site/ref/workload.md` | `test/tier-workload-keys-scenario-unit.test.mjs` | <key> reaches the JMeter plan |
| `from-variable` | `site/ref/workload.md` | `test/tier-workload-keys-scenario-unit.test.mjs` | <key> reaches the JMeter plan |
| `gatling` | `site/ref/workload.md` | `test/tier-workload-keys-modules-unit.test.mjs` | the settings of an executor come from its own section only |
| `gatling-groups` | `site/ref/workload.md` | `test/gatling-text-replay.test.mjs` | transaction mode uses outer cumulative time, deduplicates child failures and preserves direct requests |
| `geckodriverPath` | `site/ref/workload.md` | `test/tier-workload-keys-modules-unit.test.mjs` | Selenium settings end in the generated journey |
| `generate-failed-transactions` | `site/ref/modules/reporters/maxoperf.md` | `test/tier-workload-keys-modules-unit.test.mjs` | the report settings of MaxoPerf work in either spelling, and an unknown key is refused by name |
| `generate-flow-markers` | `site/ref/workload.md` | `test/tier-workload-keys-modules-unit.test.mjs` | Selenium settings end in the generated journey |
| `group-by` | `site/ref/modules.md` | `test/tier-workload-keys-services-unit.test.mjs` | monitoring reads  |
| `hold-for` | `site/ref/workload.md` | `test/tier-engines-input-unit.test.mjs` | <name> turns its workload into native input and refuses a wrong one |
| `http-defaults` | `site/ref/workload.md` | `test/tier-workload-keys-scenario-unit.test.mjs` | <key> reaches the JMeter plan |
| `ignore-failure` | `site/ref/modules.md` | `test/tier-workload-keys-modules-unit.test.mjs` | each stage of shellexec takes its commands, and their options are checked |
| `ignored-warnings` | `site/ref/workload.md` | `test/tier-workload-keys-modules-unit.test.mjs` | the linter follows its own settings and knows every top-level key |
| `include-categories` | `site/ref/workload.md` | `test/tier-workload-keys-execution-unit.test.mjs` | run-items, categories, junit-version and additional-classpath select the JUnit tests |
| `include-timers` | `site/ref/workload.md` | `test/tier-workload-keys-scenario-unit.test.mjs` | <key> reaches the JMeter plan |
| `included-configs` | `site/ref/workload.md` | `test/tier-workload-keys-modules-unit.test.mjs` | aliases, included files and the output folder apply when a file is loaded |
| `influxdb` | `site/ref/modules.md` | `test/tier-workload-keys-services-unit.test.mjs` | monitoring reads  |
| `install-id` | `site/ref/workload.md` | `test/tier-workload-keys-modules-unit.test.mjs` | the linter follows its own settings and knows every top-level key |
| `jar-name` | `site/ref/workload.md` | `test/tier-workload-keys-execution-unit.test.mjs` | working-dir places the compiled Java suite and jar-name must name a JAR |
| `java-home` | `site/ref/workload.md` | `test/tier-workload-keys-execution-unit.test.mjs` | java-home, maven-repository and miniperf-read-body-files shape the Gatling project |
| `java-path` | `site/ref/workload.md` | `test/tier-workload-keys-scenario-unit.test.mjs` | protocol-handlers and java-path configure the JMeter module |
| `jmeter` | `site/ref/workload.md` | `test/tier-workload-keys-modules-unit.test.mjs` | the settings of an executor come from its own section only |
| `junit` | `site/ref/workload.md` | `test/tier-workload-keys-modules-unit.test.mjs` | the settings of an executor come from its own section only |
| `junit-version` | `site/ref/workload.md` | `test/tier-workload-keys-execution-unit.test.mjs` | run-items, categories, junit-version and additional-classpath select the JUnit tests |
| `k6` | `site/ref/workload.md` | `test/tier-workload-keys-modules-unit.test.mjs` | the settings of an executor come from its own section only |
| `k6-version` | `site/ref/workload.md` | `test/tier-workload-keys-execution-unit.test.mjs` | k6-version selects the binary of that major version |
| `known-hosts` | `site/ref/modules.md` | `test/tier-workload-keys-services-unit.test.mjs` | ssh needs a permission, a host and a file of known host keys |
| `launch-existing-test` | `site/ref/workload.md` | `test/tier-workload-keys-services-unit.test.mjs` | a cloud run follows  |
| `lint-and-exit` | `site/ref/workload.md` | `test/tier-workload-keys-modules-unit.test.mjs` | the linter follows its own settings and knows every top-level key |
| `linter` | `site/ref/workload.md` | `test/tier-workload-keys-modules-unit.test.mjs` | the linter follows its own settings and knows every top-level key |
| `live-control` | `site/ref/workload.md` | `test/tier-workload-keys-execution-unit.test.mjs` | live-control and max-vus reserve users in the generated k6 script |
| `load-segment` | `site/ref/workload.md` | `test/tier-workload-keys-execution-unit.test.mjs` | load-segment runs one share of the k6 script schedule |
| `load-source` | `site/ref/workload.md` | `test/tier-workload-keys-execution-unit.test.mjs` | load-source chooses whether the script or the workload owns the k6 schedule |
| `locations-weighted` | `site/ref/workload.md` | `test/tier-workload-keys-modules-unit.test.mjs` | locations-weighted: false reads the location values as engine counts |
| `locust` | `site/ref/workload.md` | `test/tier-workload-keys-modules-unit.test.mjs` | the settings of an executor come from its own section only |
| `loki` | `site/ref/modules.md` | `test/tier-workload-keys-services-unit.test.mjs` | monitoring reads  |
| `master-id` | `site/ref/workload.md` | `test/tier-workload-keys-services-unit.test.mjs` | settings that would change the remote run are found in an existing section and refused |
| `match-no` | `site/ref/workload.md` | `test/tier-workload-keys-scenario-unit.test.mjs` | <key> reaches the JMeter plan |
| `maven-repository` | `site/ref/workload.md` | `test/tier-workload-keys-execution-unit.test.mjs` | java-home, maven-repository and miniperf-read-body-files shape the Gatling project |
| `max-age` | `site/ref/modules.md` | `test/tier-workload-keys-services-unit.test.mjs` | max-age decides how old a measurement may be |
| `max-gap` | `site/ref/modules.md` | `test/monitor-verdict.test.mjs` | a reading already stale when the work ended still fails |
| `max-vus` | `site/ref/workload.md` | `test/tier-workload-keys-execution-unit.test.mjs` | live-control and max-vus reserve users in the generated k6 script |
| `maxoperf` | `site/ref/workload.md` | `test/tier-workload-keys-modules-unit.test.mjs` | the settings of a provider, the recorder and shell commands come from their own section only |
| `maxoperf-auto-wait` | `site/ref/workload.md` | `test/tier-workload-keys-scenario-unit.test.mjs` | maxoperf- keys set the wait, private values and start variables of a Selenium journey |
| `maxoperf-sensitive-variables` | `site/ref/workload.md` | `test/tier-workload-keys-scenario-unit.test.mjs` | maxoperf- keys set the wait, private values and start variables of a Selenium journey |
| `maxoperf-start-variable-names` | `site/ref/workload.md` | `test/tier-workload-keys-scenario-unit.test.mjs` | maxoperf- keys set the wait, private values and start variables of a Selenium journey |
| `maxoperf-variables-lifetime` | `site/ref/workload.md` | `test/tier-workload-keys-scenario-unit.test.mjs` | maxoperf- keys set the wait, private values and start variables of a Selenium journey |
| `mime-type` | `site/ref/workload.md` | `test/tier-workload-keys-scenario-unit.test.mjs` | <key> reaches the JMeter plan |
| `mimir` | `site/ref/modules.md` | `test/tier-workload-keys-services-unit.test.mjs` | monitoring reads  |
| `miniperf-read-body-files` | `site/ref/workload.md` | `test/tier-workload-keys-execution-unit.test.mjs` | java-home, maven-repository and miniperf-read-body-files shape the Gatling project |
| `mocha` | `site/ref/workload.md` | `test/tier-workload-keys-modules-unit.test.mjs` | the settings of an executor come from its own section only |
| `modules` | `site/ref/workload.md` | `test/tier-workload-keys-modules-unit.test.mjs` | each section of a workload lands in its part of the plan |
| `molotov` | `site/ref/workload.md` | `test/tier-workload-keys-modules-unit.test.mjs` | the settings of an executor come from its own section only |
| `new-relic` | `site/ref/modules.md` | `test/tier-workload-keys-services-unit.test.mjs` | monitoring reads  |
| `newman` | `site/ref/modules.md` | `test/tier-workload-keys-modules-unit.test.mjs` | the settings of an executor come from its own section only |
| `noSandbox` | `site/ref/workload.md` | `test/tier-workload-keys-modules-unit.test.mjs` | Selenium settings end in the generated journey |
| `nunit` | `site/ref/workload.md` | `test/tier-workload-keys-modules-unit.test.mjs` | the settings of an executor come from its own section only |
| `orphan-timeout` | `site/ref/workload.md` | `test/tier-workload-keys-modules-unit.test.mjs` | bridge settings choose the worker and how long it waits |
| `password-env` | `site/ref/modules.md` | `test/tier-workload-keys-services-unit.test.mjs` | monitoring reads  |
| `phantom-full-log` | `site/ref/workload.md` | `test/tier-workload-keys-execution-unit.test.mjs` | phantom-full-log supplies the exchanges of a Phantom report |
| `playwright` | `site/ref/workload.md` | `test/tier-workload-keys-modules-unit.test.mjs` | the settings of an executor come from its own section only |
| `plugin-timeout` | `site/ref/workload.md` | `test/tier-workload-keys-modules-unit.test.mjs` | a run waits, gives up and finds its bridge by its settings |
| `plugins-dir` | `site/ref/workload.md` | `test/tier-workload-keys-execution-unit.test.mjs` | plugins-dir supplies the JMeter control plugins |
| `post-process` | `site/ref/modules.md` | `test/tier-workload-keys-modules-unit.test.mjs` | each stage of shellexec takes its commands, and their options are checked |
| `prepare` | `site/ref/modules.md` | `test/tier-workload-keys-modules-unit.test.mjs` | each stage of shellexec takes its commands, and their options are checked |
| `prepare-only` | `site/ref/workload.md` | `test/tier-workload-keys-services-unit.test.mjs` | a cloud run follows  |
| `print-stacktrace` | `site/ref/modules.md` | `test/tier-workload-keys-services-unit.test.mjs` | final-stats options list failed labels, write totals and hide traces |
| `private-datacenter` | `site/ref/workload.md` | `test/tier-workload-keys-modules-unit.test.mjs` | recorder settings choose the recorder, its site and the saved plans |
| `prometheus` | `site/ref/modules.md` | `test/tier-workload-keys-services-unit.test.mjs` | monitoring reads  |
| `protocol-handlers` | `site/ref/workload.md` | `test/tier-workload-keys-scenario-unit.test.mjs` | protocol-handlers and java-path configure the JMeter module |
| `provider` | `site/ref/intent.md` | `test/tier-workload-keys-modules-unit.test.mjs` | Selenium settings end in the generated journey |
| `proxy2jmx` | `site/ref/workload.md` | `test/tier-workload-keys-modules-unit.test.mjs` | the settings of a provider, the recorder and shell commands come from their own section only |
| `public-report` | `site/ref/workload.md` | `test/tier-workload-keys-services-unit.test.mjs` | a cloud run follows  |
| `pytest` | `site/ref/workload.md` | `test/tier-workload-keys-modules-unit.test.mjs` | the settings of an executor come from its own section only |
| `python-path` | `site/ref/workload.md` | `test/tier-workload-keys-modules-unit.test.mjs` | a missing Python engine is installed on every system unless refused, with the chosen Python |
| `query-key-env` | `site/ref/modules.md` | `test/tier-workload-keys-services-unit.test.mjs` | monitoring reads  |
| `ramp-up` | `site/ref/workload.md` | `test/tier-engines-input-unit.test.mjs` | <name> turns its workload into native input and refuses a wrong one |
| `ramp-up-exclude` | `site/ref/workload.md` | `test/tier-workload-keys-modules-unit.test.mjs` | each section of a workload lands in its part of the plan |
| `random-order` | `site/ref/workload.md` | `test/tier-workload-keys-scenario-unit.test.mjs` | <key> reaches the JMeter plan |
| `rc-file` | `site/ref/workload.md` | `test/tier-workload-keys-execution-unit.test.mjs` | rc-file replaces the generated Siege settings |
| `recorder` | `site/ref/workload.md` | `test/tier-workload-keys-modules-unit.test.mjs` | recorder settings choose the recorder, its site and the saved plans |
| `remote-jmeter` | `site/ref/workload.md` | `test/tier-workload-keys-modules-unit.test.mjs` | the settings of an executor come from its own section only |
| `remote-junit` | `site/ref/workload.md` | `test/tier-workload-keys-modules-unit.test.mjs` | the settings of an executor come from its own section only |
| `remote-os` | `site/ref/workload.md` | `test/tier-workload-keys-modules-unit.test.mjs` | bridge settings choose the worker and how long it waits |
| `remote-playwright` | `site/ref/workload.md` | `test/tier-workload-keys-modules-unit.test.mjs` | the settings of an executor come from its own section only |
| `remote-pytest` | `site/ref/workload.md` | `test/tier-workload-keys-modules-unit.test.mjs` | the settings of an executor come from its own section only |
| `remote-selenium` | `site/ref/workload.md` | `test/tier-workload-keys-modules-unit.test.mjs` | the settings of an executor come from its own section only |
| `remoteCapabilities` | `site/ref/workload.md` | `test/tier-workload-keys-modules-unit.test.mjs` | Selenium settings end in the generated journey |
| `remoteUrl` | `docs/cloud-providers.md` | `test/tier-workload-keys-modules-unit.test.mjs` | Selenium settings end in the generated journey |
| `report-exclude-prefix` | `site/ref/workload.md` | `test/tier-workload-keys-scenario-unit.test.mjs` | report-granularity and report-exclude-prefix choose the Playwright steps that count |
| `report-granularity` | `site/ref/workload.md` | `test/tier-workload-keys-scenario-unit.test.mjs` | report-granularity and report-exclude-prefix choose the Playwright steps that count |
| `report-name` | `site/ref/modules/reporters/maxoperf.md` | `test/tier-workload-keys-modules-unit.test.mjs` | the report settings of MaxoPerf work in either spelling, and an unknown key is refused by name |
| `report-tests` | `site/ref/modules.md` | `test/tier-modules-and-plugins-modules-unit.test.mjs` | final-stats prints the sections that its options leave on |
| `reporting` | `site/ref/workload.md` | `test/tier-workload-keys-modules-unit.test.mjs` | each section of a workload lands in its part of the plan |
| `requests` | `site/ref/workload.md` | `test/tier-engines-input-unit.test.mjs` | <name> turns its workload into native input and refuses a wrong one |
| `results-timeout` | `site/ref/workload.md` | `test/tier-workload-keys-execution-unit.test.mjs` | results-timeout ends a followed report after its idle time |
| `retrieve-resources` | `site/ref/workload.md` | `test/tier-workload-keys-scenario-unit.test.mjs` | <key> reaches the JMeter plan |
| `retrieve-resources-regex` | `site/ref/workload.md` | `test/tier-workload-keys-scenario-unit.test.mjs` | <key> reaches the JMeter plan |
| `reveal` | `site/ref/workload.md` | `test/tier-workload-keys-modules-unit.test.mjs` | recorder settings choose the recorder, its site and the saved plans |
| `robot` | `site/ref/modules.md` | `test/tier-workload-keys-modules-unit.test.mjs` | the settings of an executor come from its own section only |
| `rte-config` | `site/ref/workload.md` | `test/tier-workload-keys-scenario-unit.test.mjs` | <key> reaches the JMeter plan |
| `rte-protocol` | `site/ref/workload.md` | `test/tier-workload-keys-scenario-unit.test.mjs` | <key> reaches the JMeter plan |
| `rte-server` | `site/ref/workload.md` | `test/tier-workload-keys-scenario-unit.test.mjs` | <key> reaches the JMeter plan |
| `run-at` | `site/ref/modules.md` | `test/tier-modules-and-plugins-modules-unit.test.mjs` | unpacker replaces whole archive names, and only where it runs |
| `run-items` | `site/ref/workload.md` | `test/tier-workload-keys-execution-unit.test.mjs` | run-items, categories, junit-version and additional-classpath select the JUnit tests |
| `sample-listeners` | `site/ref/workload.md` | `test/tier-modules-and-plugins-contributions-unit.test.mjs` | the run sends samples to  |
| `scenario` | `site/ref/workload.md` | `test/tier-workload-keys-execution-unit.test.mjs` | scenario, scenario-id and start-at decide what the plan runs, under which ID and when |
| `scenario-id` | `site/ref/workload.md` | `test/tier-workload-keys-execution-unit.test.mjs` | scenario, scenario-id and start-at decide what the plan runs, under which ID and when |
| `scenario-ref` | `site/ref/workload.md` | `test/tier-workload-keys-execution-unit.test.mjs` | scenario-ref names the workload in the generated JMeter plan |
| `scenarios` | `site/ref/workload.md` | `test/tier-workload-keys-modules-unit.test.mjs` | each section of a workload lands in its part of the plan |
| `selenium` | `site/ref/workload.md` | `test/tier-workload-keys-modules-unit.test.mjs` | the settings of an executor come from its own section only |
| `send-data` | `site/ref/modules.md` | `test/tier-modules-and-plugins-modules-unit.test.mjs` | influxdb-reporter turns seconds into points for the configured server |
| `send-report-email` | `site/ref/workload.md` | `test/tier-workload-keys-services-unit.test.mjs` | settings that would change the remote run are found in an existing section and refused |
| `server-agent` | `site/ref/modules.md` | `test/tier-workload-keys-services-unit.test.mjs` | server-agent takes an agent with its metrics and refuses an incomplete one |
| `services` | `site/ref/workload.md` | `test/tier-workload-keys-modules-unit.test.mjs` | each section of a workload lands in its part of the plan |
| `session-id` | `site/ref/workload.md` | `test/tier-workload-keys-services-unit.test.mjs` | settings that would change the remote run are found in an existing section and refused |
| `settings` | `site/ref/workload.md` | `test/tier-workload-keys-modules-unit.test.mjs` | each section of a workload lands in its part of the plan |
| `shellexec` | `site/ref/modules.md` | `test/tier-workload-keys-modules-unit.test.mjs` | the settings of a provider, the recorder and shell commands come from their own section only |
| `shutdown` | `site/ref/modules.md` | `test/tier-workload-keys-modules-unit.test.mjs` | each stage of shellexec takes its commands, and their options are checked |
| `simple-output` | `site/ref/workload.md` | `test/tier-workload-keys-modules-unit.test.mjs` | recorder settings choose the recorder, its site and the saved plans |
| `skip-on-failure` | `site/ref/workload.md` | `test/tier-workload-keys-execution-unit.test.mjs` | skip-on-failure ends a Selenium journey after its first failure |
| `smart-output` | `site/ref/workload.md` | `test/tier-workload-keys-modules-unit.test.mjs` | recorder settings choose the recorder, its site and the saved plans |
| `ssh` | `site/ref/modules.md` | `test/tier-workload-keys-services-unit.test.mjs` | ssh needs a permission, a host and a file of known host keys |
| `start-at` | `site/ref/workload.md` | `test/tier-workload-keys-execution-unit.test.mjs` | scenario, scenario-id and start-at decide what the plan runs, under which ID and when |
| `start-timeout` | `site/ref/workload.md` | `test/tier-workload-keys-modules-unit.test.mjs` | recorder settings choose the recorder, its site and the saved plans |
| `startup` | `site/ref/modules.md` | `test/tier-workload-keys-modules-unit.test.mjs` | each stage of shellexec takes its commands, and their options are checked |
| `store-cache` | `site/ref/workload.md` | `test/tier-workload-keys-scenario-unit.test.mjs` | <key> reaches the JMeter plan |
| `store-cookie` | `site/ref/workload.md` | `test/tier-workload-keys-scenario-unit.test.mjs` | <key> reaches the JMeter plan |
| `summary-labels` | `site/ref/modules.md` | `test/tier-modules-and-plugins-modules-unit.test.mjs` | final-stats prints the sections that its options leave on |
| `telemetry` | `site/ref/workload.md` | `test/usage.test.mjs` | M4 telemetry: false in the personal file, in JSON and in YAML; a damaged file is silent |
| `test-case` | `site/ref/workload.md` | `test/tier-workload-keys-scenario-unit.test.mjs` | test-case must match exactly one case of a SoapUI project |
| `test-duration` | `site/ref/modules.md` | `test/tier-modules-and-plugins-modules-unit.test.mjs` | final-stats prints the sections that its options leave on |
| `test-id` | `site/ref/modules.md` | `test/tier-workload-keys-services-unit.test.mjs` | a cloud run follows  |
| `test-type` | `site/ref/workload.md` | `test/tier-workload-keys-services-unit.test.mjs` | a cloud run follows  |
| `testClass` | `site/ref/workload.md` | `test/tier-engines-input-unit.test.mjs` | <name> turns its workload into native input and refuses a wrong one |
| `testFilter` | `site/ref/workload.md` | `test/tier-workload-keys-execution-unit.test.mjs` | testFilter refuses anything but one filter expression |
| `testng` | `site/ref/workload.md` | `test/tier-workload-keys-modules-unit.test.mjs` | the settings of an executor come from its own section only |
| `testng-xml` | `site/ref/workload.md` | `test/tier-workload-keys-execution-unit.test.mjs` | testng-xml selects TestNG for a Java Selenium suite |
| `testngClasspath` | `site/ref/workload.md` | `test/tier-engines-input-unit.test.mjs` | <name> turns its workload into native input and refuses a wrong one |
| `think-time` | `site/ref/workload.md` | `test/tier-workload-keys-scenario-unit.test.mjs` | <key> reaches the JMeter plan |
| `time-field` | `site/ref/modules.md` | `test/tier-workload-keys-services-unit.test.mjs` | monitoring reads  |
| `token-env` | `site/ref/modules.md` | `test/tier-workload-keys-services-unit.test.mjs` | monitoring reads  |
| `upload-artifacts` | `site/ref/workload.md` | `test/tier-workload-keys-services-unit.test.mjs` | upload-artifacts says that only results are uploaded |
| `upload-evidence` | `site/ref/modules/reporters/maxoperf.md` | `test/tier-workload-keys-modules-unit.test.mjs` | the report settings of MaxoPerf work in either spelling, and an unknown key is refused by name |
| `upload-files` | `site/ref/workload.md` | `test/tier-workload-keys-scenario-unit.test.mjs` | <key> reaches the JMeter plan |
| `use-dns-cache-mgr` | `site/ref/workload.md` | `test/tier-workload-keys-scenario-unit.test.mjs` | <key> reaches the JMeter plan |
| `username-env` | `site/ref/modules.md` | `test/tier-workload-keys-services-unit.test.mjs` | monitoring reads  |
| `variable-names` | `site/ref/workload.md` | `test/tier-workload-keys-scenario-unit.test.mjs` | <key> reaches the JMeter plan |
| `vegeta` | `site/ref/modules.md` | `test/tier-workload-keys-modules-unit.test.mjs` | the settings of an executor come from its own section only |
| `wait-for-file` | `site/ref/workload.md` | `test/replay.test.mjs` | missing file and unmatched glob have bounded waits independent of results timeout |
| `working-dir` | `site/ref/workload.md` | `test/tier-workload-keys-execution-unit.test.mjs` | working-dir places the compiled Java suite and jar-name must name a JAR |
| `xunit` | `site/ref/workload.md` | `test/tier-workload-keys-modules-unit.test.mjs` | the settings of an executor come from its own section only |

## modules

The fixture run reports the module output; a missing prerequisite fails with the install hint.

Concepts: `site/ref/modules.md#Select modules and understand defaults`. Reference: `site/ref/modules.md`, `site/ref/operator.md`, `site/ref/utilities.md`, `site/ref/results.md`.

Failure recovery: `docs/errors.md`.

| Feature | How-to | Fixture | Expected result |
| --- | --- | --- | --- |
| `android-emulator` | `docs/services.md` | `test/service-android-emulator.test.mjs` | Android emulator releases its owned processes on  |
| `appium` | `docs/services.md` | `test/service-appium.test.mjs` | real pinned Appium serves status and stops |
| `capturehar` | `docs/services.md` | `test/service-virtual-display.test.mjs` | registered local service aliases start real display and cloud-only services warn |
| `cloud` | `docs/managed-worker.md` | `test/cloud-cli-results.test.mjs` | attached cloud CLI retains the provider reports and refuses unsupported local evaluation before sending |
| `console` | `site/guides/compile-review.md` | `test/terminal-plain.test.mjs` | a normal plain YAML run emits append-only results, its real verdict, and no TUI commands |
| `consolidator` | `docs/results.md` | `test/consolidator-percentiles.test.mjs` | normal replay publishes configured percentile columns, XML, effective config, and a matching criterion |
| `final-stats` | `site/ref/modules.md` | `test/service-reporter-options.test.mjs` | default final stats show one row per label in sorted order and record duration |
| `functional-consolidator` | `docs/native-reports.md` | `test/final-stats-functional-cloud.test.mjs` | real pytest FinalStatus honors functional selection, case modes and available diagnostic traces |
| `influxdb-reporter` | `docs/services.md` | `test/service-influx.test.mjs` | Influx pings before execution, drains closed seconds, corrects late arrivals and flushes once |
| `install-checker` | `docs/services.md` | `test/install-preflight.test.mjs` | --install-tools runs only the installer even after shell and plugin services |
| `jmx-rampup` | `docs/services.md` | `test/service-jmx-rampup.test.mjs` | an authenticated property change grows a native JMX group from one to three only when it is property-bound |
| `junit-xml` | `docs/native-reports.md` | `test/service-reporter-options.test.mjs` | run-at selects shell, JUnit and pass/fail using the configured provisioning name |
| `local` | `docs/connect.md` | `test/tier-modules-and-plugins-modules-e2e.test.mjs` | local runs entries side by side, or one after another when a setting or flag says so |
| `maxoperf` | `site/guides/native-api.md` | `test/maxoperf-provider.test.mjs` | a class naming an uploader selects the upload under any package prefix |
| `monitoring` | `docs/native-reports.md` | `test/services.test.mjs` | local monitoring emits measured data and CSV without inventing unsupported metrics |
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
| `accept-ambiguous` | `site/guides/correlation-cases.md` | `test/tier-flags-journey-e2e.test.mjs` | plan, tools, record and compile write what their options select |
| `accept-correlation` | `site/guides/correlation.md` | `test/assistant-mcp.test.mjs` | indexed correlation metadata from stdio can be approved by CLI without exposing recorded orders |
| `account` | `site/guides/agent-cloud.md` | `test/journey-cloud.test.mjs` | preview, push, pull and sync preserve files, bind by name and reject overwrites |
| `allow` | `docs/connect.md` | `test/tier-flags-connect-e2e.test.mjs` | connect opens, publishes and registers only the capability that was named |
| `allow-browser-ai` | `site/guides/agent-debugging.md` | `test/mcp-local-operator.test.mjs` | AI browser debug binds approval to the local vision model, isolates controls and limits decisions |
| `allow-browser-debug` | `site/guides/agent-debugging.md` | `test/mcp-local-operator.test.mjs` | browser debug binds consent and revisions, pauses in a mixed native journey, and closes on EOF |
| `allow-browser-scripts` | `site/guides/agent-debugging.md` | `test/mcp-local-operator.test.mjs` | scripted browser debug executes reviewed assets offline and blocks unlisted traffic |
| `allow-cloud` | `site/guides/launch.md` | `test/journey-cloud.test.mjs` | MCP cloud access requires a startup destination and independent write permission |
| `allow-cloud-cancel` | `site/guides/agent-cloud.md` | `test/journey-cloud.test.mjs` | cancel rechecks the approved receipt and mode in CLI, SDK and opt-in MCP |
| `allow-cloud-run` | `site/guides/agent-cloud.md` | `test/journey-cloud.test.mjs` | MCP cloud_run requires a separate digest, exact CLI review and human approval for one billable submission |
| `allow-evidence-details` | `docs/assistants.md` | `test/tier-flags-connect-e2e.test.mjs` | mcp serves HTTP on the chosen port, asks for the token and keeps evidence closed without its flag |
| `allow-free-check` | `docs/assistants.md` | `test/mcp-free-allowance.test.mjs` | allowance discovery is offline and each explicit call sends only an anonymous GET |
| `allow-generated` | `site/guides/correlation.md` | `test/tier-flags-journey-e2e.test.mjs` | live compilation, generated steps and a pinned resource each need their option |
| `allow-http-ai` | `site/guides/agent-debugging.md` | `test/mcp-http-ai-debug.test.mjs` | approved HTTP AI debug sends only masked evidence and returns counts to the client |
| `allow-local-run` | `docs/assistants.md` | `test/mcp-local-operator.test.mjs` | operator tools require explicit stdio opt-in and publish versioned tool inputs and outputs |
| `allow-monitor` | `site/ref/cli.md` | `test/journey-monitors.test.mjs` | command monitors need a grant and a stop policy ends the run before load |
| `allow-token` | `site/guides/pinned-flows.md` | `test/journey-flow-sources.test.mjs` | workspace flow versions and their nested pins are acquired with a bearer token |
| `allow-writes` | `docs/assistants.md` | `test/assistant-includes.test.mjs` | CLI author and external stdio MCP compile nested workspace inputs and bind approval to their contents |
| `api-key-env` | `site/guides/compile-review.md` | `test/journey-probe.test.mjs` | probe previews send nothing, explicit parallel probes bind both fresh responses |
| `api-key-header` | `site/guides/check-model.md` | `test/journey-provider-plugin.test.mjs` | CLI compiles a journey lock through an installed plugin with a gateway header |
| `apply` | `site/guides/launch.md` | `test/journey-cloud.test.mjs` | preview, push, pull and sync preserve files, bind by name and reject overwrites |
| `approve-correlation` | `site/guides/correlation.md` | `test/assistant-mcp.test.mjs` | indexed correlation metadata from stdio can be approved by CLI without exposing recorded orders |
| `arg` | `site/guides/project-tools.md` | `test/journey-tool-add.test.mjs` | project tools add repeats --arg into the command argument list in order |
| `args` | `site/guides/project-tools.md` | `test/tool-workbench.test.mjs` | try calls one declared method only after trust |
| `as` | `site/guides/project-tools.md` | `test/journey-import-mcp.test.mjs` | select one workspace MCP server and grant only requested direct calls after reviewing both files |
| `ask` | `site/guides/compile-review.md` | `test/journey-live-compile.test.mjs` | closing the answer channel aborts compilation without an action or a lock |
| `at` | `site/guides/exchange.md` | `test/journey-cloud.test.mjs` | historical reads bind the selected revision and never silently use the latest project |
| `authorize-generation` | `site/guides/exchange.md` | `test/journey-cloud-compile.test.mjs` | cloud compile creates a separate copy and checks its receipt using the original key |
| `authorize-load` | `docs/cli-boundaries.md` | `test/journey-cloud.test.mjs` | cloud secret references bind IDs to registration, approval and receipt without resolving credentials |
| `backup` | `site/guides/frozen-replay.md` | `test/journey-activation.test.mjs` | refuse stale review, backup collision, partial drafts and source mismatch before replacing a lock |
| `base` | `site/guides/exchange.md` | `test/journey-cloud.test.mjs` | push binds the reviewed head sequence even when the previous content returns |
| `base-sequence` | `site/guides/exchange.md` | `test/journey-cloud.test.mjs` | push binds the reviewed head sequence even when the previous content returns |
| `baseline` | `docs/ci.md` | `test/ci-report.test.mjs` | baseline comparison tolerates a missing baseline |
| `break` | `docs/editor.md` | `test/editor-debug.test.mjs` | --break pauses on the nested step  |
| `browser` | `site/guides/agent-debugging.md` | `test/journey-record.test.mjs` | record --browser and --executable choose the browser and --private keeps typed values out of the file |
| `browser-cdp` | `docs/connect.md` | `test/tier-flags-browser-e2e.test.mjs` | journeys share the visible browser that browser serve opened, over both transports |
| `browser-endpoint` | `docs/connect.md` | `test/tier-flags-browser-e2e.test.mjs` | journeys share the visible browser that browser serve opened, over both transports |
| `browsers` | `site/guides/browser-sessions.md` | `test/tier-flags-journey-e2e.test.mjs` | plan, tools, record and compile write what their options select |
| `cdp` | `site/guides/browser-sessions.md` | `test/tier-flags-browser-e2e.test.mjs` | journeys share the visible browser that browser serve opened, over both transports |
| `changed` | `site/guides/compile-review.md` | `test/journey-installed-replay.test.mjs` | a clean npm install replays the pinned and selectively recompiled flows offline in Chrome |
| `check` | `site/guides/check-model.md` | `test/journey-streaming.test.mjs` | streaming CLI check previews offline and requires exact generated steps over SSE |
| `check-free` | `site/guides/native-api.md` | `test/journey-free-plan.test.mjs` | plan stays offline by default and --check-free sends one anonymous GET while summing local demand |
| `check-updates` | `site/guides/pinned-flows.md` | `test/journey-flow-sources.test.mjs` | workspace flows keep their default mode and report newer versions |
| `command` | `site/guides/project-tools.md` | `test/journey-tool-add.test.mjs` | project tools add --command declares a command tool |
| `commit` | `site/guides/project-tools.md` | `test/journey-libraries.test.mjs` | a Git library is reviewed, vendored at its pinned commit and runs as an ordinary tool |
| `compile-api-key-env` | `site/guides/local-agents.md` | `test/journey-cli.test.mjs` | installed compiler uses only explicitly bound keys in split mode |
| `compile-api-key-header` | `site/guides/check-model.md` | `test/journey-cli.test.mjs` | --compile-api-key-header sends the compile key in that header instead of bearer authorization |
| `compile-endpoint` | `site/guides/http-decisions.md` | `test/journey-cli.test.mjs` | split endpoints isolate keys, prompts, visual evidence and frozen replay |
| `compile-model` | `site/guides/local-agents.md` | `test/journey-cli.test.mjs` | split endpoints isolate keys, prompts, visual evidence and frozen replay |
| `compile-only` | `site/guides/choose-provider.md` | `test/tier-flags-journey-e2e.test.mjs` | saved AI settings answer the phase that they were saved for, until they are reset |
| `compile-provider` | `site/guides/choose-provider.md` | `test/journey-cli.test.mjs` | split endpoints isolate keys, prompts, visual evidence and frozen replay |
| `compile-stream` | `site/guides/check-model.md` | `test/journey-cli.test.mjs` | split endpoints isolate keys, prompts, visual evidence and frozen replay |
| `confirm` | `docs/assistants.md` | `test/journey-cloud.test.mjs` | cloud secret references bind IDs to registration, approval and receipt without resolving credentials |
| `connect` | `site/guides/project-tools.md` | `test/journey-import-editor-mcp.test.mjs` | import a workspace servers map and connect to the reviewed local script only on request |
| `cores` | `site/guides/pace-users.md` | `test/cores-acceptance.test.mjs` | S04: the same journey on 1, 2 and 4 cores, with fixed iterations, timed and at an arrival rate |
| `correlate` | `site/guides/correlation.md` | `test/api-autolink.test.mjs` | the CLI compiles sentences against a chat endpoint, links them and saves the recordings |
| `cost-per-request` | `site/guides/check-model.md` | `test/journey-doctor.test.mjs` | doctor bounds runtime requests and cost, warns about agent capacity and validates plugin selection |
| `debug-asset` | `site/guides/agent-debugging.md` | `test/mcp-local-operator.test.mjs` | scripted browser debug executes reviewed assets offline and blocks unlisted traffic |
| `descriptions` | `site/guides/project-tools.md` | `test/journey-tool-lifecycle.test.mjs` | the catalog shows declared descriptions and advertised output names |
| `deterministic` | `README.md` | `test/tier-flags-browser-e2e.test.mjs` | a deterministic run freezes the clock and fails on a page that left its baseline |
| `digest` | `site/guides/exchange.md` | `test/journey-cloud.test.mjs` | report preview and upload pin approved project and content, excluding private local evidence |
| `direction` | `site/guides/exchange.md` | `test/journey-cloud.test.mjs` | preview, push, pull and sync preserve files, bind by name and reject overwrites |
| `directive` | `site/guides/flows.md` | `test/journey-guidance.test.mjs` | plan and SDK expose nested origins, final mode and effective provider order without sending project data |
| `duration` | `docs/journeys.md` | `test/quick-run.test.mjs` | --users and --duration replace the load of a file |
| `element` | `site/guides/page-map.md` | `test/journey-flow-snapshots.test.mjs` | repair one referenced element inside a nested flow without adopting unrelated locator or page changes |
| `endpoint` | `site/guides/compile-review.md` | `test/assistant-hosted-cli.test.mjs` | BYO CLI sends a pinned preview only to the reviewed TLS endpoint |
| `env` | `site/guides/bind-project.md` | `test/tier-flags-journey-e2e.test.mjs` | a run takes only the values that its options name, and ci compares it with the named baseline |
| `evaluate-runtime` | `site/guides/loop-items.md` | `test/journey-live-runtime.test.mjs` | CLI separates visual evaluator from compiler and free admission contains only runtime steps |
| `evidence` | `docs/ci.md` | `test/ci-end-to-end.test.mjs` | 6 + 7 quarantine: failure reported but exit 0; unquarantine refused below evidence, allowed at threshold |
| `example` | `docs/terminal-assistant.md` | `test/journey-record-openapi.test.mjs` | record --from openapi turns the named example into one request step with intent |
| `executable` | `site/guides/record-browser.md` | `test/journey-record.test.mjs` | record --browser and --executable choose the browser and --private keeps typed values out of the file |
| `executor` | `site/guides/native-api.md` | `test/api-intent-cli.test.mjs` | documented HTTP intent compiles once and travels to all four exports offline |
| `expiry` | `docs/maxoperf.md` | `test/journey-cloud-review.test.mjs` | cloud share --expiry sets the lifetime of the public link and rejects an unknown one |
| `explain` | `site/guides/pinned-flows.md` | `test/journey-variables.test.mjs` | plan --explain names the layer that set each config key and prints no value |
| `export` | `site/ref/cli.md` | `test/control-runtime-serve.test.mjs` | standalone k6 executes a compiled decision with no provider credentials |
| `expose` | `site/guides/agent-cloud.md` | `test/tier-flags-connect-e2e.test.mjs` | run --expose publishes the local port and sends the journey through its address |
| `format` | `docs/ci.md` | `test/ci-report.test.mjs` | JUnit counts match children and a quarantined failure is skipped with its real failure kept |
| `frame-origin` | `site/guides/record-browser.md` | `test/tier-flags-browser-e2e.test.mjs` | record --frame-origin keeps what was typed in that frame |
| `from` | `site/guides/project-tools.md` | `test/journey-import-codex-mcp.test.mjs` | imports a Codex config.toml server and leaves credential settings for review |
| `frozen` | `docs/journeys.md` | `test/tier-flags-journey-e2e.test.mjs` | a run takes only the values that its options name, and ci compares it with the named baseline |
| `function` | `site/guides/project-tools.md` | `test/tool-workbench.test.mjs` | add previews, writes a restricted declaration and keeps comments |
| `git` | `site/guides/project-tools.md` | `test/journey-libraries.test.mjs` | a Git library is reviewed, vendored at its pinned commit and runs as an ordinary tool |
| `headed` | `site/guides/browser-sessions.md` | `test/tier-flags-browser-e2e.test.mjs` | journeys share the visible browser that browser serve opened, over both transports |
| `help` | `site/ref/cli.md` | `test/inspect.test.mjs` | help and saved inspection do not initialize the run engine |
| `http` | `docs/cli-boundaries.md` | `test/tier-flags-journey-e2e.test.mjs` | plan, tools, record and compile write what their options select |
| `http-port` | `docs/assistants.md` | `test/tier-flags-connect-e2e.test.mjs` | mcp serves HTTP on the chosen port, asks for the token and keeps evidence closed without its flag |
| `http-token-env` | `docs/assistants.md` | `test/tier-flags-connect-e2e.test.mjs` | mcp serves HTTP on the chosen port, asks for the token and keeps evidence closed without its flag |
| `into` | `site/ref/cli.md` | `test/from-words.test.mjs` | project write refuses a kind it does not know and load for a file that is not there |
| `json` | `site/guides/bind-project.md` | `test/journey-live-compile.test.mjs` | CLI answers through JSON stdin without restarting the live session |
| `judge-api-key-env` | `docs/judge-assertions.md` | `test/tier-flags-journey-e2e.test.mjs` | a run takes only the values that its options name, and ci compares it with the named baseline |
| `judge-endpoint` | `docs/judge-assertions.md` | `test/journey-judge-runtime.test.mjs` | miniperf run --judge-* flags configure the judge with no test seam |
| `judge-model` | `docs/judge-assertions.md` | `test/journey-judge-runtime.test.mjs` | miniperf run --judge-* flags configure the judge with no test seam |
| `judge-provider` | `docs/judge-assertions.md` | `test/journey-judge-runtime.test.mjs` | miniperf run --judge-* flags configure the judge with no test seam |
| `key` | `site/guides/launch.md` | `test/journey-cloud.test.mjs` | register a frozen revision and approve one exact launch with an account-scoped retry key |
| `kind` | `site/ref/cli.md` | `test/from-words.test.mjs` | project write refuses a kind it does not know and load for a file that is not there |
| `lease` | `site/guides/browser-sessions.md` | `test/journey-session-cli.test.mjs` | browser serve hands out a usable endpoint and closes it when the lease ends |
| `library` | `site/guides/project-tools.md` | `test/journey-libraries.test.mjs` | a workspace library is downloaded from MaxoPerf with hash checks |
| `live` | `site/guides/compile-review.md` | `test/tier-flags-journey-e2e.test.mjs` | live compilation, generated steps and a pinned resource each need their option |
| `max-calls` | `site/guides/exchange.md` | `test/journey-cloud-compile.test.mjs` | cloud compile creates a separate copy and checks its receipt using the original key |
| `max-decisions` | `site/guides/approve-runtime.md` | `test/journey-cloud.test.mjs` | managed runtime partitions require synchronized placement and one reviewed group budget |
| `method` | `site/guides/project-tools.md` | `test/journey-import-mcp.test.mjs` | reject unsafe imports, credential forwarding, duplicate declarations and file aliases |
| `mode` | `docs/terminal-assistant.md` | `test/assistant-hosted-cli.test.mjs` | BYO CLI sends a pinned preview only to the reviewed TLS endpoint |
| `model` | `site/guides/compile-review.md` | `test/journey-doctor.test.mjs` | HTTP runtime checks require a model without requiring any browser installation |
| `module` | `site/guides/project-tools.md` | `test/tool-workbench.test.mjs` | add previews, writes a restricted declaration and keeps comments |
| `name` | `site/guides/exchange.md` | `test/editor.test.mjs` | flow extraction keeps the expanded plan and refuses an existing flow |
| `no-quarantine` | `docs/ci.md` | `test/ci-quarantine.test.mjs` | ci writes reports, history and baseline; quarantine keeps exit 0; a failing run leaves the baseline alone |
| `no-share-page` | `site/guides/compile-review.md` | `test/journey-ai-gate.test.mjs` | a line that needs the page: without a terminal it stops with the command that compiles it |
| `offline` | `site/guides/services.md` | `test/journey-installed-replay.test.mjs` | a clean npm install replays the pinned and selectively recompiled flows offline in Chrome |
| `only` | `site/guides/pinned-flows.md` | `test/api-recompile.test.mjs` | compile --only and --frozen use the lock beside the project |
| `origin` | `site/guides/agent-cloud.md` | `test/journey-cloud.test.mjs` | preview, push, pull and sync preserve files, bind by name and reject overwrites |
| `output` | `site/guides/native-api.md` | `test/journey-cloud.test.mjs` | preview, push, pull and sync preserve files, bind by name and reject overwrites |
| `package` | `site/guides/project-tools.md` | `test/tier-flags-journey-e2e.test.mjs` | plan, tools, record and compile write what their options select |
| `path` | `site/guides/project-tools.md` | `test/journey-libraries.test.mjs` | a Git library is reviewed, vendored at its pinned commit and runs as an ordinary tool |
| `plain` | `site/guides/import-results.md` | `test/terminal-plain.test.mjs` | a normal plain YAML run emits append-only results, its real verdict, and no TUI commands |
| `platform-run` | `site/ref/cli.md` | `test/steps-load-behaviour.test.mjs` | --platform-run: needs a complete assignment, never with --frozen, and a resource grant stays reviewed |
| `plugin` | `docs/assistants.md` | `test/mcp-plugins.test.mjs` | installed developer package is opt-in and its stdio tool receives the selected result cohort |
| `portable` | `docs/k6-options.md` | `test/api-intent-cli.test.mjs` | documented HTTP intent compiles once and travels to all four exports offline |
| `preview` | `site/guides/compile-review.md` | `test/journey-cli.test.mjs` | SDK and CLI share offline plans, partial compilation and frozen replay |
| `private` | `site/guides/record-browser.md` | `test/journey-record.test.mjs` | record --browser and --executable choose the browser and --private keeps typed values out of the file |
| `profile` | `site/ref/journey.md` | `test/journey-variables.test.mjs` | plan --explain names the layer that set each config key and prints no value |
| `progress` | `site/guides/loop-items.md` | `test/journey-progress.test.mjs` | SDK and CLI explain compile decisions without echoing instructions |
| `project` | `site/guides/exchange.md` | `test/journey-cloud.test.mjs` | preview, push, pull and sync preserve files, bind by name and reject overwrites |
| `project-revision` | `site/guides/exchange.md` | `test/journey-cloud.test.mjs` | frozen run pins the full project for CLI and agent uploads after a workspace edit |
| `provider` | `site/guides/check-model.md` | `test/journey-doctor.test.mjs` | HTTP runtime checks require a model without requiring any browser installation |
| `public-env` | `site/guides/bind-project.md` | `test/journey-cloud.test.mjs` | register and review exact public bindings, then use them for launch and receipt lookup |
| `publish` | `docs/connect.md` | `test/tier-flags-connect-e2e.test.mjs` | connect opens, publishes and registers only the capability that was named |
| `publish-token` | `docs/connect.md` | `test/tier-flags-connect-e2e.test.mjs` | connect opens, publishes and registers only the capability that was named |
| `python` | `site/guides/project-tools.md` | `test/journey-tool-add.test.mjs` | project tools add --python declares the Python file as the tool source |
| `quarantine` | `docs/ci.md` | `test/ci-end-to-end.test.mjs` | 6 + 7 quarantine: failure reported but exit 0; unquarantine refused below evidence, allowed at threshold |
| `region` | `site/guides/launch.md` | `test/journey-cloud.test.mjs` | managed runtime partitions require synchronized placement and one reviewed group budget |
| `regions` | `site/guides/launch.md` | `test/journey-worker-groups-cli.test.mjs` | inspects the same ordered placement used for registration without printing private regions |
| `register` | `docs/connect-manifest.md` | `test/tier-flags-connect-e2e.test.mjs` | connect opens, publishes and registers only the capability that was named |
| `repair` | `site/guides/correlation.md` | `test/api-correlation-drift.test.mjs` | plan --correlate FILE --repair prints the diff, exits 1 on drift and never writes the project |
| `reset` | `site/guides/choose-provider.md` | `test/tier-flags-journey-e2e.test.mjs` | saved AI settings answer the phase that they were saved for, until they are reset |
| `resource-sha256` | `site/guides/secrets.md` | `test/tier-flags-journey-e2e.test.mjs` | live compilation, generated steps and a pinned resource each need their option |
| `restore` | `site/guides/pinned-flows.md` | `test/journey-flow-snapshots.test.mjs` | restore nested workspace sources, repair a local page for one consumer and replay the packed project offline |
| `revision` | `site/guides/exchange.md` | `test/journey-cloud.test.mjs` | preview, push, pull and sync preserve files, bind by name and reject overwrites |
| `run` | `docs/connect-manifest.md` | `test/tier-flags-connect-e2e.test.mjs` | connect opens, publishes and registers only the capability that was named |
| `runtime-api-key-env` | `site/guides/local-agents.md` | `test/journey-cli.test.mjs` | split endpoints isolate keys, prompts, visual evidence and frozen replay |
| `runtime-api-key-header` | `site/guides/check-model.md` | `test/journey-cli.test.mjs` | --runtime-api-key-header sends the runtime key in that header instead of bearer authorization |
| `runtime-budget` | `site/guides/native-api.md` | `test/api-native-flow-cli.test.mjs` | k6 runtime receives the same scoped instructions before and after removing source flows |
| `runtime-concurrency` | `site/guides/user-data.md` | `test/tier-flags-journey-unit.test.mjs` | the runtime queue flags reach the run, and every bad use is refused before any traffic |
| `runtime-endpoint` | `site/guides/choose-provider.md` | `test/journey-cli.test.mjs` | split endpoints isolate keys, prompts, visual evidence and frozen replay |
| `runtime-mode` | `site/guides/approve-runtime.md` | `test/journey-cloud.test.mjs` | managed runtime partitions require synchronized placement and one reviewed group budget |
| `runtime-model` | `site/guides/compile-review.md` | `test/journey-cli.test.mjs` | split endpoints isolate keys, prompts, visual evidence and frozen replay |
| `runtime-only` | `site/guides/choose-provider.md` | `test/tier-flags-journey-e2e.test.mjs` | saved AI settings answer the phase that they were saved for, until they are reset |
| `runtime-origin` | `site/guides/approve-runtime.md` | `test/journey-cloud.test.mjs` | managed runtime partitions require synchronized placement and one reviewed group budget |
| `runtime-provider` | `site/guides/choose-provider.md` | `test/journey-cli.test.mjs` | split endpoints isolate keys, prompts, visual evidence and frozen replay |
| `runtime-queue-limit` | `site/guides/user-data.md` | `test/tier-flags-journey-unit.test.mjs` | the runtime queue flags reach the run, and every bad use is refused before any traffic |
| `runtime-stream` | `site/guides/check-model.md` | `test/journey-cli.test.mjs` | split endpoints isolate keys, prompts, visual evidence and frozen replay |
| `save-recordings` | `site/guides/correlation-sentences.md` | `test/api-autolink.test.mjs` | the CLI compiles sentences against a chat endpoint, links them and saves the recordings |
| `scenario` | `site/guides/pinned-flows.md` | `test/journey-activation.test.mjs` | preview, activate one scenario, verify its backup and roll back without inference |
| `seconds` | `site/guides/bind-project.md` | `test/journey-cloud.test.mjs` | managed runtime partitions require synchronized placement and one reviewed group budget |
| `secret` | `site/guides/secrets.md` | `test/ci-action.test.mjs` | ci fills a secret that is named and says which one is missing |
| `secret-refs` | `site/guides/bind-project.md` | `test/journey-cloud.test.mjs` | cloud secret references bind IDs to registration, approval and receipt without resolving credentials |
| `send` | `site/guides/check-model.md` | `test/journey-probe.test.mjs` | probe previews send nothing, explicit parallel probes bind both fresh responses |
| `server` | `site/guides/project-tools.md` | `test/journey-import-codex-mcp.test.mjs` | imports a Codex config.toml server and leaves credential settings for review |
| `share-evidence` | `site/guides/approve-runtime.md` | `test/journey-cloud.test.mjs` | managed runtime partitions require synchronized placement and one reviewed group budget |
| `share-page` | `site/guides/compile-review.md` | `test/journey-live-compile.test.mjs` | CLI compiles a fresh click and two checks with one local provider request |
| `show` | `site/guides/choose-provider.md` | `test/tier-flags-journey-e2e.test.mjs` | saved AI settings answer the phase that they were saved for, until they are reset |
| `show-guidance` | `site/guides/flows.md` | `test/journey-guidance.test.mjs` | plan and SDK expose nested origins, final mode and effective provider order without sending project data |
| `show-source` | `site/guides/pinned-flows.md` | `test/journey-installed-replay.test.mjs` | a clean npm install replays the pinned and selectively recompiled flows offline in Chrome |
| `since` | `docs/ci.md` | `test/ci-end-to-end.test.mjs` | 4 + 5 selection: attributable change runs one file, unattributable change forces a full run with its reason |
| `step` | `site/guides/compile-review.md` | `test/journey-flow-rewrite.test.mjs` | detaching the last pinned call removes the snapshot, and unpreservable calls fail |
| `step-events` | `site/ref/cli.md` | `test/steps-run-signals.test.mjs` | step events keep their order after a failure, and skipped steps are named |
| `steps` | `docs/editor.md` | `test/editor.test.mjs` | flow extraction keeps the expanded plan and refuses an existing flow |
| `stream` | `site/guides/check-model.md` | `test/tier-flags-journey-e2e.test.mjs` | saved AI settings answer the phase that they were saved for, until they are reset |
| `strict-replay` | `site/ref/cli.md` | `test/control-clients.test.mjs` | strict replay identifies a nested flow without starting the target, driver or provider |
| `suggest-pages` | `site/guides/page-map.md` | `test/journey-live-compile.test.mjs` | live review matches declared page maps by URL, literal title and selector before label |
| `test` | `docs/journey-internals.md` | `test/journey-cloud-review.test.mjs` | cloud review recovers the registered review for a separate launch preview without starting load |
| `tests` | `docs/ci.md` | `test/ci-end-to-end.test.mjs` | 1 healthy control: full run exits 0 with well-formed reports |
| `token-dir` | `docs/connect.md` | `test/connect.test.mjs` | connect --token-dir chooses where the session credential files are written |
| `token-env` | `site/guides/exchange.md` | `test/journey-cloud.test.mjs` | preview, push, pull and sync preserve files, bind by name and reject overwrites |
| `trust-tools` | `site/ref/browser.md` | `test/tool-workbench.test.mjs` | try calls one declared method only after trust |
| `ttl` | `docs/connect.md` | `test/tier-flags-connect-e2e.test.mjs` | connect opens, publishes and registers only the capability that was named |
| `tunnel` | `site/guides/bind-project.md` | `test/journey-tunnels.test.mjs` | offline plans expose names only and CLI binds reviewed origins from the environment |
| `tunnel-refs` | `site/guides/bind-project.md` | `test/journey-cloud.test.mjs` | managed tunnels bind exact aliases, IDs and HTTPS origins through launch and receipt lookup |
| `tunnel-token` | `docs/connect.md` | `test/connect.test.mjs` | a journey runs through connect with scoped credentials and fails closed without them |
| `type` | `docs/journeys.md` | `test/journey-cli.test.mjs` | init generates an executable browser or API starter without replacing a file |
| `unquarantine` | `docs/ci.md` | `test/ci-end-to-end.test.mjs` | 6 + 7 quarantine: failure reported but exit 0; unquarantine refused below evidence, allowed at threshold |
| `until` | `site/guides/compile-review.md` | `test/journey-cli.test.mjs` | SDK and CLI share offline plans, partial compilation and frozen replay |
| `update-baseline` | `README.md` | `test/tier-flags-browser-e2e.test.mjs` | a deterministic run freezes the clock and fails on a page that left its baseline |
| `url` | `docs/journeys.md` | `test/journey-cli.test.mjs` | a positional v1 step project uses the native run path and accepts run flags |
| `users` | `docs/journeys.md` | `test/quick-run.test.mjs` | --users and --duration replace the load of a file |
| `version` | `docs/journeys.md` | `test/journey-session-cli.test.mjs` | a requested version or headless option is refused, never ignored |
| `webdriver` | `site/guides/browser-sessions.md` | `test/tier-flags-browser-e2e.test.mjs` | browser serve --webdriver starts the named driver and stops when it cannot |
| `worker-groups` | `site/guides/k6.md` | `test/journey-worker-groups-cli.test.mjs` | inspects the same ordered placement used for registration without printing private regions |
| `worker-partition` | `site/guides/coordinate-workers.md` | `test/journey-managed.test.mjs` | two managed workers stripe global IDs and unique rows over odd plans without doubling traffic |
| `workers` | `site/guides/pack-requests.md` | `test/journey-locust-csv.test.mjs` | Locust CLI packs data-sources, inspects uneven workers and unpacks without disclosing CSV cells |
| `workspace` | `docs/assistants.md` | `test/assistant-comparison.test.mjs` | library and stdio MCP return the same opt-in aggregate comparison, retaining existing defaults |
| `write` | `docs/editor.md` | `test/tool-workbench.test.mjs` | add previews, writes a restricted declaration and keeps comments |

## errorCodes

The code appears with its retry guidance in docs/errors.md.

Concepts: `docs/errors.md#Error codes`. Reference: `docs/errors.md`.

Failure recovery: `docs/errors.md`.

| Feature | How-to | Fixture | Expected result |
| --- | --- | --- | --- |
| `RUNTIME_AI_ACTION_UNCERTAIN` | `docs/errors.md` | `test/tier-errors-runtime-e2e.test.mjs` | RUNTIME_AI_ |
| `RUNTIME_AI_ASSERTION_FALSE` | `docs/errors.md` | `test/tier-errors-runtime-e2e.test.mjs` | RUNTIME_AI_ |
| `RUNTIME_AI_ASSERTION_UNCERTAIN` | `docs/errors.md` | `test/tier-errors-runtime-e2e.test.mjs` | RUNTIME_AI_ |
| `RUNTIME_AI_ATTEMPTS_EXHAUSTED` | `docs/errors.md` | `test/tier-errors-runtime-e2e.test.mjs` | RUNTIME_AI_ |
| `RUNTIME_AI_BROWSER_FAILED` | `docs/errors.md` | `test/tier-errors-browser-e2e.test.mjs` | RUNTIME_AI_BROWSER_FAILED names any other failure of the page in the k6 browser |
| `RUNTIME_AI_BUDGET_EXCEEDED` | `docs/errors.md` | `test/tier-errors-runtime-e2e.test.mjs` | RUNTIME_AI_BUDGET_EXCEEDED stops the decision after the last paid one |
| `RUNTIME_AI_CALL_BUDGET_EXCEEDED` | `docs/errors.md` | `test/tier-errors-runtime-e2e.test.mjs` | RUNTIME_AI_ |
| `RUNTIME_AI_CANCELLED` | `docs/errors.md` | `test/tier-errors-runtime-e2e.test.mjs` | RUNTIME_AI_CANCELLED is saved when the run is stopped while the model answers |
| `RUNTIME_AI_CONTROL_FAILED` | `docs/errors.md` | `test/tier-errors-runtime-e2e.test.mjs` | RUNTIME_AI_ |
| `RUNTIME_AI_CONTROL_PASSED` | `docs/errors.md` | `test/control-docs.test.mjs` | the guide runs the downloaded example, distinguishes false from failure and skips the other POST |
| `RUNTIME_AI_DECISION_INVALID` | `docs/errors.md` | `test/tier-errors-runtime-e2e.test.mjs` | RUNTIME_AI_ |
| `RUNTIME_AI_DECISION_LIMIT` | `docs/errors.md` | `test/mcp-local-operator.test.mjs` | AI browser debug binds approval to the local vision model, isolates controls and limits decisions |
| `RUNTIME_AI_DECISION_UNCERTAIN` | `docs/errors.md` | `test/tier-errors-runtime-e2e.test.mjs` | RUNTIME_AI_ |
| `RUNTIME_AI_EVIDENCE_UNAVAILABLE` | `docs/errors.md` | `test/tier-errors-runtime-e2e.test.mjs` | RUNTIME_AI_ |
| `RUNTIME_AI_FREE_ALLOWANCE_EXHAUSTED` | `docs/errors.md` | `test/tier-errors-browser-e2e.test.mjs` | RUNTIME_AI_FREE_ALLOWANCE_EXHAUSTED ends the step when the allowance runs out during the run |
| `RUNTIME_AI_HOOK_FAILED` | `docs/errors.md` | `test/tier-errors-runtime-e2e.test.mjs` | RUNTIME_AI_HOOK_FAILED names the hook and never asks the model |
| `RUNTIME_AI_INVALID_STEP` | `docs/errors.md` | `test/tier-errors-browser-e2e.test.mjs` | RUNTIME_AI_INVALID_STEP refuses a runtime input that is not text |
| `RUNTIME_AI_MASK_OVERLAY_FAILED` | `docs/errors.md` | `test/tier-errors-browser-e2e.test.mjs` | RUNTIME_AI_MASK_OVERLAY_FAILED names a page that blocks the mask over private fields |
| `RUNTIME_AI_NOT_AUTHORIZED` | `docs/errors.md` | `test/tier-errors-runtime-e2e.test.mjs` | RUNTIME_AI_ |
| `RUNTIME_AI_OVERLOADED` | `docs/errors.md` | `test/tier-errors-runtime-queue-e2e.test.mjs` | RUNTIME_AI_OVERLOADED refuses a decision when the provider is busy and nobody may wait |
| `RUNTIME_AI_PAGE_SNAPSHOT_FAILED` | `docs/errors.md` | `test/tier-errors-browser-e2e.test.mjs` | RUNTIME_AI_PAGE_SNAPSHOT_FAILED names a page that the k6 browser cannot read |
| `RUNTIME_AI_PROVIDER_REFUSED` | `docs/errors.md` | `test/tier-errors-runtime-e2e.test.mjs` | RUNTIME_AI_PROVIDER_REFUSED is the code for a provider plugin that declines |
| `RUNTIME_AI_PROVIDER_UNAVAILABLE` | `docs/errors.md` | `test/tier-errors-runtime-e2e.test.mjs` | RUNTIME_AI_ |
| `RUNTIME_AI_QUEUE_TIMEOUT` | `docs/errors.md` | `test/tier-errors-runtime-unit.test.mjs` | a full queue refuses at once and a queued decision gives up after its time |
| `RUNTIME_AI_RECEIPT_UNCONFIRMED` | `docs/errors.md` | `test/tier-errors-browser-e2e.test.mjs` | RUNTIME_AI_RECEIPT_UNCONFIRMED replaces a decision that the k6 browser never acknowledged |
| `RUNTIME_AI_REQUEST_DENIED` | `docs/errors.md` | `test/tier-errors-runtime-e2e.test.mjs` | RUNTIME_AI_ |
| `RUNTIME_AI_REQUEST_FAILED` | `docs/errors.md` | `test/tier-errors-runtime-e2e.test.mjs` | RUNTIME_AI_ |
| `RUNTIME_AI_SAMPLED_OUT` | `docs/errors.md` | `test/tier-errors-runtime-e2e.test.mjs` | RUNTIME_AI_SAMPLED_OUT skips the decisions outside the sample |
| `RUNTIME_AI_SCREENSHOT_FAILED` | `docs/errors.md` | `test/tier-errors-k6-browser-unit.test.mjs` | a failed  |
| `RUNTIME_AI_SOURCE_CHANGED` | `docs/errors.md` | `test/tier-errors-runtime-e2e.test.mjs` | RUNTIME_AI_SOURCE_CHANGED stops a live compile whose file changes during a decision |
| `RUNTIME_AI_TARGET_CHANGED` | `docs/errors.md` | `test/tier-errors-browser-e2e.test.mjs` | RUNTIME_AI_TARGET_CHANGED refuses the click when the button changed while the model answered |
| `RUNTIME_AI_TARGET_UNCERTAIN` | `docs/errors.md` | `test/tier-errors-runtime-e2e.test.mjs` | RUNTIME_AI_ |
| `RUNTIME_AI_TIMEOUT` | `docs/errors.md` | `test/tier-errors-runtime-e2e.test.mjs` | RUNTIME_AI_ |
| `RUNTIME_AI_UNISOLATED_EVIDENCE` | `docs/errors.md` | `test/tier-errors-browser-e2e.test.mjs` | RUNTIME_AI_UNISOLATED_EVIDENCE keeps a secret away from a project that mixes AI conditions and steps |
| `RUNTIME_AI_VALUE_UNAVAILABLE` | `docs/errors.md` | `test/tier-errors-runtime-e2e.test.mjs` | RUNTIME_AI_ |
| `comment_cut` | `docs/errors.md` | `test/journey-validate.test.mjs` | every invalid fixture is reported with its code, position and hint |
| `conflicting_yaml_keys` | `docs/errors.md` | `test/tier-errors-diagnostics-e2e.test.mjs` | <code> is reported for the file and stops its run before any request |
| `criterion_target` | `docs/errors.md` | `test/journey-criteria.test.mjs` | native run evaluates the final criterion verdict |
| `dataset_exhausted` | `docs/errors.md` | `test/agent-parity.test.mjs` | MCP validates dataset capacity without returning names or row contents |
| `file_missing` | `docs/errors.md` | `test/lock-for.test.mjs` | files that steps name are part of the lock, as with the command |
| `free_exhausted` | `docs/errors.md` | `test/tier-errors-diagnostics-e2e.test.mjs` | free_exhausted stops the run with the reset time before its first request |
| `invalid_action_sequence` | `docs/errors.md` | `test/tier-errors-diagnostics-e2e.test.mjs` | <code> is reported for the file and stops its run before any request |
| `invalid_criterion` | `docs/errors.md` | `test/tier-errors-diagnostics-e2e.test.mjs` | invalid_criterion lists every refused rule at its line and stops the run |
| `invalid_label` | `docs/errors.md` | `test/label-references.test.mjs` | a label that refers to a secret, a dataset or a name that the project never sets is refused at load |
| `invalid_profile` | `docs/errors.md` | `test/journey-validate.test.mjs` | every invalid fixture is reported with its code, position and hint |
| `invalid_request` | `docs/errors.md` | `test/journey-validate.test.mjs` | every invalid fixture is reported with its code, position and hint |
| `invalid_runtime_action` | `docs/errors.md` | `test/tier-errors-diagnostics-e2e.test.mjs` | <code> is reported for the file and stops its run before any request |
| `invalid_step_action` | `docs/errors.md` | `test/assistant-mcp.test.mjs` | planning and authoring reject unknown journey actions before approval without compiling AI |
| `not_hosted` | `docs/errors.md` | `test/lock-for.test.mjs` | files that steps name are part of the lock, as with the command |
| `reserved_variable` | `docs/errors.md` | `test/journey-criteria-stop.test.mjs` | the check refuses a variable with a reserved name, as the run does |
| `score_regression` | `docs/errors.md` | `test/tier-errors-diagnostics-e2e.test.mjs` | score_regression fails the run whose judge score fell below the last one |
| `tool_error` | `site/guides/project-tools.md` | `test/tier-errors-diagnostics-e2e.test.mjs` | tool_error is saved for a tool call that the server refuses, without its text |
| `unknown_key` | `docs/errors.md` | `test/journey-validate.test.mjs` | every invalid fixture is reported with its code, position and hint |
