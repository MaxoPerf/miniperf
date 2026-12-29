# Schema fields

Generated from `schemas/catalog.json` by `node scripts/schema-fields.mjs --write`. Do not edit. Each section covers the newest version of one schema. The change history lists every version, oldest first, with the migration from the one before it, computed by comparing the two schemas. See [the schema catalog](schemas.md) for digests and owners.

## `ai-discovery`

Version 1.0.0, owner miniperf. Extra fields are allowed.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `providers` | array of object | yes | none |  |

Changes:

- 1.0.0: Initial version of the ai discover --json output.

## `ai-probe`

Version 1.0.0, owner miniperf. Extra fields are allowed.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `provider` | string | yes | none |  |
| `check` | string | yes | none |  |
| `maxTurns` | integer | yes | none | minimum 0 |
| `data` | string | yes | none |  |
| `estimate` | object | yes | none |  |
| `status` | string | yes | none |  |
| `elapsedMs` | integer | no | none | minimum 0 |
| `toolCalled` | boolean | no | none |  |
| `credentialRequired` | boolean | no | none |  |

Changes:

- 1.0.0: Initial version of the ai probe --json output.

## `ai-settings`

Version 1.0.0, owner miniperf. Extra fields are allowed.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `file` | string | yes | none |  |
| `reset` | `true` | no | none |  |
| `compile` | object | no | none |  |
| `runtime` | object | no | none |  |

Changes:

- 1.0.0: Initial version of the ai use --json output.

## `cloud-review-file`

Version 1.1.0, owner miniperf. Unknown fields are rejected.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `schemaVersion` | `"1.0.0"` or `"1.1.0"` | yes | none |  |
| `destination` | object | yes | none |  |
| `test` | object | yes | none |  |

Changes:

- 1.0.0: Initial version of the review file the CLI saves and reads back before a managed launch.
- 1.1.0: Save the private approval for decision tests, including their inspected controls, grant and synchronized start requirement. Migrating from 1.0.0: no declared field was removed, newly required or retyped.

## `cohort-control-config`

Version 1.1.0, owner miniperf. Extra fields are allowed.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `executor` | `"k6"` | yes | none |  |
| `scenario` | object | yes | none |  |
| `concurrency` | integer | no | none | minimum 1 |
| `hold-for` | string or number | no | none |  |
| `holdFor` | string or number | no | none |  |
| `iterations` | integer | yes | none | minimum 1 |
| `cohort-control` | object | no | none |  |
| `cohortControl` | object | no | none |  |

Changes:

- 1.0.0: Initial explicit control configuration
- 1.1.0: Allow camelCase and kebab-case in the MiniPerf control wrapper. Migrating from 1.0.0: no declared field was removed, newly required or retyped.

## `compiled-plan`

Version 1.0.0, owner miniperf. Extra fields are allowed.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `version` | `"1.0.0"` | yes | none |  |
| `provisioning` | string | yes | none |  |
| `capacity` | number | no | none |  |
| `executions` | array of object | yes | none |  |
| `services` | array of object | yes | none |  |
| `reporting` | array of object | yes | none |  |

Changes:

- 1.0.0: Initial compiled plan

## `config`

Version 1.0.0, owner miniperf. Extra fields are allowed.

This schema has no fixed top-level fields; see `schemas/catalog.json`.

Changes:

- 1.0.0: Initial legacy configuration grammar

## `connect-manifest`

Version 1.0.0, owner miniperf. Unknown fields are rejected.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `version` | `1` | yes | none |  |
| `capabilities` | object | yes | none |  |

Changes:

- 1.0.0: Initial public connect manifest: loopback apps, MCP servers, browser sessions and agents, each consented by name

## `control-command`

Version 1.0.0, owner miniperf-sdk. Extra fields are allowed.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `kind` | string | yes | none |  |
| `revision` | number | yes | none |  |
| `correlationId` | string | yes | none |  |
| `payload` | any | no | none |  |

Changes:

- 1.0.0: Initial SDK contract

## `criteria-results`

Version 1.0.0, owner miniperf. Unknown fields are rejected.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `schema_version` | `"1.0.0"` | yes | none |  |
| `criteria` | array of object | yes | none |  |

Changes:

- 1.0.0: Initial file with the outcome of every pass or fail rule of a run.

## `doctor-report`

Version 1.0.0, owner miniperf. Extra fields are allowed.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `ok` | boolean | yes | none |  |
| `checks` | array of object | yes | none |  |
| `providers` | array of object | yes | none |  |
| `browsers` | array of object | yes | none |  |
| `estimate` | object | no | none |  |

Changes:

- 1.0.0: Initial version of the doctor --json output.

## `editor-check`

Version 1.1.0, owner miniperf. Unknown fields are rejected.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `schemaVersion` | `"1.0.0"` or `"1.1.0"` | yes | none |  |
| `file` | string | yes | none |  |
| `valid` | boolean | yes | none |  |
| `diagnostics` | array of object | yes | none |  |

Changes:

- 1.0.0: Initial version of the project diagnostics report.
- 1.1.0: Add optional severity to tell warnings from errors, and optional file for a problem in a flow file. Printed when a report holds either. Migrating from 1.0.0: no declared field was removed, newly required or retyped.

## `editor-flow-extract`

Version 1.0.0, owner miniperf. Unknown fields are rejected.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `schemaVersion` | `"1.0.0"` | yes | none |  |
| `written` | boolean | yes | none |  |
| `flow` | string | yes | none |  |
| `content` | string | yes | none |  |
| `project` | string | yes | none |  |

Changes:

- 1.0.0: Initial version of the flow extraction preview and write result.

## `error-body-item`

Version 1.2.0, owner miniperf. Extra fields are allowed.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `schema_version` | `1` | yes | none |  |
| `scenario_id` | string | yes | none |  |
| `scenario_ref` | string | yes | none |  |
| `executor` | string | yes | none |  |
| `label_id` | string | yes | none |  |
| `sample_label` | string or null | yes | none |  |
| `role` | `"first"` or `"last"` or `"last_n"` | yes | none |  |
| `role_index` | integer | yes | none | minimum 0; maximum 4 |
| `timestamp` | number | yes | none |  |
| `duration_ms` | number or null | yes | none |  |
| `response_code` | string | yes | none |  |
| `response_message` | string or null | yes | none |  |
| `error_key` | string | yes | none |  |
| `request` | object | yes | none |  |
| `response` | object | yes | none |  |
| `capture_source` | string | yes | none |  |
| `sample_kind` | `"transaction"` or `"step"` or `"request"` | no | none | Native sample tier. Historical exchanges without a tier belong to the transaction view. |
| `step_label` | string | no | none | Native step dimension for an explicitly tiered exchange. An absent or empty label denotes no step. |

Changes:

- 1.0.0: Initial numeric v1 evidence format
- 1.1.0: Add optional per-side body availability Migrating from 1.0.0: no declared field was removed, newly required or retyped.
- 1.2.0: Add optional native sample tier and step label to exchange roles. Migrating from 1.1.0: no declared field was removed, newly required or retyped.

## `external-report`

Version 1.0.0, owner miniperf. Unknown fields are rejected.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `schemaVersion` | `1` or `2` or `3` | yes | none | 1 native journey, 2 imported results, 3 frozen native HTTP run. |
| `provenance` | `"external"` | yes | none |  |
| `trusted` | `false` | yes | none |  |
| `executor` | string | no | none |  |
| `transaction` | object | yes | none |  |
| `step` | object | yes | none |  |
| `request` | object | yes | none |  |
| `buckets` | array of object | yes | none |  |
| `contentSha256` | string | yes | none | pattern `^[0-9a-f]{64}$` |

Changes:

- 1.0.0: Initial description of report schema versions 1, 2 and 3.

## `import-preview`

Version 1.0.0, owner miniperf. Unknown fields are rejected.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `format` | string | yes | none |  |
| `version` | integer | yes | none | minimum 1 |
| `events` | integer | yes | none | minimum 1 |
| `transactions` | integer | yes | none | minimum 0 |
| `outcomes` | object | yes | none |  |
| `firstMs` | number | no | none |  |
| `lastMs` | number | no | none |  |

Changes:

- 1.0.0: Initial version of the offline summary of what a result import would record.

## `inference-event`

Version 1.0.0, owner miniperf-sdk. Extra fields are allowed.

This schema has no fixed top-level fields; see `schemas/catalog.json`.

Changes:

- 1.0.0: Initial SDK text, tool proposal and completion events. The enclosing request selects the version.

## `inference-failure`

Version 1.0.0, owner miniperf-sdk. Extra fields are allowed.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `code` | `"incompatible_version"` or `"invalid_request"` or `"unsupported_operation"` or `"unauthorized"` or `"refused"` or `"rate_limited"` or `"unavailable"` or `"timeout"` or `"cancelled"` or `"limit_exceeded"` or `"invalid_response"` | yes | none |  |

Changes:

- 1.0.0: Initial enumerable code of a serialized SDK InferenceFailure.

## `inference-request`

Version 1.1.0, owner miniperf-sdk. Extra fields are allowed.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `version` | `"1.0"` | yes | none |  |
| `operation` | `"author"` or `"diagnose"` or `"explain"` or `"compile"` or `"runtime"` | yes | none |  |
| `mode` | `"local"` or `"byo"` | yes | none |  |
| `endpoint` | string | yes | none | min length 1 |
| `model` | string | yes | none | min length 1; max length 200 |
| `prompt` | string | yes | none | min length 1 |
| `context` | string | yes | none |  |
| `image` | string | no | none |  |

Changes:

- 1.0.0: Initial reviewed inference request. SDK version 1.0 uses a combined 64 KiB UTF-8 prompt and context budget.
- 1.1.0: Add compile and runtime operations for journeys and an optional masked viewport image. Providers receive only declared operations. Migrating from 1.0.0: no declared field was removed, newly required or retyped.

## `init-result`

Version 1.1.0, owner miniperf. Extra fields are allowed.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `file` | string | yes | none |  |
| `type` | `"api"` or `"browser"` or `"login"` or `"load"` | yes | none |  |

Changes:

- 1.0.0: Initial version of the init --json output.
- 1.1.0: Add the login and load types. Printed for those two. Migrating from 1.0.0: no declared field was removed, newly required or retyped.

## `inspect-summary`

