# status check: expect an HTTP status

The `status` check compares the response status with one number. Use it on every request whose success you know.

The example needs the local book server: run `node examples/engines/load-lab/server.mjs` in another terminal.

```yaml
version: 1
scenarios:
  books:
    steps:
      - request:
          url: http://127.0.0.1:8787/?item=atlas
          status: 200
```

Run `miniperf run status.yaml`. The run completes one iteration.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `status` | 100 to 599 | Written on `request` itself. |
| `assert: {status}` | integer | The same check in the list form. |
| `not` | boolean, `false` | With `assert`, the status must differ. |

Use `status: 404` to test an error path, or `assert: {status: 500, not: true}` to refuse one code.

## Limits and errors

- A response of 400 or above fails the step unless a positive status check expects it.
- On a `websocket` step the status is a close code, and on a `grpc` step a gRPC status.

## Related

- [Response assertions](ref-journey.html#api-assertions-extraction-and-saved-responses)
- [Failure criteria for a whole run](ref-service-passfail.html)
- [Extract values from a response](../../../guides/extract-values.md)
