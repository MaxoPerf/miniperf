# Provisioners that decide where load runs

A provisioner chooses where the workload runs: on this machine or on MaxoPerf.

## Select a provisioner

Set `provisioning` to one name. The default is `local`. `-cloud` and `-local` set it on the command line. These options need the default configuration, so they do not work with `-n`.

```yaml
# part of a file
provisioning: local
```

`miniperf plugin list --built-in` shows each provisioner as `miniperf:NAME`. YAML accepts `NAME` or `miniperf:NAME`. A plugin's provisioner is written `plugin:NAME`, needs its package in `settings.plugins` and takes over the whole workload. To write one, see [replace local execution with a provisioner](../../guides/services.md#replace-local-execution-with-a-provisioner).