Version 1.4.0, owner miniperf. Extra fields are allowed.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `schema_version` | `"1.0.0"` | yes | none |  |
| `filter` | `"all"` or `"passed"` or `"failed_error_code"` or `"failed_assertion"` | yes | none |  |
| `summary` | object | yes | none |  |
| `evidence_retained` | boolean | yes | none |  |
| `evidence` | array of object | no | none |  |
| `tier` | `"transaction"` or `"step"` or `"request"` | no | none | Explicitly selected sample tier. An omitted tier selects transactions. |
| `run_verdict` | object or object or object or object or object or object or object | no | none | Final outcome of the producing CLI invocation, independent of the selected sample population. |
| `run` | object | no | none | The saved run summary of a local run: criteria rows and failed steps. |

Changes:

- 1.0.0: Initial saved run inspection output
- 1.1.0: Add optional evidence_match to inspected exchanges. The wire discriminator remains 1.0.0. Migrating from 1.0.0: no declared field was removed, newly required or retyped.
- 1.2.0: Add an optional selected sample tier. The wire discriminator remains 1.0.0. Migrating from 1.1.0: no declared field was removed, newly required or retyped.
- 1.3.0: Add an optional original CLI verdict. The wire discriminator remains 1.0.0. Migrating from 1.2.0: no declared field was removed, newly required or retyped.
- 1.4.0: Add an optional run summary. The wire discriminator remains 1.0.0. Migrating from 1.3.0: no declared field was removed, newly required or retyped.

## `journey-activate-review`

Version 1.0.0, owner miniperf. Extra fields are allowed.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `local` | string | yes | none | pattern `^[a-f0-9]{64}$` |
| `bundle` | string | yes | none | pattern `^[a-f0-9]{64}$` |
| `scenario` | string or null | yes | none |  |
| `active` | string | yes | none | pattern `^[a-f0-9]{64}$` |
| `revision` | string | yes | none | pattern `^[a-f0-9]{64}$` |
| `scenarios` | array of string | yes | none |  |
| `changes` | array of object | yes | none |  |

Changes:

- 1.0.0: Initial version of the project activate --json output.

## `journey-bundle`

Version 1.0.0, owner miniperf. Unknown fields are rejected.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `version` | `1` | yes | none |  |
| `entry` | string | yes | none | pattern `^[^/]+\.[Yy][Aa]?[Mm][Ll]$` |
| `bindings` | object | yes | none |  |
| `files` | object | yes | none |  |
| `revision` | string | yes | none | pattern `^[0-9a-f]{64}$` |

Changes:

- 1.0.0: Portable project files, binding names, entry and reviewed revision.

## `journey-compile`

Version 1.2.0, owner miniperf. Extra fields are allowed.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `schemaVersion` | `"1.0.0"` or `"1.1.0"` or `"1.2.0"` | yes | none |  |
| `steps` | integer | yes | none | minimum 0; maximum 9007199254740991 |
| `scenarios` | array of object or object | yes | none |  |
| `suggestions` | array of object | no | none |  |
| `lines` | array of object | no | none |  |

Changes:

- 1.0.0: Initial compile JSON output.
- 1.1.0: Report compiled control modes and resolutions with the remaining live demand. Migrating from 1.0.0: no declared field was removed, newly required or retyped.
- 1.2.0: Report for each English line whether it was reused or compiled, and why. Migrating from 1.1.0: remove or rename `scenarios[].name`, `scenarios[].browsers`, `scenarios[].concurrency`, `scenarios[].steps`, `scenarios[].driver`, `scenarios[].iterations`, `scenarios[].durationMs`, `scenarios[].arrivalRate`, `scenarios[].rampMs`, `scenarios[].initialConcurrency`, `scenarios[].rampWorkers`, `scenarios[].coordination`, `scenarios[].controls`, `scenarios[].browserDriver`, `scenarios[].runtimeAI`; check the value of `scenarios`.

## `journey-correlation-compile`

Version 1.0.0, owner miniperf. Extra fields are allowed.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `version` | `1` | yes | none |  |
| `digest` | string | yes | none |  |
| `ids` | array of string | yes | none |  |
| `projectSha256` | string | yes | none |  |

Changes:

- 1.0.0: Initial compile --correlate JSON output.

## `journey-correlation-plan`

Version 1.0.0, owner miniperf. Extra fields are allowed.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `version` | `1` | yes | none |  |
| `digest` | string | yes | none |  |
| `method` | `"ai"` or `"rules"` | yes | none |  |
| `recommended` | array of string | yes | none |  |
| `candidates` | array of object | yes | none |  |

Changes:

- 1.0.0: Initial plan --correlate JSON output.

## `journey-freeze-receipt`

Version 1.0.0, owner miniperf. Extra fields are allowed.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `revision` | string | yes | none | pattern `^[a-f0-9]{64}$` |
| `entry` | string | yes | none |  |
| `instructions` | integer | yes | none | minimum 0 |
| `actions` | integer | yes | none | minimum 0 |
| `frozenRevision` | string | yes | none | pattern `^[a-f0-9]{64}$` |
| `runtimeAI` | object | no | none |  |
| `resourceReview` | object | no | none |  |
| `scheduledCalls` | integer | no | none | minimum 0 |
| `compilerNamespacesOmitted` | integer | no | none | minimum 0 |
| `compilerToolsOmitted` | `true` | no | none |  |

Changes:

- 1.0.0: Initial version of the project freeze --json output.

## `journey-lock`

Version 1.6.0, owner miniperf. Unknown fields are rejected.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `version` | `1` | yes | none |  |
| `compiler` | __schema0 | yes | none |  |
| `scenarios` | object | yes | none |  |

Changes:

- 1.0.0: Compiled actions, source and output hashes, dependency pins, inactive actions and live selections.
- 1.1.0: Allow ordered locator alternatives on generated clicks, typing and text assertions. Migrating from 1.0.0: check the value of `#__schema2`.
- 1.2.0: Allow a compiler to defer one visual assertion to a runtime evaluator. Migrating from 1.1.0: check the value of `#__schema1.actions`.
- 1.3.0: Lock stated pauses, one literal page script for an explicit script step, and ordered HTTP requests compiled for an HTTP scenario. Migrating from 1.2.0: check the value of `#__schema1.actions`.
- 1.4.0: Lock deterministic control predicates, authorized runtime resolutions, inactive rules, browser reads and HTTP assertion rules. Migrating from 1.3.0: check the value of `#__schema1.actions`.
- 1.5.0: Lock a choice in a list (select), a hover, a drag, an upload, a check of what a field holds (assertValue), a frame (switchFrame) and the answer to a dialog, which a compile provider asks for by element, and requests with a saved token, headers, a JSON body and checks of the answer. Migrating from 1.4.0: check the value of `#__schema1.actions`.
- 1.6.0: Lock the other pointer steps (double click, right click, press, release and leave), submit, editing an editable area, a pause or a page script of a fixed template inside a line, windows, a value kept in a variable, output, and checks of the title, the text of the page and the address. Migrating from 1.5.0: check the value of `#__schema1.actions`.

## `journey-native-control-map`

Version 1.0.0, owner miniperf. Unknown fields are rejected.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `version` | `1` | yes | none |  |
| `executor` | `"k6"` or `"jmeter"` or `"locust"` or `"gatling"` or `"playwright"` or `"selenium"` or `"k6-browser"` | yes | none |  |
| `scenario` | string | yes | none |  |
| `capability` | `"aiControlV1"` | yes | none |  |
| `revision` | string | yes | none | pattern `^[a-f0-9]{64}$` |
| `pluginRevision` | string | yes | none | pattern `^[a-f0-9]{40}$` |
| `requests` | array of object | yes | none |  |
| `controls` | array of object | yes | none |  |

Changes:

- 1.0.0: Initial compile --frozen --executor source map JSON output.

## `journey-native-groups`

Version 1.0.0, owner miniperf. Extra fields are allowed.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `schemaVersion` | `"1.0.0"` | yes | none |  |
| `executor` | string | yes | none |  |
| `mode` | `"concurrent"` | yes | none |  |
| `groups` | array of object | yes | none |  |
| `totals` | object | yes | none |  |

Changes:

- 1.0.0: Initial version of the plan and compile --executor --json output.

## `journey-native-summary`

Version 1.1.0, owner miniperf. Extra fields are allowed.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `schemaVersion` | `"1.0.0"` or `"1.1.0"` | yes | none |  |
| `executor` | `"k6"` or `"jmeter"` or `"locust"` or `"gatling"` or `"playwright"` or `"selenium"` or `"k6-browser"` | yes | none |  |
| `scenario` | string | yes | none |  |
| `users` | integer | yes | none | maximum 9007199254740991 |
| `iterations` | integer | yes | none | maximum 9007199254740991 |
| `requests` | integer or null | yes | none | Maximum HTTP requests or null when browser traffic is measured during execution. |
| `runtimeCalls` | integer | yes | none | minimum 0; maximum 9007199254740991 |
| `files` | array of string | yes | none |  |
| `compileCalls` | integer | no | none | minimum 0; maximum 9007199254740991 |
| `freeRuntime` | object | no | none |  |

Changes:

- 1.0.0: Initial plan and compile --executor JSON output.
- 1.1.0: Support reviewed browser exports with dynamic request counts. Migrating from 1.0.0: check the value of `requests`.

## `journey-outcome`

Version 1.1.0, owner miniperf. Extra fields are allowed.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `schemaVersion` | `"1.0.0"` or `"1.1.0"` | yes | none |  |
| `timestampMs` | integer | yes | none | minimum 0; maximum 9007199254740991 |
| `execution` | integer | yes | none | minimum 0; maximum 9007199254740991 |
| `userId` | integer | yes | none | maximum 9007199254740991 |
| `iteration` | integer | yes | none | maximum 9007199254740991 |
| `position` | string or string | yes | none |  |
| `sampleKind` | `"transaction"` or `"step"` or `"request"` | yes | none |  |
| `outcome` | `"skipped"` or `"timed_out"` or `"uncertain"` | yes | none |  |

Changes:

- 1.0.0: Initial run --progress JSON output.
- 1.1.0: Represent case descendants in outcome positions. Migrating from 1.0.0: check the value of `position`.

## `journey-plan`

Version 1.2.0, owner miniperf. Extra fields are allowed.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `schemaVersion` | `"1.0.0"` or `"1.1.0"` or `"1.2.0"` | yes | none |  |
| `scenarios` | array of object | yes | none |  |
| `freeRuntime` | object | no | none |  |

Changes:

- 1.0.0: Initial plan JSON output.
- 1.1.0: Identify plans containing bounded AI controls. Migrating from 1.0.0: no declared field was removed, newly required or retyped.
- 1.2.0: Report control execution modes, their source and resolution, and optional guidance and deterministic rules. Migrating from 1.1.0: no declared field was removed, newly required or retyped.

## `journey-project`

