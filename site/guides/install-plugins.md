# Find and install a plugin
<!-- navigation {"group":"extending"} -->

Search the plugin registry, review what a plugin may do and install an exact version.

## Find and install a published plugin

The registry is curated. Only signed packages install, and MiniPerf never runs a package's install scripts.

```sh
miniperf plugin search checkout
```

`search` prints each match with its summary and kinds. `install` first shows the package, its publisher, the capabilities it requests and what it contributes. Without `--yes` it stops after that preview and installs nothing, so a script or agent cannot grant capabilities silently.

```sh
miniperf plugin install checkout-asserts --yes
```

After the install, add the printed package name to `settings.plugins` in your Workload. The `checkout-asserts` plugin adds a `checkout-asserts:summary` reporter. Save this as `shop.yaml` to run it against the local Books server from the [load lab](../../examples/engines/load-lab/server.mjs). Start it first with `node examples/engines/load-lab/server.mjs` from a checkout or the unpacked examples.

<!-- file: shop.yaml -->
```yaml
settings:
  plugins: [checkout-asserts]
execution:
  - concurrency: 1
    iterations: 5
    scenario: shop
scenarios:
  shop:
    requests: ['http://127.0.0.1:8787/?item=atlas']
reporting:
  - module: checkout-asserts:summary
```

```sh
miniperf run shop.yaml
```

`list` shows the plugins in the project and whether their signature verifies against a trusted key.

```sh
miniperf plugin list
```

Run `miniperf plugin update` to move an installed plugin to the latest compatible version. An update that asks for a new capability needs `--yes` again. Remove one with `miniperf plugin remove NAME`. Check a local package folder with `miniperf plugin verify PATH`. To install a package you built, use `miniperf plugin install --file PACKAGE.tgz`. Sign it first, as in [plugin trust](https://miniperf.io/library/ref-operator.html#plugin-trust).

See the [CLI reference](https://miniperf.io/library/ref-cli.html#plugin-registry-commands) for every flag.
