# Response extractors

Extractors save values from a response into variables for later steps. They are parts of a `version: 1` journey and run inside a `request` step.

Write them under `request.extract` as a map from variable name to selector. The selector key picks the part: `{regex: ...}` is `miniperf:regex` and `{cookie: ...}` is `miniperf:cookie`. A bare string is the default, `jsonpath`: `extract: {bookId: $.books[0].id}`. The keys `extractJsonpath`, `extractRegexp`, `extractXpath` and `extractCssJquery` are further spellings for some parts.

`miniperf plugin list --built-in` prints `miniperf:NAME`, but a journey does not write that name. An extractor from your own plugin is `{plugin: "id:name", with: {...}}`, under `extract` only. See [engine plugins](../../guides/engine-plugins.md). The `websocket` step accepts JSONPath and `grpc` accepts JSONPath and `header`.
