# AI providers

A provider is the model that compiles AI steps and answers runtime checks. Use an installed, signed-in agent CLI (`codex`, `claude`, `cursor`, `agy`) or a model endpoint (`openai`, `anthropic`, `local`, `byo`).

## Select a provider

Project files carry no provider. Save it once with `miniperf ai use`, or name it on one command with a flag:

```sh
miniperf ai use codex
```

| Option of one command | Effect |
| --- | --- |
| `--provider NAME` | Both phases |
| `--compile-provider NAME` | Compilation only |
| `--runtime-provider NAME` | Runtime checks only |

There is no fixed default. Options come first, then `MINIPERF_AI_*` variables, then the saved choice. Without any of them, `compile` and `run` can use the first agent found on `PATH`: `codex`, `claude`, `cursor-agent`, then `agy`.

`miniperf plugin list --built-in` shows these parts as `miniperf:NAME`. Commands take the plain name, such as `codex`. A plugin provider is written `plugin:PACKAGE#MANIFEST_ID:ENTRY_ID`. The free `maxoperf` runtime is a separate choice for runtime checks only. See [free runtime AI](../../guides/free-runtime.md).

To add your own, see [extend MiniPerf](../../guides/extending.md).
