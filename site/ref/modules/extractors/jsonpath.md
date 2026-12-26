# jsonpath extractor: read a value from JSON

The `jsonpath` extractor saves a field of a JSON response. A bare string under `extract` is a JSONPath, so it is the usual way to pass an ID to the next step.

The example needs the library server: run `node examples/api/journey/server.mjs` in another terminal.

```yaml
version: 1
headers: {X-Reader: reader-1}
scenarios:
  shop:
    steps:
      - request:
          url: http://127.0.0.1:41417/api/books
          extract:
            bookId: $.books[0].id
      - assert: 'bookId == 17'
```

Run `miniperf run jsonpath.yaml`. The assertion passes.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| the value | JSONPath | Short form, as above. Starts with `$`. |
| `jsonpath` | JSONPath | Long form, to add the settings below. |
| `default` | any value | Used when the value is missing. Without it, a miss fails the step. |
| `sensitive` | boolean | `true` masks the value, `false` turns automatic masking off. |

`extractJsonpath` is a second map with the same forms. `websocket` and `grpc` steps accept JSONPath too.

## Limits and errors

- Fields, `$["a.b"]`, indexes (also `[-1]`), `[*]`, `.*`, slices such as `[1:3]`, unions such as `[0,2]`, `..` descent and filters such as `[?(@.kind=='a' && @.price>10)]` work. [JSONPath syntax](ref-journey.html#jsonpath-syntax) lists them. A path is never run as script, and one that uses code is refused.
- A path that can match several values collects a list. A request allows 16 such paths of up to 32 segments, 4096 entries looked at and 100,000 nodes visited, within 1 MiB.
- A response that is not JSON fails. A JSON `null` counts as found.
- One request cannot mix JSONPath, form and text extraction.

## Related

- [Extract values from a response](../../../guides/extract-values.md)
- [Extraction and saved responses](ref-journey.html#api-assertions-extraction-and-saved-responses)
- [JSONPath array projections](ref-journey.html#jsonpath-array-projections)
