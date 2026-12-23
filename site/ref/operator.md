# Inspect results, connect an agent and extend MiniPerf

Use these commands at the terminal. The value after a flag belongs to that flag. Use either one or two dashes on long options. Leave plugin arguments in the spelling required by the plugin.

## Inspect saved results

```sh
miniperf inspect books-results --plain --tier=transaction --filter=passed
miniperf inspect                    # the run that ended last from this folder
```

| Flag | Behavior |
| --- | --- |
| `--help`, `-h` | Print usage and exit. |
| `--json` | With `--formats` only, print the list as JSON. This is the default when piping the list. |
| `--formats` | List available result readers and import limits. Choose `--plain` or `--json`. |
| `--plain` | Print an append-only summary without taking over the terminal. |
| `--tier VALUE` | Select transaction (default), step or request. Accepts a separate value or an equals sign. |
| `--filter=VALUE` | Choose all (default), passed, failed_error_code or failed_assertion. Use an equals sign. |
| `--exclude-failed-transactions` | Select passed. Use only one filter. |
| `--show-evidence` | Include retained exchange details in plain output. Review sensitive content before sharing. |
| `--compare [DIR]` | Show the change per label from the run before, or from the run in `DIR`. |
| `--html FILE` | Write one offline report page. |
| `--force` | With `--html`, replace an existing file. |

## Serve MCP over stdio

```sh
miniperf mcp --workspace ./examples/api/journey
```

Start with read access. Check the [tool inputs and permissions](../../agent-skill/references/tools.md). Use `tools/list` to discover the actual tools after permissions and plugins are applied. The skill and tool descriptions are available at `miniperf://skill` and `miniperf://tools`.

| Flag | Grant or input |
| --- | --- |
| `--help`, `-h` | Print the invocation and exit. |
| `--http-port PORT`, `--http-token-env VARIABLE` | Serve Streamable HTTP on loopback instead of stdio. Supply both flags. Port 0 selects a free port. Pass the bearer token through the named environment variable. |
| `--workspace DIR` | Select the project root explicitly before allowing runs or cloud access. |
| `--plugin PACKAGE` | Load a trusted installed package. Repeat to add another. |
| `--allow-writes` | Permit workspace changes through write tools. |
| `--allow-evidence-details` | Expose retained exchange details to the client. |
| `--allow-local-run ORIGIN` | Allow execution against the selected local origin. |
| `--allow-http-ai ORIGIN MODEL` | With `--workspace` and `--allow-local-run`, expose `journey_http_ai_debug` for approved GETs and runtime assertions. Use a distinct `http://127.0.0.1:PORT` model origin. MiniPerf appends `/v1/chat/completions`. |
| `--allow-browser-debug ORIGIN` | Enable interactive debugging for one origin. |
| `--allow-browser-ai ORIGIN MODEL` | Set the inference origin and model for browser debugging. |
| `--allow-browser-scripts`, `--debug-asset /PATH` | Authorize page scripts and list each permitted asset path. |
| `--allow-free-check ORIGIN` | Expose `free_runtime_allowance` for one API host. The anonymous GET sends no project and creates no session. |
| `--allow-cloud` | Enable cloud tools for one explicit workspace and destination. |
| `--origin URL`, `--account ID`, `--project ID`, `--name NAME`, `--token-env VARIABLE` | Supply the entire cloud destination. Use the environment variable name for credentials. |
| `--allow-cloud-run DIGEST` | With `--allow-cloud`, offer `cloud_run` for one billable submission. Supply the CLI review digest and approve the load in the client form. |
| `--allow-cloud-cancel` | Also enable cancellation within that destination. |

## Author and diagnose

Start with a local file or result. A provider request starts with a preview. Review the destination, context and possible charges before sending anything.

| Operation | Input | Effect |
| --- | --- | --- |
| `assistant author` | `--file PATH` | Validate a project locally. Add `--content YAML` to preview a change. |
| `assistant diagnose` | `--results PATH` | Review a workspace KPI file locally. |
| `assistant explain` | `--results PATH` | Read the summary and explanation for the selected results. |

These options apply to local assistant operations. Result filters require `--results`. Use one spelling per filter.

