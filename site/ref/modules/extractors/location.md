# location extractor: read a query value from a redirect

The `location` extractor saves one query parameter from the `Location` header of a redirect. Use it to pick up an ID from a redirect without following it.

The example needs a tiny server. Run this in another terminal and stop it with Ctrl+C:

```sh
node -e "require('node:http').createServer((q,s)=>s.writeHead(302,{location:'/done?order=A17'}).end()).listen(41419,'127.0.0.1')"
```

```yaml
version: 1
scenarios:
  shop:
    steps:
      - request:
          url: http://127.0.0.1:41419/
          status: 302
          extract:
            order: {location: order}
      - assert: 'order == "A17"'
```

Run `miniperf run location.yaml`. The assertion passes.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `location` | query parameter name, required | 1 to 64 letters, digits or `_`, not starting with a digit. |
| `sensitive` | boolean | `true` masks the value, `false` turns automatic masking off. |

## Limits and errors

- The request needs `status` set to 301, 302, 303, 307 or 308. It does not follow the redirect, and `followRedirects: true` is rejected.
- The `Location` must stay on the same origin and have a query, with no `#`, comma or backslash.
- No `default`. A missing parameter fails the step.
- A parameter name that looks like a credential is rejected.

## Related

- [Extract values from a response](../../../guides/extract-values.md)
- [Extraction and saved responses](ref-journey.html#api-assertions-extraction-and-saved-responses)
