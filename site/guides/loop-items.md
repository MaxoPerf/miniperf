# Repeat steps over rows and elements
<!-- navigation {"short":"Repeat steps over rows and elements","group":"data"} -->

Check the loop counter before trying a CSV file or a live collection of browser elements.

To compile a plain sentence you need an AI provider. Set one up once with `miniperf ai use`. Explicit steps and saved locks need none.

## Loop over values and page elements

### Keep a counter after a loop

Run the [counter example](../../examples/api/journey/counter.yaml) once to see which branches ran. It needs no provider or browser.

The file [`counter.yaml`](../../examples/api/journey/counter.yaml):

<!-- file: examples/api/journey/counter.yaml -->
```yaml
# Count down while the loop index goes up
# Three repeats start n at 5 and subtract 2 each time. The branch compares n with
# the string “3” and checks the numeric loop.number.
version: 1
scenarios:
  counter:
    steps:
      - repeat: 3
        counter: {name: n, start: 5, step: -2}
        steps:
          - if: '${n} === "3"'
            then:
              - assert: 'loop.number === 2'
            else:
              - assert: 'loop.number !== 2'
      - assert: '${n} === "1"'
```

```sh
miniperf run examples/api/journey/counter.yaml --frozen --progress --json --output counter-results
```

Expect one completed iteration with zero failures on stdout. The unselected assertion produces one `journeyOutcome` on stderr per pass. Look for `skipped` at `1.1.then.1`, `1.1.else.1` and `1.1.then.1`, in that order. Only the four assertions that ran contribute to step counts.

