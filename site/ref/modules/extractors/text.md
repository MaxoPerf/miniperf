# text extractor: read a key=value line

The `text` extractor saves one value from a `text/plain` body of `key=value` lines. Use it for services that answer that way.

The example needs a tiny server. Run this in another terminal and stop it with Ctrl+C:

```sh
node -e "require('node:http').createServer((q,s)=>s.writeHead(200,{'content-type':'text/plain'}).end('order=A17\nstate=open\n')).listen(41419,'127.0.0.1')"
```

```yaml
version: 1
scenarios:
  shop:
    steps:
      - request:
          url: http://127.0.0.1:41419/
          extract:
            order: {text: order}
      - assert: 'order == "A17"'
```

Run `miniperf run text.yaml`. The assertion passes.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `text` | key name, required | 1 to 64 letters, digits or `_`, not starting with a digit. |
| `sensitive` | boolean | `true` masks the value, `false` turns automatic masking off. |

## Limits and errors

- The content type must be `text/plain`. `+`, `%` and `&` stay as they are.
- No `default`. A missing key fails the step.
- Every line must be `key=value` with a unique name, up to 128 lines and 32768 characters.
- A key name that looks like a credential is rejected.
- One request cannot mix JSONPath, form and text extraction.

## Related

- [Extract values from a response](../../../guides/extract-values.md)
- [Extraction and saved responses](ref-journey.html#api-assertions-extraction-and-saved-responses)
