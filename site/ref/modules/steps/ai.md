# ai step: describe an action or check in words

The `ai` step takes an instruction in plain words. A model compiles it into browser actions, or judges the page or response while the test runs. Use it when you cannot write a stable selector or rule.

The example has a reviewed `compiled` action, so it needs no model. It needs Chrome and the library server: run `node examples/api/journey/server.mjs` in another terminal.

```yaml
version: 1
browser: {name: chrome, baseURL: 'http://127.0.0.1:41417'}
scenarios:
  books:
    steps:
      - go: /record
      - ai:
          instruction: Reserve the book
          compiled: {click: {css: '#reserve'}}
      - assertText: {css: '#status', expected: Reserved}
```

Run `miniperf run ai.yaml`. The run completes one iteration. Without `compiled`, the first `miniperf compile` needs an AI provider and writes a lock that later runs replay.

## Settings

`ai: Find the cart` is short for `ai: {instruction: Find the cart}`.

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `instruction` | string, required | What to do or check. |
| `mode` | inherited, `auto` | `auto`, `compiled`, `compile-on-run` or `runtime`. |
| `action` | string or list | `assert`, `act`, `type` or `read`. A list fixes the order. Runtime default: `assert`. |
| `input` | string | Value for runtime `type`. |
| `compiled` | one action or list of 1 to 40 | Reviewed actions that replace the model. |
| `tools` | list, none | Tool methods the model may call. |
| `directives`, `instructions` | list | Extra guidance. |
| `formInputs`, `data` | map, `synthetic` | Public form values for compilation. |
| `allow` | `{origins, methods, calls}` | Required for HTTP runtime `act` and `type`. `methods` defaults to `[GET]`, `calls` is 1 to 10000. |

`id`, `label`, `mode`, `save`, `hooks`, `directives` and `instructions` go beside `ai`.

## Limits and errors

- A runtime browser step makes up to 3 decisions in 20 seconds. A run allows 30.
- In the `http` executor, a runtime step needs a request before it in the same list. The instruction is 1 to 2000 characters.
- Model-generated actions run only with `--allow-generated` or `--frozen`.
- An uncertain answer is an operational failure, not a failed assertion.

## Related

- [AI steps reference](ref-intent.html#step-syntax)
- [Choose a provider](../../../guides/choose-provider.md)
- [Library journey](../../../../examples/api/journey/debug-ai.yaml)
