# Choose when MiniPerf resolves an AI instruction

When should MiniPerf decide which button to press? Use a known selector if you have one. Look at a live page when the button’s accessible name is the best clue. Ask for a fresh decision during execution when the answer depends on what each user sees.

These examples reserve a book against the same local fixture. Use Chrome, Node.js 22.12 or later and the MiniPerf CLI. From the directory containing the unpacked examples, start the [library server](../../examples/api/journey/server.mjs) in one terminal. Run the other commands in a second terminal from the same directory.

```sh
node examples/api/journey/server.mjs
```

## Resolve a known selector locally

The [reservation flow](../../examples/api/journey/reserve.yaml) contains this instruction. Quotes keep YAML from treating the CSS ID as a comment.

```yaml
# Compile this selector once and review the resulting click.
- id: submit
  ai: "Click CSS #reserve"
```

The [reader scenario](../../examples/api/journey/guidance.yaml) calls the flow as `first`. Target the expanded ID to try the compiler without writing a lock. Then compile the complete scenario.

The file [`guidance.yaml`](../../examples/api/journey/guidance.yaml):

<!-- file: examples/api/journey/guidance.yaml -->
```yaml
# Trace instructions from the workspace into a flow
# Workspace guidance comes from style.md. The project requests English, the
# scenario selects the catalog and the call requests one copy. The call sets
# compiled mode for reserve.yaml.
version: 1
workspace:
  directives: [{file: style.md}]
  ai: {mode: auto}
directives: [Use English]
scenarios:
  reader:
    directives: [Use the catalog]
    steps:
      - go: http://127.0.0.1:41417/record
      - id: first
        use: ./reserve.yaml
        mode: compiled
        directives: [Reserve one copy]
```

```sh
miniperf compile examples/api/journey/guidance.yaml --preview --step first.submit
miniperf compile examples/api/journey/guidance.yaml --progress
miniperf compile examples/api/journey/guidance.yaml --frozen
```

On a fresh copy, look for `compiled · native` in the progress output. MiniPerf resolves the click without a model or browser. The preview covers the opening navigation and click. The full compile adds the status assertion. The last command checks the saved lock without sending traffic.

If a provider is needed for an uncached instruction, offline preview stops. Use `--until first.submit` to rebuild a changed prerequisite and its click. Use `--changed` to finish affected steps, then check the complete lock with `--frozen` before replay.

## Resolve a button from the page

The [live example](../../examples/api/journey/live.yaml) uses `ai: Click Reserve book`. The library has one visible button with that accessible name.

**A browser pass executes the journey.** `--live` forces it; without `--live`, compile runs a browser only for unresolved lines when you pass `--allow-generated --share-page`. The first command clicks the button. The second opens another session and repeats the reservation. Use this pattern on a disposable fixture.

The file [`live.yaml`](../../examples/api/journey/live.yaml):

<!-- file: examples/api/journey/live.yaml -->
```yaml
# Resolve a reservation button by its visible name
# The Chrome scenario opens /record, assigns the ID reserve to Click Reserve book
# and checks the status using an ID followed by a CSS fallback.
version: 1
name: Live library
scenarios:
  reserve:
    browser: chrome
    steps:
      - go: http://127.0.0.1:41417/record
      - id: reserve
        ai: Click Reserve book
      - assertText:
          locators: [{by: id, value: status}, {by: css, value: "output"}]
          expected: Reserved
```

```sh
miniperf compile examples/api/journey/live.yaml --live --progress
miniperf run examples/api/journey/live.yaml --frozen --json
```

Pause between commands to check `examples/api/journey/live.lock.yaml` for `role: button` and `name: Reserve book`. The compiler can match this name without an AI provider. Expect one completed iteration with zero failures on replay.

For a deliberately ambiguous page, try the [two-edition example](../../examples/api/journey/choose.yaml). Use `miniperf compile examples/api/journey/choose.yaml --live --ask` in a terminal and select the hardcover edition. The final assertion checks that your choice produced **Hardcover**.

