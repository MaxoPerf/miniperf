# miniperf SDK

The SDK provides TypeScript contracts for extension manifests, lifecycle modules, reporters, panels, installers, providers and tools. Install `@maxoperf/miniperf-sdk` as a peer dependency of an extension. A plugin is an ESM default export with `manifest` and `contributions`; contribution IDs are exposed by the host as `manifest-id:contribution-id`. Use lowercase letters, digits, `.`, `_` or `-` for IDs, starting with a letter or digit.

Create a starting plugin in a new directory:

```sh
npx --package @maxoperf/miniperf-sdk miniperf-sdk scaffold hello-extension
cd hello-extension
npm install
npx miniperf-sdk check ./index.js
```

The scaffold contains a JSDoc-typed executor that emits a sample, a reporter and a panel. It is an npm package and can be packed with `npm pack`. Install the packed plugin and SDK in a separate project, then run its check from that project:

```sh
npx miniperf-sdk check node_modules/hello-extension/index.js \
  --valid valid-config.json --invalid invalid-config.json \
  --capabilities network --previous-lock previous-package-lock.json
```

`--valid` and `--invalid` point to JSON configurations; the check verifies each against the manifest schema. `--capabilities` lists available capabilities separated by commas. Omit it if none are available. `--lock` selects a package-lock file (default `package-lock.json`). The check compares installed versions with that lock. When `--previous-lock` is supplied, it checks that the prior SDK version satisfies the plugin's range and is no newer than the installed SDK; this is version evidence, not proof the plugin ran with the earlier SDK.

The check runs each executor until it completes, up to 100 checks, and gives each callback two seconds. It awaits emitted samples through an observer delayed by five milliseconds, with a maximum of eight pending samples. It invokes reporters and panels, reports callback failures, and invokes shutdown and post-processing after a created instance fails. Run the check in a separate process: it executes plugin code and a timeout cannot forcibly stop arbitrary JavaScript. Schema inputs and previous-lock evidence are optional for exploratory checks; supply them for those assertions.

A lifecycle module's `create(config, context)` returns an instance. The host can call `prepare`, `startup`, `check`, `shutdown`, and `postProcess` with the context. `check` returns `true` when the instance is done. Await `context.emit` for backpressure, observe `context.signal` for cancellation, and report errors through the host. The optional `context.provenance` contains the configuration source and path.

A manifest declares the installed package version, supported SDK semver range, JSON Schema for the config supplied to lifecycle contributions, hooks, sample kinds, controls and required host capabilities. The host checks compatibility and capabilities before registration and checks config against the schema on creation. Plugin packages must be explicitly configured and installed in the project; loading a plugin executes developer-supplied code.

Select a custom result aggregator with `settings.aggregator` and add listeners with `settings.sample-listeners`. Each entry names an installed contribution such as `example:latency`. Set its options under `modules` using the same name. The host calls `create(config, context)`, manages the returned instance's lifecycle, and awaits its `onSample(event, context)` for each result. A listener can accumulate state and write its report during post-processing. The host keeps captured HTTP bodies in the separate evidence artifact and rejects recursive emission through the callback context.
