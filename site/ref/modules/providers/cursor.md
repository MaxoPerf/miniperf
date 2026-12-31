# cursor inference provider: use Cursor Agent as the model

Uses your installed, signed-in Cursor Agent CLI to compile AI steps and judge runtime checks. The provider name is `cursor` and the command is `cursor-agent`.

You need `cursor-agent` installed and signed in for the account that runs MiniPerf (`cursor-agent login`), and Google Chrome. A project file cannot name a provider, so there is no YAML key: you select it on the command line. Start the example site with `node examples/api/journey/server.mjs` and save this project as `library.yaml`.

<!-- file: library.yaml -->
```yaml
version: 1
browser: {name: chrome}
scenarios:
  library:
    steps:
      - go: http://127.0.0.1:41417/forest
      - Click button "Reserve book"
      - assertText: {css: "#status", expected: Reserved}
      - ai:
          mode: runtime
          instruction: Check that the book cover shows a forest.
```

```sh
miniperf ai use cursor
miniperf compile library.yaml
miniperf run library.yaml --frozen
```

The first command saves this provider as your default. The second turns the AI click into a locked action. The third replays it and sends a screenshot to the model for the visual check. Compiling and running can incur charges.

It can compile instructions and answer runtime checks, including screenshots when the selected model accepts images. To check it without sending anything, preview a probe:

```sh
miniperf ai probe --provider cursor --check compile --json
```

Expect `"status": "preview"`. A preview checks the flags only, not the sign-in, the model or the connection. `--send` contacts the provider and can cost money. Other checks are `vision`, `runtime-tools`, `tools`, `parallel`, `auth`, `cancel` and `streaming`.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `--provider cursor` | Flag | Both phases. `--compile-provider` and `--runtime-provider` select one. |
| `--model`, `--compile-model`, `--runtime-model` | String. The CLI's own default | Passed to `cursor-agent` as `--model`. |
| `CURSOR_API_KEY` | Environment variable. Saved CLI login | Key handed to the CLI. |
| `--api-key-env`, `--compile-api-key-env`, `--runtime-api-key-env` | Variable name. `CURSOR_API_KEY` | Reads the key from another variable and passes it as `CURSOR_API_KEY`. |

`compile` and `run` also read `MINIPERF_AI_PROVIDER`, `MINIPERF_AI_MODEL`, `MINIPERF_AI_ENDPOINT` and `MINIPERF_AI_API_KEY_ENV`; `COMPILE` or `RUNTIME` in place of `AI` sets one phase. Flags win over these, and these win over the choice saved by `miniperf ai use`.

## Limits and errors

- MiniPerf runs `cursor-agent --print` in sandboxed ask mode with `--trust`, inside an empty temporary folder.
- Screenshots go through `cursor-agent acp`. The model must accept images. An editor install or a shell alias is not enough.
- It takes no endpoint, key header or streaming. Each fails with `unsupported_operation`.
- The CLI receives `PATH`, `HOME` and a few system variables plus the key. Other variables, such as a base URL override, are not passed on.
- At most four agent processes run at once. A further request returns `rate_limited`.
- A missing `cursor-agent` reports `unavailable`. A missing sign-in reports `unauthorized` when the CLI says so.
- Each request carries at most 64 KiB of text, or about 170 KiB when it compiles a question with what the visit saw. It times out after 60 seconds and accepts a reply of at most 128 KiB.
- A failure never switches to another provider. See [provider failure codes](../../../../docs/errors.md#inference-provider-failures).

## Related

- [Set up an AI provider](../../../guides/choose-provider.md)
- [Use a local agent as the model](../../../guides/local-agents.md)
- [Example project](../../../../examples/api/journey/providers.yaml)
