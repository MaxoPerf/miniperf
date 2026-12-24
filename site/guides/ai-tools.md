# Let an AI step call a tool
<!-- navigation {"group":"ai"} -->

Give one AI step a small set of tools, with a limit on calls. The model chooses when to call them. MiniPerf checks each call against your grant.

## Let AI consult a tool

Check compile-time lookups with `--check tools` and runtime lookups with `--check runtime-tools`. A model can pass vision and compilation while skipping a lookup during a visual assertion. A method grant lets the model ask for a result. It does not guarantee a call. When the test must consult inventory, use an explicit `call` step and assert its saved result.

```sh
miniperf ai probe --provider local --endpoint http://127.0.0.1:8080/v1 --model MODEL --check runtime-tools --json
miniperf ai probe --provider local --endpoint http://127.0.0.1:8080/v1 --model MODEL --check runtime-tools --json --send
```

For the SDK, use `probeJourneyProvider(config, 'runtime-tools')` to preview. After approval, pass `true` as the third argument. On failure, `toolCalled` describes the failed observation. Earlier observations may already have completed a lookup.

Grant only the methods a step needs. This example lets a compiler and a runtime evaluator consult the same inventory server. Supply the actual server file and a provider with visual support for the second step.

```yaml
# part of a file
mcp:
  servers:
    warehouse: {command: node, args: [warehouse.mjs]}
tools:
  inventory:
    mcp: warehouse
    functions:
      lookup: {ai: true}
scenarios:
  stock:
    steps:
      - go: https://example.test/items
      - ai:
          instruction: Select the first in-stock title
          tools: [inventory.lookup]
      - ai:
          mode: runtime
          action: assert
          instruction: Verify that the selected item is still in stock
          tools: [inventory.lookup]
```

The model receives each granted tool's `description` and argument names. For a method with `parameters`, it receives those. For an MCP method without them, it receives the input names, types and required flags that the server advertises. Server descriptions are not forwarded. A declaration that contains a configured credential reaches the model as a name only. For HTTP tools and MCP servers, MiniPerf also checks private header values after trimming whitespace and checks the token alone for Basic and Bearer authentication.

MiniPerf rejects unsafe arguments before calling the tool. Once it sends the call, a lost or unreadable reply leaves the effect uncertain. This includes non-text MCP results, responses over the HTTP tool limit of 1 MiB and results rejected by the AI credential check or its 16 KiB limit. MiniPerf withholds the result from the model and reports `RUNTIME_AI_ACTION_UNCERTAIN` on the runtime step. Redirects, gateway failures and internal JSON-RPC errors also leave the effect uncertain. Check the effect at the destination before repeating the step.

An HTTP 401 or 403, an MCP method lookup failure or an explicit MCP `isError` reply identifies a refusal. A `command` tool can report failure with a nonzero exit code. On Windows, MiniPerf treats exit code 1 as uncertain because the operating system can report the same code when it terminates a process.

For a `python` tool, the interpreter can fail while writing a result after the function has returned. A nonzero interpreter exit therefore leaves the AI step uncertain. Check the function’s effects before retrying.

Choose a provider with `miniperf ai use` and add `--trust-tools` during compilation and runtime only after reviewing the project. Each method needs both a function grant and a per-step request. The provider can request up to four calls during one inference. Repeated requests with identical arguments are refused by the provider adapter. Review any side effects before retrying a failed step. Tool results can reach the selected model. Keep private data out of results even with credential filtering. Frozen replay reuses compiled actions and still allows explicitly configured runtime decisions. Preview never calls a tool.

### Ask a local model for exactly one click

Use this step when your approved MCP method `shop.locate` takes no arguments and returns a CSS selector. The model can ask MiniPerf for the selector. The lookup runs during compilation. The only browser action you authorize in this step is a click.

```yaml
- ai:
    instruction: Ask shop.locate with empty arguments for the reservation button CSS selector, then click it.
    tools: [shop.locate]
    action: [click]
```

Omit `action` for an open-ended task such as checkout. Keep `action: [click]` here so an unexpected typing step fails compilation. Review the selected target in the lock before replay. A list constrains the kinds and order of actions. It cannot prove the selector is correct.

First check the model with generated data.

```sh
miniperf ai probe --provider local --endpoint http://127.0.0.1:8080/v1 --model MODEL --check tools --json
miniperf ai probe --provider local --endpoint http://127.0.0.1:8080/v1 --model MODEL --check tools --json --send
```

A passing probe requires a host request followed by an exact match to the returned selector. When `toolCalled` is true on failure, check the tool's effects before retrying. To exercise a real stdio server with a fresh selector and Chrome, use the [local model integration check](../../docs/contributor-testing.md#verify-a-local-model-with-an-mcp-server).

[Journey YAML reference](https://miniperf.io/library/ref-journey.html) · [Back to the learning paths](../../docs/journeys.md#choose-a-learning-path)
