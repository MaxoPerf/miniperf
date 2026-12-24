# reset-variables step: restore variables to their start values

The `resetVariables` step (part `reset-variables`) puts variables back to their declared values and removes the others. Use it when a user must start a block with clean state.

The example needs the local book server: run `node examples/engines/load-lab/server.mjs` in another terminal.

```yaml
version: 1
variables:
  cart: empty
scenarios:
  shop:
    steps:
      - request: {url: 'http://127.0.0.1:8787/', extract: {cart: {header: Cache-Control}}}
      - assert: 'cart == "no-store"'
      - resetVariables: [cart]
      - assert: 'cart == "empty"'
```

Run `miniperf run reset-variables.yaml`. Both assertions pass.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `resetVariables` | list of plain names, required | A name declared under `variables` gets its start value again. Any other name is removed. |

`id`, `label` and `hooks` go beside it.

## Limits and errors

- Names use letters, digits and `_`, with no dots.
- Reserved names fail: `config`, `env`, `secret`, `tunnel`, `run`, `data`, `shared`, `user`, `scenario`, `iteration`, `step`, `flow` and `loop`.

## Related

- [Project and scenario keys](ref-journey.html#project-and-scenario-keys), for `variables` and `variablesLifetime`
