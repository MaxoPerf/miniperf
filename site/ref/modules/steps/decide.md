# decide step: ask AI a question and save the answer

The `decide` step asks a model one fixed question about the last response or page and saves `true`, `false` or one of your labels. Use it when a later step depends on the answer.

The example needs the local shop: run `node examples/ai/flow-control/shop.mjs` in another terminal. It also answers the question, so you need no model account.

<!-- file: decide.yaml -->
```yaml
version: 1
execution: [{executor: http, scenario: shop}]
scenarios:
  shop:
    steps:
      - request: {url: 'http://127.0.0.1:41421/orders/17/status', status: 200}
      - decide: 'Is the order confirmed?'
        save: confirmed
      - if: 'confirmed == false'
        then:
          - request: {method: POST, url: 'http://127.0.0.1:41421/orders/17/notify', status: 204}
```

```sh
miniperf run decide.yaml --runtime-provider local --runtime-model fixture --runtime-endpoint http://127.0.0.1:41421/v1 --plain
```

On a fresh shop the answer is `false` and the shop prints `POST /orders/17/notify`.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `decide` | string, required | Question of up to 2000 characters, without `${...}` or secrets. |
| `choices` | list of 2 to 100 labels | Returns one label instead of a boolean. |
| `mode` | inherited, `auto` | With `auto`, AI [chooses a fixed rule or a live answer](../../../guides/http-decisions.md#let-ai-choose-a-rule-or-a-live-answer) when you compile. Also `compiled`, `compile-on-run` or `runtime`. |
| `directives`, `instructions` | list | Extra public guidance. |
| `save` | variable name, required | Receives the answer. |

`id`, `label` and `hooks` also go beside `decide`. The mapping form `decide: {ai: 'Is the order confirmed?', mode: runtime}` holds the question, `choices`, `mode`, `directives` and `instructions` in one place. A label starts with a letter or `_` and has at most 63 letters, digits, `_` or `-`.

## Limits and errors

- In the `http` executor the step needs a request before it in the same list. Without an `executor`, a journey that mixes requests and questions must select `http` or `browser`.
- A run allows 30 live decisions. A project holds at most 100 AI controls.
- An uncertain, refused or malformed answer stops the path. The destination is cleared first.
- `--frozen --strict-replay` refuses questions that need a live model.

## Related

- [AI flow control](ref-journey.html#ai-flow-control)
- [Branch on an API response with AI](../../../guides/http-decisions.md)
- [Flow control examples](../../../../examples/ai/flow-control/README.md)