Version 1.38.0, owner miniperf. Unknown fields are rejected.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `instructions` | array of string | no | none | Legacy file list. Use directives with {file: path}. |
| `directives` | array of string or object | no | none |  |
| `ai` | object | no | none |  |
| `variablesLifetime` | `"iteration"` or `"virtualUser"` | no | none |  |
| `variables-lifetime` | `"iteration"` or `"virtualUser"` | no | none |  |
| `variables` | object | no | none |  |
| `headers` | object or string | no | none | Use a header mapping or one reference that resolves to a mapping, such as ${config.defaultHeaders}. |
| `browser` | browser | no | none |  |
| `version` | `1` | no | none |  |
| `name` | string | no | none | min length 1 |
| `workspace` | object | no | none |  |
| `config` | object | no | none |  |
| `profiles` | object | no | none |  |
| `datasets` | object | no | none | Data for steps. A dataset has rows, file (with delimiter: one character or tab, default a comma), generate or plugin; allocation; and exhaustion: error (default), reuse or stop (a user ends quietly when the rows are used). |
| `pages` | object | no | none |  |
| `tools` | object | no | none |  |
| `mcp` | object | no | none |  |
| `hooks` | projectHooks | no | none |  |
| `execution` | array of execution or array of object or array of object | no | none | Which scenarios run, with how many users and for how long. |
| `scenarios` | object | yes | none | Named journeys. Each has a list of steps. |
| `headerRules` | object | no | none | Headers sent only to matching URLs, keyed by origin and optional path. A path covers everything below it. |
| `header-rules` | object | no | none | Headers sent only to matching URLs, keyed by origin and optional path. A path covers everything below it. |
| `monitors` | object | no | none | Signals polled by one worker during the run, with failure criteria on them. |
| `driverVersion` | string | no | none | Exact engine version a native API run requires. A different or unreadable version fails before traffic.; pattern `^\d+\.\d+(\.\d+)?$` |
| `driver-version` | string | no | none | Exact engine version a native API run requires. A different or unreadable version fails before traffic.; pattern `^\d+\.\d+(\.\d+)?$` |
| `reporting` | array of object | no | none |  |
| `plugins` | array of string | no | none | Plugin packages or project files, such as ./plugins/burst.ts, to load. |
| `outputs` | array of object | no | none | Listener plugins that receive the results. |
| `baseURL` | string | no | none | Scheme, host and port put in front of request, websocket and go addresses that start with /. A path is not allowed.; min length 1 |
| `base-url` | string | no | none | Scheme, host and port put in front of request, websocket and go addresses that start with /. A path is not allowed.; min length 1 |

Defaults declared anywhere in the schema:

- `$defs/ai[0]/then/properties/action` = `"assert"`
- `$defs/ai[1]/then/properties/action[0]` = `"assert"`

Changes:

- 1.0.0: Initial offline structural completion and validation for native journey YAML.
- 1.1.0: Allow ordered compiled actions with optional child IDs and repeated assertions. Migrating from 1.0.0: check the value of `#ai.compiled`.
- 1.2.0: Allow timed journeys to start below their reserved concurrency and resize live. Migrating from 1.1.0: no declared field was removed, newly required or retyped.
- 1.3.0: Accept camelCase and kebab-case for native YAML keys. Use each option once per mapping. Migrating from 1.2.0: no declared field was removed, newly required or retyped.
- 1.4.0: Require an ordered action list for a generated AI instruction when ai.action is an array. Migrating from 1.3.0: no declared field was removed, newly required or retyped.
- 1.5.0: Replay reviewed navigation, key presses and waits alongside other compiled AI actions. Migrating from 1.4.0: check the value of `#ai.compiled`.
- 1.6.0: Bind approved public fixture data to generated form fields by CSS ID. Migrating from 1.5.0: no declared field was removed, newly required or retyped.
- 1.7.0: Allow explicit generation of synthetic public form data at compile time. Migrating from 1.6.0: no declared field was removed, newly required or retyped.
- 1.8.0: Mix inline guidance and file references in directives. Migrating from 1.7.0: check the value of `directives`, `workspace.directives`, `#scenario.directives`, `#ai.directives`.
- 1.9.0: Allow bounded retries for specified transient HTTP statuses on bodyless GET and HEAD requests. Migrating from 1.8.0: no declared field was removed, newly required or retyped.
- 1.10.0: Default omitted runtime AI actions to assert, including shorthand instructions and inherited runtime mode. Migrating from 1.9.0: no declared field was removed, newly required or retyped.
- 1.11.0: Fetch required tool results before runtime AI decisions. Migrating from 1.10.0: check the value of `#ai.tools`.
- 1.12.0: Bind a named method to a fixed MCP text resource. Migrating from 1.11.0: no declared field was removed, newly required or retyped.
- 1.13.0: Bind MCP servers to named tunnel origins and fixed paths. Migrating from 1.12.0: check the value of `#server`.
- 1.14.0: Allow reviewed waits and key presses to use ordered locator lists or named page elements. Migrating from 1.13.0: check the value of `#ai.compiled`.
- 1.15.0: Run a fixed HTTP scenario with k6, JMeter, Locust or Gatling. Migrating from 1.14.0: check the value of `execution`.
- 1.16.0: Set rampWorkers to ramp HTTP users independently per worker and reserve each first iteration. Migrating from 1.15.0: no declared field was removed, newly required or retyped.
- 1.17.0: Reference a complete header mapping at project or scenario scope. Migrating from 1.16.0: check the value of `headers`, `#scenario.headers`.
- 1.18.0: Pin child frame text inputs to an exact HTTP(S) origin with browser.frameOrigin. Migrating from 1.17.0: no declared field was removed, newly required or retyped.
- 1.19.0: Set browser on each execution to assign different user counts to the same scenario. Migrating from 1.18.0: no declared field was removed, newly required or retyped.
- 1.20.0: Extract HTTP response values with the keys extract-regexp, extract-xpath and extract-css-jquery. Add websocket and grpc steps. Mask saved step and hook results with sensitive: true. Sign HTTP requests with request.sign. Share cookies between an API request and the browser with request.cookieTransfer. Limit headers to an origin and path with headerRules, for browser and HTTP requests. Save a file from a click with the download action. Poll monitor sources during a journey run and fail it on their criteria. Let HTTP runtime AI and HTTP compilation send requests to destinations listed under ai.allow. Pin pauses and literal page scripts in ai.compiled and compile one script with action scriptEval. Wait after HTTP journey requests with thinkTime on a scenario or request. Add project hooks around scenarios, workers, navigation and inference, and for skipped blocks and retries. Migrating from 1.19.0: check the value of `#step`, `#ai.action`, `#ai.compiled`.
- 1.21.0: Upload a multipart file part with request.upload and run a final step after a failure with request.cleanup in native API plans. Migrating from 1.20.0: no declared field was removed, newly required or retyped.
- 1.21.1: Select several options with a list value in select, and drag from and to exact points with sourcePosition and targetPosition. Migrating from 1.21.0: no declared field was removed, newly required or retyped.
- 1.21.2: Answer the picker that a click opens with upload chooser, and draw a curved stroke with drag points. Migrating from 1.21.1: no declared field was removed, newly required or retyped.
- 1.22.0: Pin the exact engine version of a native API run with execution driverVersion. Migrating from 1.21.2: no declared field was removed, newly required or retyped.
- 1.23.0: Add cumulative transaction failure criteria for native journeys. Migrating from 1.22.0: no declared field was removed, newly required or retyped.
- 1.24.0: Allow != to flag a transaction metric that differs from its threshold. Migrating from 1.23.0: no declared field was removed, newly required or retyped.
- 1.25.0: Add frozen mode plus per-step ai_fallback and heal policy. Migrating from 1.24.0: no declared field was removed, newly required or retyped.
- 1.26.0: Add an optional judge block that scores a response against a rubric after the deterministic checks pass. Migrating from 1.25.0: no declared field was removed, newly required or retyped.
- 1.27.0: Declare mixed protocol and browser load and sampled runtime AI with a hard budget on a scenario. Migrating from 1.26.0: no declared field was removed, newly required or retyped.
- 1.28.0: Record captured HTTP responses for a scenario imported with miniperf record --from har. Migrating from 1.27.0: no declared field was removed, newly required or retyped.
- 1.29.0: Allow advisory step intent metadata from miniperf record --from session or openapi. Migrating from 1.28.0: no declared field was removed, newly required or retyped.
- 1.30.0: Allow a step visualIgnore list of selectors masked from the deterministic baseline screenshot. Migrating from 1.29.0: no declared field was removed, newly required or retyped.
- 1.31.0: Select a cloud browser provider with browser.provider, capabilities and credentialsRef. Migrating from 1.30.0: no declared field was removed, newly required or retyped.
- 1.32.0: Add bounded AI decision, branch and loop controls. Migrating from 1.31.0: check the value of `execution`, `#step`.
- 1.33.0: Choose AI execution modes and guidance on questions, write natural prompts, and declare ordered runtime actions or exact HTTP requests. Migrating from 1.32.0: remove or rename `#ai.instructions`, `#ai.directives`, `#ai.mode`, `#ai.instruction`, `#ai.action`, `#ai.compiled`, `#ai.input`, `#ai.tools`, `#ai.formInputs`, `#ai.form-inputs`, `#ai.data`, `#ai.allow`, `#ai.ai_fallback`, `#ai.heal`; check the value of `#ai`.
- 1.34.0: Load engine plugins with plugins, and name their schedulers, transports, request hooks, steps, data sources and outputs. Migrating from 1.33.0: no declared field was removed, newly required or retyped.
- 1.35.0: Add baseURL, a request written as its address, JSON checks written as a map, text failure criteria, an optional stop, any sentence as a step and select, hover, drag, upload, switchFrame and dialog in ai.compiled. Migrating from 1.34.0: remove or rename `reporting[].criteria[].subject`, `reporting[].criteria[].condition`, `reporting[].criteria[].threshold`, `reporting[].criteria[].tier`, `reporting[].criteria[].label`, `reporting[].criteria[].logic`, `reporting[].criteria[].timeframe`, `reporting[].criteria[].stop`, `reporting[].criteria[].fail`, `reporting[].criteria[].message`; check the value of `reporting[].criteria`.
- 1.36.0: Go on after a failed step with execution onFailure, end a user quietly at the end of its data with dataset exhaustion: stop, read a file with another delimiter, and match response text with assert.matches. Migrating from 1.35.0: no declared field was removed, newly required or retyped.
- 1.37.0: Judge failure criteria while a steps run goes on: a time window, stop as failed or non-failed, continue as non-failed, and the subjects bytes, avg-lt and avg-ct. A pinned pause and a pinned page script take an id. Migrating from 1.36.0: check the value of `reporting[].criteria`.
- 1.38.0: ai.compiled takes every action that a row of the lock holds, such as storeTitle, doubleClick or a request. Failure criteria take the subjects throughput and concurrency. A key that starts with x- at the top level is a note of the author. Migrating from 1.37.0: check the value of `reporting[].criteria`.

