# Services that prepare, watch and judge a run

A service works around the load: it installs or starts something before traffic, watches the run, or records and judges it.

## Select services

List services under `services` in a workload file. Each item is a name or a mapping with `module` and that entry's options. Options shared by all entries of a service go under `modules.NAME`.

```yaml
# part of a file
services:
  - module: shellexec
    runAt: local
    prepare: echo preparing
```

`runAt` (or `run-at`) keeps the entry only when `provisioning` has that name. Leave it out for `virtual-display` and `appium`, which reject other options.

The bundled default is `monitoring` with local counters. Lists append to the defaults, so your entries come after it. `~services` replaces the list, and `-n` skips every default configuration layer.

`miniperf plugin list --built-in` shows each service as `miniperf:NAME`. YAML accepts `NAME` or `miniperf:NAME`. A plugin's service is written `plugin:NAME` and needs its package in `settings.plugins`. To write one, see [run a plugin as a service](../../guides/services.md).