| Flags | Meaning |
| --- | --- |
| `--file PATH`, `--content YAML` | With author, select a project and optionally supply the proposed content. |
| `--apply`, `--confirm`, `--base-digest SHA256` | To write the proposed content, supply all three with the reviewed base digest. |
| `--results PATH` | Read a workspace KPI file locally. |
| `--include-result-summary` or `--include-result-comparison` | With diagnose or explain, preview selected metrics or compare selected, all and passed counts and p95. Requires results and an explicit provider. Sending still needs approval. |
| `--tier NAME` or `--sample-kind NAME` | Select `transaction` (default), `request` or `step`. |
| `--filter VALUE` or `--outcome VALUE` | Select `all` (default), `passed`, `failed_assertion` or `failed_error_code`. |
| `--exclude-failed-transactions` | Shorthand for `--filter passed`. Omit other outcome filters. |
| `--scenario-id ID`, `--scenario-ref NAME`, `--executor NAME`, `--label LABEL`, `--step-label LABEL` | Require an exact match for each supplied value. |
| `--from-ms INCLUSIVE`, `--to-ms EXCLUSIVE` | Use nonnegative UTC epoch milliseconds aligned to whole seconds. |
| `--mode local` or `--mode byo`, `--endpoint URL`, `--model NAME` | Choose an inference destination. An HTTP provider needs an endpoint and model. The Anthropic adapter supplies its own default endpoint. Installed agents use their CLI login and reject endpoint and mode overrides. |
| `--plugin PACKAGE`, `--provider NAME` | Choose `anthropic`, `codex`, `claude`, `agy` or `cursor`, or supply a trusted plugin with its `namespace:id`. |
| `--prompt TEXT`, `--context TEXT` | A provider request needs a prompt. Context is optional. |
| `--describe TEXT` | With author only, replace `--prompt` with a description for a new YAML project. Review the generated target before use. |
| `--api-key-env NAME` | Name the variable holding the API key. Keep the key itself out of shell history. |
| `--send`, `--approve-digest SHA256` | To send the reviewed request, repeat it with both options. |

### miniperf assistant freeze

Deprecated: use `miniperf project freeze F --output D --revision R`, which replaces `--file F --output D --revision R --apply --confirm`.

| Flag | Meaning |
| --- | --- |
| `--file PATH` | Required. Preview a frozen copy of this project. |
| `--output DIR`, `--revision SHA256`, `--apply`, `--confirm` | Supply all four with the reviewed revision to create the copy. |

### miniperf assistant hosted

Both hosted operations preview by default. Keep the token itself out of command arguments.

| Flag | Meaning |
| --- | --- |
| `--origin HTTPS_ORIGIN` | Required MaxoPerf API origin. |
| `--token-env NAME` | Authenticated requests read `MAXOPERF_API_KEY` by default. Omit for a shared diagnosis. |
| `--send`, `--approve-digest SHA256` | Supply both after reviewing the preview to authorize the request. |

### miniperf assistant hosted author

| Flag | Meaning |
| --- | --- |
| `--account-id ID` | Required account for the selected test or project. |
| `--surface SURFACE` | Required. Choose `http-builder.request`, `http-builder.requests`, `load-profile.section`, `failure-criteria.section` or `browser-steps.classify`. With a test ID you can also use `schedule.cron` or `browser-steps.resolve-line`. |
| `--session-id UUID` | Required AI session identifier. |
| `--test-id ID` or `--project-id ID` | Supply exactly one context. |
| `--prompt TEXT` | Required authoring instructions, 1 to 2,000 characters after trimming spaces. |

### miniperf assistant hosted diagnose

| Flag | Meaning |
| --- | --- |
| `--run-id ID` | Select an authenticated run. Supply either this or a share token variable. |
| `--share-token-env NAME` | Read a share token from this environment variable. Omit `--run-id` and `--token-env`. |

## Plugin commands and SDK

See [Extending MiniPerf](../guides/extending.md) to choose between a project tool, a lifecycle hook and an SDK plugin.

