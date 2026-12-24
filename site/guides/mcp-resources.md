# Read MCP resources and reach a private MCP server
<!-- navigation {"group":"tools"} -->

Read a fixed resource from an MCP server in a journey. Bind a server on your machine through a tunnel when the test runs somewhere else.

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

Use an HTTPS origin or loopback HTTP. The fixed path accepts letters, digits, underscores, dots, tildes, hyphens and slash separators. Redirects, traversal, query strings, custom headers and credentials are rejected. Only use a server you trust. Binding a ready origin opens no public port. Matching development releases allow [separately approved fixed resource reads](#approve-fixed-mcp-resource-reads) on one deterministic worker. The [worker qualification path](../../docs/managed-worker.md#verify-a-worker-resource-grant) covers fixed reads with a separate supervisor grant. For compiler-only tools, review a separate frozen copy before cloud transfer.

To expose a local MCP server or app to another session with per-capability consent and credentials, use [`miniperf connect`](../../docs/connect.md).

Keep the session token out of tool descriptions, arguments and results. MiniPerf rejects empty or malformed SDK tunnel tokens before contacting the MCP server. If you see `Invalid tunnel credential`, check for whitespace or a trailing newline in the supplied token. The [AI tool filter](#resolve-an-mcp-tunnel-locally) rejects arguments and results containing the exact bound token during compilation and runtime. If you see `Unsafe AI tool data`, check the MCP response for echoed credentials before starting another run. A rejected result can follow a completed action.

## Approve fixed MCP resource reads

Review the frozen revision, tunnel destinations and each entry in `plan.mcpResources.reads`. Compare the digest against `resourceReview.sha256`. Only approve known, versioned resources with positive worker counts and zero evidence reads. The digest covers the declarations. It cannot guarantee what a server will return.

Use one worker without shared state, secrets, hooks or runtime AI. Supply the reviewed digest separately from the [tunnel mapping](bind-project.md#register-workspace-tunnels). A tunnel alone never authorizes tools. The `target` array holds your destination flags, as in [Exchange projects with MaxoPerf](exchange.md#exchange-projects-with-maxoperf).

```bash
save=(cloud register "${target[@]}" --revision REVISION --region us-east-1
      --workers 1 --seconds 600 --key save-stock-001 --output stock.review.json
      --tunnel-refs ../stock.tunnels.json --resource-sha256 "$APPROVED_SHA256")
miniperf "${save[@]}"
miniperf "${save[@]}" --apply
```

With the SDK, use `await managedJourneys(scope).register({key, region, revision, workers: 1, seconds: 600, tunnelRefs, resourceSha256: approvedSha256})`. Compare `test.resourceSha256` and `test.resourceReads` in the saved review with the frozen plan before authorizing a launch. Register again after any change.

For example, the following entry means two places in the frozen plan read `inventory.policy` from version 1.0.0 of the MCP server through the `stock` tunnel.

```json
{"name":"inventory.policy","tunnel":"stock","version":"1.0.0","worker":2,"evidence":0}
```

The `worker` field counts static call sites. Loops, users and iterations can multiply the actual requests. The `evidence` field counts reads for AI evaluation and must be zero for this managed mode. The server derives these details from the frozen source. Leave `resourceReads` out of registration, launch and receipt requests.

For local MCP, call `cloud_review` with `schemaVersion: "1.2.0"` and the saved test ID. Version 1.1.0 returns the digest alone for these reads. Version 1.0.0 rejects reviews with resource grants. When a review contains only the digest, inspect the matching frozen project to identify the resources before approval.

## Resolve an MCP tunnel locally

The planner walks expanded steps, AI tool grants and hooks with `referencedToolNamespaces`. Each referenced namespace resolves through the project's server registry. The selected aliases join the ordinary tunnel requirements. Offline discovery uses the same server schema and opens no connection.

The compiler can use an existing binding without launching a browser. Live compilation and execution share their operation's tunnel lifetime with tool registries. A per-user client resolves the alias to a validated origin, appends the fixed path and rejects redirects on every HTTP request. The declaration and version pin belong to the project. The actual origin is a launch input. Changing the server can change fresh tool results. A managed tunnel binding alone cannot enable project tools.

For a [credentialed MCP tunnel](#bind-an-mcp-server-through-a-tunnel), the SDK validates the original token with the CLI’s character and length checks before storing it. HTTP and the AI filter must see the same literal value. The registry adds the selected session token to the AI step’s sensitive values. A matching argument stops before dispatch. A matching result stops before delivery to the model. A matching description leaves only the granted method name. These checks cover literal token values. A server must still exclude transformed credentials and other private data.
