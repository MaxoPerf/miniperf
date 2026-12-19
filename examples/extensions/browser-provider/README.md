# Test a browser executor with a fake launcher
<!-- navigation {"testType":"Extension","executor":"MiniPerf SDK","difficulty":"Advanced","requires":["Node.js"],"location":"Local","format":"JavaScript"} -->

Use a disposable [repository checkout](https://github.com/MaxoPerf/miniperf) with Node.js 22.12 or later. Run `npm ci` and `npm run build` in the root first. This executor test uses a fake page and sends no traffic.

```sh
node --test examples/extensions/browser-provider/verify.test.mjs
```

Expect a title of Shop and both resources closed after a simulated navigation failure. Check the launcher cleanup if either test fails. Remove the disposable checkout after saving any results.

[Watch an SDK conformance check](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/sdk-check.gif) · [Full-size still](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/sdk-check.png)

[Extending MiniPerf](https://github.com/MaxoPerf/miniperf/blob/main/site/guides/extending.md) · [All examples](../../README.md)
