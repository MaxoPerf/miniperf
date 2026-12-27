# Check a CSV reader against valid and malformed rows
<!-- navigation {"testType":"Extension","executor":"MiniPerf SDK","difficulty":"Advanced","requires":["Node.js"],"location":"Local","format":"JavaScript"} -->

Use a disposable [repository checkout](https://github.com/MaxoPerf/miniperf) with Node.js 22.16 or later (not 23). Run `npm ci` and `npm run build` in the root first. The verifier loads the local reader and the three files in `fixtures/`.

```sh
node --test examples/extensions/reader-plugin/verify.test.mjs
```

Expect three labels from [good.csv](fixtures/good.csv). If malformed input is accepted, check the CSV parser before using this reader. Remove the disposable checkout after saving any results.

[Watch the supported results formats](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/import-formats.gif) · [Full-size still](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/import-formats.png)

The clip runs:

```sh
miniperf inspect --formats --plain
```

[Extending MiniPerf](https://github.com/MaxoPerf/miniperf/blob/main/site/guides/extending.md) · [All examples](../../README.md)
