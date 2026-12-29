# Set up an AI provider
<!-- navigation {"group":"ai"} -->

Estimate runtime usage offline before granting provider access. Each live decision can send data and incur charges.

## Set your AI provider once

`miniperf compile` and `miniperf run` need an AI provider only when a step calls for one: a compiled instruction that is not a plain action, or a `mode: runtime` step. Frozen replay of a project with no runtime AI step never asks for or looks for a provider.

### First run and changing it later

`ai use` saves `codex`, `claude`, `cursor` or `agy` only when its command (`codex`, `claude`, `cursor-agent` or `agy`) is installed. Otherwise it saves nothing and exits 1.

On a terminal, one command finds what works and saves it for `compile` and `run`:

```sh
miniperf ai use
```

MiniPerf checks every installed agent (`codex`, `claude`, `cursor-agent`, `agy`) with one small real request each, at the same time, waiting at most 30 seconds. The request is a fixed test sentence and holds nothing from your project. It can count against your plan or bill. If exactly one agent answers and no key is set, it is saved at once. Otherwise MiniPerf asks. Enter takes the first row. A row for `OPENAI_API_KEY` or `ANTHROPIC_API_KEY` asks for a model name, checks it with one request, and saves the name of the variable, never the key. Ctrl+C or end of input saves nothing. Run the same command again to change the choice.

`compile` and `run` on a terminal ask the same way when a step has to be compiled and no provider is saved for it. That automatic choice saves only the phase that has no saved default, and the message names what it saved. Only bare `miniperf ai use` replaces both.

Outside a terminal, with `--json`, when `CI` is set and in managed runs, nothing is checked, asked or saved, and bare `ai use` prints its usage. `miniperf ci`, the assistant, MCP and the SDK never choose for you. In CI, name the provider with a flag or `MINIPERF_AI_PROVIDER`. A saved or detected provider that does not start or is not logged in during compilation is not replaced: the error names `miniperf ai use`.

### Save settings under a name

Save the settings once as an AI profile, then select it by name. A profile bundles a provider, model, endpoint and key variable name under a name you choose (lowercase letters, digits, `-` and `_`). It is not the project `--profile` option.

```sh
miniperf ai use writer --provider local --endpoint http://127.0.0.1:8080/v1 --model qwen --api-key-env LOCAL_KEY
miniperf ai use writer                     # make it the default for compile and run
miniperf ai use claude --runtime-only      # a kind works too; `--compile-only` for the other phase
miniperf ai use --show                     # every AI profile, both defaults and what would be detected
miniperf ai use --reset writer             # remove one profile (`--reset` alone removes the file)
```

Three selectors are all most commands need. Each takes a provider kind (`codex`, `claude`, `agy`, `cursor`, `local`, `byo`, `openai`, `anthropic`, `maxoperf` or `plugin:PKG#ID`) or an AI profile name:

| Selector | Use it on |
| --- | --- |
| `--provider NAME` | `compile` and `run` journeys, both phases |
| `--compile-provider NAME` | the compile phase of a journey, `compile --executor`, `plan --correlate` |
| `--runtime-provider NAME` | the runtime phase of `run` or `--evaluate-runtime`, `run --executor` |

For example, `miniperf compile providers.yaml --compile-provider writer` and `miniperf run providers.yaml --frozen --runtime-provider reader`. The model, endpoint, key and stream flags used in the next section still work exactly as before. They are per-run overrides on top of the named AI profile. A flag set must still include a provider selector.

When one is needed, MiniPerf takes one source for each phase, highest first, and never merges two:

