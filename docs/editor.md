# Editor support and authoring commands

These commands work offline on native journey projects. None of them runs a step, contacts a provider or sends traffic, except `run --break`, which is an ordinary local run that pauses.

## Start a project

`miniperf init --type api --url ORIGIN` writes a starter file. To create a project from a written description, use [`miniperf assistant author --describe`](assistants.md#draft-a-project-from-a-description), which needs a model.

## Language server

Configure your editor to start `miniperf lsp --stdio` for journey YAML files.

| Feature | What it covers |
| --- | --- |
| Diagnostics | YAML syntax, schema mistakes and the project checks that `plan` runs, with line and column |
| Completion | Keys, fixed values, `use:` flow names, scenario names and `${variable}` references |
| Definition and references | Scenarios, variables and flow files |
| Rename | Scenarios and variables defined in the open file, including bare names in `if` and `assert` conditions and script `vars` lists. It refuses when a script body, a text step or a used flow mentions the name, or a used flow cannot be read. |

The server ignores files without `scenarios`, such as flow files, and legacy configurations whose scenarios use `requests` or `script` and none has `steps`. A misspelled `steps` key is reported.

Web editors can import the same completion, navigation and schema diagnostics from `@maxoperf/miniperf/editor`, which uses no Node built-ins:

```js
import {createEditor} from '@maxoperf/miniperf/editor';

// schema is the output of `miniperf project schema`.
const editor = createEditor(schema);
editor.diagnostics(source);
editor.completions(source, {line: 3, character: 8}, ['login']);
// Pass the text of used flows, or renaming a variable in a file with use: is refused.
editor.rename(source, {line: 3, character: 6}, 'total', {login: loginFlowSource});
```

## Check and watch

<!-- file: examples/api/journey/miniperf.yaml -->
```yaml
# Follow a book from API lookup to browser reservation
# The Reserve transaction imports lookup.yaml. Its bookId goes into catalog.link
# along with config.origin. The saved URL feeds go. The AI instruction specifies
# the #reserve selector.
version: 1
name: Reserve a book
config:
  origin: http://127.0.0.1:41417
headers:
  X-Reader: "reader-${user.id}"
tools:
  catalog: ./catalog.mjs
scenarios:
  reserve:
    browser: chrome
    steps:
      - transaction: Reserve
        steps:
          - use: ./lookup.yaml
          - call: catalog.link
            with:
              id: ${bookId}
              origin: ${config.origin}
            save: url
          - go: ${url}
          - id: reserve
            ai: "Click CSS #reserve"
          - assertText:
              locators: [{by: id, value: status}, {by: css, value: "output"}]
              expected: Reserved
reporting:
  - module: passfail
    criteria:
      - fail > 0%
```

```sh
miniperf check miniperf.yaml --json
miniperf watch miniperf.yaml
miniperf watch plan miniperf.yaml --explain
```

`check` exits 0 when the project is valid and 1 when it reports problems. `watch` repeats `check` or `plan` after a save in the project directory and stops on Ctrl-C. It never compiles or runs. It accepts only offline options: `--json` for both, and for `plan` also `--scenario`, `--profile`, `--directive`, `--browsers`, `--executor`, `--portable`, `--explain`, `--show-guidance` and `--plain`. Others, including `--check-free`, are refused.

## Extract a flow

```sh
miniperf flow extract miniperf.yaml --scenario shop --steps 2-4 --name checkout
miniperf flow extract miniperf.yaml --scenario shop --steps 2-4 --name checkout --write
```

The first command previews `flows/checkout.yaml`. `--write` saves it and replaces the steps with `use: checkout`. Variables the steps read become parameters and variables they save become outputs. Nothing is written when the expanded plan would differ, or when the flow file already exists. A range that holds a step `id` is refused, because a flow call renames it and breakpoints and reviewed actions refer to it.

## Breakpoints

```sh
miniperf run miniperf.yaml --break 3 --break checkout-button
```

A breakpoint names a step position or its `id`, including steps nested in `if`, loop and `transaction` blocks (for example `3.then.1`). The `if`, loop and `transaction` steps themselves do not pause. An unknown name or one of those blocks is refused before any request. The run needs one user: one execution row, `concurrency: 1` and one browser. Native HTTP drivers (`execution.driver`) do not support breakpoints. Ctrl-C or SIGTERM ends a paused run. At each pause enter `c` to continue, `s` to step once, `v` to list variable names and types, `n` to list recent requests, or `q` to stop. Values are never printed. The request list keeps the last 50 entries: the label and status of each `request` step, and the method, status and address of each browser response. Query strings are removed, and any path segment that is not a plain word shows as `*`. With `--json` the pause, variable and network events are JSON lines on standard error, and commands are read from standard input. Add `browser: {headless: false}` to inspect the page while paused.

## Errors and warnings

The editor and `miniperf check` report unknown keys, wrong `request` fields and settings that a profile cannot hold as errors, with line and column. A plain English step cut short by a `#` comment is a warning, and `check` still exits 0 when a file has warnings only. It exits 1 for any error, also a lint error in a workload file. Quote such a step to keep the text. See [error codes](errors.md).
