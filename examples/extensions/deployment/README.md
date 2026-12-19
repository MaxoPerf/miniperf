# Deploy a plugin and keep it compatible
<!-- navigation {"testType":"Extension","executor":"MiniPerf SDK","difficulty":"Advanced","requires":["Node.js"],"location":"Local","format":"JavaScript"} -->

Use a disposable [repository checkout](https://github.com/MaxoPerf/miniperf) with Node.js 22.12 or later. Run `npm ci` and `npm run build` in the root first. Review [deploy.mjs](deploy.mjs) before it packs, installs and rolls back unsigned copies in temporary directories.

```sh
node --test examples/extensions/deployment/verify.test.mjs
```

Expect a successful upgrade and rollback on an incompatible SDK version. For manual deployment, run the following section from this example directory. Remove the disposable checkout after saving any results.

[Watch SDK validation](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/sdk-check.gif) · [Full-size still](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/sdk-check.png)

```sh
node deploy.mjs plugin /srv/miniperf-runner
```

`deploy.mjs` packs the plugin, installs the archive without network access or lifecycle scripts, and loads it the way a run does. A plugin declares the host SDK range it supports in `sdkVersion`. A release outside the host's range is refused, and the previous release is installed again. A plugin that is not signed needs `MINIPERF_ALLOW_UNSIGNED_PLUGINS=1`, which is meant for development only. [SDK guide](https://github.com/MaxoPerf/miniperf/blob/main/packages/sdk/README.md)

`node --test verify.test.mjs` deploys, upgrades and rolls back in a temporary directory.

[Extending MiniPerf](https://github.com/MaxoPerf/miniperf/blob/main/site/guides/extending.md) · [All examples](../../README.md)
