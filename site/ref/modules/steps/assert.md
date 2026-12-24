# assert step: stop when a condition is false

The `assert` step compares saved values and fails the step when the condition is false. Use it to check state across several responses.

The example needs the local book server: run `node examples/engines/load-lab/server.mjs` in another terminal.

```yaml
version: 1
scenarios:
  books:
    steps:
      - request: http://127.0.0.1:8787/
        save: response
      - assert: 'response.status == 200'
```

Run `miniperf run assert.yaml`. The run completes one iteration.

## Settings

The value of `assert` takes one of these forms. `id`, `label` and `hooks` go beside it.

| Form | Meaning |
| --- | --- |
| `true` or `false` | Fixed result. |
| `'a == 1 && b != "x"'` | Expression with `==`, `!=`, `<`, `<=`, `>`, `>=`, `&&`, `\|\|`, `!` and parentheses. |
| `{expression: '...'}` | The same expression as a mapping. |
| `{actual: '${x}', equals: 1}` | One of `equals`, `notEquals`, `gt`, `gte`, `lt`, `lte` or `contains`. |
| `{css: '#status', text: Reserved}` | Browser element text. |

## Limits and errors

- Both sides of `<`, `<=`, `>` and `>=` must be two numbers or two strings.
- `contains` needs two strings, or a list and a value.
- An expression is at most 8192 characters and cannot read `secret` or `env` as a whole.
- A false condition fails the step and shows the values it read.

## Related

- To check one response, use [checks](ref-check-status.html) inside `request`.
- To check the whole run, use [failure criteria](ref-service-passfail.html).
- [Control flow and conditions](ref-journey.html#control-flow-and-conditions)
