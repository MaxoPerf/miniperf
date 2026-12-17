# Deploy a plugin and keep it compatible

```sh
node deploy.mjs plugin /srv/miniperf-runner
```

`deploy.mjs` packs the plugin, installs the archive without network access or lifecycle scripts, and loads it the way a run does. A plugin declares the host SDK range it supports in `sdkVersion`. A release outside the host's range is refused, and the previous release is installed again. A plugin that is not signed needs `MINIPERF_ALLOW_UNSIGNED_PLUGINS=1`, which is meant for development only. [SDK guide](../../packages/sdk/README.md)

`node --test verify.test.mjs` deploys, upgrades and rolls back in a temporary directory.
