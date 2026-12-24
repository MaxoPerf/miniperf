# Reader plugin contract

A reader plugin teaches MiniPerf to import a result format it does not read natively. It runs through the same import path as the built-in readers, so identity, aggregation, criteria and exit codes behave identically for live and imported runs.

## Contract

Contribute `readers.<reader id>` from a plugin whose manifest `id` is the plugin id. Select it with `dataFormat: <plugin id>:<reader id>` and a single regular `dataFile` (links are rejected).

- `create(config)` returns an object with `check(ctx)`. The host calls `check` until it returns `true`.
- Call `await ctx.emit({kind:'observation', timestamp, label, elapsedMs, outcome})`. `outcome` is `passed`, `failed_assertion` or `failed_error_code`. Timestamps are epoch milliseconds taken from the file, or from a declared option; never from the wall clock.
- The host owns scenario, executor and run identity. Fields a reader sets for those are ignored.
- A reader streams its input and holds no more than a record at a time. Throwing fails the import and publishes nothing. An import that yields no measurements fails with `no measurements`; malformed observations fail with `invalid observation`.
- A reader declares no capabilities and opens no network connections. Unknown or absent reader ids fail with `No reader registered`.
- `dataFormatVersion` is not accepted for plugin readers. A plugin declares its own versions in `packageVersion`.

## Example

`examples/extensions/reader-plugin` in the source repository imports a three-column CSV. Its `index.js` is the complete plugin; `fixtures/` holds a good, malformed and empty input.

## Conformance suite

The published package exports the suite: `import {conformReader} from '@maxoperf/miniperf/reader-conformance'`. Call `conformReader({plugin, packageName, id, reader, good, malformed, empty, expect})`, which registers six `node:test` cases:

1. the good fixture imports with the expected sample count and labels;
2. repeated imports match, and a deliberately doubled input changes the count (negative control against double counting);
3. every written row carries the host's executor and scenario identity;
4. a malformed fixture fails with exit code 1;
5. an empty fixture fails with `no measurements`;
6. an unregistered reader id fails with `No reader registered`.

Imports in cases 1 to 5 run with TCP, pipe and UDP connections denied, so a reader that opens one fails the suite.

Run the example's suite with `node --test examples/extensions/reader-plugin/verify.test.mjs` after `npm run build`. Plugins require a signature unless `MINIPERF_ALLOW_UNSIGNED_PLUGINS=1` is set, which the suite sets for its child processes only.

Every new executor or output change must register its reader, a captured fixture and its supported versions. `test/report-inventory.test.mjs` fails when a producer has no named reader test.
