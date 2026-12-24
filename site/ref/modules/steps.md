# Journey steps

Steps are the actions of a `version: 1` journey. Each entry under `scenarios.<name>.steps` holds exactly one action.

Write a step with its own key, such as `request:`, `assert:` or `shared` actions like `push:`. The key selects the part. `request:` is `miniperf:request`, and `resetVariables:` is `miniperf:reset-variables`. A browser step is any browser action, such as `go:` or `click:`. No step is the default.

`miniperf plugin list --built-in` prints the built-in parts as `miniperf:NAME`. A journey does not write that name. `- plugin: miniperf:request` stops with a message that points to the short form. A step from your own plugin is written `- plugin: id:name` with an optional `with` mapping. See [engine plugins](../../guides/engine-plugins.md).

Grouping keys such as `transaction`, `if`, `repeat` and `for-each` belong to the engine and are not parts. See [control flow](ref-journey.html#control-flow-and-conditions).
