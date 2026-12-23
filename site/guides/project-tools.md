# Bring a tool into a project
<!-- navigation {"short":"Bring a tool into a project","group":"tools"} -->

Import only the methods you need. Inspect their permissions and the data they can receive before allowing calls.

## Use the Node API

Run `node sdk.mjs` from the example directory with the fixture running. The [complete example](../../examples/api/journey/sdk.mjs) imports the same planning, compilation and execution functions used by the CLI. Keep the abort signal alive for the entire run. The sample callback receives measurements as users execute. The returned report identifies the results directory. A failed operation can reject the promise, so collect results in a finally block when debugging failures.

## Extend the test

The library example calls JavaScript. You can also save this Python function in `price.py` next to a separate project.

```python
def total(*, quantity, cents):
    return quantity * cents
```

```yaml
# part of a file
tools:
  price:
    python: ./price.py
scenarios:
  totals:
    steps:
      - forEach: [1, 2]
        as: units
        steps:
          - call: price.total
            with: {quantity: "${units}", cents: 100}
            save: total
          - assert: {expression: "total >= 100"}
```

Run with `--trust-tools`. Each Python invocation receives keyword arguments. Executable tools use `command` and an optional `args` list. HTTP tools use `http` with a URL. An executable reads stdin and writes stdout. HTTP receives a POST. Both accept `{"schemaVersion":1,"method":"total","arguments":{"quantity":2,"cents":100}}` and return `{"schemaVersion":1,"result":200}`.

The [tool sources project](../../examples/browser/guided/tool-sources.yaml) runs all three against a local service.

To call an MCP server from a journey, declare its transport and bind a tool namespace. Replace the server command and method with ones your server provides.

```yaml
# part of a file
mcp:
  servers:
    warehouse: {command: node, args: [warehouse.mjs]}
tools:
  inventory: {mcp: warehouse}
scenarios:
  stock:
    steps:
      - call: inventory.lookup
        with: {sku: book}
        save: available
```

For Streamable HTTP, replace the command and arguments with `url`. Scope access to trusted servers. Tool calls can have external effects. Verify the outcome before retrying a failed call.

Within one run, users can publish and await values, increment counters, push and pop queue items, and meet at a barrier. Set a timeout on each wait in case a user never reaches it. The default is 30 seconds. When a user fails in a journey with shared actions, MiniPerf interrupts the other users, including blocked readers. Reducing concurrency lets active iterations finish. Make sure enough users remain to reach the next barrier.

The same limits apply on one runner and across coordinated workers. Each JSON value can occupy up to 64 KiB, including quotes and escapes. Shared variables, including initial values, allow 1,024 names and 512 KiB combined. All queues together allow 1,024 pending items and 4 MiB. A write over the limit fails the run. Reduce the payload or drain the queue more often. Each new run starts with its declared variables and empty queues.

## Add a code library

Copy your own page objects or helpers into a project from a Git commit or a MaxoPerf workspace library. MiniPerf writes them to `libraries/NAME/`. From there they are ordinary project files. Tool pins, `--frozen` runs and project bundles cover them, so execution needs no Git access and no account.

Preview first, then apply the revision you reviewed. Replace `OWNER/REPO`, `FULL_SHA` and `REVIEWED_SHA`.

```sh
miniperf project add-library auth --git https://github.com/OWNER/REPO.git --commit FULL_SHA --path pages
miniperf project add-library auth --git https://github.com/OWNER/REPO.git --commit FULL_SHA --path pages \
  --apply --revision REVIEWED_SHA
```

