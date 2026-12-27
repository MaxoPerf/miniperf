# Choose a branch from an order response

Use [branch.yaml](branch.yaml) for one read-only question and two possible actions. MiniPerf with AI flow control is required. Check for `--strict-replay` in `miniperf run --help`. These examples describe local execution. No public release or managed availability is implied.

From the directory containing `examples`, start the synthetic shop in one terminal. It also serves a deterministic evaluator for the order questions used in the HTTP examples. Everything stays on loopback. Use only these synthetic inputs with this fixture.

```sh
node examples/ai/flow-control/shop.mjs
```

Open [branch.yaml](branch.yaml) and check that all three URLs start with `http://127.0.0.1:41421/`. The plan shows only the request paths. In another terminal, review both POSTs and the one-decision limit. Compilation writes the lock. Running writes results and sends the masked response to the fixture. The shop records the chosen POST in memory.

The file [`branch.yaml`](branch.yaml):

<!-- file: examples/ai/flow-control/branch.yaml -->
```yaml
# The evaluator answers one question on every visit. Only one POST runs.
version: 1
execution: [{executor: http, scenario: shop}]
scenarios:
  shop:
    steps:
      - request: {url: 'http://127.0.0.1:41421/orders/17/status', status: 200}
      - if: {ai: 'Is the order confirmed?', mode: runtime}
        then: [{request: {method: POST, url: 'http://127.0.0.1:41421/orders/17/receipt', status: 204}}]
        else: [{request: {method: POST, url: 'http://127.0.0.1:41421/orders/17/notify', status: 204}}]
```

```sh
cd examples/ai/flow-control
miniperf plan branch.yaml --explain
miniperf compile branch.yaml
miniperf run branch.yaml --frozen --runtime-provider local --runtime-model fixture --runtime-endpoint http://127.0.0.1:41421/v1 --plain
```

Expect `false`, a skipped `then` and only `POST /orders/17/notify`. Repeat the run twice. The second check still sees pending. The third sees confirmed and sends only `POST /orders/17/receipt`. Run `miniperf run branch.yaml --frozen --strict-replay` to see the refusal before any traffic. Stop the shop with Ctrl+C. Restart it for a fresh order.

## Compile the decision once

With the shop running, inspect [compiled-branch.yaml](compiled-branch.yaml). It uses the same effects but compares the current JSON status with `confirmed` using a reusable rule. From this directory:

The file [`compiled-branch.yaml`](compiled-branch.yaml):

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

