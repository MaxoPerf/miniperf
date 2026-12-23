# Use your local agent for compilation and runtime evaluation

MiniPerf can call an installed coding agent twice in one test. At compile time, the agent turns an instruction into actions you can inspect. At runtime, an image-capable agent sees the current browser observation and evaluates a visual assertion. You can use different agents for each job.

## 1. Connect your CLI

Install MiniPerf and Chrome. Sign in to your agent CLI and make sure its executable is on the same PATH as MiniPerf.

On Windows, MiniPerf finds a native `.exe` or the `.cmd` shim that npm or pnpm writes. It starts the program the shim points to with its own Node.js, without `cmd.exe`, so Node.js options written into the shim are not applied. A shim of another form, such as a PowerShell wrapper, is reported as not installed. Install the agent with npm or its native installer in that case.

```sh
npm install -g @maxoperf/miniperf
miniperf doctor --json
miniperf ai discover --json
```

| Agent | Executable | Provider flag value | Optional key binding |
| --- | --- | --- | --- |
| Codex | `codex` | `codex` | `CODEX_API_KEY` |
| Claude Code | `claude` | `claude` | `ANTHROPIC_API_KEY` |
| Cursor | `cursor-agent` | `cursor` | `CURSOR_API_KEY` |
| Antigravity | `agy` | `agy` | Use the CLI login |

Discovery checks installation. Preview both probes before sending anything. Replace `codex` with your provider. Add `--send` to each command when ready to submit synthetic input. Check for `passed` on both probes. A text-only model can compile a click but cannot evaluate the book cover.

```sh
miniperf ai probe --provider codex --check compile --json
miniperf ai probe --provider codex --check vision --json
```

If a Codex probe reports `unavailable`, check that the CLI is installed and can reach its provider. MiniPerf asks Codex to stop waiting indefinitely for the network on each call. If the provider accepts the request but leaves it unanswered until the deadline, the probe reports `timeout`. Your Codex settings stay unchanged.

The agent runs locally and can forward data to its model provider. A compiler can receive instructions and context. The evaluator receives a masked screenshot and page metadata. Use public fixture data, review your CLI permissions and check provider charges.

## 2. Run the forest example

From the directory containing `examples`, start the local library in one terminal. Keep it running while you try the next commands in a second terminal in the same directory.

```sh
node examples/api/journey/server.mjs
```

Open [the visual test](../examples/api/journey/forest.yaml). It asks “Ensure page shows a picture of a book with a forest cover”. Run the check with the agent you just probed. To skip the flag next time, save it once with `miniperf ai use codex --runtime-only`.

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
miniperf run examples/api/journey/forest.yaml --runtime-provider codex --json
```

## 3. Compile once and review the lock

[The combined example](../examples/api/journey/forest-agent.yaml) adds a reservation before the visual assertion. The compiler chooses how to press the button. A native text assertion checks the status. The evaluator inspects the cover on each run.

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
miniperf compile examples/api/journey/forest-agent.yaml --compile-provider codex
```

Inspect `examples/api/journey/forest-agent.lock.yaml`. Check the generated action and the target before replay. Confirm that the action selects the Reserve book button and the cover check contains `runtime: assert`. Run `miniperf plan examples/api/journey/forest-agent.yaml --explain` and look for `runtime (lock)`. If your agent chose a text check, use explicit runtime mode like the standalone forest example and recompile. If the lock already matches, the compiler can reuse it without a model call.

## 4. Replay with a visual evaluator

```sh
miniperf run examples/api/journey/forest-agent.yaml --frozen --runtime-provider codex --json
```

Frozen replay keeps compiled actions fixed. The runtime assertion still needs a fresh visual decision, so its outcome can vary. To switch the evaluator, replace `codex` with `claude`, `cursor` or `agy`. Probe the new agent first. Stop the library with Ctrl+C when finished.

## Use different credentials for each phase

Example with Codex compiling and Claude Code evaluating. Set the two environment variables securely in your shell first. Pass only their names to MiniPerf. Review the lock between commands. To reuse the settings, save each as an AI profile, for example `miniperf ai use builder --provider codex --api-key-env CODEX_API_KEY`, and select it with `--compile-provider builder`. [Saved AI profiles](../site/guides/choose-provider.md#set-your-ai-provider-once) cover the full rules. The flags below are the per-run form.

```sh
miniperf compile examples/api/journey/forest-agent.yaml --compile-provider codex --compile-api-key-env CODEX_API_KEY
miniperf run examples/api/journey/forest-agent.yaml --frozen --runtime-provider claude --runtime-api-key-env ANTHROPIC_API_KEY --json
```

For a specific model, add `--compile-model` or `--runtime-model` followed by a model your CLI supports. For local inference servers, use [separate model endpoints](../site/guides/choose-provider.md#choose-separate-models-for-compilation-and-runtime). To let your agent author and debug tests by calling MiniPerf, [connect the MCP server](assistants.md#connect-a-client).
