# Check test data with a service and call a tool from YAML

Two performance runs are hard to compare if the input catalog changed. Use a command tool to fingerprint the catalog you reviewed, then let a service verify it before the executor starts. For a functional check, call the same package from a journey hook and assert the quantity for each book.

Start with the [extension setup](extension.md). Run the commands below from `stock-lab` with its local MiniPerf command on your path. All three integrations use the [same package](../../examples/extensions/extension/plugin/index.mjs).

| Where you need the logic | Entry point | Result |
| --- | --- | --- |
| In a terminal, on demand | `stock:fingerprint` | Prints a digest and exits |
| Before the workload starts | `stock:guard` | Stops the run if the input changed |
| Before each journey loop item | `catalog.quantity` | Saves a number for the next assertion |

## Review the installed input

Use MiniPerf 0.1.1 or later. Each `--allow-unsigned-plugin` grants permission for that invocation. Only use it with the reviewed example in this directory. The tool reads the file next to the installed plugin. Inspect that exact file, then run the tool.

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
