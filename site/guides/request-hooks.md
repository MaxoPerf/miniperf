# Run a hook before each request
<!-- navigation {"short":"Run a hook before each request","group":"tools"} -->

Set request headers and prepare loop inputs with reviewed project code. Use synthetic data when inspecting results.

## Add a hook to every HTTP request

Declare a tool once and save its return value in `step.headers`. The runner merges those headers after resolving the request and authentication. A null value removes a header. Review the project before using `--trust-tools`.

```yaml
# part of a file
tools:
  policy: ./policy.mjs
hooks:
  beforeRequest:
    - call: policy.headers
      save: step.headers
scenarios:
  catalog:
    steps:
      - request: { url: "http://127.0.0.1:41417/api/books", status: 200 }
```

Save this as `policy.mjs` next to the YAML and start the library fixture from the first example.

```js
export function headers(args, {user, run, hook, signal}) {
  signal.throwIfAborted();
  return { "X-Reader": String(user.id), "X-Run": run.id, "X-Debug": null };
}
```

A successful request exposes `step.response.status` to `afterRequest`. Request timings exclude these hooks. Use a project hook pair such as `beforeUser` and `afterUser` around any of the following phases.

| Phase | When it runs |
| --- | --- |
| Run | Once around all local users |
| User, Iteration | Around each admitted user and iteration |
| Transaction, Step | Around a transaction and each executable leaf |
| Loop, LoopItem | Around the whole loop and each visited item |
| Branch | Around the predicate and its chosen body |
| Request | Around an API request including its redirects |
| Browser | Around the first browser launch for a user |
| Tool, Decision | Around a direct tool step or runtime AI evaluation |
| Worker | Once around the users of this process, inside Run |
| Scenario | Around each scenario iteration, inside Iteration |
| Navigation | Around `go`, `back`, `forward` and `reload` browser steps |
| Inference | Around each model call of a runtime AI step, inside Decision |

Each row has a `before` and `after` event, such as `beforeScenario`. Two more project events have no pair. `onSkip` runs when MiniPerf passes over an untaken `if` branch that has steps, or an empty loop. `onRetry` runs after the retry delay and before the next attempt of a request with a `retry` policy. Read `${step.retry.status}` and `${step.retry.attempt}` there. Header changes made in `onRetry` don't alter the request being retried, and its time counts toward the request. These events and the Worker, Scenario, Navigation and Inference phases require **journey-project 1.20.0**.

Project hooks don't cover the host phases. Plugin hooks passed through the SDK `plugins` option of `runJourney` or `compileJourney` also get `before` and `after` events for these.

| Plugin phase | When it runs |
| --- | --- |
| Load, Validate, Resolve | Around reading the project, checking its bindings and preparing its datasets. Validate and Resolve run for `runJourney` only |
| Compile, Line | Around compilation and each AI instruction in it |
| Question | Around each answer to a live compilation question |
| Session, Page | Session spans a user's browser from launch to close. Page wraps the first page and each `openWindow` |
| Sample, Aggregate | Around writing each sample and finalizing the result files |
| Report, Export | Around building the run report and closing the outcome and exchange files. Native HTTP drivers emit no Report |

A failed `before` hook never stops a sample, result or export file from being written. The run still fails. Request hooks cover the response: `afterRequest` runs once it has arrived.

Project `after` hooks run during cleanup even if work fails. Scenario, transaction, loop, branch and leaf `hooks` accept `before`, `after`, `onFailure`, `onCancel` and `teardown`. Scenario `after` runs on every exit. Leaf, transaction, loop and branch `after` run on success. Use `teardown` for unconditional cleanup. Project `onFailure`, `onCancel` and `teardown` apply once to the whole run. Hook calls run in declaration order. Cancellation gives each cleanup list a fresh registry with a five-second deadline. Keep cleanup idempotent and avoid relying on an open browser after cancellation.

## Prepare each loop item

The [loop example](../../examples/api/journey/loop-hooks.yaml) uses a [plain JavaScript function](../../examples/api/journey/catalog.mjs) to build a URL before evaluating each branch. It checks both generated URLs without sending a request. Run these commands from the repository root.

The file [`loop-hooks.yaml`](../../examples/api/journey/loop-hooks.yaml):

<!-- file: examples/api/journey/loop-hooks.yaml -->
```yaml
# Build a fresh URL before each loop pass
# Before each pass, catalog.link combines the example origin with book 17 or 23 and
# saves detail. The body uses loop.first to select the expected URL.
version: 1
tools:
  catalog: ./catalog.mjs
scenarios:
  books:
    steps:
      - forEach: [17, 23]
        as: book
        hooks:
          beforeEach:
            - call: catalog.link
              with: {origin: "https://example.test", id: "${book}"}
              save: detail
        steps:
          - if: "loop.first"
            then:
              - assert: 'detail === "https://example.test/books/17"'
            else:
              - assert: 'detail === "https://example.test/books/23"'
```

```sh
miniperf compile examples/api/journey/loop-hooks.yaml
miniperf run examples/api/journey/loop-hooks.yaml --frozen --trust-tools --json
```

Choose the scope based on when you need the data.

- Put `before` and `after` on a `repeat` or `for-each` block for setup and successful completion of the whole loop. They run even for an empty loop.
- Put `beforeEach` on the loop to read the current item, index or counter after MiniPerf binds it. Use `save` to make the return value available to the body.
- Put `afterEach` on the loop to clean up every entered item, including one whose setup failed or whose body was cancelled. An empty loop never enters an item. Inner loops restore the outer bindings before the outer cleanup runs.
- Put `hooks` on an `if` block to wrap evaluation and the selected body. Put hooks on a leaf in `then` or `else` for work specific to that path.

For each item, project `beforeLoopItem` runs first, followed by local `beforeEach`, the body, local `afterEach` and project `afterLoopItem`. If the body fails, item cleanup precedes the enclosing loop's `onFailure` and `teardown`. Cancellation selects `onCancel`. Project `beforeStep` and `afterStep` still count executable leaves only. These are execution hooks. Live compilation currently refuses projects with hooks.

## Check the example

Inspect the plan for [loop-hooks.yaml](../../examples/api/journey/loop-hooks.yaml) from the directory containing `examples/`. The preview reads the project without starting traffic.

```sh
miniperf plan examples/api/journey/loop-hooks.yaml --explain
```

Inspect the execution plan for loop-hooks.yaml.

[Journey YAML reference](https://miniperf.io/library/ref-journey.html) · [Back to the learning paths](../../docs/journeys.md#choose-a-learning-path)
