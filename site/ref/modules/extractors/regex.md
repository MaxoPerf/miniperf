# regex extractor: capture text with a pattern

The `regex` extractor saves a capture group of a regular expression from the body, headers, status or URL. Use it for HTML and other text that is not JSON.

The example needs the local book server: run `node examples/engines/load-lab/server.mjs` in another terminal.

```yaml
version: 1
scenarios:
  shop:
    steps:
      - request:
          url: http://127.0.0.1:8787/?item=atlas
          extract:
            item: {regex: 'id="item">(\w+)<'}
      - assert: 'item == "atlas"'
```

Run `miniperf run regex.yaml`. The assertion passes.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `regex` | pattern, required | JavaScript syntax with an optional leading `(?ims)` group. Up to 4096 characters. |
| `template` | group number or string, first group | A number, or text with `$1$` markers. Group 0 is the whole match. |
| `subject` | `body` | `body`, `headers`, `http-code` or `url`. |
| `matchNo` | 0 to 4096, 1 | Which match to take. 0 picks one at random. |
| `default` | string | Used on a miss. Without it, a miss fails the step. |
| `sensitive` | boolean | `true` masks the value, `false` turns automatic masking off. |

`extractRegexp` is the JMeter style key: a pattern string or `{regexp, template, subject, matchNo, default, sensitive}`. Its `template` defaults to 1, `matchNo` allows -1 to save all matches as `name_1`, `name_2` and `name_matchNr`, and a miss saves `default` or `NOT_FOUND`.

## Limits and errors

- A template that names a missing group is rejected.
- Java-only escapes such as `\A` or `\Q` are rejected.
- Reads at most 1 MiB of the response and stops after 1 second.
- At most 4096 matches.
- Extraction names are plain identifiers, optionally starting with `user.`, and unique in one request.

## Related

- [Extract values from a response](../../../guides/extract-values.md)
- [Extraction and saved responses](ref-journey.html#api-assertions-extraction-and-saved-responses)
