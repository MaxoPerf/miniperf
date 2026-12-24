# cookie extractor: read a cookie set by the response

The `cookie` extractor saves a cookie that this request or one of its redirects set. Use it when a later step needs the value outside the cookie jar.

The example needs a tiny server. Run this in another terminal and stop it with Ctrl+C:

```sh
node -e "require('node:http').createServer((q,s)=>s.writeHead(200,{'set-cookie':'sid=demo-session; Path=/; HttpOnly'}).end('ok')).listen(41419,'127.0.0.1')"
```

```yaml
version: 1
scenarios:
  shop:
    steps:
      - request:
          url: http://127.0.0.1:41419/
          extract:
            sid: {cookie: sid}
      - assert: 'sid == "demo-session"'
```

Run `miniperf run cookie.yaml`. The assertion passes.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `cookie` | cookie name, required | Looked up in the `Set-Cookie` headers of this exchange, not in the user jar. |
| `default` | any value | Used when the value is missing. Without it, a miss fails the step. |
| `sensitive` | boolean | `true` masks the value, `false` turns automatic masking off. |

You do not need this to send cookies back: each user keeps them automatically.

## Limits and errors

- A cookie from an earlier request is not found.
- The value is masked automatically unless `sensitive: false`.
- Extraction names are plain identifiers, optionally starting with `user.`, and unique in one request.

## Related

- [Extract values from a response](../../../guides/extract-values.md)
- [Extraction and saved responses](ref-journey.html#api-assertions-extraction-and-saved-responses)
