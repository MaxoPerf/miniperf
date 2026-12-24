# form extractor: read a URL encoded response field

The `form` extractor saves one field of an `application/x-www-form-urlencoded` response body. Use it for token style endpoints that answer in form encoding.

The example needs a tiny server. Run this in another terminal and stop it with Ctrl+C:

```sh
node -e "require('node:http').createServer((q,s)=>s.writeHead(200,{'content-type':'application/x-www-form-urlencoded'}).end('order=A17&state=open')).listen(41419,'127.0.0.1')"
```

```yaml
version: 1
scenarios:
  shop:
    steps:
      - request:
          url: http://127.0.0.1:41419/
          extract:
            order: {form: order}
      - assert: 'order == "A17"'
```

Run `miniperf run form.yaml`. The assertion passes.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `form` | field name, required | 1 to 64 letters, digits or `_`, not starting with a digit. |
| `sensitive` | boolean | `true` masks the value, `false` turns automatic masking off. |

## Limits and errors

- The content type must be `application/x-www-form-urlencoded`.
- No `default`. A missing field fails the step.
- The whole body must parse: up to 32768 characters and 128 pairs, unique names, printable ASCII values of 1 to 4096 characters.
- A field name that looks like a credential is rejected.
- One request cannot mix JSONPath, form and text extraction.

## Related

- [Extract values from a response](../../../guides/extract-values.md)
- [Extraction and saved responses](ref-journey.html#api-assertions-extraction-and-saved-responses)
