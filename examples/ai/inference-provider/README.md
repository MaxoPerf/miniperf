# Route assistant text through a provider
<!-- navigation {"testType":"AI","executor":"MiniPerf SDK","difficulty":"Advanced","requires":["Node.js"],"location":"Local","format":"JavaScript"} -->

Use a disposable [repository checkout](https://github.com/MaxoPerf/miniperf) with Node.js 22.16 or later (not 23). Run `npm ci` and `npm run build` in the root first. The test exercises [the chat adapter](index.mjs) without a live credential. Separate qualification with [qualify.mjs](qualify.mjs) sends synthetic data to a configured provider and can incur charges.

```sh
node --test test/inference-example.test.mjs
```

Expect a text stream and completion. If the response lacks message content, the adapter rejects it. Only a passed qualification certifies a live check. Remove the disposable checkout after saving any results.

[Watch a provider probe](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/cmd-ai-probe.gif) · [Full-size still](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/cmd-ai-probe.png)

The clip runs:

```sh
miniperf ai probe --provider local --model tiles --endpoint "$ENDPOINT" --check vision --send
```

[Extending MiniPerf](https://github.com/MaxoPerf/miniperf/blob/main/site/guides/extending.md) · [All examples](../../README.md)
