# body check: find text in the response body

The `body` check looks for literal text in the response body. Use it to catch error pages that return 200.

The example needs the local book server: run `node examples/engines/load-lab/server.mjs` in another terminal.

```yaml
version: 1
scenarios:
  books:
    steps:
      - request:
          url: http://127.0.0.1:8787/?item=atlas
          assert:
            - {contains: atlas}
            - {contains: Sold out, not: true}
```

Run `miniperf run body.yaml`. The run completes one iteration.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `subject` | `body`, default | Selects this check. |
| `contains` | string or list | Every listed text must occur. |
| `not` | boolean, `false` | Each text must be absent. |

## Limits and errors

- The text is literal and case sensitive. It is not a regular expression.
- Each row needs `contains` or `status`.
- On a `websocket` step the body is the JSON list of messages. On `grpc` it is the reply.

## Related

- [Response assertions](ref-journey.html#api-assertions-extraction-and-saved-responses)
- [Failure criteria for a whole run](ref-service-passfail.html)
- [Extract values from a response](../../../guides/extract-values.md)
