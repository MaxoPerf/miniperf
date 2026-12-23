# Measure local stock lookups with a plugin

From the directory containing examples, review the [unsigned plugin](plugin/index.mjs) and its [data](plugin/stock.json). Use a current MiniPerf and npm in a disposable copy. The installation fetches dependencies. Only allow unsigned code you have reviewed.

The file [`run.yaml`](run.yaml):

<!-- file: examples/extensions/extension/run.yaml -->
```yaml
# Measure local file reads with a custom executor
# The plugins list names the installed npm package. The executor name combines the
# manifest ID stock with the contribution lookup. The params select atlas and request
# three reads.
settings:
  # Name of the installed npm package.
  plugins: [local-stock-probe]
  artifactsDir: results
execution:
  # Manifest ID and executor ID.
  - executor: stock:lookup
    scenario: books
    params: {sku: atlas, reads: 3}
scenarios:
  books: {requests: []} # Local file reads only.
reporting:
  - module: passfail
    criteria:
      - fail > 0%
```

The file [`guard.yaml`](guard.yaml):

<!-- file: examples/extensions/extension/guard.yaml -->
```yaml
# Check a catalog fingerprint before measuring stock
# Load run.yaml first and guard.yaml second. The stock:guard service compares the
# configured digest with a SHA-256 hash of the parsed catalog serialized by the
# plugin.
# Merge this file after run.yaml to enable the service.
services:
  - module: stock:guard
    params:
      # Review the installed catalog before approving a new fingerprint.
      digest: fedc6ac6220f61dcb1a1f36fe609c5f519593247f42954f39fedf5d43df1f4c4
```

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

The clip runs:

```sh
miniperf --allow-unsigned-plugin run.yaml guard.yaml
```

## Project files

- [Check a catalog fingerprint before measuring stock](guard.yaml)
- [Check inventory from a journey hook](journey.yaml)
- [Measure local file reads with a custom executor](run.yaml)

[Extending MiniPerf](https://github.com/MaxoPerf/miniperf/blob/main/site/guides/extending.md) · [All examples](../../README.md)