For built-in journeys, the SDK option `onJourneyOutcome` and the file `journey-outcomes.jsonl` in a fresh results directory carry the same events. MiniPerf creates that file only for runs with skips or interruptions. A `timed_out` read reached its deadline. An `uncertain` action may have taken effect, for example when a connection closes before the reply to a POST. Check the target before repeating it. Both failures retain `failed_error_code` in measured samples, with `TIMED_OUT` or `UNCERTAIN` in `sample.error.code` and the error file. See [how the engine records outcomes](../../docs/journey-internals.md#journey-outcomes).

```yaml
# In counter.yaml, only the middle pass takes the then branch.
- repeat: 3
  counter: {name: n, start: 5, step: -2}
  steps:
    - if: '${n} === "3"'
      then:
        - assert: 'loop.number === 2'
      else:
        - assert: 'loop.number !== 2'
- assert: '${n} === "1"'
```

`repeat` gives the number of passes. The counter writes the strings `"5"`, `"3"` and `"1"` to a normal variable. The branch runs only on the second pass. Its value stays available after the loop. A zero count leaves the variable unchanged. Use `loop.index` or `loop.number` for temporary numeric positions. A counter requires a literal count, a safe integer start and a nonzero integer step that defaults to one. Avoid using the same name as a temporary index.

When exporting from MaxoPerf, the browser builder converts inclusive numeric ranges into a count and a counter. For example, start 5, end 0 and step −2 give three passes. The export accepts boolean constants, strict string comparisons such as `vars.n === "3"`, and combinations with `!`, `&&` and `||`. Script expressions that read the DOM or call functions require a separate conversion. Review the exported condition before execution. A missing variable stops the test.

### Walk the same CSV rows for each user

Keep [cities.csv](../../examples/api/journey/cities.csv) alongside [cities.yaml](../../examples/api/journey/cities.yaml). Run these commands from the repository root.

The file [`cities.yaml`](../../examples/api/journey/cities.yaml):

<!-- file: examples/api/journey/cities.yaml -->
```yaml
# Walk a range of CSV rows per user
# The cities.csv header names the fields. Bounds 2 and 3 include Rome and Paris.
# The first branch checks Rome and the other checks Paris.
version: 1
execution:
  - scenario: tour
    concurrency: 2
scenarios:
  tour:
    steps:
      - forEach: {file: cities.csv, from: 2, to: 3}
        as: city
        steps:
          - if: 'loop.first'
            then:
              - assert: '${city.name} === "Rome"'
            else:
              - assert: '${city.name} === "Paris"'
      - assert: '${city.country} === "Peru"'
```

```sh
miniperf compile examples/api/journey/cities.yaml --json
miniperf run examples/api/journey/cities.yaml --frozen --json
```

Both users check Rome and Paris in order. Expect two completed iterations and zero failures. Use a project dataset instead when each user needs a different record.

```yaml
- forEach: {file: cities.csv, from: 2, to: 3}
  as: city
  steps:
    - assert: '${city.name} !== "Oslo"'
```

Rows start at one after the header. Both bounds are inclusive. Omit either bound to continue to that end of the file. Zero as a lower bound starts at the first row. Zero as an upper bound runs no steps. Inside the body, `loop.number` starts at one for the selection. Values stay strings, including leading zeroes.

The file reader assigns the row before checking the upper bound. After this example, `city.name` is Lima, the next record. When the file ends, the last record remains. A header alone leaves the variable unchanged. Array loops restore the previous alias.

Use a literal project-relative path to a UTF-8 comma-separated file with unique column names and matching row widths. Keep all loop files together under 16 MiB. Use synthetic data. Packing a project includes the full file, even rows outside the bounds. Recompile after changing the file. Agents can call `planJourney(file, {explain: true})` to check the selected rows' impact on AI decision counts without printing the rows.

### Visit each matching browser element

Start the [library server](../../examples/api/journey/server.mjs) with `node examples/api/journey/server.mjs`. In a second terminal, run `miniperf run examples/api/journey/elements.yaml --frozen --json` from the repository root with Chrome installed. The [example](../../examples/api/journey/elements.yaml) clicks both Reserve buttons in order and checks the edition after each click. Expect one completed iteration.

```yaml
- forEach:
    elements: [{role: button, name: Reserve}, {css: button}]
  as: edition
  steps:
    - storeText: {element: edition}
      save: caption
    - click: {element: edition}
```

MiniPerf waits up to the browser timeout for the first selector, then checks fallbacks in order without waiting. It visits all original matches from the first successful selector in document order. Zero matches skip the body. Add an explicit wait before the loop when at least one match is required.

Use `element: edition` to target the current node. To keep its text, save it to a variable before leaving the loop. A nested loop can reuse the same binding and the outer binding resumes afterward. Appended matches wait for a future loop. A click on a detached node fails, even if a new node matches the selector. Use `waitFor: {element: edition, condition: notpresent}` to check removal.

Agents should treat a null initial decision estimate for runtime AI inside this loop as unknown. The page determines the number of matches. The runtime decision limit still applies.

To share the selector, add `pages: {shop: shop.yaml}` at the project root and put `elements: {editions: {role: button, name: Reserve}}` in `shop.yaml`. Replace the selector list with `elements: shop.editions`. Inspect the reference with `plan --explain` and use the same flow snapshot commands as for a single click. To select a literal CSS tag and class when the tag is also a page name, use `elements: {css: shop.editions}`.

### Compile a loop against a live browser

Use a disposable target. Live compilation performs the requests and clicks in the selected path. Replaying a frozen lock performs them again. If a later assertion fails, inspect the target before retrying.

Start `node examples/api/journey/server.mjs` in one terminal. In a second terminal at the repository root, run the [two-copy example](../../examples/api/journey/live-loop.yaml).

The file [`live-loop.yaml`](../../examples/api/journey/live-loop.yaml):

<!-- file: examples/api/journey/live-loop.yaml -->
```yaml
# Reuse a reservation instruction across two visits
# The loop binds first and second to copy in turn. Both visits open /record. The
# branch checks the loop position before the reserve instruction and status
# assertion.
version: 1
scenarios:
  reserve:
    steps:
      - forEach: [first, second]
        as: copy
        steps:
          - go: http://127.0.0.1:41417/record
          - if: 'loop.first'
            then:
              - assert: '${copy} === "first"'
            else:
              - assert: '${copy} === "second"'
          - id: reserve
            ai: Click Reserve book
          - assertText: {locators: [{by: id, value: status}, {by: css, value: "output"}], expected: Reserved}
```

```sh
miniperf compile examples/api/journey/live-loop.yaml --live --progress
miniperf run examples/api/journey/live-loop.yaml --frozen --json
```

Each pass opens the library twice and reserves both copies. Look for one action with ID `reserve` in `live-loop.lock.yaml`. One completed iteration covers both copies. The compiler resolves the accessible name on the first visit and reuses the selector on the second visit. No inference provider is required here.

The SDK accepts `compileJourney(file, {live: true, signal})`. An agent can use `onProgress` to follow compilation decisions. Count visits separately from decisions. The driver evaluates conditions and iterates numbers, arrays, CSV rows and browser elements with the same scope rules as replay.

- A step must use the same action template on each visit. For different actions per row, use distinct source steps in an `if` block.
- Unvisited branches can use explicit actions, deterministic instructions or valid cached entries. If a new instruction requires a page the compiler never reaches, it preserves the prior lock. Supply a pinned action or test data that visits that branch.
- A partial live compile stops at the first visit to the selected leaf. If execution would leave the selected source range before reaching that leaf, compilation stops with an error.

### Compile through runtime AI steps

Use this when a visual decision opens the page you need for the next compiled action. The [mixed project](../../examples/api/journey/mixed.yaml) displays two buttons with the same accessible name. The red one opens a library. The buttons swap sides on the second visit. Runtime AI chooses a button on each visit. The compiler resolves **Reserve book** once on the library page.

Start the [library server](../../examples/api/journey/server.mjs) with `node examples/api/journey/server.mjs`. With Chrome installed, point these commands at a local vision model that accepts structured chat completions. Replace the model alias and port with your server settings.

The file [`mixed.yaml`](../../examples/api/journey/mixed.yaml):

<!-- file: examples/api/journey/mixed.yaml -->
```yaml
# Choose a control by color in changing layouts
# Both layouts render in a 448 by 224 viewport. The red button moves between
# passes. Only the select-cover instruction explicitly requests a runtime action.
version: 1
browser:
  name: chrome
  viewport: {width: 448, height: 224}
scenarios:
  reserve:
    steps:
      - forEach: [covers, covers-reversed]
        as: layout
        steps:
          - go: http://127.0.0.1:41417/${layout}
          - id: select-cover
            ai:
              mode: runtime
              action: act
              instruction: Click the red button. There are two buttons. Match the red area on the left or right to the corresponding element bounds.
          - assertTitle: {expected: Library}
          - id: reserve
            ai: Click Reserve book
          - assertText: {locators: [{by: id, value: status}, {by: css, value: "output"}], expected: Reserved}
```

```sh
miniperf compile examples/api/journey/mixed.yaml --live --evaluate-runtime \
  --runtime-provider local --runtime-model vision --runtime-endpoint http://127.0.0.1:8080/v1 \
  --progress --json
miniperf run examples/api/journey/mixed.yaml --frozen \
  --runtime-provider local --runtime-model vision --runtime-endpoint http://127.0.0.1:8080/v1 \
  --progress --json
```

**Both commands perform real browser actions.** Each pass needs two visual choices and can consume provider quota. Look for two successful `runtimeReceipt` events on compiler stderr and one `reserve` action in `mixed.lock.yaml`. The lock stores the compiled selector. The runtime choice stays in the source, so a frozen run still needs an evaluator.

- `--evaluate-runtime` authorizes the compile browser pass to send masked screenshots, element metadata and instructions to the evaluator. Review the page for sensitive content outside masked fields. This option is separate from `--share-page`, which shares page evidence (URL path, button and link names, form labels, heading selectors) with a compiler.
- Use `--compile-provider` and `--runtime-provider` for separate models and credentials, or save one for both with `miniperf ai use`. The example's click is a sentence, so compiling it needs a provider. A configured free MaxoPerf development endpoint can replace the evaluator when the step needs no tools. Hosted availability remains pending.
- A missed branch consumes no runtime decisions. Repeated visits use fresh observations and share a 30-decision limit per pass. Review the page before retrying a failed pass. The previous lock remains intact, and external actions may already have taken effect.

### Match runtime decisions to YAML

Pass `--progress --json` to `run` or `compile --live --evaluate-runtime`. Read newline-delimited events from stderr and the final result from stdout. During replay, progress uses plain output so the terminal dashboard cannot overwrite the stream. Filter for events with a `runtimeReceipt` field. A provider can also report usage on stderr.

For a frozen archive, `project inspect FILE --frozen --json` lists `plan.executions[].runtimeSteps` on executions that use AI at runtime. Match each receipt to a listed `stepId` within the same revision. The catalog includes untaken branches. A loop can produce several invocation IDs for one step. The path uses zero-based indexes after shared flow expansion and before compiled instructions expand into individual browser actions. Replay receipts include the user ID, iteration and browser.

```ts
import {runJourney, type ReplayReceipt} from '@maxoperf/miniperf';

function record(receipt: ReplayReceipt) {
  const {stepId, invocationId, path, userId, iteration, reasonCode} = receipt;
  console.error(JSON.stringify({stepId, invocationId, path, userId, iteration, reasonCode}));
}
await runJourney(file, {directory, signal, runtimeProvider, frozen:true, onRuntimeReceipt:record});
```

Use the reviewed project and configured provider from your application. For offline analysis read the run's `.ai.ldjson` file from the results directory. It also contains author-supplied step labels. Treat these labels and scenario names as private project metadata.

Receipt durations don't overlap. `aiMs` is inference. Browser steps also report `toolMs` for tool calls, `driverMs` for screenshots, checks and scrolling, `actionMs` for the click, typing or read, and `appMs` for requested waits and the page settling after an action. HTTP assertions report `aiMs`, and their request latency stays in the samples.

Step and transaction response times leave out `aiMs`, `toolMs` and `driverMs`, so percentiles and pass/fail rules measure the application and the action. The receipts keep each of those durations. SDK `sample` callbacks also receive `wallMs`, the full elapsed time, for samples that had AI time removed. Saved KPI rows don't store `wallMs`. Direct `call` steps and hooks, including `beforeInference` and `afterInference`, still count toward response times.

Inference hooks don't count toward `aiMs` or the 20-second decision limit. A failing Inference hook ends the step with its own tool error, and the receipt reports `RUNTIME_AI_HOOK_FAILED` instead of a provider failure.

For an SDK integration, pass a visual provider explicitly. A receipt contains the scenario, expanded path, invocation ID, outcome, reason, decision count and timing. Keep the receipt separate from source files and logs of provider prompts.

```js
import {compileJourney, createJourneyProvider} from '@maxoperf/miniperf';

const signal = AbortSignal.timeout(90000);
const runtimeProvider = createJourneyProvider({
  provider: 'local', endpoint: 'http://127.0.0.1:8080/v1', model: 'vision', signal
});
await compileJourney('examples/api/journey/mixed.yaml', {
  live: true, evaluateRuntime: true, signal, runtimeProvider,
  onRuntimeReceipt: receipt => console.error(JSON.stringify(receipt))
});
```

## Check the example

Inspect the plan for [counter.yaml](../../examples/api/journey/counter.yaml) from the directory containing `examples/`. The preview reads the project without starting traffic.

```sh
miniperf plan examples/api/journey/counter.yaml --explain
```

Inspect the execution plan for counter.yaml.

[Journey YAML reference](https://miniperf.io/library/ref-journey.html) · [Back to the learning paths](../../docs/journeys.md#choose-a-learning-path)
