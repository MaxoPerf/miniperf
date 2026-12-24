# Reporters that show, save and send results

A reporter shows results, writes them to a file or sends them to another system.

## Select reporters

List reporters under `reporting` in a workload file. Each item is a name or a mapping with `module` and that report's options. Shared settings go under `modules.NAME`.

```yaml
# part of a file
reporting:
  - module: junit-xml
    filename: results.xml
```

The bundled defaults are `final-stats` and `console`. Lists append to them, so listing `final-stats` again prints the summary twice. Use `~reporting` to replace the list, or `-n` to skip every default configuration layer. `runAt` keeps an entry only for that provisioning.

`miniperf plugin list --built-in` shows each reporter as `miniperf:NAME`. YAML accepts `NAME` or `miniperf:NAME`. A plugin's reporter is written `plugin:NAME` and needs its package in `settings.plugins`. To write one, see [import results and add a report](../../guides/read-your-format.md).
