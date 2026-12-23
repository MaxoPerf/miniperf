# Run independent Playwright cases in Chromium

Use Playwright Test to check a local Books page with two CSV values. MiniPerf discovers two tests and starts each in its own process. You can let them run in sequence or start the second while the first is still active.

## Prepare the lab

Install the [MiniPerf CLI](https://miniperf.io/library/guide-install.html) and Node.js 22.12 or later. Use a POSIX shell on a system supported by Playwright Test 1.59.1. Unpack the [example projects](https://miniperf.io/assets/miniperf-examples.zip) and start both terminals in the directory containing `examples`, or keep these files together under `examples/engines/load-lab/`.

- [playwright.yaml](../../examples/engines/load-lab/playwright.yaml) sets the initial concurrency and selects the local Playwright binary.
- [books.spec.cjs](../../examples/engines/load-lab/books.spec.cjs) reads two unquoted item names from [items.csv](../../examples/engines/load-lab/items.csv).
- [server.mjs](../../examples/engines/load-lab/server.mjs) renders each query value into the page.

In the first terminal, start the server unless another lab already has it running.

```sh
node examples/engines/load-lab/server.mjs
```

In the second terminal, install Playwright Test in the lab directory. Skip the browser download if you already have the matching Chromium build.

```sh
npm install --prefix examples/engines/load-lab --no-save @playwright/test@1.59.1
examples/engines/load-lab/node_modules/.bin/playwright install chromium
```

## Run and verify

The file [`playwright.yaml`](../../examples/engines/load-lab/playwright.yaml):

<!-- file: examples/engines/load-lab/playwright.yaml -->
```yaml
# Run two Playwright cases in isolated processes
# The books scenario references books.spec.cjs and a local Playwright Test command.
# The spec reads two CSV rows and declares a separate test for each. The
# caseIsolation setting gives each case its own process.
execution:
  - executor: playwright
    scenario: books
    concurrency: 1  # Start with one active browser case.
scenarios:
  books:
    script: books.spec.cjs  # Two test declarations read the two CSV rows.
modules:
  playwright:
    command: ./node_modules/.bin/playwright  # Use this directory's Playwright Test.
    caseIsolation: true  # Run each case in a fresh process for live control.
```

```sh
miniperf -o settings.artifacts-dir=./artifacts/playwright examples/engines/load-lab/playwright.yaml
```

The server should log `GET /?item=atlas` and `GET /?item=novel`. Each case checks the level-one heading for `Books` and the text of `#item` for the item it requested. When both cases finish, inspect the saved results.

```sh
miniperf inspect ./artifacts/playwright --plain
```

Look for `books (playwright): 2 transactions` and `known failures 0`. Each transaction represents one Playwright case, which can include several browser requests. For CI, add `-n` to the run command and use a fresh artifacts directory.

## Control the queue

Run again and press `c` as the first case starts. Press `p` and confirm with `y` to pause. The active browser can finish. If the second case was still queued, it waits until you press `r` and confirm with `y`. Use `s` and `y` to stop gracefully.

To try parallel execution instead, enter `2` in the controls panel, press Enter to preview and confirm with `y`. Check the observed worker count. Raising concurrency can only start pending cases. Lowering it lets active cases finish. If both tests finish too quickly, set `concurrency: 2` in the YAML before starting another run.

## Adapt the script

Keep the two `test()` calls on separate lines. MiniPerf uses the test ID and declaration location to select one case at a time. A loop that declares both tests on the same line breaks selection. Each case gets fresh page and context fixtures, so put any required setup inside that case.

Use one file with the default project and no Playwright config for isolated execution. If your suite needs custom fixtures, shared setup hooks, retries, serial execution or multiple projects, remove `caseIsolation` and `concurrency` to run the whole suite without per-case controls.
