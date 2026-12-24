# Run a plugin as a service, command or hook

Two performance runs are hard to compare if the input catalog changed. Use a command tool to fingerprint the catalog you reviewed, then let a service verify it before the executor starts. For a functional check, call the same package from a journey hook and assert the quantity for each book.

Start with the [extension setup](extension.md). Run the commands below from `stock-lab` with its local MiniPerf command on your path. All three integrations use the [same package](../../examples/extensions/extension/plugin/index.mjs).

| Where you need the logic | Entry point | Result |
| --- | --- | --- |
| In a terminal, on demand | `stock:fingerprint` | Prints a digest and exits |
| Before the workload starts | `stock:guard` | Stops the run if the input changed |
| Before each journey loop item | `catalog.quantity` | Saves a number for the next assertion |

## Review the installed input

Each `--allow-unsigned-plugin` grants permission for that invocation. Only use it with the reviewed example in this directory. The tool reads the file next to the installed plugin. Inspect that exact file, then run the tool.

```sh
cat node_modules/local-stock-probe/stock.json
miniperf tool --offline --allow-unsigned-plugin --plugin local-stock-probe stock:fingerprint
```

The example catalog contains seven copies of `atlas` and two of `primer`. The command prints the following SHA-256 digest.

```text
fedc6ac6220f61dcb1a1f36fe609c5f519593247f42954f39fedf5d43df1f4c4
```

The tool parses JSON and hashes `JSON.stringify(data)`. Whitespace changes leave this digest unchanged. Changing a quantity or rearranging the keys changes it. The tool's `run(args, context)` accepts zero arguments and returns exit code 2 for unexpected input. The `--offline` option informs tools of the download policy. Always review installed code because that flag cannot isolate an arbitrary plugin.

## Add a startup check

The [guard.yaml overlay](../../examples/extensions/extension/guard.yaml) contains one service. Its expected digest comes from the reviewed fixture.

```yaml
# Check the expected catalog digest before allowing the test to start.
services:
  - module: stock:guard
    params:
      digest: fedc6ac6220f61dcb1a1f36fe609c5f519593247f42954f39fedf5d43df1f4c4
```

Load [run.yaml](../../examples/extensions/extension/run.yaml) first so the same session has the plugin and its workload. The service receives its own `params` from the overlay.

The file [`run.yaml`](../../examples/extensions/extension/run.yaml):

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

The file [`guard.yaml`](../../examples/extensions/extension/guard.yaml):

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
miniperf -n --allow-unsigned-plugin run.yaml guard.yaml
```

Look for `Catalog verified` before `Reading atlas`, then three completed reads. A service can end a session by returning `true` from `check`. This one leaves completion to the executor.

```js
const guard = {
  create({ params }) {
    return {
      async startup({ signal }) {
        if (await digest(signal) !== params.digest) throw Error('Catalog changed');
        console.log('Catalog verified');
      },
      check() { return false; },
    };
  },
};
```

Test the refusal with a separate overlay. Keep the approved file intact.

```sh
sed 's/fedc6ac6/00000000/' guard.yaml > stale.yaml
miniperf -n --allow-unsigned-plugin run.yaml stale.yaml
```

Expect `Catalog changed` and exit code 1 before the executor prints `Reading atlas`. Compare the installed data with the approved version before updating a digest. The service checks once at startup. Use a read-only fixture if other processes could edit the file during the test.

## Pass each SKU to a journey hook

The [journey](../../examples/extensions/extension/journey.yaml) runs independently of the load files. It exposes the named JavaScript export `quantity` under a YAML alias, `catalog`. Only the listed function is available through that alias.

```yaml
# Bind the extension function and save its result on each iteration.
version: 1
tools:
  catalog:
    package: local-stock-probe
    functions: {quantity: {}}
scenarios:
  books:
    steps:
      - forEach: [atlas, primer]
        as: sku
        hooks:
          beforeEach:
            - call: catalog.quantity
              with: {sku: "${sku}"}
              save: units
        steps:
          - assert: "units > 0"
