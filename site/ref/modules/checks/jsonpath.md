# jsonpath check: compare a JSON field

The `assertJsonpath` key selects the `jsonpath` check, which tests a field of a JSON response. Use it to verify values, not only the status.

The example needs the library server: run `node examples/api/journey/server.mjs` in another terminal.

```yaml
version: 1
headers: {X-Reader: reader-1}
scenarios:
  books:
    steps:
      - request:
          url: http://127.0.0.1:41417/api/books
          assertJsonpath:
            - {jsonpath: '$.books[0].id', expectedValue: 17}
```

Run `miniperf run jsonpath.yaml`. The run completes one iteration.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `jsonpath` | JSONPath, required | Same syntax as the [extractor](ref-extractor-jsonpath.html). |
| `expectedValue` | any JSON value | Without it, the field must exist. |
| `validate` | boolean, `true` | `false` inverts the result. |

## Limits and errors

- A string `expectedValue` is compared with the text of the value, unless the path has `[*]`. Other values use deep equality.
- A response that is not JSON fails.
- A map such as `assertJsonpath: {$.state: confirmed}` is short for one check per path.

## Related

- [Response assertions](ref-journey.html#api-assertions-extraction-and-saved-responses)
- [Failure criteria for a whole run](ref-service-passfail.html)
- [Extract values from a response](../../../guides/extract-values.md)