Inspect `compiled-branch.lock.yaml` before running. Restart the shop for a pending order: the first two runs send `notify`, and the third sends `receipt`. The run uses the compiled rule and asks no AI. Add `--frozen --strict-replay` to refuse every live AI call. Recompile and review after changing the question or guidance. For mode overrides, provider consent, failure behavior and the predicate, see [Turn an API response into a decision](../../../site/guides/http-decisions.md#compile-a-reusable-decision).

**Let AI choose.** [auto.yaml](auto.yaml) asks two questions about a product of the public demo shop and sets no mode. AI makes a fixed rule of the first and answers the second live. [See what it chooses and why](../../../site/guides/http-decisions.md#let-ai-choose-a-rule-or-a-live-answer).

The file [`auto.yaml`](auto.yaml):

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

**Show the AI the whole visit.** [visit.yaml](visit.yaml) asks one question about the second of two calls. `miniperf compile visit.yaml` (and `miniperf run`) makes the visit once, after one question on a terminal or with `--allow-generated`, against the public demo shop, so the AI sees both calls before it chooses. [See what it gets and how a probe stays safe](../../../site/guides/http-decisions.md#show-the-ai-the-whole-visit).

The file [`visit.yaml`](visit.yaml):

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

## Review a larger project

Inspect [the HTTP journey](v1.yaml) and [the browser journey](browser-v1.yaml) offline in the same directory.

The file [`v1.yaml`](v1.yaml):

<!-- file: examples/ai/flow-control/v1.yaml -->
```yaml
# Review saved decisions, polling and a nested HTTP flow against shop.mjs.
version: 1
ai: {mode: runtime}
execution: [{executor: http, scenario: shop}]
scenarios:
  shop:
    steps:
      - request: 'http://127.0.0.1:41421/orders/17/status'
      - decide: {ai: 'Is the order confirmed?'}
        save: confirmed
      - if: '${confirmed}'
        then: [{request: 'http://127.0.0.1:41421/orders/17/status'}]
        else:
          - waitFor:
              ai: 'Is the order confirmed?'
              refresh: {url: 'http://127.0.0.1:41421/orders/17/status', method: GET}
              maxAttempts: 4
              timeout: 12s
      - request: 'http://127.0.0.1:41421/orders/17/status'
      - decide: {ai: 'Classify the order', choices: [confirmed, pending, cancelled]}
        save: status
      - request: 'http://127.0.0.1:41421/orders/17/status'
      - switch: {ai: 'What is the order status?'}
        cases:
          confirmed: [{request: {url: 'http://127.0.0.1:41421/orders/17/receipt', method: POST}}]
          pending: [{request: {url: 'http://127.0.0.1:41421/orders/17/notify', method: POST}}]
          cancelled: [{request: {url: 'http://127.0.0.1:41421/orders/17/return', method: POST}}]
      - while: {ai: 'Is the order pending?'}
        refresh: {url: 'http://127.0.0.1:41421/orders/17/status', method: GET}
        maxAttempts: 2
        timeout: 10s
        steps: [{request: 'http://127.0.0.1:41421/orders/17/status'}]
      - use: ./nested-v1.yaml
      - repeat: 2
        until: {ai: 'Is the order confirmed?'}
        refresh: {url: 'http://127.0.0.1:41421/orders/17/status', method: GET}
        timeout: 10s
        steps: [{request: 'http://127.0.0.1:41421/orders/17/status'}]
```

The file [`browser-v1.yaml`](browser-v1.yaml):

<!-- file: examples/ai/flow-control/browser-v1.yaml -->
```yaml
# Review the same controls on a changing order page. Use a vision provider for a live run.
version: 1
ai: {mode: runtime}
execution: [{executor: browser, scenario: shop}]
scenarios:
  shop:
    steps:
      - go: 'http://127.0.0.1:41421/orders/17'
      - decide: {ai: 'Is the order confirmed?'}
        save: confirmed
      - if: '${confirmed}'
        then: [{click: {css: '#next'}}]
        else: [{waitFor: {ai: 'Is the order confirmed?', maxAttempts: 4, timeout: 12s}}]
      - decide: {ai: 'Classify the order', choices: [confirmed, pending, cancelled]}
        save: status
      - switch: {ai: 'What is the order status?'}
        cases:
          confirmed: [{click: {css: '#receipt'}}]
          pending: [{click: {css: '#notify'}}]
          cancelled: [{click: {css: '#return'}}]
      - while: {ai: 'Is the status pending?'}
        maxAttempts: 2
        timeout: 10s
        steps: [{click: {css: '#next'}}]
      - use: ./browser-nested-v1.yaml
      - repeat: 2
        until: {ai: 'Is the status confirmed?'}
        timeout: 10s
        steps: [{click: {css: '#next'}}]
```

```sh
miniperf plan v1.yaml --explain
miniperf plan browser-v1.yaml --explain
```

Both use `decide`, `switch`, `waitFor`, `while`, `repeat` with `until` and nested file flows. Keep the fragments beside their parent. Run the HTTP journey against the same local evaluator.

```sh
miniperf compile v1.yaml
miniperf run v1.yaml --frozen --runtime-provider local --runtime-model fixture --runtime-endpoint http://127.0.0.1:41421/v1 --plain
```

Once the order is confirmed, the journey sends one receipt POST. The nested flow reads the current status. The browser journey uses a vision provider for page evidence. The page changes as the order progresses, which can invalidate a pending decision. Check the observed effects before retrying.

[AI flow control and limits](https://miniperf.io/library/ref-journey.html#ai-flow-control) · [Compare the seven execution targets](../../engines/load-lab/README.md#compare-the-seven-targets)