## Keep the reviewed actions in YAML

Use an inline `compiled` list when a reviewer should see every action next to the intent. The [reviewed form](../../examples/api/journey/reviewed-form.yaml) opens the page, waits for a clickable button, presses Enter and checks two labels.

The file [`reviewed-form.yaml`](../../examples/api/journey/reviewed-form.yaml):

<!-- file: examples/api/journey/reviewed-form.yaml -->
```yaml
# Replay a keyboard reservation from reviewed actions
# The receipt list opens /record, waits up to five seconds for a clickable button
# and sends Enter. The wait and press each fall back from the reserve-book ID to
# #reserve.
version: 1
scenarios:
  reserve:
    steps:
      - id: receipt
        ai:
          instruction: Open the book, reserve it with Enter and confirm the status
          compiled:
            - go: http://127.0.0.1:41417/record
            - wait:
                locators:
                  - {by: id, value: reserve-book}
                  - {by: css, value: '#reserve'}
                condition: clickable
                timeout: 5s
            - press:
                locators:
                  - {by: id, value: reserve-book}
                  - {by: css, value: '#reserve'}
                key: Enter
            - assertText:
                locators:
                  - {by: id, value: status}
                  - {by: css, value: output}
                expected: Reserved
            - assertText: {css: '#reserve', expected: Reserve book}
```

```sh
miniperf compile examples/api/journey/reviewed-form.yaml --json
miniperf run examples/api/journey/reviewed-form.yaml --frozen --json
```

Expect five steps and one successful iteration. Inspect the wait and key press. The first locator deliberately misses. The second matches `#reserve`. The fallback helps find the target. An unsuccessful key press stops the test so the runner cannot submit twice through the second locator.

## Generate a fresh sequence for each run

The [compile-on-run scenario](../../examples/api/journey/compile-on-run.yaml) constrains the response to an ordered sequence.

```yaml
# Resolve the whole ordered action list again at launch.
- id: receipt
  ai:
    mode: compile-on-run
    action: [click, assertText, assertText]
    instruction: Reserve a book and check the reservation status and button label
    directives: [Check both controls]
```

Install the matching MiniPerf package locally for JavaScript imports. Review the [SDK compiler callback](../../examples/api/journey/compile-on-run.mjs) before executing it. This example allows immediate execution of the fixed actions returned by the callback. It needs no model key.

```sh
node examples/api/journey/compile-on-run.mjs
```

The two lines should show `calls` increasing from 1 to 2 with `failed` at 0. MiniPerf checks the action count, order and kinds before executing the group. The compiler runs before virtual users start. A different compiler could choose different targets or expected text, so grant permission to execute generated actions only to a compiler you trust.

## Decide from each user’s current screen

The [forest cover check](../../examples/api/journey/forest.yaml) needs current pixels. It uses `mode: runtime` and defaults to an assertion. Use an image-capable agent signed in on your PATH. This command sends masked browser evidence to the selected evaluator and may incur provider charges.

The file [`forest.yaml`](../../examples/api/journey/forest.yaml):

<!-- file: examples/api/journey/forest.yaml -->
```yaml
# Check the artwork on a book cover
# Chrome opens the local /forest page. The folded YAML text forms a single runtime
# instruction. With no action specified, the evaluator checks the page.
version: 1
browser: {name: chrome}
scenarios:
  library:
    steps:
      - go: http://127.0.0.1:41417/forest
      - ai:
          mode: runtime
          instruction: >-
            Ensure page shows a picture of a
            book with a forest cover
```

```sh
miniperf run examples/api/journey/forest.yaml --progress
```

Look for the runtime receipt. To combine both phases, use the [reservation and cover journey](../../examples/api/journey/forest-agent.yaml). Compile with `--compile-provider codex`, check the reservation action and the `runtime: assert` marker, then replay with `--frozen`. The action stays fixed while the cover gets a fresh verdict.

Stop the library server with Ctrl+C when finished.
