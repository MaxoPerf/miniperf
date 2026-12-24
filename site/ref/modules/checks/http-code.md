# http-code check: match text in the status code

The `http-code` check matches text against the status code written as text. Use it to accept a family of codes such as any `20x`.

The example needs the local book server: run `node examples/engines/load-lab/server.mjs` in another terminal.

```yaml
version: 1
scenarios:
  books:
    steps:
      - request:
          url: http://127.0.0.1:8787/?item=atlas
          assert: {subject: http-code, contains: '20'}
```

Run `miniperf run http-code.yaml`. The run completes one iteration.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `subject` | `http-code` | Selects this check. |
| `contains` | string or list | Every listed text must occur. |
| `not` | boolean, `false` | Each text must be absent. |

## Limits and errors

- The match is a plain substring, so `0` matches 200 and 404.
- A three digit `contains` without `not` also expects that status, as `status` does.

## Related

- [Response assertions](ref-journey.html#api-assertions-extraction-and-saved-responses)
- [Failure criteria for a whole run](ref-service-passfail.html)
- [Extract values from a response](../../../guides/extract-values.md)