## `journey-run-result`

Version 1.3.0, owner miniperf. Extra fields are allowed.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `completed` | integer | yes | none | minimum 0 |
| `plugins` | array of string | no | none |  |
| `failedIterations` | integer | no | none | minimum 1 |
| `cores` | integer | no | none | minimum 1; maximum 64 |
| `coresReason` | string | no | none |  |

Changes:

- 1.0.0: Initial version of the run --json output.
- 1.1.0: List the plugins a run loaded in the optional plugins field. Migrating from 1.0.0: no declared field was removed, newly required or retyped.
- 1.2.0: Add optional failedIterations: iterations with a failed step that a fail rule allowed. Printed when there is one. Migrating from 1.1.0: no declared field was removed, newly required or retyped.
- 1.3.0: Add the number of worker threads of a local run and why it used one. Migrating from 1.2.0: no declared field was removed, newly required or retyped.

## `library-add`

Version 1.0.0, owner miniperf. Extra fields are allowed.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `name` | string | yes | none |  |
| `directory` | string | yes | none |  |
| `revision` | string | yes | none | pattern `^[a-f0-9]{64}$` |
| `applied` | boolean | yes | none |  |
| `files` | array of object | yes | none |  |

Changes:

- 1.0.0: Initial version of the project add-library --json output.

## `live-control-config`

Version 1.1.0, owner miniperf. Extra fields are allowed.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `executor` | `"k6"` or `"jmeter"` | yes | none |  |
| `scenario` | object | yes | none |  |
| `concurrency` | integer | no | none | minimum 1 |
| `hold-for` | string or number | no | none |  |
| `holdFor` | string or number | no | none |  |
| `iterations` | integer | no | none | minimum 1 |
| `live-control` | object | no | none |  |
| `liveControl` | object | no | none |  |

Changes:

- 1.0.0: Initial explicit control configuration
- 1.1.0: Allow camelCase and kebab-case in the MiniPerf control wrapper. Migrating from 1.0.0: no declared field was removed, newly required or retyped.

## `locust-live-control-config`

Version 1.1.0, owner miniperf. Extra fields are allowed.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `executor` | `"locust"` | yes | none |  |
| `scenario` | object | yes | none |  |
| `concurrency` | integer | no | none | minimum 1; maximum 1000 |
| `hold-for` | string or number | no | none |  |
| `holdFor` | string or number | no | none |  |
| `live-control` | object | no | none |  |
| `liveControl` | object | no | none |  |
| `iterations` | never | no | none |  |
| `ramp-up` | never | no | none |  |
| `rampUp` | never | no | none |  |
| `throughput` | never | no | none |  |
| `processes` | never | no | none |  |
| `cohort-control` | never | no | none |  |
| `cohortControl` | never | no | none |  |

Changes:

- 1.0.0: Initial explicit control configuration
- 1.1.0: Allow camelCase and kebab-case in the MiniPerf control wrapper. Migrating from 1.0.0: no declared field was removed, newly required or retyped.

## `mcp-cloud-apply-input`

Version 1.0.0, owner miniperf. Unknown fields are rejected.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `schemaVersion` | `"1.0.0"` | yes | none |  |
| `previewId` | string | yes | none | pattern `^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$` |

Changes:

- 1.0.0: Initial version of the opt-in cloud transfer tool input.

## `mcp-cloud-apply-output`

Version 1.1.0, owner miniperf. Unknown fields are rejected.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `schemaVersion` | `"1.0.0"` or `"1.1.0"` | yes | none |  |
| `action` | `"diff"` or `"push"` or `"pull"` or `"upload-results"` or `"share"` or `"unshare"` or `"claim"` or `"evidence"` | yes | none |  |
| `path` | string | yes | none | pattern `^[a-zA-Z0-9_@./ -]+$`; min length 1; max length 512 |
| `at` | string | no | none | pattern `^[0-9a-f]{64}$` |
| `startsTest` | `false` | yes | none |  |
| `destination` | object | yes | none |  |
| `base` | string or `"new"` | yes | none |  |
| `baseSequence` | integer | no | none | maximum 9007199254740991 |
| `revision` | string | yes | none | pattern `^[0-9a-f]{64}$` |
| `fileCount` | integer | no | none | minimum 0; maximum 9007199254740991 |
| `bytes` | integer | no | none | minimum 0; maximum 9007199254740991 |
| `environmentCount` | integer | no | none | minimum 0; maximum 9007199254740991 |
| `secretCount` | integer | no | none | minimum 0; maximum 9007199254740991 |
| `localReferenceCount` | integer | no | none | minimum 0; maximum 9007199254740991 |
| `added` | integer | no | none | minimum 0; maximum 9007199254740991 |
| `removed` | integer | no | none | minimum 0; maximum 9007199254740991 |
| `changed` | integer | no | none | minimum 0; maximum 9007199254740991 |
| `unchanged` | boolean | no | none |  |
| `digest` | string | no | none | pattern `^[0-9a-f]{64}$` |
| `transactions` | integer | no | none | minimum 0; maximum 9007199254740991 |
| `steps` | integer | no | none | minimum 0; maximum 9007199254740991 |
| `requests` | integer | no | none | minimum 0; maximum 9007199254740991 |
| `provenance` | `"external"` | no | none |  |
| `trusted` | `false` | no | none |  |
| `applied` | `true` | yes | none |  |
| `sequence` | integer | no | none | maximum 9007199254740991 |
| `expiry` | `"1day"` or `"2weeks"` or `"1month"` or `"1year"` | no | none |  |
| `entries` | integer | no | none | minimum 0; maximum 9007199254740991 |
| `url` | string | no | none |  |
| `expiresAt` | string | no | none |  |
| `consoleUrl` | string | no | none |  |

Changes:

- 1.0.0: Initial version of the opt-in cloud transfer tool output.
- 1.1.0: Share, claim and add evidence to stored reports with schemaVersion 1.1.0. Migrating from 1.0.0: no declared field was removed, newly required or retyped.

## `mcp-cloud-cancel-input`

Version 1.0.0, owner miniperf. Unknown fields are rejected.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `schemaVersion` | `"1.0.0"` | yes | none |  |
| `path` | string | yes | none | pattern `^[a-zA-Z0-9_@./ -]+$`; min length 1; max length 512 |
| `key` | string | yes | none | pattern `^[A-Za-z0-9_-]{8,128}$` |
| `mode` | `"graceful"` or `"kill"` | yes | none |  |

Changes:

- 1.0.0: Initial version of the opt-in cloud transfer tool input.

## `mcp-cloud-cancel-output`

Version 1.0.0, owner miniperf. Unknown fields are rejected.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `schemaVersion` | `"1.0.0"` | yes | none |  |
| `startsTest` | `false` | yes | none |  |
| `runId` | string | yes | none | pattern `^run-[a-f0-9]{10}$` |
| `status` | string | yes | none | pattern `^[a-z_]{1,48}$` |
| `mode` | `"graceful"` or `"kill"` | yes | none |  |

Changes:

- 1.0.0: Initial version of the opt-in cloud transfer tool output.

## `mcp-cloud-compile-input`

Version 1.0.0, owner miniperf. Unknown fields are rejected.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `revision` | string | yes | none | pattern `^[0-9a-f]{64}$` |
| `testId` | string | yes | none | pattern `^tst-[a-f0-9]{10}$` |
| `output` | string | yes | none | pattern `^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$` |
| `maxCalls` | integer | yes | none | minimum 0; maximum 100 |
| `key` | string | yes | none | pattern `^[A-Za-z0-9_-]{8,128}$` |
| `schemaVersion` | `"1.0.0"` | yes | none |  |
| `apply` | boolean | no | none |  |

Changes:

- 1.0.0: Initial version of the opt-in cloud transfer tool input.

## `mcp-cloud-compile-output`

Version 1.0.0, owner miniperf. Unknown fields are rejected.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `schemaVersion` | `"1.0.0"` | yes | none |  |
| `startsTest` | `false` | yes | none |  |
| `destination` | object | yes | none |  |
| `sourceRevision` | string | yes | none | pattern `^[0-9a-f]{64}$` |
| `testId` | string | yes | none | pattern `^tst-[a-f0-9]{10}$` |
| `output` | string | yes | none | pattern `^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$` |
| `maxCalls` | integer | yes | none | minimum 0; maximum 100 |
| `name` | string | no | none | pattern `^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$` |
| `revision` | string | no | none | pattern `^[0-9a-f]{64}$` |
| `reason` | `"compile_failed"` or `"compile_timeout"` | no | none |  |
| `apply` | boolean | yes | none |  |
| `state` | `"preview"` or `"pending"` or `"ready"` or `"failed"` | yes | none |  |

Changes:

- 1.0.0: Initial version of the opt-in cloud transfer tool output.

## `mcp-cloud-compile-status-input`

Version 1.0.0, owner miniperf. Unknown fields are rejected.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `revision` | string | yes | none | pattern `^[0-9a-f]{64}$` |
| `testId` | string | yes | none | pattern `^tst-[a-f0-9]{10}$` |
| `output` | string | yes | none | pattern `^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$` |
| `maxCalls` | integer | yes | none | minimum 0; maximum 100 |
| `key` | string | yes | none | pattern `^[A-Za-z0-9_-]{8,128}$` |
| `schemaVersion` | `"1.0.0"` | yes | none |  |

Changes:

- 1.0.0: Initial version of the opt-in cloud transfer tool input.

## `mcp-cloud-compile-status-output`

Version 1.0.0, owner miniperf. Unknown fields are rejected.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `schemaVersion` | `"1.0.0"` | yes | none |  |
| `startsTest` | `false` | yes | none |  |
| `destination` | object | yes | none |  |
| `sourceRevision` | string | yes | none | pattern `^[0-9a-f]{64}$` |
| `testId` | string | yes | none | pattern `^tst-[a-f0-9]{10}$` |
| `output` | string | yes | none | pattern `^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$` |
| `maxCalls` | integer | yes | none | minimum 0; maximum 100 |
| `name` | string | no | none | pattern `^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$` |
| `revision` | string | no | none | pattern `^[0-9a-f]{64}$` |
| `reason` | `"compile_failed"` or `"compile_timeout"` | no | none |  |
| `apply` | `false` | yes | none |  |
| `state` | `"missing"` or `"pending"` or `"ready"` or `"failed"` | yes | none |  |