```

MiniPerf binds `sku` before invoking `beforeEach`. The first function argument contains the resolved SKU. The second carries the hook identity and cancellation signal. The following export rejects other call sites and reads the quantity for the current book.

```js
export async function quantity({ sku }, { hook, signal }) {
  if (hook?.scope !== 'loop' || hook.event !== 'beforeEach') throw Error('Expected a loop hook');
  return stock(await catalog(signal), sku);
}
```

Compile, then run without tool permission first.

The file [`journey.yaml`](../../examples/extensions/extension/journey.yaml):

<!-- file: examples/extensions/extension/journey.yaml -->
```yaml
# Check inventory from a journey hook
# The catalog namespace exposes quantity from local-stock-probe. The loop binds atlas
# and primer to sku. Its beforeEach hook saves units and the body checks for a
# positive value.
version: 1
tools:
  catalog:
    package: local-stock-probe
    functions: {quantity: {}}
scenarios:
  books:
    steps:
      - forEach: [atlas, primer]
        as: sku
        hooks:
          beforeEach:
            - call: catalog.quantity
              with: {sku: "${sku}"}
              save: units
        steps:
          - assert: "units > 0"
```

```sh
miniperf compile journey.yaml
miniperf run journey.yaml --frozen --json
```

Expect a refusal requesting `--trust-tools`. Review the installed package and its dependencies. If you trust them, run the frozen plan with permission.

```sh
miniperf run journey.yaml --frozen --trust-tools --json
node --test verify.test.mjs
```

One iteration checks both books. Expect `completed: 1` and `failed: 0` in the run summary. The [tests](../../examples/extensions/extension/verify.test.mjs) also cover a missing SKU, cancellation and a stale service digest. The journey does not load `guard.yaml`. Review the catalog separately before replaying it.

## Run a service, a command or a whole workload

Use [the stock plugin](../../examples/extensions/extension/plugin/index.mjs) to compare three ways of starting code. Follow the [catalog walkthrough](extension.md) to measure local reads with `stock:lookup`.

| When to run | Contribution and selection | Evidence |
| --- | --- | --- |
| On demand from the CLI | `tools` with `stock:fingerprint` | The digest of the installed catalog appears on stdout. Unexpected arguments give exit 2. |
| During a workload | `services` with [`module: stock:guard`](../../examples/extensions/extension/guard.yaml) | `Catalog verified` precedes the first read. A changed digest stops startup. |
| Once per Journey loop item | Named export [`catalog.quantity`](../../examples/extensions/extension/journey.yaml) | The hook saves the stock count and the loop checks it. |

```sh
npm install --ignore-scripts --install-links ./examples/extensions/extension/plugin
miniperf tool --offline --allow-unsigned-plugin --plugin local-stock-probe stock:fingerprint
```

The [service and command guide](services.md) shows how to check the digest. The `--offline` option tells the tool to avoid downloads. The plugin still runs with your permissions.

For a service that owns temporary state, the [shared counter](../../examples/extensions/shared-state-provider/index.mjs) uses `module: example-shared-state:counter` with `namespace: orders`. Its instances share state only inside one process. Its `check` returns `true`, which can end the session. Use [coordinated state](coordinate-workers.md) for multiple workers. To run a reviewed shell command at a lifecycle event, see the built-in [`shellexec` service](../../docs/services.md).

### Replace local execution with a provisioner

A `provisioners` contribution takes responsibility for the workload. MiniPerf calls `create({plan, config}, context)` and skips local executors. The [secret provider example](../../examples/extensions/secret-provider/index.mjs) demonstrates the lifecycle with a single check. It looks up an environment variable, emits its name and length and drops the value on shutdown. It supplies no credentials to another executor.

Save this as `vault.yaml`. Put only the variable name in YAML. Use dummy data since even the length can disclose information.

<!-- file: vault.yaml -->
```yaml
settings:
  plugins: [local-secret-provider]
provisioning: example-secret:vault
modules:
  example-secret:vault: {env: DEMO_TOKEN}
```

```sh
npm install --ignore-scripts --install-links ./examples/extensions/secret-provider
DEMO_TOKEN=sample miniperf -n --allow-unsigned-plugin vault.yaml
```

Expect one sample and exit 0. With `DEMO_TOKEN` unset, preparation fails with `Secret DEMO_TOKEN is not set`. A provisioner that allocates workers must stop them on cancellation and release resources even after a failed start.

For a bearer token in a request, use a [Journey secret binding](../../examples/ai/secret-binding/catalog.yaml). It keeps the token out of YAML while the built-in executor sends the request.
