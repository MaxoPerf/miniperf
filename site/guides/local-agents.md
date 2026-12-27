# Use Claude, Codex, Cursor or agy as the model

Use one agent to turn “Reserve book” into a click you can review. Then ask an image-capable agent to check the book cover each time you run the test. The click stays fixed on frozen replay. The visual verdict depends on the current screen.

MiniPerf starts the installed CLI on your machine. The CLI may send instructions, page details, and screenshots to a remote model. Use synthetic data and check your provider’s permissions, usage limits, and billing before you send a request. To have your agent operate MiniPerf instead, [connect the local MCP server](mcp.md).

## Choose a signed-in CLI or an API key

Install the [MiniPerf CLI](https://miniperf.io/library/guide-installation.html), Node.js 22.16 or later (not 23), and Google Chrome. Install one of the following agent CLIs under the same OS account that runs MiniPerf. Start with the CLI’s default model.

| MiniPerf provider | Sign in interactively | Key accepted by the adapter | How MiniPerf sends a screenshot |
| --- | --- | --- | --- |
| `claude` | `claude auth login` | `ANTHROPIC_API_KEY` | Claude Code receives an image block over JSON streams |
| `codex` | `codex login` | `CODEX_API_KEY` | Codex receives a temporary PNG through `exec --image` |
| `agy` | Run `agy` and complete sign-in | Saved CLI login only | Antigravity receives a PNG through `agy acp` |
| `cursor` | `cursor-agent login` | `CURSOR_API_KEY` | Cursor receives a PNG through `cursor-agent acp` |

For account access, select your eligible plan during login. Check which account the CLI uses. A cached login might already use API billing. A subscription does not supply an API key for direct HTTP requests. See [Claude Code login and print modes](https://code.claude.com/docs/en/cli-reference), [Codex noninteractive authentication](https://developers.openai.com/codex/noninteractive/), and [Antigravity session authentication](https://antigravity.google/docs/ide/extensions/acp/).

Check your installation from the terminal where you’ll run the test.

```sh
miniperf --version
miniperf doctor --json
miniperf ai discover --json
```

On Windows, MiniPerf finds a native `.exe` or the `.cmd` shim that npm or pnpm writes. It starts the program the shim points to with its own Node.js, without `cmd.exe`, so Node.js options written into the shim are not applied. A shim of another form, such as a PowerShell wrapper, is reported as not installed. Install the agent with npm or its native installer in that case.

Discovery looks for executables. You still need a working login and a model that supports the selected operation. For Cursor, check `cursor-agent --help` and `cursor-agent acp --help`. MiniPerf looks for the exact executable `cursor-agent`. An editor installation or a shell alias alone won’t satisfy that check.

## How the CLI passes parameters

Use MiniPerf’s provider and model flags. MiniPerf builds the provider command, sends the task on standard input and validates the reply. Do not put an entire shell command in a provider name. The adapter limits tool access and does not forward arbitrary shell flags.

| Selected CLI | Text request made by MiniPerf | Model selection |
| --- | --- | --- |
| Claude Code | `claude --print` (the long form of `-p`) with restricted tools and no persistent session | `--compile-model sonnet` passes `--model sonnet` |
| Codex | `codex exec` with ephemeral, read-only execution and input from stdin | `--compile-model "$MODEL"` |
| Antigravity | `agy` in sandboxed plan mode using JSON streams | `--compile-model "$MODEL"` |
| Cursor | `cursor-agent --print` in sandboxed ask mode | `--compile-model "$MODEL"` |

These are adapter details. To test signed-in access directly with Claude Code, run `claude -p "Reply with READY"` in an empty directory after checking the account. This sends a prompt and may incur charges. It does not test the structured MiniPerf response. Use the probes below to check that contract. For screenshot evaluation, use `--runtime-model` with a vision-capable model. The adapter uses the image transports in the first table.

## Probe the selected account and model

In a fresh shell, unset inherited agent key variables if you intend to use saved logins. Set `AGENT` to `claude`, `codex`, `agy`, or `cursor`. Use the same terminal for the remaining commands.

```sh
unset ANTHROPIC_API_KEY CODEX_API_KEY CURSOR_API_KEY
AGENT=codex
miniperf ai probe --provider "$AGENT" --check compile --json
miniperf ai probe --provider "$AGENT" --check vision --json
```

Expect `status: preview`. Only add `--send` when you agree to provider usage. The compile probe sends a synthetic selector. The vision probe asks the model to distinguish two generated colors. Neither needs your project.

```sh
miniperf ai probe --provider "$AGENT" --check compile --json --send
miniperf ai probe --provider "$AGENT" --check vision --json --send
```

Look for `"status":"passed"` for each job you plan to use. To pin a model, pass `--model "$MODEL"` to the probe and the same ID with `--compile-model` or `--runtime-model` below. Antigravity and Cursor must advertise image prompts over Agent Client Protocol (ACP). An explicit vision model must appear in that session’s model list.

## Compile the reservation

[Download the examples](https://miniperf.io/assets/miniperf-examples.zip) and unpack them. In another terminal, start the fixture from the directory containing `examples` and leave it running.

```sh
node examples/api/journey/server.mjs
```

From that same directory in your agent terminal, inspect the combined test offline. The first plan shows two automatic instructions. The compile command sends unresolved instructions to the selected CLI. The second plan uses the new lock.

```sh
TEST=examples/api/journey/forest-agent.yaml
miniperf plan "$TEST" --explain
miniperf compile "$TEST" --compile-provider "$AGENT"
miniperf plan "$TEST" --explain
```

Read `examples/api/journey/forest-agent.lock.yaml` before running. Verify that the click selects **Reserve book**, the YAML checks for **Reserved**, and the final visual instruction resolves to `runtime: assert`. Look for `runtime (lock)` in the plan. A matching lock can save a provider call. To compare compilers from scratch, use separate fresh copies of the example.

If the compiler produced a text check for the artwork, stop and inspect the instruction. Use the explicit runtime form from `examples/api/journey/forest.yaml` for the cover step and recompile.

```yaml
# Use an explicit live check if the compiler chooses a text assertion.
- ai:
    mode: runtime
    instruction: Ensure page shows a picture of a book with a forest cover
```

## Replay with a live evaluator

```sh
miniperf run "$TEST" --frozen --runtime-provider "$AGENT" --json
```

Check for zero failures and a visual decision. The evaluator receives masked screenshot data and page metadata. Masking has limits. Keep private information off the page. To test vision alone, run the standalone example.

The file [`forest.yaml`](../../examples/api/journey/forest.yaml):

<!-- file: examples/api/journey/forest.yaml -->
```yaml
# Check the artwork on a book cover
# Chrome opens the local /forest page. The folded YAML text forms a single runtime
# instruction. With no action specified, the evaluator checks the page.
version: 1
browser: {name: chrome}
scenarios:
  library:
    steps:
      - go: http://127.0.0.1:41417/forest
      - ai:
          mode: runtime
          instruction: >-
            Ensure page shows a picture of a
            book with a forest cover
```

```sh
miniperf run examples/api/journey/forest.yaml --runtime-provider "$AGENT" --json
```

To exercise the failure case, temporarily move `examples/api/journey/forest.svg` out of the fixture directory and rerun the standalone example. The cover should fail even though the book title stays visible. Restore the file. Stop the fixture with Ctrl+C when finished.

## Separate credentials and providers

Save each agent as an AI profile (a named bundle of provider, model and key variable name) and select it by name. The `--compile-api-key-env` and `--runtime-api-key-env` flags below remain as per-run overrides. Supply secrets through your environment or a secret manager. Pass the variable **name** to MiniPerf.

```sh
miniperf ai use writer --provider claude --model sonnet --api-key-env ANTHROPIC_API_KEY
miniperf ai use reader --provider codex --api-key-env CODEX_API_KEY
miniperf ai use writer --compile-only
miniperf ai use reader --runtime-only
```

With those defaults saved, `miniperf compile` and `miniperf run --frozen` need no provider flags. A flag for a phase replaces that phase's saved default, so `--compile-provider writer` or `--runtime-provider reader` also works per run. The commands below spell out the same settings as flags. In a fresh example directory, compile with Claude Code, inspect the lock, then evaluate with Codex.

The file [`forest-agent.yaml`](../../examples/api/journey/forest-agent.yaml):

<!-- file: examples/api/journey/forest-agent.yaml -->
```yaml
# Combine a generated click with a visual check
# The reserve instruction identifies the button by name. An ordinary assertion
# checks Reserved. The last instruction asks for a book with a forest cover and
# leaves routing on auto.
version: 1
browser: {name: chrome}
scenarios:
  library:
    steps:
      - go: http://127.0.0.1:41417/forest
      - id: reserve
        ai: Find and press the button named "Reserve book"
      - assertText:
          locators: [{by: id, value: status}, {by: css, value: output}]
          expected: Reserved
      - ai: Ensure page shows a picture of a book with a forest cover
```

```sh
miniperf compile examples/api/journey/forest-agent.yaml \
  --compile-provider claude --compile-model sonnet \
  --compile-api-key-env ANTHROPIC_API_KEY
miniperf plan examples/api/journey/forest-agent.yaml --explain
```

```sh
miniperf run examples/api/journey/forest-agent.yaml --frozen \
  --runtime-provider codex --runtime-api-key-env CODEX_API_KEY --json
```

MiniPerf starts Claude Code with `--bare` when passing a key. To compile with an Antigravity login and evaluate with a Cursor key, use the same review process in a fresh copy. Antigravity always uses the CLI login.

```sh
miniperf compile examples/api/journey/forest-agent.yaml --compile-provider agy
miniperf plan examples/api/journey/forest-agent.yaml --explain
```

```sh
miniperf run examples/api/journey/forest-agent.yaml --frozen \
  --runtime-provider cursor --runtime-api-key-env CURSOR_API_KEY --json
```

Phase-specific options and AI profiles require an explicit key binding to pass an API key. A shared `--provider` and `ai probe` can inherit the corresponding CLI key from the environment. Probe a custom key binding with `--api-key-env NAME`. Use either shared flags or phase-specific flags in a command. Mixing them fails validation.

## Evaluate a screenshot with Cursor or agy

Install a trusted version of `cursor-agent` or `agy` with Agent Client Protocol (ACP) v1 image support. Sign in through the installed CLI. Preview a vision probe for your chosen agent. These previews stay offline.

```sh
miniperf ai probe --provider cursor --check vision --json
miniperf ai probe --provider agy --check vision --json
```

**Review the agent’s configuration and retention policy before sending anything.** A local CLI may contact a remote service, retain sessions and incur charges. MiniPerf requests no external MCP servers in the ACP session and rejects native tool attempts. The installed program still runs with your account’s privileges and may load its own settings or integrations. Use a trusted profile and synthetic data.

For a live check, start `node examples/api/journey/server.mjs` in another terminal and install Chrome. Choose one pair below. The probe sends only generated test data. Continue to the browser run only if the probe reports `"status":"passed"`. The run opens the [reservation fixture](../../examples/api/journey/free-runtime.yaml), clicks Reserve, checks the text locally and sends the visual assertion, masked screenshot and observation metadata to the selected agent. Visible private content can survive masking.

**Cursor** uses `cursor-agent` on PATH. The probe can inherit `CURSOR_API_KEY`, while the separate runtime adapter needs an explicit binding to use that key. To check the same account, add `--api-key-env CURSOR_API_KEY` to the probe and `--runtime-api-key-env CURSOR_API_KEY` to the run, or unset that variable and use saved sign-in for both.

The file [`free-runtime.yaml`](../../examples/api/journey/free-runtime.yaml):

<!-- file: examples/api/journey/free-runtime.yaml -->
```yaml
# Compare a text assertion with a visual verdict
# After opening /record, the scenario clicks #reserve and checks the output text.
# The runtime assertion then asks whether Reserved is visible on the page.
version: 1
browser: {name: chrome}
scenarios:
  library:
    steps:
      - go: http://127.0.0.1:41417/record
      - click: {css: "#reserve"}
      - assertText: {locators: [{by: id, value: status}, {by: css, value: "output"}], expected: Reserved}
      - ai:
          action: assert
          mode: runtime
          instruction: Check that the library page visibly confirms the reservation with Reserved.
```

```sh
miniperf ai probe --provider cursor --check vision --json --send
miniperf run examples/api/journey/free-runtime.yaml --runtime-provider cursor --json
```

**Antigravity** uses `agy` on PATH and its own sign-in. Omit API key flags.

```sh
miniperf ai probe --provider agy --check vision --json --send
miniperf run examples/api/journey/free-runtime.yaml --runtime-provider agy --json
```

Start with the session default. To pin a model, use an exact ID advertised by the ACP session with `--model ID` on the probe and `--runtime-model ID` on the run. If the agent advertises no model IDs, omit both flags. MiniPerf checks image support before sending the prompt. If negotiation fails, check the installed CLI version, login and model selection. A successful text compile does not establish vision support. Neither agent accepts MiniPerf’s HTTP streaming flags.

For an automation client, preview with `probeJourneyProvider({provider: 'cursor', signal}, 'vision')`. After approval, pass `true` as the third argument and require `status === 'passed'` for that configuration. Repeat with `provider: 'agy'` if switching agents. A run sends page evidence separately from the synthetic probe.

## Call an inference API directly

For an OpenAI-compatible service, set `BASE_URL` to your HTTPS API base including any version prefix. Supply your service’s model IDs in `TEXT_MODEL` and `VISION_MODEL` and load `INFERENCE_KEY` securely. The following example skips installed agent CLIs.

```sh
miniperf ai probe --provider byo --endpoint "$BASE_URL" \
  --model "$VISION_MODEL" --api-key-env INFERENCE_KEY --check vision --json
```

Repeat with `--send` to test vision. Probe the compiler with `--model "$TEXT_MODEL" --check compile` in place of the vision settings. When both probes pass, the next command sends instructions to your endpoint.

```sh
miniperf compile examples/api/journey/forest-agent.yaml \
  --compile-provider byo --compile-endpoint "$BASE_URL" \
  --compile-model "$TEXT_MODEL" --compile-api-key-env INFERENCE_KEY
```

Review the compilation lock, then run the test.

```sh
miniperf run examples/api/journey/forest-agent.yaml --frozen \
  --runtime-provider byo --runtime-endpoint "$BASE_URL" \
  --runtime-model "$VISION_MODEL" --runtime-api-key-env INFERENCE_KEY --json
```

MiniPerf appends `/chat/completions` if needed. The service must accept JSON responses and PNG image inputs for vision. For OpenAI, use `openai`, omit the endpoint, and bind your API key explicitly. For a loopback server, use `local` with an endpoint such as `http://127.0.0.1:8080/v1`. Omit the key binding if your local server requires none. The local adapter requests JSON Schema output. Endpoint and streaming flags apply only to HTTP providers.

## Resolve a failed probe

| Result | Check next |
| --- | --- |
| `unavailable` | Check that the CLI can reach its provider. Verify executable names, CLI login, compatible CLI flags, and endpoint availability. MiniPerf runs the CLI in a temporary directory with a limited environment. |
| `unsupported_operation` | Check image support, the ACP model list, and whether you supplied an endpoint or streaming flag to a CLI. |
| `invalid_response` | Check that the selected model returns the requested JSON and can distinguish the test colors. |
| `rate_limited` or `timeout` | Check provider limits and start with one user. MiniPerf permits four concurrent installed agent calls per process. |

A successful compile probe covers text generation only. If vision fails, choose another evaluator and run its vision probe before replay.

MiniPerf asks Codex to stop waiting indefinitely for the network on each call. If a provider accepts the request but leaves it unanswered until the deadline, the probe reports `timeout`. Your Codex settings stay unchanged.