Changes:

- 1.0.0: Initial version of the opt-in cloud transfer tool output.

## `mcp-cloud-preview-input`

Version 1.1.0, owner miniperf. Unknown fields are rejected.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `schemaVersion` | `"1.0.0"` or `"1.1.0"` | yes | none |  |
| `action` | `"diff"` or `"push"` or `"pull"` or `"upload-results"` or `"share"` or `"unshare"` or `"claim"` or `"evidence"` | yes | none |  |
| `path` | string | yes | none | pattern `^[a-zA-Z0-9_@./ -]+$`; min length 1; max length 512 |
| `at` | string | no | none | pattern `^[0-9a-f]{64}$` |
| `expiry` | `"1day"` or `"2weeks"` or `"1month"` or `"1year"` | no | none |  |

Changes:

- 1.0.0: Initial version of the opt-in cloud transfer tool input.
- 1.1.0: Share, claim and add evidence to stored reports with schemaVersion 1.1.0. Migrating from 1.0.0: no declared field was removed, newly required or retyped.

## `mcp-cloud-preview-output`

Version 1.1.0, owner miniperf. Unknown fields are rejected.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `schemaVersion` | `"1.0.0"` or `"1.1.0"` | yes | none |  |
| `action` | `"diff"` or `"push"` or `"pull"` or `"upload-results"` or `"share"` or `"unshare"` or `"claim"` or `"evidence"` | yes | none |  |
| `path` | string | yes | none | pattern `^[a-zA-Z0-9_@./ -]+$`; min length 1; max length 512 |
| `at` | string | no | none | pattern `^[0-9a-f]{64}$` |
| `startsTest` | `false` | yes | none |  |
| `destination` | object | yes | none |  |
| `base` | string or `"new"` | yes | none |  |
| `baseSequence` | integer | no | none | maximum 9007199254740991 |
| `revision` | string | yes | none | pattern `^[0-9a-f]{64}$` |
| `fileCount` | integer | no | none | minimum 0; maximum 9007199254740991 |
| `bytes` | integer | no | none | minimum 0; maximum 9007199254740991 |
| `environmentCount` | integer | no | none | minimum 0; maximum 9007199254740991 |
| `secretCount` | integer | no | none | minimum 0; maximum 9007199254740991 |
| `localReferenceCount` | integer | no | none | minimum 0; maximum 9007199254740991 |
| `added` | integer | no | none | minimum 0; maximum 9007199254740991 |
| `removed` | integer | no | none | minimum 0; maximum 9007199254740991 |
| `changed` | integer | no | none | minimum 0; maximum 9007199254740991 |
| `unchanged` | boolean | no | none |  |
| `digest` | string | no | none | pattern `^[0-9a-f]{64}$` |
| `transactions` | integer | no | none | minimum 0; maximum 9007199254740991 |
| `steps` | integer | no | none | minimum 0; maximum 9007199254740991 |
| `requests` | integer | no | none | minimum 0; maximum 9007199254740991 |
| `provenance` | `"external"` | no | none |  |
| `trusted` | `false` | no | none |  |
| `previewId` | string | no | none | pattern `^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$` |
| `expiry` | `"1day"` or `"2weeks"` or `"1month"` or `"1year"` | no | none |  |
| `entries` | integer | no | none | minimum 0; maximum 9007199254740991 |
| `url` | string | no | none |  |
| `expiresAt` | string | no | none |  |
| `consoleUrl` | string | no | none |  |

Changes:

- 1.0.0: Initial version of the opt-in cloud transfer tool output.
- 1.1.0: Share, claim and add evidence to stored reports with schemaVersion 1.1.0. Migrating from 1.0.0: no declared field was removed, newly required or retyped.

## `mcp-cloud-review-input`

Version 1.4.0, owner miniperf. Unknown fields are rejected.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `schemaVersion` | `"1.0.0"` or `"1.1.0"` or `"1.2.0"` or `"1.3.0"` or `"1.4.0"` | yes | none |  |
| `testId` | string | yes | none | pattern `^tst-[a-f0-9]{10}$` |

Changes:

- 1.0.0: Initial version of the opt-in cloud transfer tool input.
- 1.1.0: Review fixed MCP resource approval with schemaVersion 1.1.0. Migrating from 1.0.0: no declared field was removed, newly required or retyped.
- 1.2.0: Include inspected resource names, versions, tunnel aliases and call sites with schemaVersion 1.2.0. Migrating from 1.1.0: check the value of `schemaVersion`.
- 1.3.0: Inspect ordered load regions, worker counts and weights with schemaVersion 1.3.0. Migrating from 1.2.0: no declared field was removed, newly required or retyped.
- 1.4.0: Inspect the decision grant, control count, driver, demand and synchronized start with schemaVersion 1.4.0. Migrating from 1.3.0: no declared field was removed, newly required or retyped.

## `mcp-cloud-review-output`

Version 1.4.0, owner miniperf. Unknown fields are rejected.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `schemaVersion` | `"1.0.0"` or `"1.1.0"` or `"1.2.0"` or `"1.3.0"` or `"1.4.0"` | yes | none |  |
| `startsTest` | `false` | yes | none |  |
| `testId` | string | yes | none | pattern `^tst-[a-f0-9]{10}$` |
| `name` | string | yes | none | pattern `^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$` |
| `revision` | string | yes | none | pattern `^[0-9a-f]{64}$` |
| `users` | integer | yes | none | minimum 1; maximum 10000 |
| `estimatedVuHours` | number | yes | none | minimum 0 |
| `browsers` | array of `"chrome"` or `"chromium"` or `"firefox"` or `"webkit"` or `"edge"` | yes | none |  |
| `placement` | object | yes | none |  |
| `bindingNames` | object | yes | none |  |
| `runtime` | object | no | none |  |
| `resourceSha256` | string | no | none | pattern `^[0-9a-f]{64}$` |
| `resourceReads` | array of object | no | none |  |
| `controls` | object | no | none |  |
| `decisionGrant` | object | no | none |  |
| `syncStartRequired` | boolean | no | none |  |

Changes:

- 1.0.0: Initial version of the opt-in cloud transfer tool output.
- 1.1.0: Review fixed MCP resource approval with schemaVersion 1.1.0. Migrating from 1.0.0: no declared field was removed, newly required or retyped.
- 1.2.0: Include inspected resource names, versions, tunnel aliases and call sites with schemaVersion 1.2.0. Migrating from 1.1.0: check the value of `schemaVersion`.
- 1.3.0: Inspect ordered load regions, worker counts and weights with schemaVersion 1.3.0. Migrating from 1.2.0: no declared field was removed, newly required or retyped.
- 1.4.0: Inspect the decision grant, control count, driver, demand and synchronized start with schemaVersion 1.4.0. Migrating from 1.3.0: no declared field was removed, newly required or retyped.

## `mcp-cloud-run-input`

Version 1.0.0, owner miniperf. Unknown fields are rejected.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `schemaVersion` | `"1.0.0"` | yes | none |  |
| `path` | string | yes | none | pattern `^[a-zA-Z0-9_@./ -]+$`; min length 1; max length 512 |
| `key` | string | yes | none | pattern `^[A-Za-z0-9_-]{8,128}$` |
| `apply` | `true` | yes | none |  |

Changes:

- 1.0.0: Initial version of the opt-in cloud transfer tool input.

## `mcp-cloud-run-output`

Version 1.0.0, owner miniperf. Unknown fields are rejected.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `schemaVersion` | `"1.0.0"` | yes | none |  |
| `startsTest` | boolean | yes | none |  |
| `replayed` | boolean | yes | none |  |
| `runId` | string | yes | none | pattern `^run-[a-f0-9]{10}$` |
| `status` | string | yes | none | pattern `^[a-z_]{1,48}$` |
| `reportUrl` | string | yes | none | pattern `^https?:\/\/[^/?#@\s]+\/runs\/run-[a-f0-9]{10}$` |

Changes:

- 1.0.0: Initial version of the opt-in cloud transfer tool output.

## `mcp-cloud-sources-input`

Version 1.0.0, owner miniperf. Unknown fields are rejected.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `schemaVersion` | `"1.0.0"` | yes | none |  |

Changes:

- 1.0.0: Initial version of the opt-in cloud transfer tool input.

## `mcp-cloud-sources-output`

Version 1.0.0, owner miniperf. Unknown fields are rejected.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `sources` | array of object | yes | none |  |
| `schemaVersion` | `"1.0.0"` | yes | none |  |
| `startsTest` | `false` | yes | none |  |

Changes:

- 1.0.0: Initial version of the opt-in cloud transfer tool output.

## `mcp-cloud-status-input`

Version 1.1.0, owner miniperf. Unknown fields are rejected.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `schemaVersion` | `"1.0.0"` or `"1.1.0"` | yes | none |  |
| `path` | string | yes | none | pattern `^[a-zA-Z0-9_@./ -]+$`; min length 1; max length 512 |
| `key` | string | yes | none | pattern `^[A-Za-z0-9_-]{8,128}$` |

Changes:

- 1.0.0: Initial version of the opt-in cloud transfer tool input.
- 1.1.0: Opt in to the managed load capture decision with schemaVersion 1.1.0. Migrating from 1.0.0: no declared field was removed, newly required or retyped.

## `mcp-cloud-status-output`

Version 1.1.0, owner miniperf. Unknown fields are rejected.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `schemaVersion` | `"1.0.0"` or `"1.1.0"` | yes | none |  |
| `startsTest` | `false` | yes | none |  |
| `receipt` | object or object | yes | none |  |
| `miniPerfCaptureStatus` | `"enabled"` or `"disabled"` or `"image_unavailable"` or `"unknown"` | no | none |  |

Changes:

- 1.0.0: Initial version of the opt-in cloud transfer tool output.
- 1.1.0: Opt in to the managed load capture decision with schemaVersion 1.1.0. Migrating from 1.0.0: no declared field was removed, newly required or retyped.

## `mcp-free-runtime-allowance-input`

Version 1.0.0, owner miniperf. Unknown fields are rejected.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `schemaVersion` | `"1.0.0"` | yes | none |  |

Changes:

- 1.0.0: Initial version of the opt-in local operator tool input.

## `mcp-free-runtime-allowance-output`

