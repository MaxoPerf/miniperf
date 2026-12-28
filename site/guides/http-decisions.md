# Branch on an API response with AI
<!-- navigation {"group":"ai"} -->

To choose between two requests at run time, put a question in `if.ai` and write both paths yourself. Only the matching path runs. Use an ordinary comparison if a field already gives you an exact answer.

## Let AI choose a rule or a live answer

Ask your questions and leave out `mode`. When you compile, AI looks at the response and decides for each question:

| The question | What AI makes of it | Example |
| --- | --- | --- |
| One exact field, status or text answers it | A fixed rule. The run needs no AI. | `Is this product in the Clothing category?` |
| It needs judgement, a picture or outside knowledge, or it is unclear | A live answer on every visit | `Does the description praise the product?` |

The file [`auto.yaml`](../../examples/ai/flow-control/auto.yaml):

<!-- file: examples/ai/flow-control/auto.yaml -->
```yaml
# AI picks a fixed rule for the first question and a live answer for the second.
version: 1
execution: [{executor: http, scenario: shop}]
scenarios:
  shop:
    steps:
      - request: https://demo.maxoperf.com/api/products/advanced-cap
      - if: Is this product in the Clothing category?
        then:
          - request: https://demo.maxoperf.com/catalog?category=Clothing
      - request: https://demo.maxoperf.com/api/products/advanced-cap
      - decide: Does the description praise the product?
        save: praised
```

```sh
miniperf compile auto.yaml --allow-generated
miniperf run auto.yaml --frozen --runtime-provider claude
```

The first command prints what AI chose. `live: judgement` marks the question that stays live:

```text
   8  Is this product in the Clothing category? compiled (new)
  12  Does the description praise the product?  compiled (new) · live: judgement
```

`auto.lock.yaml` now holds the rule `$.category` equals `Clothing`. Commit it, and every run uses the same choice. `--allow-generated` lets the AI provider read the product answer while it compiles. Without it MiniPerf asks you on a terminal.

A live answer costs one AI call per visit of each user, so a run never starts one silently. On a terminal, `miniperf run auto.yaml --frozen` lists the live questions and asks you. In CI, name the provider with `--runtime-provider`. Use `codex` instead of `claude` for an installed, signed-in Codex CLI. To avoid live answers, ask about one exact field, or set `mode: compiled` to refuse them.

## Show the AI the whole visit

A question often depends on a call that came before it. When no rule in the lock answers a question, `miniperf compile` (and `miniperf run`, which compiles first) makes a real visit to your target and gives the AI that visit as it happened: every step before the question with its request and its result, and the steps after the question as you wrote them. On a page it also gets the page before and after each step. The question is about the step right before it. A fixed rule reads that step alone, and the earlier steps only tell the AI what you mean.

Save this as `visit.yaml`:

The file [`visit.yaml`](../../examples/ai/flow-control/visit.yaml):

<!-- file: examples/ai/flow-control/visit.yaml -->
```yaml
# AI reads a fixed rule from the second call. It sees both calls while it compiles, but the rule reads only the reply of the call before the question.
# Run it: a question without a rule in the lock makes a real visit first, so the two requests run once against the demo shop.
version: 1
execution: [{executor: http, scenario: shop}]
scenarios:
  shop:
    steps:
      - request: https://demo.maxoperf.com/api/products
      - request: https://demo.maxoperf.com/api/products/advanced-cap
      - if: Is the product from the second call in the Clothing category?
        then:
          - request: https://demo.maxoperf.com/catalog?category=Clothing
```

```sh
miniperf run visit.yaml
```

On a terminal the run asks one question that names the visit: "MiniPerf runs the steps of visit.yaml once against https://demo.maxoperf.com and sends what it sees to the provider. Continue?" Answer `y` and it makes the visit, writes `visit.lock.yaml` and then runs the test; answer `n` and nothing runs. The question becomes the rule `$.category` equals `Clothing` on the second reply. `miniperf compile visit.yaml` makes the same visit and the same lock without the run. Without a terminal, `--allow-generated` is the consent (`miniperf compile visit.yaml --allow-generated`), and without either there is no visit: the AI sees one masked response, as in the section above, and the question may be answered live. `--live` still works and names the visit explicitly. Replay the lock with `miniperf run visit.yaml --frozen`: it makes no AI call and no visit.