1. Flags: `--provider`, or `--compile-provider` and `--runtime-provider`. If any flag for the phase is present, the environment and saved defaults are ignored. Fields you add (such as `--compile-model`) override those of the AI profile the flag names.
2. The environment, when `MINIPERF_COMPILE_PROVIDER`, `MINIPERF_RUNTIME_PROVIDER` or `MINIPERF_AI_PROVIDER` is set (the value is a kind or AI profile name). `_MODEL`, `_ENDPOINT` and `_API_KEY_ENV` with the same prefixes refine it and do nothing alone.
3. Your saved default in `$XDG_CONFIG_HOME/miniperf/config.json` (`~/.config/miniperf/config.json`), written with mode 0600.
4. The first agent command found on `PATH`: `codex`, `claude`, `cursor-agent` (provider `cursor`), `agy`. MiniPerf prints one line to standard error, such as `AI provider: codex (detected on PATH as codex). Save it with: miniperf ai use codex`. Standard output, including `--json`, does not change.

Project files carry no provider. Managed runs ignore 2 to 4 and use the reviewed assignment, and never expand an AI profile. Local and bring-your-own endpoints and API providers are never detected, because they need an endpoint or a key. A saved AI profile is checked only when selected.

An override that changes `endpoint` drops the profile's saved key variable and header, so a saved key is not sent to another server. Pass `--api-key-env` again if that server needs one. For an `anthropic` profile this is an error until you pass `--api-key-env`. The free `maxoperf` runtime works only as `--runtime-provider` or the runtime default, never for compilation.

The file stores only the name of the environment variable that holds a key, never the key. Saving rejects endpoints with a user name, query or fragment. Reports and the lock record the provider kind and model, never the AI profile name. `miniperf ai discover` lists the installed agents. A CLI older than this release ignores `profiles` and drops them if it rewrites the file with `ai use`, so use one version per config directory. The additive `ai use --json` fields `profiles`, a per-role `profile` marker and `reset.profile` are optional and do not change the `ai-settings` schema version.

## Choose separate models for compilation and runtime
[Connect Codex, Claude Code, Cursor or agy and try the forest example](local-agents.md).