Version 1.0.0, owner miniperf. Unknown fields are rejected.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `schemaVersion` | `"1.0.0"` | yes | none |  |
| `startsTest` | `false` | yes | none |  |
| `code` | `"available"` or `"exhausted"` | yes | none |  |
| `freeRemaining` | integer | yes | none | minimum 0; maximum 9007199254740991 |
| `remaining` | `30` | yes | none |  |
| `resetAt` | string | yes | none | pattern `^(?:(?:\d\d[2468][048]\|\d\d[13579][26]\|\d\d0[48]\|[02468][048]00\|[13579][26]00)-02-29\|\d{4}-(?:(?:0[13578]\|1[02])-(?:0[1-9]\|[12]\d\|3[01])\|(?:0[469]\|11)-(?:0[1-9]\|[12]\d\|30)\|(?:02)-(?:0[1-9]\|1\d\|2[0-8])))T(?:(?:[01]\d\|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z))$` |

Changes:

- 1.0.0: Initial version of the opt-in local operator tool output.

## `mcp-import`

Version 1.0.0, owner miniperf. Extra fields are allowed.

This schema has no fixed top-level fields; see `schemas/catalog.json`.

Changes:

- 1.0.0: Initial version of the project import-mcp --json output.

## `mcp-journey-ai-debug-control-input`

Version 1.0.0, owner miniperf. Unknown fields are rejected.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `schemaVersion` | `"1.0.0"` | yes | none |  |
| `sessionId` | string | yes | none | pattern `^[0-9a-f-]{36}$` |
| `revision` | integer | yes | none | maximum 9007199254740991 |
| `command` | `"step"` or `"resume"` or `"pause"` or `"cancel"` | yes | none |  |

Changes:

- 1.0.0: Initial version of the opt-in local operator tool input.

## `mcp-journey-ai-debug-control-output`

Version 1.0.0, owner miniperf. Unknown fields are rejected.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `schemaVersion` | `"1.0.0"` | yes | none |  |
| `sessionId` | string | yes | none | pattern `^[0-9a-f-]{36}$` |
| `revision` | integer | yes | none | maximum 9007199254740991 |
| `state` | `"paused"` or `"running"` or `"pausing"` or `"cancelled"` or `"failed"` or `"passed"` or `"expired"` | yes | none |  |
| `step` | integer | yes | none | maximum 9007199254740991 |
| `total` | integer | yes | none | maximum 9007199254740991 |
| `action` | `"request"` or `"go"` or `"click"` or `"assertText"` or `"storeText"` or `"ai"` | yes | none |  |
| `matches` | integer | no | none | minimum 0; maximum 9007199254740991 |
| `variables` | array of object | yes | none |  |
| `samples` | array of object | yes | none |  |
| `receipts` | array of object | yes | none |  |

Changes:

- 1.0.0: Initial version of the opt-in local operator tool output.

## `mcp-journey-ai-debug-start-input`

Version 1.0.0, owner miniperf. Unknown fields are rejected.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `schemaVersion` | `"1.0.0"` | yes | none |  |
| `path` | string | yes | none | pattern `^[a-zA-Z0-9_@./ -]+\.ya?ml$`; max length 512 |

Changes:

- 1.0.0: Initial version of the opt-in local operator tool input.

## `mcp-journey-ai-debug-start-output`

Version 1.0.0, owner miniperf. Unknown fields are rejected.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `schemaVersion` | `"1.0.0"` | yes | none |  |
| `sessionId` | string | yes | none | pattern `^[0-9a-f-]{36}$` |
| `revision` | integer | yes | none | maximum 9007199254740991 |
| `state` | `"paused"` or `"running"` or `"pausing"` or `"cancelled"` or `"failed"` or `"passed"` or `"expired"` | yes | none |  |
| `step` | integer | yes | none | maximum 9007199254740991 |
| `total` | integer | yes | none | maximum 9007199254740991 |
| `action` | `"request"` or `"go"` or `"click"` or `"assertText"` or `"storeText"` or `"ai"` | yes | none |  |
| `matches` | integer | no | none | minimum 0; maximum 9007199254740991 |
| `variables` | array of object | yes | none |  |
| `samples` | array of object | yes | none |  |
| `receipts` | array of object | yes | none |  |

Changes:

- 1.0.0: Initial version of the opt-in local operator tool output.

## `mcp-journey-ai-debug-status-input`

Version 1.0.0, owner miniperf. Unknown fields are rejected.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `schemaVersion` | `"1.0.0"` | yes | none |  |
| `sessionId` | string | yes | none | pattern `^[0-9a-f-]{36}$` |

Changes:

- 1.0.0: Initial version of the opt-in local operator tool input.

## `mcp-journey-ai-debug-status-output`

Version 1.0.0, owner miniperf. Unknown fields are rejected.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `schemaVersion` | `"1.0.0"` | yes | none |  |
| `sessionId` | string | yes | none | pattern `^[0-9a-f-]{36}$` |
| `revision` | integer | yes | none | maximum 9007199254740991 |
| `state` | `"paused"` or `"running"` or `"pausing"` or `"cancelled"` or `"failed"` or `"passed"` or `"expired"` | yes | none |  |
| `step` | integer | yes | none | maximum 9007199254740991 |
| `total` | integer | yes | none | maximum 9007199254740991 |
| `action` | `"request"` or `"go"` or `"click"` or `"assertText"` or `"storeText"` or `"ai"` | yes | none |  |
| `matches` | integer | no | none | minimum 0; maximum 9007199254740991 |
| `variables` | array of object | yes | none |  |
| `samples` | array of object | yes | none |  |
| `receipts` | array of object | yes | none |  |

Changes:

- 1.0.0: Initial version of the opt-in local operator tool output.

## `mcp-journey-debug-control-input`

Version 1.0.0, owner miniperf. Unknown fields are rejected.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `schemaVersion` | `"1.0.0"` | yes | none |  |
| `sessionId` | string | yes | none | pattern `^[0-9a-f-]{36}$` |
| `revision` | integer | yes | none | maximum 9007199254740991 |
| `command` | `"step"` or `"resume"` or `"pause"` or `"cancel"` | yes | none |  |

Changes:

- 1.0.0: Initial version of the opt-in browser debug tool input.

## `mcp-journey-debug-control-output`

Version 1.0.0, owner miniperf. Unknown fields are rejected.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `schemaVersion` | `"1.0.0"` | yes | none |  |
| `sessionId` | string | yes | none | pattern `^[0-9a-f-]{36}$` |
| `revision` | integer | yes | none | maximum 9007199254740991 |
| `state` | `"paused"` or `"running"` or `"pausing"` or `"cancelled"` or `"failed"` or `"passed"` or `"expired"` | yes | none |  |
| `step` | integer | yes | none | maximum 9007199254740991 |
| `total` | integer | yes | none | maximum 9007199254740991 |
| `action` | `"request"` or `"go"` or `"click"` or `"assertText"` or `"storeText"` | yes | none |  |
| `matches` | integer | no | none | minimum 0; maximum 9007199254740991 |
| `variables` | array of object | yes | none |  |
| `samples` | array of object | yes | none |  |

Changes:

- 1.0.0: Initial version of the opt-in browser debug tool output.

## `mcp-journey-debug-snapshot-input`

Version 1.0.0, owner miniperf. Unknown fields are rejected.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `schemaVersion` | `"1.0.0"` | yes | none |  |
| `sessionId` | string | yes | none | pattern `^[0-9a-f-]{36}$` |
| `revision` | integer | yes | none | maximum 9007199254740991 |

Changes:

- 1.0.0: Initial version of the opt-in browser debug tool input.

## `mcp-journey-debug-snapshot-output`

Version 1.0.0, owner miniperf. Unknown fields are rejected.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `schemaVersion` | `"1.0.0"` | yes | none |  |
| `sessionId` | string | yes | none | pattern `^[0-9a-f-]{36}$` |
| `revision` | integer | yes | none | maximum 9007199254740991 |
| `step` | integer | yes | none | maximum 9007199254740991 |
| `truncated` | boolean | yes | none |  |
| `nodes` | array of object | yes | none |  |

Changes:

- 1.0.0: Initial version of the opt-in browser debug tool output.

## `mcp-journey-debug-start-input`

Version 1.0.0, owner miniperf. Unknown fields are rejected.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `schemaVersion` | `"1.0.0"` | yes | none |  |
| `path` | string | yes | none | pattern `^[a-zA-Z0-9_@./ -]+\.ya?ml$`; max length 512 |

Changes:

- 1.0.0: Initial version of the opt-in browser debug tool input.

## `mcp-journey-debug-start-output`

Version 1.0.0, owner miniperf. Unknown fields are rejected.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `schemaVersion` | `"1.0.0"` | yes | none |  |
| `sessionId` | string | yes | none | pattern `^[0-9a-f-]{36}$` |
| `revision` | integer | yes | none | maximum 9007199254740991 |
| `state` | `"paused"` or `"running"` or `"pausing"` or `"cancelled"` or `"failed"` or `"passed"` or `"expired"` | yes | none |  |
| `step` | integer | yes | none | maximum 9007199254740991 |
| `total` | integer | yes | none | maximum 9007199254740991 |
| `action` | `"request"` or `"go"` or `"click"` or `"assertText"` or `"storeText"` | yes | none |  |
| `matches` | integer | no | none | minimum 0; maximum 9007199254740991 |
| `variables` | array of object | yes | none |  |
| `samples` | array of object | yes | none |  |

Changes:

- 1.0.0: Initial version of the opt-in browser debug tool output.

## `mcp-journey-debug-status-input`

Version 1.0.0, owner miniperf. Unknown fields are rejected.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `schemaVersion` | `"1.0.0"` | yes | none |  |
| `sessionId` | string | yes | none | pattern `^[0-9a-f-]{36}$` |

Changes:

- 1.0.0: Initial version of the opt-in browser debug tool input.

## `mcp-journey-debug-status-output`

Version 1.0.0, owner miniperf. Unknown fields are rejected.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `schemaVersion` | `"1.0.0"` | yes | none |  |
| `sessionId` | string | yes | none | pattern `^[0-9a-f-]{36}$` |
| `revision` | integer | yes | none | maximum 9007199254740991 |
| `state` | `"paused"` or `"running"` or `"pausing"` or `"cancelled"` or `"failed"` or `"passed"` or `"expired"` | yes | none |  |
| `step` | integer | yes | none | maximum 9007199254740991 |
| `total` | integer | yes | none | maximum 9007199254740991 |
| `action` | `"request"` or `"go"` or `"click"` or `"assertText"` or `"storeText"` | yes | none |  |
| `matches` | integer | no | none | minimum 0; maximum 9007199254740991 |
| `variables` | array of object | yes | none |  |
| `samples` | array of object | yes | none |  |

Changes:

- 1.0.0: Initial version of the opt-in browser debug tool output.

