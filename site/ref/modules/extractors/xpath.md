# xpath extractor: read a value from XML

The `xpath` extractor saves the text of an XPath match in an XML response. Use it for XML and SOAP style services.

The example needs a tiny server. Run this in another terminal and stop it with Ctrl+C:

```sh
node -e "require('node:http').createServer((q,s)=>s.writeHead(200,{'content-type':'application/xml'}).end('<items><item sku=\"B1\"/><item sku=\"B2\"/></items>')).listen(41419,'127.0.0.1')"
```

```yaml
version: 1
scenarios:
  shop:
    steps:
      - request:
          url: http://127.0.0.1:41419/
          extract:
            sku: {xpath: '//item/@sku', matchNo: 2}
      - assert: 'sku == "B2"'
```

Run `miniperf run xpath.yaml`. The assertion passes.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `xpath` | XPath, required | Up to 4096 characters. |
| `useNamespaces` | boolean, `false` | `false` ignores default namespaces. Prefixes declared on the root element always work. |
| `matchNo` | 0 to 4096, 1 | Which match to take. 0 picks one at random. |
| `default` | string | Used on a miss. Without it, a miss fails the step. |
| `sensitive` | boolean | `true` masks the value, `false` turns automatic masking off. |

`extractXpath` is the JMeter style key: an XPath string or `{xpath, useNamespaces, matchNo, default, sensitive}`. Its `matchNo` defaults to -1, which saves the first match in `name` and all matches as `name_1`, `name_2` and `name_matchNr`. A miss saves `default` or `NOT_FOUND`.

## Limits and errors

- The response must be well-formed XML.
- Reads at most 1 MiB of the response and stops after 1 second.
- At most 4096 matches.
- Extraction names are plain identifiers, optionally starting with `user.`, and unique in one request.

## Related

- [Extract values from a response](../../../guides/extract-values.md)
- [Extraction and saved responses](ref-journey.html#api-assertions-extraction-and-saved-responses)