Try the [reservation test](../../examples/api/journey/providers.yaml) with the library server running (`node examples/api/journey/server.mjs`). The compiler receives the instruction to press a button. A browser assertion checks the result before the runtime evaluator receives a screenshot and observation metadata. Choose an evaluator that accepts images. To use [Cursor or agy](local-agents.md#evaluate-a-screenshot-with-cursor-or-agy) after reviewing the lock, run `miniperf run providers.yaml --frozen --runtime-provider cursor` or replace `cursor` with `agy` from the example directory.

In `examples/api/journey`, substitute your local model names and endpoints for the two example servers. Both must accept structured chat completions. Review the generated actions in `providers.lock.yaml` between commands. The long flags below are the per-run form. To avoid retyping them, save each pair as an AI profile with `miniperf ai use writer --provider local --model writer --endpoint http://127.0.0.1:8080/v1` and `miniperf ai use reader --provider local --model reader --endpoint http://127.0.0.1:8081/v1`, then pass `--compile-provider writer` and `--runtime-provider reader`.

The file [`providers.yaml`](../../examples/api/journey/providers.yaml):

<!-- file: examples/api/journey/providers.yaml -->
```yaml
# Use different models for compilation and evaluation
# The button instruction uses automatic routing. A native text check verifies
# Reserved. The last AI step explicitly requests a runtime assertion. The companion
# providers.mjs connects separate writer and reader endpoints.
version: 1
browser: {name: chrome}
scenarios:
  reserve:
    steps:
      - go: http://127.0.0.1:41417/record
      - Find and press the button named "Reserve book"
      - assertText: {locators: [{by: id, value: status}, {by: css, value: "output"}], expected: Reserved}
      - ai:
          action: assert
          mode: runtime
          instruction: Check that the reservation status reads Reserved
```

```sh
miniperf compile providers.yaml \
  --compile-provider local --compile-model writer \
  --compile-endpoint http://127.0.0.1:8080/v1
miniperf run providers.yaml --frozen \
  --runtime-provider local --runtime-model reader \
  --runtime-endpoint http://127.0.0.1:8081/v1
```

Frozen replay needs only the evaluator. For a single invocation with trusted models, pass both groups to `run` and use `--allow-generated` in place of `--frozen`. The [SDK example](../../examples/api/journey/providers.mjs) does this with `runJourney`. Run it with `node providers.mjs`. If both local endpoints passed the streaming probe, try `node providers.mjs --compile-stream --runtime-stream`. An existing matching lock skips compilation. Supply `compileProvider.compile` or `runtimeProvider.decide` directly to integrate your own callbacks. Set `providerId` to identify the compiler in the lock. Keep secrets out of that label.

For authenticated endpoints, add `--compile-api-key-env WRITER_KEY` and `--runtime-api-key-env READER_KEY` to the corresponding commands. Each accepts the name of an environment variable. Installed agents in split mode can still use their saved login. MiniPerf only passes an agent API key when explicitly bound in that mode. SDK callers can set `inheritAgentKey: false` on each installed agent adapter.

Each `createJourneyProvider` call keeps the model, endpoint, explicit key and abort signal you passed in. Create a new adapter to change them. Share a signal to cancel both roles together or give each its own signal for independent calls. On POSIX, cancellation stops workers in the agent’s process group even if their launcher has already exited. A local stop cannot undo provider charges or completed tool calls.

Use the original `--provider` group or SDK `provider` for one shared adapter. Mixing shared and separate settings fails before inference. A missing runtime provider stops a mixed run before compilation. A failed runtime decision never falls back to the compiler.

## Estimate runtime AI usage offline

From the checkout root, run `miniperf plan examples/api/journey/providers.yaml --explain --json`. No browser or provider is needed. The SDK returns the same estimate from `planJourney(file, {explain:true})`. An agent can call the local MCP tool `flow_resolve`. Read `runtimeAI` on each execution.

| Field | What it counts |
| --- | --- |
| `perIteration` | Runtime steps for one user on one browser, taking the larger branch at each condition |
| `initialDecisions` | One decision per such step across users, browsers and configured iterations |
| `decisionsPerStep` | One decision per HTTP assertion or up to three observations per browser step including follow-ups |
| `peakDemand` | Initial decisions multiplied by that limit, before applying the shared run limit |
| `runBudget` | One budget shared by every selected execution. Read it once. Its status compares combined demand with the limit and `maxDecisions` bounds actual decisions. |

For example, five runtime steps × 100 users × ten iterations × two browsers would require 10,000 initial decisions and up to 30,000 including follow-ups. The engine allows **30 decisions total per run**, so this plan exceeds the limit. Reduce the workload or use reviewed compiled actions for repeated checks. The next runtime evaluation after exhaustion fails with `RUNTIME_AI_BUDGET_EXCEEDED`. Shared flows and literal loops count each invocation. Shorter branches, deadlines and early failures can reduce actual usage. A duration without an iteration count, a data-dependent loop or an unsafe integer can make an estimate unknown (`null`). An empty loop contributes zero.

Count decisions separately from compiler requests, tool calls, provider round trips and charges. The estimate does not reserve capacity or check a hosted allowance.

## Check the example

Run [providers.yaml](../../examples/api/journey/providers.yaml) from the directory containing `examples/`.

<!-- file: examples/journey/providers.yaml -->
```yaml
# Use different models for compilation and evaluation
# The button instruction uses automatic routing. A native text check verifies
# Reserved. The last AI step explicitly requests a runtime assertion. The companion
# providers.mjs connects separate writer and reader endpoints.
version: 1
browser: {name: chrome}
scenarios:
  reserve:
    steps:
      - go: http://127.0.0.1:41417/record
      - Find and press the button named "Reserve book"
      - assertText: {locators: [{by: id, value: status}, {by: css, value: "output"}], expected: Reserved}
      - ai:
          action: assert
          mode: runtime
          instruction: Check that the reservation status reads Reserved
```

```sh
miniperf run examples/journey/providers.yaml --runtime-provider local --runtime-model reader --runtime-endpoint http://127.0.0.1:8081/v1
```

[Intent YAML reference](https://miniperf.io/library/ref-intent.html)