## `mcp-read-tool`

Version 1.0.0, owner miniperf-sdk. Extra fields are allowed.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `schemaVersion` | `"1.0.0"` | yes | none |  |
| `source` | `"results"` or `"diagnostics"` | yes | none |  |
| `description` | string | yes | none | min length 1; max length 1024 |
| `inputSchema` | object | yes | none |  |

Changes:

- 1.0.0: Initial read-only tool metadata and scalar option schemas

## `mcp-run-cancel-input`

Version 1.0.0, owner miniperf. Unknown fields are rejected.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `schemaVersion` | `"1.0.0"` | yes | none |  |
| `runId` | string | yes | none | min length 1; max length 128 |
| `planDigest` | string | yes | none | pattern `^sha256:[0-9a-f]{64}$` |
| `actorId` | string | yes | none | min length 1; max length 128 |
| `registrationId` | string | yes | none | min length 1; max length 128 |
| `expectedRevision` | integer | yes | none | minimum 0; maximum 9007199254740991 |

Changes:

- 1.0.0: Initial version of the opt-in local operator tool input.

## `mcp-run-cancel-output`

Version 1.0.0, owner miniperf. Unknown fields are rejected.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `schemaVersion` | `"1.0.0"` | yes | none |  |
| `runId` | string | yes | none | min length 1; max length 128 |
| `planDigest` | string | yes | none | pattern `^sha256:[0-9a-f]{64}$` |
| `receipt` | object | yes | none |  |

Changes:

- 1.0.0: Initial version of the opt-in local operator tool output.

## `mcp-run-control-input`

Version 1.0.0, owner miniperf. Unknown fields are rejected.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `schemaVersion` | `"1.0.0"` | yes | none |  |
| `runId` | string | yes | none | min length 1; max length 128 |
| `planDigest` | string | yes | none | pattern `^sha256:[0-9a-f]{64}$` |
| `actorId` | string | yes | none | min length 1; max length 128 |
| `registrationId` | string | yes | none | min length 1; max length 128 |
| `expectedRevision` | integer | yes | none | minimum 0; maximum 9007199254740991 |
| `target` | integer | yes | none | maximum 9007199254740991 |

Changes:

- 1.0.0: Initial version of the opt-in local operator tool input.

## `mcp-run-control-output`

Version 1.0.0, owner miniperf. Unknown fields are rejected.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `schemaVersion` | `"1.0.0"` | yes | none |  |
| `runId` | string | yes | none | min length 1; max length 128 |
| `planDigest` | string | yes | none | pattern `^sha256:[0-9a-f]{64}$` |
| `receipt` | object | yes | none |  |

Changes:

- 1.0.0: Initial version of the opt-in local operator tool output.

## `mcp-run-review-input`

Version 1.0.0, owner miniperf. Unknown fields are rejected.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `schemaVersion` | `"1.0.0"` | yes | none |  |
| `path` | string | yes | none | min length 1; max length 1024 |

Changes:

- 1.0.0: Initial version of the opt-in local operator tool input.

## `mcp-run-review-output`

Version 1.0.0, owner miniperf. Unknown fields are rejected.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `schemaVersion` | `"1.0.0"` | yes | none |  |
| `reviewId` | string | yes | none | min length 1; max length 128 |
| `plan` | object | yes | none |  |
| `maxChanges` | integer | yes | none | minimum 0; maximum 9007199254740991 |

Changes:

- 1.0.0: Initial version of the opt-in local operator tool output.

## `mcp-run-start-input`

Version 1.0.0, owner miniperf. Unknown fields are rejected.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `schemaVersion` | `"1.0.0"` | yes | none |  |
| `reviewId` | string | yes | none | min length 1; max length 128 |
| `planDigest` | string | yes | none | pattern `^sha256:[0-9a-f]{64}$` |

Changes:

- 1.0.0: Initial version of the opt-in local operator tool input.

## `mcp-run-start-output`

Version 1.0.0, owner miniperf. Unknown fields are rejected.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `schemaVersion` | `"1.0.0"` | yes | none |  |
| `runId` | string | yes | none | min length 1; max length 128 |
| `planDigest` | string | yes | none | pattern `^sha256:[0-9a-f]{64}$` |
| `state` | `"running"` or `"exited"` | yes | none |  |
| `exitCode` | integer or null | yes | none |  |
| `signal` | string or null | yes | none |  |
| `actor` | object or null | yes | none |  |
| `observationError` | string | no | none |  |
| `remainingChanges` | integer | yes | none | minimum 0; maximum 9007199254740991 |

Changes:

- 1.0.0: Initial version of the opt-in local operator tool output.

## `mcp-run-status-input`

Version 1.0.0, owner miniperf. Unknown fields are rejected.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `schemaVersion` | `"1.0.0"` | yes | none |  |
| `runId` | string | yes | none | min length 1; max length 128 |
| `planDigest` | string | yes | none | pattern `^sha256:[0-9a-f]{64}$` |

Changes:

- 1.0.0: Initial version of the opt-in local operator tool input.

## `mcp-run-status-output`

Version 1.0.0, owner miniperf. Unknown fields are rejected.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `schemaVersion` | `"1.0.0"` | yes | none |  |
| `runId` | string | yes | none | min length 1; max length 128 |
| `planDigest` | string | yes | none | pattern `^sha256:[0-9a-f]{64}$` |
| `state` | `"running"` or `"exited"` | yes | none |  |
| `exitCode` | integer or null | yes | none |  |
| `signal` | string or null | yes | none |  |
| `actor` | object or null | yes | none |  |
| `observationError` | string | no | none |  |
| `remainingChanges` | integer | yes | none | minimum 0; maximum 9007199254740991 |

Changes:

- 1.0.0: Initial version of the opt-in local operator tool output.

## `monitor-recording`

Version 1.2.0, owner miniperf. Unknown fields are rejected.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `version` | `1` | yes | none |  |
| `endMs` | integer | yes | none | minimum 0 |
| `services` | array of object | yes | none |  |
| `events` | array of object or object | yes | none |  |

Changes:

- 1.0.0: Initial version 1 recording of monitoring checks and samples.
- 1.1.0: Add optional gap reason, which recordings already carried. Migrating from 1.0.0: no declared field was removed, newly required or retyped.
- 1.2.0: Add the clock-skew gap reason for readings stamped ahead of the polling worker. Migrating from 1.1.0: no declared field was removed, newly required or retyped.

## `native-control-registration`

Version 1.1.0, owner miniperf-sdk. Extra fields are allowed.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `capabilities` | array of object | yes | none |  |

Changes:

- 1.0.0: Initial capability declaration
- 1.1.0: Add optional direction restriction Migrating from 1.0.0: no declared field was removed, newly required or retyped.

## `panel-selection`

Version 1.0.0, owner miniperf-sdk. Unknown fields are rejected.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `schemaVersion` | `"1.0.0"` | yes | none |  |
| `scenarioId` | string | no | none |  |
| `sampleKind` | `"transaction"` or `"step"` or `"request"` | yes | none |  |
| `outcome` | `"all"` or `"passed"` or `"failed_error_code"` or `"failed_assertion"` | yes | none |  |
| `window` | `"run"` or `"latest"` or `"last30s"` or integer | yes | none |  |
| `fromMs` | integer | no | none |  |
| `toMs` | integer | no | none |  |
| `count` | integer or null | yes | none | minimum 0 |
| `knownFailures` | integer or null | yes | none | minimum 0 |
| `p95Ms` | number or null | yes | none | minimum 0 |
| `p99Ms` | number or null | yes | none | minimum 0 |

Changes:

- 1.0.0: Initial versioned terminal selection with filtered counts and HDR percentiles

## `plugin-manifest`

Version 1.1.0, owner miniperf-sdk. Extra fields are allowed.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `id` | string | yes | none |  |
| `packageVersion` | string | yes | none |  |
| `sdkVersion` | string | yes | none |  |
| `configSchema` | object | yes | none |  |
| `hooks` | array of string | yes | none |  |
| `sampleKinds` | array of string | yes | none |  |
| `controls` | array of string | yes | none |  |
| `capabilities` | array of string | yes | none |  |
| `optionalCapabilities` | array of string | no | none |  |

Changes:

- 1.0.0: Initial SDK contract
- 1.1.0: Add optional optionalCapabilities: host capabilities a plugin can run without, negotiated at load instead of refusing the plugin. Migrating from 1.0.0: no declared field was removed, newly required or retyped.

## `plugin-registry-index`

Version 1.0.0, owner miniperf. Unknown fields are rejected.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `schemaVersion` | `"1.0.0"` | yes | none |  |
| `generated` | string | yes | none |  |
| `plugins` | array of object | yes | none |  |

Changes:

- 1.0.0: Initial curated plugin registry index: a finding aid, not a trust boundary.

## `portable-capture`

Version 1.0.0, owner miniperf. Extra fields are allowed.

This schema has no fixed top-level fields; see `schemas/catalog.json`.

Changes:

- 1.0.0: Initial version 1. A capture file is NDJSON: a header line {"format":"miniperf-capture","version":1}, then one sample per line.

## `project-bundle-diff`

Version 1.0.0, owner miniperf. Extra fields are allowed.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `local` | string | yes | none | pattern `^[a-f0-9]{64}$` |
| `bundle` | string | yes | none | pattern `^[a-f0-9]{64}$` |
| `added` | array of any | yes | none |  |
| `removed` | array of any | yes | none |  |
| `changed` | array of any | yes | none |  |
| `bindings` | object | yes | none |  |

Changes:

- 1.0.0: Initial version of the project diff --json output.

## `project-bundle-summary`

Version 1.0.0, owner miniperf. Extra fields are allowed.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `version` | integer | yes | none | minimum 1 |
| `entry` | string | yes | none |  |
| `bindings` | object | yes | none |  |
| `assets` | array of object | yes | none |  |
| `revision` | string | yes | none | pattern `^[a-f0-9]{64}$` |

Changes:

- 1.0.0: Initial version of the project pack, inspect and unpack --json output.

## `project-flow-fetch`

Version 1.0.0, owner miniperf. Extra fields are allowed.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `scenario` | string | yes | none |  |
| `acquired` | integer | yes | none | minimum 0 |
| `files` | array of object | yes | none |  |
| `updates` | array of object | no | none |  |

Changes:

- 1.0.0: Initial version of the project fetch-flows --json output.

## `project-flow-pin`

