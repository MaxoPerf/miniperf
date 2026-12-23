# SDK changelog

Versions follow `SDK_VERSION`. A plugin declares the range it supports in `manifest.sdkVersion`, and the host refuses a plugin whose range excludes its SDK. Within a version, changes are additive: a field or export is never removed or retyped. The frozen export list is checked against `packages/sdk/test/abi-0.1.0.json`.

## Unreleased

Changes after the published `@maxoperf/miniperf` 0.1.0.

### Engine plugins (preview)

- New contribution kinds `schedulers`, `transports`, `requestHooks`, `extractors`, `checks`, `steps` and `dataSources`, with their types. Outputs use `listeners`. These contracts are in preview and may change in a minor release. A CLI older than them answers `Invalid contribution kind`.
- A plugin can be one project file that exports `contributions`, with no package or manifest. A manifest in it may set only `id`, `configSchema` and `sampleKinds`. A run imports it, or a package that the journey names, only with `--trust-tools`. Engine plugins run in local MiniPerf only.
- `sdk scaffold <file.ts> --kind KIND` writes such a file.
- An output may carry `schema` for its options, and a sample consumer needs no `check`. The first argument of `admit` is `slot`, the position in the `execution` row from 0.
- `sdk check` accepts project files and tests every engine part and output against its contract. It runs the plugin code. A package whose listeners have no sample options, and that has something else to check, skips them with a message.

### Built-in plugin

- MiniPerf's own parts are registered as the plugin `miniperf`, so no other plugin can use that ID. `miniperf plugin list --built-in` lists them. The contracts for other plugins do not change.

### Capability negotiation

- `ERROR_BODY_CAPTURE_CAPABILITY` (`capture:error-bodies`): an executor plugin lists it in `manifest.optionalCapabilities` when it emits `failed-exchange` events. With `captureErrorBodies` on, the host reports capture as unavailable for plugin executors that do not declare it.
- `manifest.optionalCapabilities` names host capabilities the plugin can run without. A host that lacks one loads the plugin anyway and reports it as unavailable; a host that has it grants it. An older host ignores the field, so name a capability here, not in `capabilities`, when the plugin must also load on hosts that do not know it. Schema `plugin-manifest` 1.1.0.

### Plugin signatures

- The host now verifies plugin signatures and refuses an unsigned plugin unless you opt in with `--allow-unsigned-plugin`, `settings.pluginTrust.allowUnsigned` or `MINIPERF_ALLOW_UNSIGNED_PLUGINS=1`. 0.1.0 loaded unsigned plugins.

## 0.1.0

### Tool ABI

- A trusted tool function is `(args, context) => Output | Promise<Output>`. The context carries `signal`, `run`, `user`, `page`, `getPage`, `hook`, `phase` and `scenario`. `hook` and `phase` are present only when a hook or a model consultation calls the function. Treat every field except `signal` as optional.
- `JourneyHook` names the declaring scope and the project event that triggered the call.

### Plugin contributions

- Typed `hooks` contributions subscribe to journey project events with `priority`, `timeoutMs`, `retries`, `onFailure` and declared `permissions`. Each permission must also appear in the manifest capabilities.
- `monitorSources`, `inferenceProviders` and `mcpTools` are additive contribution kinds. `mcpTools` need the `mcp:read` capability and `inferenceProviders` need `assistant:inference`.
- Reporters may implement `create`, the lifecycle phases, `onSample` and `flush`.

### Guidance for plugin authors

- Every hook the host calls on a namespaced plugin contribution is bounded by `settings.plugin-timeout`, except `prepare` and `startup`. Honor `signal`, and expect `shutdown` and `postProcess` to run after a fault.
- Contributions run only locally. A cloud workload that selects one is refused before upload.
- Signature verification of installed plugins is not part of this version.
