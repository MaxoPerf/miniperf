# Compatibility and migration

Each row below is reproduced by `test/compatibility-guide.test.mjs` against the built CLI. Field-by-field version changes are in [schema fields](schema-fields.md).

## Incompatibilities

| You do this | MiniPerf answers | What to change |
| --- | --- | --- |
| Put an unknown top-level key in a journey project | `check` reports `Unknown key` with line and column | Remove or rename the key. |
| Select a profile that the project does not declare | `plan` and `run` fail with `Unknown profile` | Declare it under `profiles` or fix the name. |
| Select an alias that no file declares | A workload run fails with `Unknown alias` and lists the available ones | Declare it under `cli-aliases` or use a listed one. |
| Run `--frozen` with a lock of another format version | `Invalid compilation lock` | Restore a reviewed version, or remove the lock and recompile. |
| Combine `ai use --show` with `--reset` | The usage text, exit 1 | Use one of the two. |

## Migrations

| From | Steps |
| --- | --- |
| A lock that no longer matches its source | Run `miniperf compile project.yaml`, review the lock diff, then run with `--frozen`. |
| A lock of another format version | Remove the lock, compile, and review the new one as a new file. |
| JMeter, SoapUI or Swagger files | Use the [converters](converters.md). |
