# Compatibility and upgrades

Each row below is reproduced by `test/compatibility-guide.test.mjs` against the built CLI. Field-by-field version changes are in [schema fields](schema-fields.md).

## Incompatibilities

| You do this | MiniPerf answers | What to change |
| --- | --- | --- |
| Put an unknown top-level key in a journey project | `check` reports `Unknown key` with line and column | Remove or rename the key. |
| Select a profile that the project does not declare | `plan` and `run` fail with `Unknown profile` | Declare it under `profiles` or fix the name. |
| Select an alias that no file declares | A workload run fails with `Unknown alias` and lists the available ones | Declare it under `cli-aliases` or use a listed one. |
| Run `--frozen` with a lock of another format version | `Invalid compilation lock` | Restore a reviewed version, or remove the lock and recompile. |
| Combine `ai use --show` with `--reset` | The usage text, exit 1 | Use one of the two. |
| Use an SDK, plugin or endpoint compiler that replies `{target: ...}` or reads `page.textChecks` | `compile provider failed (invalid_response)`: the reply is refused as an invalid compiled action | Return a plain action array. For a line with page evidence, end it with one `{continue: true}` or `{done: true}`. |
| Compile or run a new or changed English step without an AI provider | `"Click Sign in" needs an AI provider to compile`, exit 1. Unchanged lines of an existing lock still replay. | Run `miniperf ai use` once, or write an explicit step. |

## Upgrading from 0.1.x

**Page sharing is on by default.** While compile builds a step, the AI provider now gets what the page shows, as text and if needed as a screenshot. Passwords, project secrets and field values are left out. `--no-share-page` turns it off. Read [what is sent](../site/guides/compilation.md#what-is-sent-and-what-is-never-sent).

Run `miniperf check` on each file first. These changes can stop a run or change its result.

- **Criteria read more exactly.** `>=`, `<=`, `==` and `!=` are read correctly with or without spaces, and every percentile you name is computed. A rule that passed before can fail now. Read the criteria table after the first run.
- **Missing labels.** A local workload run fails with exit code 3 when a rule names a label that never appeared. Fix the label, or set `optional: true` in the [mapping form](journey-syntax.md#other-accepted-spellings).
- **`fail` rules.** When a journey has a `fail` rule, a failed step no longer ends the user. The rule decides the result. See the [error budget](failure-criteria.md#error-budget).
- **Unknown keys.** A key that MiniPerf does not know now stops `check`, `run` and `ci` with its line and column. It was ignored before in several places.
- **AI only.** MiniPerf no longer reads English steps with a built-in parser. A new or changed English step needs an AI provider. Unchanged lines of a committed lock still replay without one.

## Migrations

| From | Steps |
| --- | --- |
| A lock that no longer matches its source | Run `miniperf compile project.yaml`, review the lock diff, then run with `--frozen`. |
| A lock of another format version | Remove the lock, compile, and review the new one as a new file. |
| `compile --live` that compiled one scenario | It now runs a browser pass for every selected scenario, one after another. Select with `--scenario` to limit it. |
| JMeter, SoapUI or Swagger files | Use the [converters](https://miniperf.io/library/ref-utilities.html#what-each-converter-reads). |
