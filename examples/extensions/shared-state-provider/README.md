# Share a counter between service instances
<!-- navigation {"testType":"Extension","executor":"MiniPerf SDK","difficulty":"Advanced","requires":["Node.js"],"location":"Local","format":"JavaScript"} -->

Use a disposable [repository checkout](https://github.com/MaxoPerf/miniperf) with Node.js 22.12 or later. Run `npm ci` and `npm run build` in the root first. Two direct service calls share an in-memory namespace without network access.

```sh
node --test examples/extensions/shared-state-provider/verify.test.mjs
```

The events should count 1, 2 and 3. If cancellation still increments the count, check the abort signal before each update. Remove the disposable checkout after saving any results.

[Watch a related shared-state handoff](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/example-shared-state-handoff-yaml.gif) · [Full-size still](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/example-shared-state-handoff-yaml.png)

[Extending MiniPerf](https://github.com/MaxoPerf/miniperf/blob/main/site/guides/extending.md) · [All examples](../../README.md)
