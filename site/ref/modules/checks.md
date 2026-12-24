# Response checks

Checks fail a step when a response is not what you expect. They are parts of a `version: 1` journey and run inside `request`, `websocket` and `grpc` steps.

The YAML key picks the part. `status: 200` is `miniperf:status`. `assert:` holds one check or a list, and its `subject` picks `body` (the default), `headers` or `http-code`. `assertJsonpath:` is `miniperf:jsonpath`.

`miniperf plugin list --built-in` prints `miniperf:NAME`, but a journey does not write that name. A check from your own plugin is `assert: [{plugin: "id:name"}]`. See [engine plugins](../../guides/engine-plugins.md).

These checks judge one response. To judge the whole run, such as a p95 limit or a failure rate, use [failure criteria](ref-service-passfail.html). To compare saved values, use the [assert step](ref-step-assert.html).