Declare the files you want to call as [project tools](#inspect-project-tools).

```yaml
tools:
  auth:
    module: libraries/auth/login-page.ts
    class: LoginPage
    inject: [page]
```

`--commit` takes a full commit SHA. Branches and tags are refused, because they move. Git uses your own credential setup. Keep passwords out of the URL. The command downloads files without running them. It skips hidden files, `node_modules` and key files such as `*.pem`, and refuses links and submodules. A library holds up to 256 files and 8 MiB. Install its third-party packages in your project as usual.

`library.json` in the new directory records the source and a hash per file. To update, review and remove `libraries/NAME/`, add the new commit and compile again.

For a workspace library, set `MAXOPERF_API_KEY` and `MAXOPERF_ACCOUNT_ID`. Set `MAXOPERF_WORKSPACE_ID` if two workspaces use the same name. `--library NAME` takes the latest version and `NAME@VERSION` a specific one.

```sh
miniperf project add-library auth --library auth@3
```

Workspace libraries need server support that is not released yet. MiniPerf expects these two read operations under `MAXOPERF_API_URL`, with bearer authorization and `X-Account-Id`.

| Request | Response |
| --- | --- |
| `GET /v1/libraries?name=NAME&workspaceId=ID` | `{"libraries":[{"libraryId":"lib-0123456789","name":"auth","latestVersion":3}]}` |
| `GET /v1/libraries/{libraryId}/versions/{version}/files` | `{"version":3,"files":[{"path":"login.mjs","sha256":"HEX","contentBase64":"..."}]}` |

A version is immutable. MiniPerf checks every file hash and applies the same path and size limits as for Git.

## Import selected MCP methods

Start from an existing agent configuration in the project directory. MiniPerf looks at `.mcp.json` by default. Choose another workspace JSON file with `--from`, for example `.cursor/mcp.json`. Paths are relative to the project file. Provide strict JSON with exactly one of `mcpServers` and `servers`. Local script paths may start with `${workspaceFolder}/` and HTTP servers can use either `url` or `httpUrl`. Resolve editor inputs, comments and credentials separately. The command lists server names and supported transports. It never searches your home directory or contacts a server.

Try this in a built checkout. Review the [configuration](../../examples/api/journey/warehouse.config.json), [server source](../../examples/api/journey/warehouse.mjs) and [starter](../../examples/api/journey/stock.yaml). Make a working copy in the same directory so the script resolves correctly.

```sh
cd examples/api/journey
cp stock.yaml my-stock.yaml
miniperf project import-mcp my-stock.yaml --from warehouse.config.json
miniperf project import-mcp my-stock.yaml --from warehouse.config.json \
  --server warehouse --as inventory --method lookup
```

`--from` also accepts a copy of a Codex `config.toml` in the workspace and reads its `[mcp_servers.NAME]` tables. Entries with `env`, tokens, headers or other settings are left for manual review.

The preview shows the selected server, namespace, methods and a revision. Repeat `--method` to select more methods. For automation, use `--json` and keep the returned `revision` with the review. After reviewing the source, replace `REVIEWED_SHA` with that value.

```sh
miniperf project import-mcp my-stock.yaml --from warehouse.config.json \
  --server warehouse --as inventory --method lookup --apply --revision REVIEWED_SHA
miniperf project tools my-stock.yaml
miniperf compile my-stock.yaml
miniperf run my-stock.yaml --trust-tools --frozen --json
```

Check that only `inventory.lookup` appears with AI disabled. The new server and method declarations go into your project YAML. Review the resulting diff before running. The import refuses to replace an existing namespace or server. If the project, JSON file, entry script or method selection changes, obtain a fresh preview. The review does not cover interpreter binaries, transitive imports or remote server changes.

Supported automatic imports include a single project-local Node or Python script and HTTP MCP endpoints over HTTPS or loopback. Keep tokens out of URLs, names and paths. Files must be regular UTF-8 files up to 1 MiB without symlinks or hard links. Custom launchers, environment entries, headers, URL credentials, queries and fragments require manual configuration. Import grants direct access to only the selected methods. Subsequent execution still needs `--trust-tools`. [AI access](#let-ai-consult-a-tool) requires additional explicit grants.

## Inspect project tools

Inspect the [inventory project](../../examples/api/journey/inventory.yaml) and its [stdio server](../../examples/api/journey/warehouse.mjs). Run these commands from the repository root.

The file [`inventory.yaml`](../../examples/api/journey/inventory.yaml):

<!-- file: examples/api/journey/inventory.yaml -->
```yaml
# Call a warehouse tool directly and through AI
# The warehouse server runs warehouse.mjs over stdio. The inventory namespace
# exposes lookup with a sku argument. The AI step explicitly lists
# inventory.lookup.
version: 1
mcp:
  servers:
    warehouse:
      expectedVersion: "1.0.0"
      command: node
      args: [warehouse.mjs]
tools:
  inventory:
    mcp: warehouse
    timeoutMs: 10000
    functions:
      lookup:
        parameters: [sku]
        ai: true
scenarios:
  stock:
    steps:
      - call: inventory.lookup
        with: {sku: book}
        save: available
      - assert: {expression: "available.quantity > 0"}
      - ai:
          instruction: 'Call inventory.lookup with {"sku":"book"}'
          tools: [inventory.lookup]
        save: checked
      - assert: {expression: "checked.quantity > 0"}
```

```sh
cd examples/api/journey
miniperf project tools inventory.yaml
miniperf project tools inventory.yaml --json
```

Look for `inventory.lookup(sku)`, a 10-second timeout and AI eligibility. In JSON, `inventory.lookup` lists `["compile", "runtime"]` under `aiPhases`. An empty list means no AI access. Page objects with `ai: true` list only `runtime` because a compiler consultation has no live page. You can still [schedule a future call](#compile-a-tool-call-for-replay) from a compile instruction. The offline catalog reads declarations only. You can inspect a project before installing its modules, starting a browser or supplying credentials. The [local agent](../../docs/assistants.md#inspect-a-project-before-editing) can read the same catalog.

A `module` tool can be a plain JavaScript or TypeScript file, with no SDK import. TypeScript needs Node.js 22.18 or later and may use type annotations only, so `enum` and other syntax that needs compiling fails. A `package` tool names an installed npm package. MiniPerf loads its `require` entry, or its `import` entry when the package has no other.

Use `--json` to check `effects` and `permissions` on each namespace. For `inventory`, `start-process` means that even connected discovery can start the warehouse command. The offline listing starts nothing.

| Permission | What to check |
| --- | --- |
| `localExecution` | `trust-tools` requires `--trust-tools` in the CLI or `trustTools: true` in the SDK. Review the code or destination first. |
| `connectedDiscovery` | `trust-tools` allows an explicitly trusted CLI connection to one MCP namespace. Other sources report `unsupported`. |
| `managedExecution` | The stdio example reports `unsupported`. Only fixed resource methods on a versioned MCP tunnel can report `resource-review-required`. Follow the [frozen project review](bind-project.md#approve-fixed-mcp-resource-reads) before seeking approval. |

The primary effect is `load-module` for JavaScript modules and packages, `start-process` for commands, Python and stdio MCP, or `http-request` for HTTP and tunneled MCP. Additional entries identify page injection (`page-access`), nonempty header or environment settings (`configured-headers`, `configured-env`) and a required tunnel (`tunnel-binding`). These describe how MiniPerf reaches the tool. A method can have other effects, including writes. The catalog cannot verify the method’s behavior.

Review the server command, arguments, environment and source before connecting. For HTTP servers check the destination and headers. Connecting can run arbitrary startup code or transmit credentials. Give the **tool namespace** (`inventory`) even when the server has a different name (`warehouse`).

```sh
miniperf project tools inventory.yaml --connect inventory --trust-tools --json
```

This starts one server and lists methods without calling them. Add `--descriptions` to include the declared `description` values. Review them before you share the output. The SDK and the local agent omit them. For a server that advertises an output schema, the connected listing also shows its top-level output names and types. Check for `server.version` of `1.0.0`, a required string input named `sku` and an empty `server.missing` array. A missing declared method produces a report and exit code 1. Check spelling and server version before changing the grant. Discovery stops on repeated cursors, beyond 16 pages or 512 methods, or after the shorter of the configured timeout and 30 seconds.

- A `functions` map restricts direct calls. Extra methods appear as blocked. Omitting the map permits dynamic direct calls and grants no AI access.
- `ai: true` makes a method eligible. [Grant it to a specific step](#let-ai-consult-a-tool) and explicitly trust execution when running.
- Compare advertised inputs manually. Discovery checks method presence. It cannot verify parameter compatibility, effects or results. Treat names from the server as untrusted and keep secrets out of identifiers.

To exercise the reviewed example, compile and run it. The server returns three copies of the book. The assertion fails if the saved quantity is zero.

```sh
miniperf compile inventory.yaml
miniperf run inventory.yaml --trust-tools --frozen --json
```

## Try or add one tool

Call one declared method without running a journey. This executes the tool, so review it first and pass `--trust-tools`. Add `--json` for a JSON result. Configured credentials are replaced with `***` in the output, and results over 256 KiB are refused. Page classes need a live page and cannot be tried this way.

```sh
miniperf project tools try inventory.lookup inventory.yaml --args '{"sku":"book"}' --trust-tools
```

Add a module, package, Python, command or HTTP tool with only the methods you name. The first command previews the YAML. `--write` saves it. Nothing is loaded or started, the method gets no AI access and an existing namespace is never replaced. Name the source with `--module FILE`, `--package NAME`, `--python FILE`, `--command CMD` or `--http URL`. `--arg=VALUE` passes one argument to a command and can be repeated. For MCP servers use `miniperf project import-mcp`.

Start from your own `miniperf.yaml`, for example:

<!-- file: miniperf.yaml -->
```yaml
version: 1
scenarios:
  check:
    steps:
      - request: http://127.0.0.1:41417/api/books
```

```sh
miniperf project tools add stock miniperf.yaml --module stock.mjs --function lookup:sku
miniperf project tools add stock miniperf.yaml --module stock.mjs --function lookup:sku --write
```

## Bind an MCP server through a tunnel

A developer can use a loopback MCP server while a teammate uses a different HTTPS endpoint. Keep the alias and path in Git. Supply the origin at launch. This requires journey schema 1.13.0 or later.

```yaml
mcp:
  servers:
    warehouse:
      tunnel: stock
      path: /mcp
      expectedVersion: "1.0.0"
```

Try the [inventory project](../../examples/api/journey/mcp-tunnel.yaml) from a built checkout. In one terminal run `node examples/api/journey/warehouse-http.mjs`. Leave the server running. In another terminal run the following commands.

The file [`mcp-tunnel.yaml`](../../examples/api/journey/mcp-tunnel.yaml):

<!-- file: examples/api/journey/mcp-tunnel.yaml -->
```yaml
# Read an MCP resource through a named tunnel
# The warehouse server expects version 1.0.0 at /mcp through the stock tunnel. The
# policy function pins one resource URI. The scenario reads it directly and through
# an AI instruction.
version: 1
mcp:
  servers:
    warehouse:
      expectedVersion: "1.0.0"
      tunnel: stock
      path: /mcp
tools:
  inventory:
    mcp: warehouse
    timeoutMs: 10000
    functions:
      policy:
        resource: warehouse://books/policy
        ai: true
scenarios:
  policy:
    steps:
      - call: inventory.policy
        save: policy
      - assert: {expression: "policy === 'Reserve only books in stock.'"}
      - ai:
          instruction: Call inventory.policy
          tools: [inventory.policy]
        save: reviewed
      - assert: {expression: "reviewed === policy"}
```

```sh
cd examples/api/journey
export STOCK=http://127.0.0.1:41419
miniperf plan mcp-tunnel.yaml --explain
miniperf project tools mcp-tunnel.yaml
miniperf project tools mcp-tunnel.yaml --connect inventory --trust-tools --tunnel stock=STOCK
miniperf compile mcp-tunnel.yaml
miniperf run mcp-tunnel.yaml --frozen --trust-tools --tunnel stock=STOCK --json
```

The plan lists `stock`. Offline discovery reports `mcp-tunnel`. Connected discovery checks the version and lists `inventory.policy`. The test reads the warehouse policy directly, then checks that the scheduled AI call returns the same text. No model or MaxoPerf account is needed. Stop the fixture with Ctrl+C.

From the same directory, the SDK equivalent for replay is

```js
import {runJourney} from '@maxoperf/miniperf';

await runJourney('mcp-tunnel.yaml', {
  signal: AbortSignal.timeout(30000),
  directory: 'results/stock',
  frozen: true,
  trustTools: true,
  tunnels: {stock: process.env.STOCK}
});
```

To let a compiler consult the resource, declare `ai: true` on the method and include `tools: [inventory.policy]` on the AI step. Pass the same tunnel and trust options to `compileJourney` with your compiler, or use `--tunnel stock=STOCK --trust-tools` with a CLI compiler provider. For a required runtime lookup, use `tools: [{call: inventory.policy}]`. Review what the provider will receive. Frozen replay can still contact the server and read fresh data.

Use an HTTPS origin or loopback HTTP. The fixed path accepts letters, digits, underscores, dots, tildes, hyphens and slash separators. Redirects, traversal, query strings, custom headers and credentials are rejected. Only use a server you trust. Binding a ready origin opens no public port. Matching development releases allow [separately approved fixed resource reads](../../docs/journeys.md#approve-fixed-mcp-resource-reads) on one deterministic worker. The [worker qualification path](../../docs/journey-internals.md#verify-a-worker-resource-grant) covers fixed reads with a separate supervisor grant. For compiler-only tools, review a separate frozen copy before cloud transfer.

To expose a local MCP server or app to another session with per-capability consent and credentials, use [`miniperf connect`](../../docs/connect.md).

Keep the session token out of tool descriptions, arguments and results. MiniPerf rejects empty or malformed SDK tunnel tokens before contacting the MCP server. If you see `Invalid tunnel credential`, check for whitespace or a trailing newline in the supplied token. The [AI tool filter](../../docs/journey-internals.md#resolve-an-mcp-tunnel-locally) rejects arguments and results containing the exact bound token during compilation and runtime. If you see `Unsafe AI tool data`, check the MCP response for echoed credentials before starting another run. A rejected result can follow a completed action.

## Read an MCP resource

Use a resource when a server already publishes reference text, such as a warehouse policy. Give the URI a local name under a declared MCP namespace. This needs journey schema 1.12.0 or later.

```yaml
tools:
  inventory:
    mcp: warehouse
    functions:
      policy:
        resource: warehouse://books/policy
        ai: true
```

Read the [complete example](../../examples/api/journey/resource.yaml) and [server](../../examples/api/journey/warehouse.mjs). From a built checkout, run these commands.

The file [`resource.yaml`](../../examples/api/journey/resource.yaml):

<!-- file: examples/api/journey/resource.yaml -->
```yaml
# Read a fixed resource from a local MCP server
# MiniPerf can launch warehouse.mjs over stdio. The inventory.policy function
# points to warehouse://books/policy. The first read saves policy and the AI-
# assisted read saves reviewed.
version: 1
mcp:
  servers:
    warehouse:
      expectedVersion: "1.0.0"
      command: node
      args: [warehouse.mjs]
tools:
  inventory:
    mcp: warehouse
    timeoutMs: 10000
    functions:
      policy:
        resource: warehouse://books/policy
        ai: true
scenarios:
  policy:
    steps:
      - call: inventory.policy
        save: policy
      - assert: {expression: "policy === 'Reserve only books in stock.'"}
      - ai:
          instruction: Call inventory.policy
          tools: [inventory.policy]
        save: reviewed
      - assert: {expression: "reviewed === policy"}
```

```sh
cd examples/api/journey
miniperf project tools resource.yaml
miniperf project tools resource.yaml --connect inventory --trust-tools --json
miniperf compile resource.yaml
miniperf run resource.yaml --frozen --trust-tools
```

For an offline SDK review, pass the project YAML text to `inspectJourneyTools`. It returns the same catalog as `miniperf project tools --json` and the local agent's `project_tools`.

```js
import { readFile } from 'node:fs/promises'
import { inspectJourneyTools } from '@maxoperf/miniperf'

const yaml = await readFile('resource.yaml', 'utf8')
const { tools } = inspectJourneyTools(yaml)
for (const tool of tools) {
  console.log(tool.namespace, tool.effects, tool.permissions)
  console.log(tool.methods.filter(method => method.resource))
}
```

Connected inspection checks whether the server lists the declared URI. Look for `inventory.policy` under `server.resources`. Discovery reads no content. The example uses a direct `call`, then schedules a second read with `Call inventory.policy`. Both reads happen during execution. Frozen replay pins the declaration and reads the current text each time.

For a visual check, add `tools: [{call: inventory.policy}]` to the runtime step. A string grant lets a compiler or evaluator decide whether to read it. Both AI paths require `ai: true`, explicit step access and tool trust. Review the content before sharing it with a provider. Leave AI disabled for direct reads of private data.

Resource methods take no arguments. Use a fixed URI without credentials, interpolation, query or fragment. MiniPerf asks the configured MCP server to read it over stdio or Streamable HTTP. It accepts a single matching text item up to 64 KiB. AI results also pass the smaller 16 KiB JSON and sensitive data checks. Binary files, templates and multiple items are unsupported. A tool with the same name cannot substitute for a resource.

## Check an MCP server version

The inventory project expects the stdio server to report `1.0.0`. Use the same optional field for a remote server.

```yaml
mcp:
  servers:
    warehouse:
      url: https://warehouse.example.test/mcp
      expectedVersion: "1.0.0"
```

Use a quoted string of one to four numeric components. MiniPerf compares the exact server version from the MCP handshake. A mismatch stops the connection before listing or calling tools. This applies to discovery, direct calls, hooks and AI consultations. A process may already have started or received credentials during initialization. The version is self-reported, so review the service and its source independently.

On mismatch, check the selected endpoint or local installation and its release notes. Restore the reviewed version or review the new release, edit `expectedVersion` and recompile affected scenarios. Changing the declaration invalidates their frozen locks. Without a pin, the catalog can display a numeric version and the client accepts other versions too.

## Tool calls, failures and receipts

MiniPerf never sends a failed or cancelled tool call again. Check its effects before you run it again.

A failed call names the tool and one of these codes: `tool_error` (the tool reported failure), `protocol_error` (an MCP JSON-RPC error), `disconnected`, `timeout` (the call passed its `timeoutMs`), `invalid_output` (a reply MiniPerf cannot read) or `failed`. The message never includes text from the tool or server. When an MCP server restarts or a connection attempt fails, one call can fail and the next call connects again.

A local run appends one line for each direct and hook call to `<run id>.tools.ldjson` in the results directory. It records `callId`, tool name, outcome, duration, hook and, for a user's calls, scenario, user and iteration. It records no arguments or results. `callId` identifies one invocation, so a tool can use it as an idempotency key. Module functions receive it as `context.callId`, HTTP tools as the `Idempotency-Key` header and MCP servers as `_meta["miniperf/callId"]`. Python and command tools and page classes do not receive it. Calls that a model requests are bounded separately and have no receipt. Managed runs write no tool receipts.

Tools cannot call other tools, and a hook's own call runs no `Tool` hooks, so tool calls never recurse.

## Compile a tool call for replay

The [inventory example](../../examples/api/journey/inventory.yaml) calls the warehouse twice per user iteration. The first step calls the function directly. The second lookup uses an AI instruction. Compiling it needs a provider.

```yaml
- ai:
    instruction: 'Call inventory.lookup with {"sku":"book"}'
    tools: [inventory.lookup]
  save: checked
- assert: {expression: "checked.quantity > 0"}
```

Open `inventory.lock.yaml` after compilation. The native entry records one `call: inventory.lookup` with `sku: book`. Ordinary compilation and preview for this instruction need no inference, start no server and leave the quantity unknown. At execution the regular tool handler runs the function and assigns the result to `checked`. A frozen run still needs access to the server.

| Operation | Inventory lookups for the example |
| --- | ---: |
| `project tools`, including connected discovery | 0 |
| Agent `journey_compile` preview | 0 |
| `compile inventory.yaml` | 0 |
| `compile inventory.yaml --live --trust-tools` | 2 |
| `run inventory.yaml --frozen --trust-tools` | 2 |

Use exactly one method in `tools` and set `ai: true` on its declaration. Supply named scalar values in a JSON object with unique keys matching any declared parameter list. Omit `with` for a no-argument method. Keep sensitive data out of instructions and locks. Use a direct YAML `call` for structured arguments or private bindings. A model cannot add an executable call to the lock. Editing the method or arguments in the lock fails source verification even if you recompute the output digest. Recompile from the reviewed YAML with a MiniPerf version that understands tool actions.

When the compiler needs a tool's answer to decide what action to generate, follow the next section. Such a consultation can have effects during ordinary compilation.

## Let AI consult a tool

Check compile-time lookups with `--check tools` and runtime lookups with `--check runtime-tools`. A model can pass vision and compilation while skipping a lookup during a visual assertion. A method grant lets the model ask for a result. It does not guarantee a call. When the test must consult inventory, use an explicit `call` step and assert its saved result.

```sh
miniperf ai probe --provider local --endpoint http://127.0.0.1:8080/v1 --model MODEL --check runtime-tools --json
miniperf ai probe --provider local --endpoint http://127.0.0.1:8080/v1 --model MODEL --check runtime-tools --json --send
```

For the SDK, use `probeJourneyProvider(config, 'runtime-tools')` to preview. After approval, pass `true` as the third argument. On failure, `toolCalled` describes the failed observation. Earlier observations may already have completed a lookup.

Grant only the methods a step needs. This example lets a compiler and a runtime evaluator consult the same inventory server. Supply the actual server file and a provider with visual support for the second step.

```yaml
# part of a file
mcp:
  servers:
    warehouse: {command: node, args: [warehouse.mjs]}
tools:
  inventory:
    mcp: warehouse
    functions:
      lookup: {ai: true}
scenarios:
  stock:
    steps:
      - go: https://example.test/items
      - ai:
          instruction: Select the first in-stock title
          tools: [inventory.lookup]
      - ai:
          mode: runtime
          action: assert
          instruction: Verify that the selected item is still in stock
          tools: [inventory.lookup]
```

The model receives each granted tool's `description` and argument names. For a method with `parameters`, it receives those. For an MCP method without them, it receives the input names, types and required flags that the server advertises. Server descriptions are not forwarded. A declaration that contains a configured credential reaches the model as a name only. For HTTP tools and MCP servers, MiniPerf also checks private header values after trimming whitespace and checks the token alone for Basic and Bearer authentication.

MiniPerf rejects unsafe arguments before calling the tool. Once it sends the call, a lost or unreadable reply leaves the effect uncertain. This includes non-text MCP results, responses over the HTTP tool limit of 1 MiB and results rejected by the AI credential check or its 16 KiB limit. MiniPerf withholds the result from the model and reports `RUNTIME_AI_ACTION_UNCERTAIN` on the runtime step. Redirects, gateway failures and internal JSON-RPC errors also leave the effect uncertain. Check the effect at the destination before repeating the step.

An HTTP 401 or 403, an MCP method lookup failure or an explicit MCP `isError` reply identifies a refusal. A `command` tool can report failure with a nonzero exit code. On Windows, MiniPerf treats exit code 1 as uncertain because the operating system can report the same code when it terminates a process.

For a `python` tool, the interpreter can fail while writing a result after the function has returned. A nonzero interpreter exit therefore leaves the AI step uncertain. Check the function’s effects before retrying.

Choose a provider with `miniperf ai use` and add `--trust-tools` during compilation and runtime only after reviewing the project. Each method needs both a function grant and a per-step request. The provider can request up to four calls during one inference. Repeated requests with identical arguments are refused by the provider adapter. Review any side effects before retrying a failed step. Tool results can reach the selected model. Keep private data out of results even with credential filtering. Frozen replay reuses compiled actions and still allows explicitly configured runtime decisions. Preview never calls a tool.

### Ask a local model for exactly one click

Use this step when your approved MCP method `shop.locate` takes no arguments and returns a CSS selector. The model can ask MiniPerf for the selector. The lookup runs during compilation. The only browser action you authorize in this step is a click.

```yaml
- ai:
    instruction: Ask shop.locate with empty arguments for the reservation button CSS selector, then click it.
    tools: [shop.locate]
    action: [click]
```

Omit `action` for an open-ended task such as checkout. Keep `action: [click]` here so an unexpected typing step fails compilation. Review the selected target in the lock before replay. A list constrains the kinds and order of actions. It cannot prove the selector is correct.

First check the model with generated data.

```sh
miniperf ai probe --provider local --endpoint http://127.0.0.1:8080/v1 --model MODEL --check tools --json
miniperf ai probe --provider local --endpoint http://127.0.0.1:8080/v1 --model MODEL --check tools --json --send
```

A passing probe requires a host request followed by an exact match to the returned selector. When `toolCalled` is true on failure, check the tool's effects before retrying. To exercise a real stdio server with a fresh selector and Chrome, use the [local model integration check](../../docs/journey-internals.md#verify-a-local-model-with-an-mcp-server).

[Journey YAML reference](https://miniperf.io/library/ref-journey.html) · [Back to the learning paths](../../docs/journeys.md#choose-a-learning-path)
