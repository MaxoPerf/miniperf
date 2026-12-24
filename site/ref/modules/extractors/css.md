# css extractor: read an element from HTML

The `css` extractor saves the text or an attribute of an HTML element picked by a CSS selector. Use it for form tokens and page values.

The example needs the local book server: run `node examples/engines/load-lab/server.mjs` in another terminal.

```yaml
version: 1
scenarios:
  shop:
    steps:
      - request:
          url: http://127.0.0.1:8787/?item=atlas
          extract:
            item: {css: '#item'}
      - assert: 'item == "atlas"'
```

Run `miniperf run css.yaml`. The assertion passes.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `css` | selector, required | Up to 4096 characters. |
| `attribute` | string, none | Saves this attribute. Without it, the element text with spaces collapsed. |
| `matchNo` | 0 to 4096, 1 | Which match to take. 0 picks one at random. |
| `default` | string | Used on a miss. Without it, a miss fails the step. |
| `sensitive` | boolean | `true` masks the value, `false` turns automatic masking off. |

`extractCssJquery` is the JMeter style key: a selector string or `{expression, attribute, matchNo, default, sensitive}`. Its `matchNo` defaults to 0, a random match, -1 saves all, and a miss saves `default` or `NOT_FOUND`.

## Limits and errors

- Reads at most 1 MiB of the response and stops after 1 second.
- At most 4096 matches.
- Extraction names are plain identifiers, optionally starting with `user.`, and unique in one request.

## Related

- [Extract values from a response](../../../guides/extract-values.md)
- [Extraction and saved responses](ref-journey.html#api-assertions-extraction-and-saved-responses)
