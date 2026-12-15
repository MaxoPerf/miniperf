# SDK changelog

Versions follow `SDK_VERSION`. A plugin declares the range it supports in `manifest.sdkVersion`, and the host refuses a plugin whose range excludes its SDK. Within a version, changes are additive: a field or export is never removed or retyped. The frozen export list is checked against `packages/sdk/test/abi-0.1.0.json`.

## 0.1.0

### Tool ABI

- A trusted tool function is `(args, context) => Output | Promise<Output>`. The context carries `signal`, `run`, `user`, `page`, `getPage`, `hook`, `phase` and `scenario`. `hook` and `phase` are present only when a hook or a model consultation calls the function. Treat every field except `signal` as optional.
- `JourneyHook` names the declaring scope and the project event that triggered the call.

### Plugin contributions

- Typed `hooks` contributions subscribe to journey project events with `priority`, `timeoutMs`, `retries`, `onFailure` and declared `permissions`. Each permission must also appear in the manifest capabilities.
- `monitorSources`, `inferenceProviders` and `mcpTools` are additive contribution kinds. `mcpTools` need the `mcp:read` capability and `inferenceProviders` need `assistant:inference`.
- Reporters may implement `create`, the lifecycle phases, `onSample` and `flush`.

### Capability negotiation

- `manifest.optionalCapabilities` names host capabilities the plugin can run without. A host that lacks one loads the plugin anyway and reports it as unavailable; a host that has it grants it. An older host ignores the field, so name a capability here, not in `capabilities`, when the plugin must also load on hosts that do not know it. Schema `plugin-manifest` 1.1.0.

### Guidance for plugin authors

- Every hook the host calls on a namespaced plugin contribution is bounded by `settings.plugin-timeout`, except `prepare` and `startup`. Honor `signal`, and expect `shutdown` and `postProcess` to run after a fault.
- Contributions run only locally. A cloud workload that selects one is refused before upload.
- Signature verification of installed plugins is not part of this version.