```sh
miniperf sdk scaffold measured-plugin --typescript
miniperf sdk check dist/index.js --valid valid.json --invalid invalid.json
miniperf tool --offline --plugin local-stock-probe stock:fingerprint
```

Run the checks from a built plugin project with its lockfile. Run the final command inside the installed stock example.

### miniperf sdk scaffold

Supply a new directory name. The default template is a JavaScript executor.

| Flag | Effect |
| --- | --- |
| `--monitor` | Create a [queue reader](../guides/monitor-extension.md). |
| `--typescript` | Use TypeScript for either template. |
| `--kind KIND` | Write one TypeScript [engine plugin](../guides/engine-plugins.md) file instead of a package. Takes a new `.ts` path and no other flag. |

### miniperf sdk check

Supply the built plugin entry file, or a one-file [engine plugin](../guides/engine-plugins.md). This loads and runs JavaScript. Check only a trusted plugin.

| Flag | Effect |
| --- | --- |
| `--allow-monitor ID` | Check one `manifest-id:source-id`, including cancellation and cleanup. |
| `--check-reader ID` | Check one `manifest-id:reader-id`. Requires `--data-file`. |
| `--data-file FILE` | Supply a local input file to the selected reader. Requires `--check-reader`. |
| `--valid FILE`, `--invalid FILE` | Check examples of valid and invalid JSON configuration. |
| `--capabilities LIST` | Supply comma-separated permissions. |
| `--lock FILE`, `--previous-lock FILE` | Check dependencies against the selected lockfiles. |

### miniperf tool

| Flag | Effect |
| --- | --- |
| `--offline` | Disable downloads. |
| `--plugin PACKAGE` | Required before the command ID. Repeat to add trusted packages. Everything after the ID and optional `--` separator goes to the tool unchanged. |

## Create an extension

Starting with 0.1.1, the [extension SDK](../../packages/sdk/README.md) is available through the same command and the `@maxoperf/miniperf/sdk` import. Install the package locally for JavaScript and TypeScript imports.

```sh
miniperf sdk scaffold measured-plugin --typescript
cd measured-plugin
npm install
npm run build
miniperf sdk check dist/index.js
```

## Plugin trust

To run an external executor, install its npm package in the project containing your configuration and list it in `settings.plugins`. Select the executor using its manifest ID and contribution name, for example `example:local`. An unregistered executor produces an error before execution. The [SDK guide](../../packages/sdk/README.md) describes how to build a plugin.

Plugins must be signed. MiniPerf refuses, before running any plugin code, a plugin package without a `miniperf-plugin.sig` file, with a signature no trusted key verifies, or whose files changed after signing. The signature is the base64 Ed25519 signature, in a JSON `signature` field, over the SHA-256 digest of every package file path and content (excluding `node_modules` and the signature file). A signature therefore does not cover the package's dependencies. For that reason an engine plugin package that a journey names under `plugins` also needs `--trust-tools`.

Trusted keys are the built-in MaxoPerf plugin root public key (`keys/maxoperf-plugin-root.pub.pem`, generated once by `node scripts/generate-plugin-root-key.mjs <private-key-path-outside-the-repo>` and committed before a release, which the staging workflow requires; the private key is never committed), the keys listed in `settings.pluginTrust.keys` (inline PEM text or file paths) and the Ed25519 public-key PEM files named by `MINIPERF_PLUGIN_TRUSTED_KEYS` (separated by `:` on Linux and macOS, `;` on Windows).

```yaml
settings:
  plugins: [acme-reader]
  pluginTrust:
    keys: [./keys/acme-plugins.pub.pem]
```

To run an unsigned plugin, such as your own during development, opt in explicitly with `--allow-unsigned-plugin`, `settings.pluginTrust.allowUnsigned: true` or `MINIPERF_ALLOW_UNSIGNED_PLUGINS=1`. A plugin that carries a signature is still verified when you opt in, so a tampered package is refused.

`npm test` packs both packages, installs them in a clean consumer project, starts two executions from YAML and verifies the samples and final reporter flush. Native engine coverage is in development. The CLI writes per-second KPI and error records under the configured artifact directory. A threshold can fail the run even when the displayed transaction filter hides the slow or failed sample.
