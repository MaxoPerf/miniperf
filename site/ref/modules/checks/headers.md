# headers check: find text in the response headers

The `headers` check looks for literal text in the response headers. Use it to confirm a content type or a caching rule.

The example needs the local book server: run `node examples/engines/load-lab/server.mjs` in another terminal.

```yaml
version: 1
scenarios:
  books:
    steps:
      - request:
          url: http://127.0.0.1:8787/?item=atlas
          assert: {subject: headers, contains: 'content-type: text/html'}
```

Run `miniperf run headers.yaml`. The run completes one iteration.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `subject` | `headers` | Selects this check. |
| `contains` | string or list | Every listed text must occur. |
| `not` | boolean, `false` | Each text must be absent. |

## Limits and errors

- Headers are matched as lines of `name: value` with lower case names. Write `content-type`, not `Content-Type`.
- The match is case sensitive.
- Credential and cookie values are hidden in failure messages.
- A `websocket` response has no headers.

## Related

- [Response assertions](ref-journey.html#api-assertions-extraction-and-saved-responses)
- [Failure criteria for a whole run](ref-service-passfail.html)
- [Extract values from a response](../../../guides/extract-values.md)
