# Measure local stock lookups with a plugin

From the directory containing examples, review the [unsigned plugin](plugin/index.mjs) and its [data](plugin/stock.json). Use MiniPerf 0.1.1 or later and npm in a disposable copy. The installation fetches dependencies. Only allow unsigned code you have reviewed.

```sh
cp -R examples/extensions/extension stock-lab
cd stock-lab
npm init -y
npm install --ignore-scripts --install-links @maxoperf/miniperf ./plugin
export PATH="$PWD/node_modules/.bin:$PATH"
node --test verify.test.mjs
miniperf -n --allow-unsigned-plugin run.yaml guard.yaml
```

Look for Catalog verified and three completed reads. A changed fingerprint stops the workload. Restore the reviewed data and delete stock-lab after testing.

[Watch the startup guard check the catalog](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/example-extension-guard-yaml.gif) · [Full-size still](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/example-extension-guard-yaml.png)

## Project files

- [Check a catalog fingerprint before measuring stock](guard.yaml)
- [Check inventory from a journey hook](journey.yaml)
- [Measure local file reads with a custom executor](run.yaml)

[Extending MiniPerf](https://github.com/MaxoPerf/miniperf/blob/main/site/guides/extending.md) · [All examples](../../README.md)