| The step before the question | What the rule reads |
| --- | --- |
| A request or a plugin call that returns text or a JSON object | Status, a JSON field or text of the reply |
| A page step | Text, an element or the address of the page |
| A WebSocket step | The messages, a JSON field of one message or the close code |
| A gRPC step | The status, a trailer, or a JSON field or text of the messages |

These rules have their own versions, and each fits only one kind of step. A rule for a page (version 2) or for a WebSocket or gRPC reply (version 3) is kept over a live answer only when the visit shows that it gives the same answer on the step before the question. Without a visit (no consent, `--no-share-page`, a frozen run or an existing lock) there is nothing to show it, so those questions are answered live. A lock with a version 3 rule is refused by an older MiniPerf, which never reads it as another rule. See [the rules a question can have](https://miniperf.io/library/ref-journey.html#rules-a-question-can-have).

When no rule fits, the question is answered live on the reply of the step before it, whatever kind of step that is: a request, a WebSocket step, a gRPC step or a plugin call. The model gets the reply masked like the rest of the visit and under the same approval and budget as after a request. The values that your step sent, its headers and its cookies stay hidden even when the reply echoes them. On a WebSocket step or a gRPC step it gets the messages as text. The close code and the status reach a fixed rule only.

A step that returns nothing readable, such as a plugin call that returns a number, is refused with the step named. A native executor (JMeter, k6, Gatling, Locust, Selenium or Playwright) cannot read the reply and refuses the question at plan time, naming the executor.

What the AI gets is masked before it leaves your machine: passwords, project secrets, cookies, authorization headers and typed values never reach it. The visit is bounded to 96 KiB. The step of the question keeps up to 24 KiB, every other step 4 KiB of body, and the steps farthest from the question are cut first. A cut step stays in the list without its content. With page sharing off nothing of the visit is sent and the choice stays as described above.

### Let the AI look closer

When the visit is not enough to be sure, the AI may ask to see more: a part of a page, a screenshot or a call that was cut. It may also ask for a probe, which brings more of the target into view without changing your visit:

- scroll or hover on the page,
- open a disclosure, a tab or a link that the page already showed,
- follow a link with `get`, which reads that address once with a `GET` and shows the reply. The address must be a link that a page of the visit showed.

A probe runs in a browser context of its own, never in the tab of your visit. The context starts as a copy of the visit's cookies and local storage, with the same user agent, viewport, headers, credentials, certificate setting, locale and time zone, and it is closed when the probe ends. So a site that renews its session cookie with every reply, or a page that writes local storage, cannot change your visit through a probe. MiniPerf aborts every request in that context, and in any popup that the page opens during the probe, that is not a `GET`. It follows a link only if a page of the visit showed it, it is on an origin you approved and its path names no action. A path that, read in lower case without `-`, `_`, `.`, spaces and slashes, contains `logout`, `logoff`, `signout`, `signoff`, `purchase`, `addto`, `cartadd`, `subscribe` (so `unsubscribe` too), `approve`, `reject`, `decline`, `revoke`, `refund`, `archive`, `destroy`, `disable`, `deactivate`, `delete`, `remove`, `cancel`, `confirm`, `checkout`, `placeorder` or `ordernew`, or that has a segment starting with `buy`, `pay`, `send`, `accept`, `clear`, `empty`, `trash` or `reset`, is refused, whatever the page says about it (`/users/sign_out`, `/buy/12`, `/cart/add/3` and `/orders/12/refund` are refused). A path such as `/orders/17` is allowed. A redirect is not followed. After each probe MiniPerf compares the address of your tab with what it was before; if it changed, the compile stops with an error. If the browser cannot open a second context, one probe runs in the visit's own context with its cookies put back afterwards, and the AI gets a refusal for every later probe of that visit.

At most six looks are allowed for one question. A refused look counts too, and the compile line reports how many looks were taken and how many probes were refused. After the sixth the question is answered live. With page sharing off no look is served. A screenshot is served only to a provider that can read images.

**Residual risk.** A probe cannot know what your server does with a `GET`. A `GET` can still have a side effect on the server that the address does not name, such as a link that marks a message as read or starts a job. Compile against a target where that is harmless, such as a test environment. The visit itself runs your steps as written, so a request that changes data there changes it during the compile too.

### Choose again with the results of the later steps

The AI first chooses with the steps after the question only as you wrote them, because they have not run yet. When the visit has ended, each question that got a fixed rule and has a step after it is asked once more. This time the AI also gets what those steps returned. The new rule replaces the first one only if it is valid, is a rule that may be kept over a live answer, and answers the same as the first one on the step before the question. Otherwise the first rule stays, and a failed call only shows a warning. It does not change the answer on the reply the compile saw, only the rule that gives it.

If the AI now gives the opposite answer for that same step, its two rules contradict each other and one of them is wrong. MiniPerf then keeps neither. A warning names the question, and the question is answered while the test runs. Where that is not allowed, the compile stops and asks you to write what to look at.

This costs at most one more AI call for each such question, with no looks. It makes no visit and sends nothing to your target: no step runs again. Each result of a later step is bounded to 4 KiB, at most 32 steps are sent and they share what is left of the 96 KiB, the nearest first. A step that does not fit is listed without its content. A question that was answered live, a question with a mode, a question that follows the last step, a lock that already answers and a test with page sharing off get no second call. The lock is made as usual and verifies with `--frozen`.

### Make the same visit in the cloud

MaxoPerf makes the same visit with the same engine on a runner machine in the location of the test, before the load starts. Private locations and tunnels work as they do for a run. The start names the visit before it is made, because the requests of your steps run once against the target. Choose to start without the visit to keep the answers that need no evidence. A frozen rerun, an uploaded lock and a test whose questions all have a mode make no visit, and neither makes an AI call. See [run on MaxoPerf](../../docs/maxoperf.md).

## Choose a branch with AI

This example requires AI flow control. Check for `--strict-replay` in `miniperf run --help`. Use the [downloadable shop](../../examples/ai/flow-control/README.md) to try the decision without a model key. Its local evaluator reads the synthetic status and answers this one question deterministically. `mode: runtime` asks on every visit. Without a mode, AI turns a question like this one into a [fixed rule](#compile-a-reusable-decision) when you compile, because one field answers it.

```yaml
# The evaluator answers one question on every visit. Only one POST runs.
version: 1
execution: [{executor: http, scenario: shop}]
scenarios:
  shop:
    steps:
      - request: {url: 'http://127.0.0.1:41421/orders/17/status', status: 200}
      - if: 'Is the order confirmed?'
        mode: runtime
        then: [{request: {method: POST, url: 'http://127.0.0.1:41421/orders/17/receipt', status: 204}}]
        else: [{request: {method: POST, url: 'http://127.0.0.1:41421/orders/17/notify', status: 204}}]
```

Start the shop with `node examples/ai/flow-control/shop.mjs` from the directory containing `examples`. Leave it running. Open `branch.yaml` and check that all three URLs start with `http://127.0.0.1:41421/`. The plan shows only the request paths. In another terminal, review both POSTs and the one-decision limit before compiling and running the test.

The file [`branch.yaml`](../../examples/ai/flow-control/branch.yaml):

<!-- file: examples/ai/flow-control/branch.yaml -->
```yaml
# The evaluator answers one question on every visit. Only one POST runs.
version: 1
execution: [{executor: http, scenario: shop}]
scenarios:
  shop:
    steps:
      - request: {url: 'http://127.0.0.1:41421/orders/17/status', status: 200}
      - if: 'Is the order confirmed?'
        mode: runtime
        then: [{request: {method: POST, url: 'http://127.0.0.1:41421/orders/17/receipt', status: 204}}]
        else: [{request: {method: POST, url: 'http://127.0.0.1:41421/orders/17/notify', status: 204}}]
```

```sh
cd examples/ai/flow-control
miniperf plan branch.yaml --explain
miniperf compile branch.yaml
miniperf run branch.yaml --frozen --runtime-provider local --runtime-model fixture --runtime-endpoint http://127.0.0.1:41421/v1 --plain
```

On a fresh shop, `false` skips `then`. Look for only `POST /orders/17/notify` in the shop terminal. Run the last command twice more. The third response says confirmed, so only `POST /orders/17/receipt` runs. Stop the shop with Ctrl+C.

To use a real model, review the responses, destination and possible cost first. Replace the three runtime provider options with `--runtime-provider codex` for an installed, signed-in Codex CLI. A frozen lock preserves the question. Each visit still requests a fresh answer. `miniperf run branch.yaml --frozen --strict-replay` rejects the question before contacting either service. A refusal, invalid reply or stale observation stops the path. If the evaluator reports insufficient evidence, neither POST runs. Only a successful false answer runs `else`.

See [AI flow control](https://miniperf.io/library/ref-journey.html#ai-flow-control) for named cases, saving an answer, polling, loops and cost limits.

## Compile a reusable decision

Use a short question and tell the compiler which field to compare. The [complete example](../../examples/ai/flow-control/compiled-branch.yaml) includes the request and both effects:

```yaml
- if: 'Is the order confirmed?'
  mode: compiled
  directives: ['Compare the JSON field $.status to the string confirmed.']
  then: [{request: {method: POST, url: 'http://127.0.0.1:41421/orders/17/receipt', status: 204}}]
  else: [{request: {method: POST, url: 'http://127.0.0.1:41421/orders/17/notify', status: 204}}]
```

With the [shop](../../examples/ai/flow-control/shop.mjs) still running, stay in `examples/ai/flow-control`. Compile and inspect the lock before running.

The file [`compiled-branch.yaml`](../../examples/ai/flow-control/compiled-branch.yaml):

<!-- file: examples/ai/flow-control/compiled-branch.yaml -->
```yaml
# Compile a reusable rule. Only one POST runs.
version: 1
execution: [{executor: http, scenario: shop}]
scenarios:
  shop:
    steps:
      - request: {url: 'http://127.0.0.1:41421/orders/17/status', status: 200}
      - if: 'Is the order confirmed?'
        mode: compiled
        directives: ['Compare the JSON field $.status to the string confirmed.']
        then: [{request: {method: POST, url: 'http://127.0.0.1:41421/orders/17/receipt', status: 204}}]
        else: [{request: {method: POST, url: 'http://127.0.0.1:41421/orders/17/notify', status: 204}}]
```

```sh
miniperf compile compiled-branch.yaml
miniperf run compiled-branch.yaml
```

 The rule compares the **current** response, not a saved answer. Its predicate contains this rule:

```yaml
version: 1
domain: http
cases:
  - test: {kind: json, path: '$.status', equals: confirmed}
    value: true
```

On the synthetic shop, pending selects `notify` and confirmed selects `receipt`. The compiled decision needs no runtime model calls. `--frozen --strict-replay` requires a valid reviewed lock and refuses live inference. A changed question, guidance or preceding compiled output can make a lock stale: recompile and review it. Never edit a lock to bypass verification. A frozen copy pins reviewed behavior; review it again after changing the source.

Choose a mode at project (`ai.mode`), scenario, flow or call scope, or override it on the control. More local settings win; an explicit `auto` is an override too. The explicit form `if: {ai: 'Is the order confirmed?', mode: compiled, directives: ['Compare the JSON field $.status to the string confirmed.']}` expresses the same question and guidance.

- `compiled` resolves a reusable rule during compilation.
- `compile-on-run` resolves it again at the start of each run.
- `runtime` asks an evaluator at each visit.
- `auto` is the default. AI picks a fixed rule when the question names something exact, and a live answer when it needs judgement. A live answer still needs your consent before the run starts.

Review compiler data sharing and charges before using a provider. Runtime decisions additionally require explicit consent, evidence sharing, permitted origins and a decision budget where applicable; freezing alone does not grant these. A refusal, invalid reply or insufficient evidence stops the decision without choosing a branch. Review both possible effects and use authorized synthetic data. The same control syntax applies to browser journeys and HTTP journeys; browser evidence and HTTP responses are different. See the [seven-target comparison](../../examples/engines/load-lab/README.md#compare-the-seven-targets) for k6 HTTP, k6 browser, JMeter, Gatling, Locust, Selenium and Playwright prerequisites and execution examples. Verify each target and compatible worker before relying on managed execution.

## Let runtime AI follow an API response

Ask a model which request to send next, then check its answer with exact rules. In an `executor: http` scenario a runtime step reads the preceding response. `ai.action` selects what it may do.

```yaml
execution:
  - executor: http
    scenario: shop
scenarios:
  shop:
    steps:
      - request: {url: "http://127.0.0.1:8787/orders", status: 200}
      - ai:
          mode: runtime
          action: act
          instruction: Open the newest order
          allow:
            origins: ["http://127.0.0.1:8787"]
            methods: [GET]
            calls: 1
      - ai: {mode: runtime, action: read, instruction: the order id}
        save: orderId
      - ai: {mode: runtime, instruction: The order is paid}
```

- `act` sends one request without a body. `type` sends your `input` as the body. The model never receives it, so allow a method other than GET and HEAD.
- `read` returns one string, number or boolean from the response. The model names a JSONPath and MiniPerf reads the value. Private and masked fields fail.
- `assert` is the default and sends nothing.

Review `allow` as you would a request. `origins` lists exact HTTP(S) origins without paths or wildcards. `methods` defaults to `[GET]`. `calls` limits the requests each virtual user may send from this step during the whole run, so count your iterations. `plan --explain` counts one decision per step and the run stops at 30 decisions.

MiniPerf never follows a redirect from a follow-up. Project headers without a `headerRules` scope stay on the origin of the previous response. Response text is untrusted and can only steer the choice within your lists. A denied choice fails the step with `RUNTIME_AI_REQUEST_DENIED` and sends nothing. A spent budget records `RUNTIME_AI_CALL_BUDGET_EXCEEDED`. Request bodies and responses are limited to 32 KiB.

Add `tools` to consult a project tool or MCP method before the decision, with the same grants and `--trust-tools` as [browser steps](ai-tools.md#let-ai-consult-a-tool). Run with a saved provider (`miniperf ai use`) or `--runtime-provider`. Frozen runs call the model for these declared steps only.

For journeys without AI flow controls, the k6 HTTP, JMeter, Locust and Gatling drivers, both `driver:` journeys and `run --executor`, support `assert`, `act`, `type`, `read` and `tools` with the same `allow` lists and call budgets. Pass `--trust-tools` for tools. They differ from the built-in runner in these ways.

- `type` input is a public literal. It cannot use `${...}`.
- A value from `read` can only feed a later `query` on the same origin. After `act` or `type` with several allowed origins, it cannot be sent.
- Follow-ups use the project and scenario headers on the same origin. Report rows use the ID of the `act` or `type` step, or its generated ID in a journey.
- A refused choice stops the k6 or Gatling run, stops that user in JMeter, and records a failed result in Locust. None of them passes.
- The JMeter export keeps no cookies between requests, follow-ups included.

When a native HTTP journey contains an AI branch, decision, wait or loop, its other runtime AI steps can only assert without tools. Combining a control with `act`, `type`, `read` or assertion tools fails before export. [Reviewed local lifecycle hooks](https://miniperf.io/library/ref-cli.html#native-ai-control-exports) have separate permissions.

Managed and free evaluation support `assert` without tools. They reject the other actions.

`plan --explain` lists the destinations of each step offline. The [runnable order desk](../../examples/ai/http-runtime/shop.yaml) has a [local server](../../examples/ai/http-runtime/server.mjs).

```sh
node examples/ai/http-runtime/server.mjs
```

In a second terminal, compile the file with your provider. Then run the frozen steps with your local model.

The file [`shop.yaml`](../../examples/ai/http-runtime/shop.yaml):

<!-- file: examples/ai/http-runtime/shop.yaml -->
```yaml
# Start server.mjs, then set up a provider with miniperf ai use, compile this file once and run it frozen with a runtime provider.
execution:
  - executor: http
    scenario: shop
scenarios:
  shop:
    steps:
      # Compile asks your AI provider once and saves the request in shop.lock.yaml.
      - ai:
          instruction: GET http://127.0.0.1:8787/orders and expect 200
          allow: {origins: ["http://127.0.0.1:8787"]}
      - ai:
          mode: runtime
          action: act
          instruction: Open the newest order
          allow: {origins: ["http://127.0.0.1:8787"], methods: [GET], calls: 1}
      - ai: {mode: runtime, action: read, instruction: the order id}
        save: orderId
      - ai: {mode: runtime, instruction: The order is paid}
```

```sh
miniperf compile examples/ai/http-runtime/shop.yaml
miniperf run examples/ai/http-runtime/shop.yaml --frozen --runtime-provider local \
  --runtime-model local-model --runtime-endpoint http://127.0.0.1:1234/v1
```

## Compile HTTP steps into ordered requests

Decide the requests once, review them and replay them without a model. Add `ai.allow` to a compiled step of an `executor: http` scenario.

<!-- file: orders.yaml -->
```yaml
execution:
  - executor: http
    scenario: shop
scenarios:
  shop:
    steps:
      - ai:
          instruction: Create an order for Ada, then list the orders
          action: [request, request]
          allow:
            origins: ["http://127.0.0.1:8787"]
            methods: [GET, POST]
          formInputs: {"#name": Ada}
```

```sh
miniperf compile orders.yaml --compile-provider local --compile-model local-model \
  --compile-endpoint http://127.0.0.1:1234/v1
miniperf run orders.yaml --frozen
```

- The provider receives the instruction and `allow`. It never receives responses. MiniPerf writes the ordered requests to the lock and sends nothing.
- Every URL needs an allowed origin and method, on compile and on replay. User information, fragments, variables and recognized secrets are rejected. Add `calls` to runtime steps only.
- `action` is optional. Use a list of `request` entries to require that count.
- `formInputs` binds each value locally to a urlencoded field. The compiler sees a marker rather than the value; the eventual request sends it once. `#name` names the field `name`. `data: synthetic` lets the provider propose fictional fields for your review.
- An explicit `request:` step needs no AI. A sentence such as `GET http://127.0.0.1:8787/orders and expect 200` needs a provider to compile.
- `--step`, `--until` and `--changed` compile part of the scenario, as for browser steps.
- A visit (the default for a question without a rule, or `--live`) with consent sends each request while compiling and keeps no lock if one fails; an earlier request has already happened. An HTTP scenario never gets an automatic browser pass. For a sentence without a URL, see [HTTP sentences](compilation.md#http-sentences).
- Requests use project headers, header rules and cookies like authored `request` steps. Redirects are not followed. A lock request without `followRedirects: false` is rejected as modified.
- [`project freeze`](frozen-replay.md#save-a-frozen-copy) writes the reviewed requests into the copy as plain `request` steps. The copy needs no lock or provider, so `ai.allow` no longer applies to it. This also turns `mode: compile-on-run` HTTP steps into a repeatable run.

## Pin the engine version

Add `driverVersion` at the top of a native API project (or `driver-version`) to require an exact k6, JMeter, Locust or Gatling version:

```yaml
version: 1
driverVersion: "0.54.0"
```

MiniPerf reads the installed version before any traffic, on every worker shard. A different or unreadable version fails the run. For Gatling the version is the one MiniPerf writes into the build. `compile --executor` and portable exports refuse a pinned project, because written native files do not check the pin. `plan` and `run` accept it.

## Pin a native HTTP driver

Add `driver: k6`, `jmeter`, `locust` or `gatling` alongside `executor: http` in one execution record. Keep the scenario to literal requests and [runtime AI steps](#let-runtime-ai-follow-an-api-response), with fixed users and iterations. Compile the project, review the target and use `--allow-generated` for local execution. The [bookstore walkthrough](native-api.md) covers provider selection, the decision limit and packing for MaxoPerf.

## Evaluate HTTP responses in a journey

Start with the [bookstore and its commented YAML](native-api.md). Set `executor: http` on the execution. A request followed by `mode: runtime` and `ai: Is this book available for immediate delivery?` evaluates the HTTP status and masked response body. Omit `--executor` to use the built-in runner. Choose an external engine only for native script export or execution.

This is `api.yaml` from the [native API guide](native-api.md):

<!-- file: api.yaml -->
```yaml
version: 1
execution:
  - executor: http       # The source describes HTTP steps.
    scenario: books
    concurrency: 2       # Each user runs three iterations.
    iterations: 3
scenarios:
  books:
    steps:
      - id: lookup
        request:
          followRedirects: false
          url: 'http://127.0.0.1:8787/?item=atlas'
          status: 200    # Check the direct response before asking AI.
      - id: available
        mode: runtime
        ai: Is this book available for immediate delivery?
```

```sh
miniperf plan api.yaml --explain --json
miniperf compile api.yaml
miniperf run api.yaml --frozen --runtime-provider maxoperf
```

The example spends at most six decisions across two users and three iterations. Each assertion uses one fresh observation ID. Consecutive assertions can inspect the same response. Another step or a new iteration clears it. Keep each request and its assertions together in one step list. Use plain text or JSON of at most 32 KiB. Hosted evaluation also limits the combined prompt to 20 KiB. Remove private data before testing. Headers stay local and masking cannot guarantee removal of every private value.

For [managed execution](launch.md#register-and-launch-a-managed-revision), replace loopback with an approved worker-accessible endpoint, compile again and [upload the project](exchange.md#exchange-projects-with-maxoperf). On a deployment supporting HTTP assertions, register the frozen journey with `--runtime-origin https://books.example --runtime-mode assert --max-decisions 6 --share-evidence`. Replace the origin with the final response origin. Review the saved policy and revision before authorizing traffic. Keep guidance static and omit tools and secret bindings. A tunnel needs separate approval. This path runs the built-in HTTP journey. Portable load exports still require deterministic steps.

[Intent YAML reference](https://miniperf.io/library/ref-intent.html) · [Back to the learning paths](../../docs/journeys.md#choose-a-learning-path)
