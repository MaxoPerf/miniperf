# Extend MiniPerf
<!-- navigation {"group":"extending"} -->

Use a Journey tool to call your code from a step or hook. Use an SDK plugin to change how MiniPerf runs a workload or reads results. Start with a local file read and reuse the same npm package in a loop.

| What you want to do | Where to start |
| --- | --- |
| Change how the HTTP engine schedules, sends, checks or reports | [Write an engine plugin in one file](engine-plugins.md) |
| See which parts are built in and how they differ from yours | [List the built-in parts](engine-plugins.md#built-in-parts) |
| Measure an operation and print its timing | [Build a Workload plugin](extension.md#measure-a-file-read) |
| Run your function for each user, request or loop item | [Call a Journey function](journey-hooks.md#call-a-function-from-a-journey-hook) |
| Share steps, page objects or scripts | [Choose a tool source](journey-hooks.md#choose-a-source-for-the-function) or [reuse a flow or Git library](journey-hooks.md#share-helpers-across-projects) |
| Import another tool’s results or add a report | [Connect a reader, aggregator, listener and reporter](read-your-format.md#import-a-csv-and-report-failed-samples) |
| Measure queue lag or check prerequisites | [Add a monitor](read-your-format.md#fail-the-replay-on-queue-lag) or [an installer](read-your-format.md#check-a-prerequisite-before-running) |
| Control setup or where work runs | [Run a service or command](services.md#run-a-service-a-command-or-a-whole-workload) or [write a provisioner](services.md#replace-local-execution-with-a-provisioner) |
| Observe Journey events from a host program | [Subscribe to plugin hooks](journey-hooks.md#subscribe-to-journey-events-in-node) |
| Find and install a published plugin | [Use the plugin registry](install-plugins.md#find-and-install-a-published-plugin) |
| Connect a model, browser or agent | [Inference providers](../../docs/inference-providers.md#connect-an-inference-provider), [browser sessions](#supply-a-browser-session) or [read-only MCP tools](#give-an-mcp-client-a-read-only-result-tool) |

## Scaffold a plugin

The SDK creates a small TypeScript project that already works. Build it and check it before you change the code. The check runs the plugin on your computer, so use it only with code that you trust.

```sh
miniperf sdk scaffold my-probe --typescript
cd my-probe
npm install
npm run build
miniperf sdk check dist/index.js
```

Expect `Conformance passed`. To run this plugin in a test, [measure a file read](extension.md#measure-a-file-read).

## Supply a browser session

The [browser probe](../../examples/extensions/browser-provider/index.mjs) is a Workload executor. Load `local-browser-provider` in `settings.plugins` and set `executor: example-browser:probe` with a reviewed `url` on the execution. It emits a raw `page` event. A live probe requires `playwright-core` and its Chromium build. Its [launcher tests](../../examples/extensions/browser-provider/README.md) use a fake browser and check cleanup even when navigation fails.

For a Journey, [choose a session provider](browser-sessions.md#manage-browser-sessions-from-node) to launch a browser or attach to one. In a Node host, implement `BrowserSessionProvider` to integrate a third-party browser service. This local example adds a one-minute lease limit to the built-in attached provider. Save it as `lease.mjs`.

```js
import { BrowserSessionManager, attachedSessionProvider } from '@maxoperf/miniperf';

const attached = attachedSessionProvider('chromium', 'http://127.0.0.1:9222');
const lab = {
  ...attached,
  id: 'lab',
  kind: 'third-party',
  capabilities: () => ({ ...attached.capabilities(), maxLeaseMs: 60000 })
};
const sessions = new BrowserSessionManager([lab]);
console.log(sessions.report());
const session = await sessions.launch('lab', {browser: 'chromium', leaseMs: 30000},
  AbortSignal.timeout(5000));
await sessions.close(session.id);
```

Run `node lease.mjs` and check for `maxLeaseMs: 60000`. Try `leaseMs: 60001` to see the manager reject it. This checks lease handling only. The attached provider records an endpoint without opening a connection or shutting down the external browser. For a live run, supply an authorized endpoint, use it before closing the session and keep it private. Anyone who can reach the endpoint can control that browser.

## Give an MCP client a read-only result tool

To let an agent inspect the CSV replay, declare `mcp:read` and register `mcpTools`. The [latency budget tool](../../examples/integrations/mcp-result-tools/index.js) compares a filtered p95 with a budget. MiniPerf resolves the file inside the workspace and passes a redacted summary to `evaluate`.

```sh
npm install --ignore-scripts --install-links ./examples/integrations/mcp-result-tools
miniperf sdk check node_modules/example-miniperf-latency/index.js --capabilities mcp:read
```

Configure your [MCP client](mcp.md) to start this stdio server from the parent project. The explicit `--plugin` applies to this session.

```sh
miniperf mcp --workspace . --allow-unsigned-plugin --plugin example-miniperf-latency
```

Find `plugin.latency.budget` in `tools/list` and call it with these arguments.

```json
{"path":"replay/maxoperf-kpis.ldjson","options":{"budgetMs":15}}
```

Expect `p95Ms: 40` and `overBudget: true`. A negative budget fails input validation. For a tool that checks project validity instead, use [`source: 'diagnostics'`](../../packages/sdk/README.md#read-only-mcp-tools). Read-only describes the data contract. The worker runs with your account’s operating system permissions.

## Check compatibility before sharing

- Keep `manifest.packageVersion` equal to the npm package version. Check `sdkVersion` against the host SDK. The CLI and SDK have separate versions. Test the installed copy, then try the [upgrade and rollback example](../../examples/extensions/deployment/README.md).
- Treat `sdk check` as one test. It executes plugin code and checks selected contracts. Run the actual consumer with a passing and a failing fixture too. For a public package, [verify its signature and signer](https://miniperf.io/library/ref-operator.html#plugin-trust) before use.
- The loader warns with `MINIPERF_PLUGIN_DEPRECATED_KIND` and ignores `generators`, `converters` and `providers`. Choose an executor, reader, command tool or one of the specific provider interfaces above.
- Check [native driver support](../../docs/native-api-parity.md) before exporting a Journey. For [frozen local native HTTP controls](https://miniperf.io/library/ref-cli.html#native-ai-control-exports), the host can call reviewed project and control hooks. Other lifecycle hooks and arbitrary plugin code have no native translation. For engine-specific code, [run your own script](k6.md), [select a JMeter plugin](../../docs/native-tools.md#jmeter-plugins) or [add a native assertion plugin](native-api.md#use-a-plugin-in-an-existing-script) to a supported engine.
- Check [managed project restrictions](../../docs/maxoperf.md) before transfer. Local package installation, tool trust and workload permissions do not authorize a hosted run.

For integrations outside a test, use the [Node execution API](journey-hooks.md#use-the-node-api), [editor and language server](../../docs/editor.md), [shared compiler](https://miniperf.io/library/ref-intent.html#shared-compiler-pieces) or [read-only visual assertion host](../../docs/api-runtime.md#assert-over-a-private-socket).
