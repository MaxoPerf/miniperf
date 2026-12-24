# Switch a step between compiled and live
<!-- navigation {"group":"ai"} -->

A compiled step repeats a reviewed action. A live step asks a model on every visit. Change one step without losing the reviewed action, or compile again at the start of each run.

## Keep a reviewed action when switching to Runtime AI

A button can have a reliable selector on one deployment and change on another. Keep the instruction and your edited locator list together in [twins.yaml](../../examples/api/journey/twins.yaml). A single step ID identifies both choices.

```yaml
- id: reserve-book
  ai:
    mode: compiled
    action: act
    instruction: Click the Reserve book button
    compiled:
      - click:
          locators:
            - {by: id, value: reserve}
            - {by: css, value: "button#reserve"}
- id: check-reservation
  ai:
    instruction: Verify the status and the Reserve book button label
    compiled:
      - id: status
        assertText:
          locators:
            - {by: id, value: reservation-status}
            - {by: css, value: "output#status"}
          expected: Reserved
      - id: button
        assertText:
          locators:
            - {by: id, value: reserve}
            - {by: css, value: "button#reserve"}
          expected: Reserve book
```

The two lists answer different questions.

* **What runs?** MiniPerf runs each item in `compiled` from top to bottom. Both `assertText` checks must pass. If the first one fails, the second is skipped. Use a list even for a single action. Existing one-action mappings still work.
* **Where does it run?** Each `locators` list names one element. For reads and assertions, MiniPerf waits for a match, then picks the first attached match in the order you wrote. Here the fixture lacks `reservation-status`, so the first assertion uses `output#status`. If the preferred element exists but its text is wrong, the assertion fails. MiniPerf never retries an interaction on another element after dispatch.
* **What if the preferred button is disabled?** Clicks try alternatives in order until one is enabled, stable and reachable by the pointer. Text entry looks for a visible, enabled, editable control. A positive wait succeeds when any alternative meets the condition. A negative wait requires all alternatives to clear it. For example, a `notclickable` wait keeps checking while any button is clickable. A slow browser response alone cannot satisfy that wait. If the result stays uncertain at the deadline, the wait fails.
* **Which selector syntax?** Use `css: "output#status"` for a single selector. For alternatives use `locators` with `by: id`, `name`, `css`, `xpath` or `linktext`. You can reuse the same list through a [page map](page-map.md#bind-an-ai-action-to-a-page-map).

Start `node examples/api/journey/server.mjs` in another terminal. Then run these commands from the repository root.

The file [`twins.yaml`](../../examples/api/journey/twins.yaml):

<!-- file: examples/api/journey/twins.yaml -->
```yaml
# Keep two distinct checks under one instruction
# The first compiled instruction clicks the Reserve book button. The second keeps
# the child IDs status and button. Each child has its own locator order and
# expected text.
version: 1
scenarios:
  reserve:
    steps:
      - go: http://127.0.0.1:41417/record
      - id: reserve-book
        ai:
          mode: compiled
          action: act
          instruction: Click the Reserve book button
          compiled:
            - click:
                locators:
                  - {by: id, value: reserve}
                  - {by: css, value: "button#reserve"}
      - id: check-reservation
        ai:
          instruction: Verify the status and the Reserve book button label
          compiled:
            - id: status
              assertText:
                locators:
                  - {by: id, value: reservation-status}
                  - {by: css, value: "output#status"}
                expected: Reserved
            - id: button
              assertText:
                locators:
                  - {by: id, value: reserve}
                  - {by: css, value: "button#reserve"}
                expected: Reserve book
```

```sh
miniperf plan examples/api/journey/twins.yaml --explain
miniperf compile examples/api/journey/twins.yaml --progress
miniperf run examples/api/journey/twins.yaml --frozen --json
```

Expect two active AI steps, two `pinned` decisions and one completed iteration. The results group `check-reservation.status` and `check-reservation.button` under `check-reservation`. The compiler preserves locator order and makes no inference call for this action. The same applies in `auto` mode. Remove the pin before choosing `compile-on-run`.

## Switch a reviewed step to runtime

In the [compiled example](../../examples/api/journey/twins.yaml), change the first `mode` to `runtime` and repeat the plan and compile commands. The plan now identifies the compiled action as inactive. Supply an explicit runtime provider to run the test. Review what the provider will see before sharing any page. The inactive action is removed from the runtime step. A failed runtime decision ends the step without executing the saved click. Restore `compiled` and recompile to switch back. Each edit invalidates frozen replay until the lock matches again.

| Runtime action | Supported compiled alternative | Shared data |
| --- | --- | --- |
| `act` | A click or a sequence of clicks, typing and checks | Step ID and label |
| `assert` | `assertText`, `assertValue`, `assertTitle`, `assertPageContains` | The expected value belongs to the compiled assertion |
| `type` | `type` | Use the same input or variable reference in both forms |
| `read` | `storeText`, `storeValue` | Set a single `save` on the enclosing step |

The `check-reservation` step in `twins.yaml` omits both fields. The two `assertText` entries check separate elements. Each locator list gives fallback selectors for one element. To switch this step to a live AI check, add `mode: runtime`. Older engines that require an action for pins can use `action: assert` in the compiled step too.

A pinned `type` already contains its value. If you also set `action: type`, supply the same value in `input`. A pinned `storeText` or `storeValue` still needs a single `save` on the step.

Use up to 40 actions per compiled list. Give children unique IDs starting with a letter, or let MiniPerf number them from 1. Run `miniperf compile examples/api/journey/twins.yaml --live --until check-reservation.status` to replay the prerequisites through the first check. Use `--step check-reservation.button` to select the second check. Recompile the complete file before frozen replay. An authored list is a pin, so selection never asks a model to rewrite it.

For a mixed sequence, the following example assumes a login form and two configured variables.

```yaml
- id: login
  ai:
    mode: compiled
    action: act
    instruction: Sign in and check the welcome message
    compiled:
      - type:
          locators: [{by: id, value: username}, {by: name, value: user}]
          value: "${username}"
      - type:
          locators: [{by: id, value: password}, {by: name, value: password}]
          value: "${password}"
      - click:
          locators: [{by: id, value: submit}, {by: css, value: "form button[type=submit]"}]
      - assertText:
          locators: [{by: id, value: welcome}, {by: css, value: ".welcome"}]
          expected: Welcome
```

Treat inactive forms as project source. They travel with the YAML during exchange. Use variable references for sensitive data. Scripts and nested actions are rejected even when inactive.

## Compile an instruction on every run

Choose `mode: compile-on-run` for fresh resolution on each run. When one instruction must generate several actions, set `ai.action` to an ordered list. This [example](../../examples/api/journey/compile-on-run.yaml) requires one click followed by two text checks.

```yaml
- id: receipt
  ai:
    mode: compile-on-run
    action: [click, assertText, assertText]
    instruction: Reserve a book and check the reservation status and button label
    directives: [Check both controls]
```

MiniPerf asks the compiler once for the list. It checks the number, order and kind of actions before executing that group or replacing the lock. A single check with two fallback locators still counts as **one** check. The [SDK example](../../examples/api/journey/compile-on-run.mjs) tries an ID and then CSS for the first check. The second uses CSS directly.

The list accepts 1–40 entries from `click`, `type`, `assertText` (also `assert-text`), `press`, `wait` and `go`. Use a reader supporting journey project schema 1.4.0. Generated values and targets can still change. Review them separately, especially when two checks share a kind. For exact targets and text, use a reviewed `compiled` list. Keep the scalar `action: assert` when the compiler may decide how many text checks to generate.

Use the action list in auto, compiled or compile-on-run mode without `ai.input` or `ai.compiled`. Runtime mode also supports explicitly authorized ordered actions: `click`, `assertText`, `type`, and typed `go`, `press` or `wait` entries with their arguments. Each action needs its own fresh observation and the exact operation and arguments must be authorized. In a browser pass (`--live` or `--allow-generated`), a list can contain text checks alone or start with one click followed by up to 39 text checks. Split additional clicks into separate instructions so each one uses a fresh observation. Compile other sequences offline.

For a live run against the example server, replace the AI step in the example with this one. Start the instruction with an explicit click and supply the selectors and expected text for the checks.

```yaml
- id: receipt
  ai:
    mode: compile-on-run
    action: [click, assertText, assertText]
    instruction: >-
      Click Reserve book, then check that output#status reads Reserved
      and button#reserve reads Reserve book.
```

Use [the browser pass flags](compile-review.md#compile-against-a-live-browser) including `--allow-generated`. MiniPerf [shares what the page shows](compilation.md#what-is-sent-and-what-is-never-sent) before the click. It validates the whole response before clicking and runs both checks locally without sending the resulting page to the compiler. An SDK compiler receives `page.targets` and the rest of the [page evidence](../../docs/inference-providers.md#page-provider-contract). Return a list starting with `{click: selectedTarget}` using the exact role and name from the list, followed by two `assertText` actions. Check-only lists need `--allow-generated` and receive no page evidence.

Start `node examples/api/journey/server.mjs` and run `node examples/api/journey/compile-on-run.mjs` in another terminal. Look for two successful runs with `calls` increasing from 1 to 2. No model key is required. The callback runs during compilation, before the virtual users start. To decide from a live observation during each iteration, use runtime mode.

Inspect the instruction and directives before sending them to any provider. A previous lock cannot authorize the next generated actions. Only use `--allow-generated` or SDK `allowGenerated: true` when you trust the compiler to produce actions for immediate execution. For frozen replay, switch to compiled mode, replace the action list with the appropriate scalar intent (for example `action: act` for a mixed group), put the reviewed actions in the ordered `compiled` list and compile again.