Version 1.0.0, owner miniperf. Extra fields are allowed.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `scenario` | string | yes | none |  |
| `snapshot` | string | yes | none | pattern `^[a-f0-9]{64}$` |
| `revision` | string | yes | none | pattern `^[a-f0-9]{64}$` |
| `added` | array of string | yes | none |  |
| `removed` | array of string | yes | none |  |
| `changed` | array of string | yes | none |  |
| `sources` | array of object | no | none |  |

Changes:

- 1.0.0: Initial version of the project pin-flows --json output.

## `project-flow-rewrite`

Version 1.0.0, owner miniperf. Extra fields are allowed.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `scenario` | string | yes | none |  |
| `revision` | string | yes | none | pattern `^[a-f0-9]{64}$` |
| `step` | string | no | none |  |
| `flow` | string | no | none |  |
| `steps` | integer | no | none | minimum 0 |

Changes:

- 1.0.0: Initial version of the project flow-detach --json output.

## `project-flow-suggest`

Version 1.0.0, owner miniperf. Extra fields are allowed.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `scenario` | string | yes | none |  |
| `suggestions` | array of object | yes | none |  |

Changes:

- 1.0.0: Initial version of the project flow-suggest --json output.

## `result-manifest`

Version 1.0.0, owner miniperf. Unknown fields are rejected.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `version` | `1` | yes | none |  |
| `format` | string | no | none |  |
| `shards` | array of any or any or any | yes | none |  |

Changes:

- 1.0.0: Initial version 1 manifest of worker reports.

## `run-error`

Version 1.0.0, owner miniperf. Unknown fields are rejected.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `schemaVersion` | `"1.0.0"` | yes | none |  |
| `error` | string | yes | none |  |

Changes:

- 1.0.0: Initial version of the failure object a --json run prints on stdout.

## `run-summary`

Version 1.0.0, owner miniperf. Unknown fields are rejected.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `schemaVersion` | `"1.0.0"` | yes | none |  |
| `project` | string | yes | none |  |
| `target` | string | no | none |  |
| `users` | integer | no | none | minimum 0 |
| `startedAt` | string | yes | none |  |
| `durationMs` | integer | yes | none | minimum 0 |
| `criteria` | array of object | yes | none |  |
| `failures` | array of object | no | none |  |

Changes:

- 1.0.0: Initial summary of a local run: criteria rows and failed steps without values from responses.

## `sample-event`

Version 1.0.0, owner miniperf-sdk. Extra fields are allowed.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `kind` | string | yes | none |  |
| `timestamp` | number | yes | none |  |

Changes:

- 1.0.0: Initial SDK contract

## `saved-run-record`

Version 1.0.0, owner miniperf. Extra fields are allowed.

This schema has no fixed top-level fields; see `schemas/catalog.json`.

Changes:

- 1.0.0: Bind the finalized CLI verdict to a local invocation and its retained result streams.

## `scenario-error`

Version 1.2.0, owner miniperf. Extra fields are allowed.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `schema_version` | `1` | yes | none |  |
| `scenario_id` | string | yes | none |  |
| `scenario_ref` | string | yes | none |  |
| `executor` | string | no | none |  |
| `timestamp` | number or string | yes | none |  |
| `label` | string | no | none |  |
| `source_kind` | `"error"` | yes | none |  |
| `aggregation` | `"1s"` | yes | none |  |
| `sample_count` | number | yes | none |  |
| `runner_id` | string or null | no | none | Recorded source runner identity. Absent or null denotes unpartitioned history. |
| `sample_kind` | `"transaction"` or `"step"` or `"request"` | no | none | Measured sample tier. Historical errors without a tier use the transaction view. |
| `step_label` | string | no | none | Native step dimension. Empty or absent denotes no step. |

Changes:

- 1.0.0: Initial numeric v1 scenario result
- 1.1.0: Document optional runner_id on local mixed-source results. Numeric wire discriminator remains 1. Migrating from 1.0.0: no declared field was removed, newly required or retyped.
- 1.2.0: Document the native tier and step dimension on measured error frequencies. Migrating from 1.1.0: no declared field was removed, newly required or retyped.

## `scenario-kpi`

Version 1.6.0, owner miniperf. Extra fields are allowed.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `schema_version` | `1` | yes | none |  |
| `scenario_id` | string | yes | none |  |
| `scenario_ref` | string | yes | none |  |
| `executor` | string | yes | none |  |
| `timestamp` | number or string | yes | none |  |
| `label` | string | no | none |  |
| `source_kind` | `"kpi"` | yes | none |  |
| `sample_kind` | `"transaction"` or `"step"` or `"request"` | no | none |  |
| `outcome` | `"all"` or `"passed"` or `"failed_error_code"` or `"failed_assertion"` or `null` or `""` | no | none |  |
| `count` | number | no | none |  |
| `rt_hist` | object | no | none |  |
| `sum_rt_ms` | number | no | none |  |
| `sumsq_rt_ms` | number | no | none |  |
| `min_rt_ms` | number | no | none |  |
| `max_rt_ms` | number | no | none |  |
| `outcome_segments` | array of object | no | none | Measured subsets of a blended bucket with complete verdict counts and incomplete classification. |
| `runner_id` | string or null | no | none | Recorded source runner identity. Absent or null denotes unpartitioned history. |
| `avg_ct` | number or null | no | none | minimum 0 |
| `avg_lt` | number or null | no | none | minimum 0 |
| `bytes` | number or null | no | none | minimum 0 |
| `elapsed` | number or null | no | none | minimum 0 |
| `Latency` | number or null | no | none | minimum 0 |
| `Connect` | number or null | no | none | minimum 0 |
| `concurrency` | number or null | no | none | minimum 0 |
| `allThreads` | number or null | no | none | minimum 0 |
| `grpThreads` | number or null | no | none | minimum 0 |
| `concurrency_partitions` | array of object | no | none | Present only with complete sample coverage. Sum each runner and producer’s highest reading of its newest second. The two thread facets alias the total. |
| `response_code_counts` | object | no | none | Native response code frequencies covering every observation in this population. Keys are opaque native strings. |
| `latency_count` | integer | no | none | Number of samples behind avg_lt, present when some samples have no latency. Weigh avg_lt by it, and by count when absent.; minimum 1 |

Changes:

- 1.0.0: Initial numeric v1 scenario result
- 1.1.0: Add optional measured outcome_segments on the saved blended row. Managed transport keeps its v1 outcome rows. Migrating from 1.0.0: no declared field was removed, newly required or retyped.
- 1.2.0: Document optional runner_id on local mixed-source results. Numeric wire discriminator remains 1. Migrating from 1.1.0: no declared field was removed, newly required or retyped.
- 1.3.0: Document optional measured avg_ct and avg_lt in seconds and total received bytes on complete populations. Migrating from 1.2.0: no declared field was removed, newly required or retyped.
- 1.4.0: Add optional measured millisecond and thread facets and concurrency partitions for lossless rollups. Migrating from 1.3.0: no declared field was removed, newly required or retyped.
- 1.5.0: Add optional complete native response-code frequencies to measured populations and outcomes. Migrating from 1.4.0: no declared field was removed, newly required or retyped.
- 1.6.0: Add the optional number of samples behind avg_lt. A concurrency partition carries the highest reading of its second. Migrating from 1.5.0: no declared field was removed, newly required or retyped.

## `scenario-kpi-untimed`

Version 1.0.0, owner miniperf. Extra fields are allowed.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `schema_version` | `1` | yes | none |  |
| `source_kind` | `"kpi_timing_unavailable"` | yes | none |  |
| `timestamp` | integer | yes | none | minimum 0 |
| `scenario_id` | string | yes | none |  |
| `scenario_ref` | string | yes | none |  |
| `executor` | string | yes | none |  |
| `label` | string | yes | none |  |
| `sample_kind` | `"transaction"` or `"step"` or `"request"` | yes | none |  |
| `step_label` | string | yes | none |  |
| `outcome` | `"passed"` or `"failed_error_code"` or `"failed_assertion"` or `"unclassified"` | yes | none |  |
| `count` | integer | yes | none | minimum 1 |
| `timed_count` | integer | yes | none | minimum 0 |
| `known_failures` | integer | yes | none | minimum 0 |
| `timed_sum_rt_ms` | number | no | none |  |
| `timed_sumsq_rt_ms` | number | no | none |  |
| `timed_min_rt_ms` | number | no | none |  |
| `timed_max_rt_ms` | number | no | none |  |
| `timed_rt_hist` | object | no | none |  |

Changes:

- 1.0.0: Initial separate sidecar for outcomes with unavailable duration

## `source-verdict`

Version 1.0.0, owner miniperf. Unknown fields are rejected.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `schema_version` | `"1.0.0"` | yes | none |  |
| `artifact_id` | string | yes | none | pattern `^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$` |
| `kind` | `"source"` | yes | none |  |
| `source_verdict` | object or object or object or object or object or object | yes | none |  |

Changes:

- 1.0.0: Initial version 1 record of the verdict a replayed run carried over from its source run.

## `tool-add`

Version 1.0.0, owner miniperf. Extra fields are allowed.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `schemaVersion` | `"1.0.0"` | yes | none |  |
| `written` | boolean | yes | none |  |
| `namespace` | string | yes | none |  |
| `declaration` | object | yes | none |  |
| `project` | string | yes | none |  |

Changes:

- 1.0.0: Initial version of the project tools add --json output.

## `tool-catalog`

Version 1.0.0, owner miniperf. Extra fields are allowed.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `connected` | boolean | yes | none |  |
| `tools` | array of object | yes | none |  |
| `server` | object | no | none |  |

Changes:

- 1.0.0: Initial version of the project tools --json output.

## `tool-try`

Version 1.0.0, owner miniperf. Extra fields are allowed.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `schemaVersion` | `"1.0.0"` | yes | none |  |
| `tool` | string | yes | none |  |
| `result` | any | yes | none |  |

Changes:

- 1.0.0: Initial version of the project tools try --json output.

## `vegeta-cohort-control-config`

Version 1.1.0, owner miniperf. Extra fields are allowed.

| Field | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `executor` | `"vegeta"` | yes | none |  |
| `scenario` | object | yes | none |  |
| `concurrency` | integer | no | none | minimum 1 |
| `hold-for` | string or number | no | none |  |
| `holdFor` | string or number | no | none |  |
| `iterations` | integer | yes | none | minimum 1; maximum 100000 |
| `throughput` | integer | yes | none | minimum 1; maximum 1000000 |
| `cohort-control` | object | no | none |  |
| `cohortControl` | object | no | none |  |

Changes:

- 1.0.0: Initial explicit control configuration
- 1.1.0: Allow camelCase and kebab-case in the MiniPerf control wrapper. Migrating from 1.0.0: no declared field was removed, newly required or retyped.
