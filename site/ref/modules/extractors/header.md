# header extractor: read a response header

The `header` extractor saves one response header. Use it for values such as `ETag`, a request ID or a content type.

The example needs the local book server: run `node examples/engines/load-lab/server.mjs` in another terminal.

```yaml
version: 1
scenarios:
  shop:
    steps:
      - request:
          url: http://127.0.0.1:8787/?item=atlas
          extract:
            cache: {header: Cache-Control}
      - assert: 'cache == "no-store"'
```

Run `miniperf run header.yaml`. The assertion passes.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `header` | header name, required | Matched without regard to case. |
| `default` | any value | Used when the value is missing. Without it, a miss fails the step. |
| `sensitive` | boolean | `true` masks the value, `false` turns automatic masking off. |

The `grpc` step accepts this extractor for reply metadata.

## Limits and errors

- A missing header fails unless `default` is set.
- A repeated header arrives as one value joined with `, `.
- A name that looks like a credential is masked automatically.
- Extraction names are plain identifiers, optionally starting with `user.`, and unique in one request.

## Related

- [Extract values from a response](../../../guides/extract-values.md)
- [Extraction and saved responses](ref-journey.html#api-assertions-extraction-and-saved-responses)
