# Tutorial: AI-driven guest checkout

A book can have the right title and the wrong photo. This journey opens Eco Handbook, waits for its image and asks a visual evaluator to check the scene before placing one synthetic order. You can inspect the plan without contacting the store.

## Read the six steps

Use the MiniPerf CLI with Node.js 22.12 or later and Chrome. Unpack the examples and work from the directory containing `examples`. Keep [checkout.yaml](../../examples/api/journey/checkout.yaml) beside the [MaxoMart store guide](../../examples/api/journey/maxomart.md).

```yaml
# Let the agent choose checkout inputs. Save the confirmation after the visual check.
version: 1
name: MaxoMart guest checkout
browser: {name: chrome, timeout: 15s, viewport: {width: 1280, height: 800}}
scenarios:
  guest:
    directives: [{file: maxomart.md}]
    steps:
      - go: https://demo.maxoperf.com/catalog?category=Books
      - ai: Open Eco Handbook
      - ai: Check the title and wait up to 15s for the photo
      - ai: Verify the photo shows a person facing a mountain lake.
      - ai:
          instruction: Perform checkout
          data: synthetic
          directives: [Guest only, Verify $73.42]
      - storeText: {css: '[data-testid="order-id"]'}
        save: orderId
```

The store guide gives all four AI instructions the selectors and mock payment format. The checkout instruction adds two constraints. The compiler chooses fictional shipping and payment values and saves them in the lock. Anyone who can read the lock can see those values. Use only demo data.

## Compile and review the order

The commands use a signed-in Codex CLI. Its model must accept images for the photo check. Preview the vision probe first. Add `--send` to the probe to test the agent with generated input. Provider calls can incur charges.

```sh
miniperf ai discover --json
miniperf ai probe --provider codex --check vision --json
```

Read the store guide before sending it to the compiler. To generate a fresh plan, start with the source and store guide in a directory without a matching lock. If you already have the recorded lock, skip the first command.

The file [`checkout.yaml`](../../examples/api/journey/checkout.yaml):

<!-- file: examples/api/journey/checkout.yaml -->
```yaml
# One guest order with a visual check
# The store guide applies to every AI step. Let the compiler choose synthetic
# details for checkout. Save the confirmation after the order.
version: 1
name: MaxoMart guest checkout
browser: {name: chrome, timeout: 15s, viewport: {width: 1280, height: 800}}
scenarios:
  guest:
    directives: [{file: maxomart.md}]
    steps:
      - go: https://demo.maxoperf.com/catalog?category=Books
      - ai: Open Eco Handbook
      - ai: Check the title and wait up to 15s for the photo
      - ai: Verify the photo shows a person facing a mountain lake.
      - ai:
          instruction: Perform checkout
          data: synthetic
          directives: [Guest only, Verify $73.42]
      - storeText: {css: '[data-testid="order-id"]'}
        save: orderId
```

```sh
miniperf compile examples/api/journey/checkout.yaml --progress
miniperf plan examples/api/journey/checkout.yaml --explain
miniperf compile examples/api/journey/checkout.yaml --frozen
```

That compile is offline. To let it read the later checkout pages instead, add `--allow-generated` (a browser opens against a test store, once per line that needs it). [What the page shows](compilation.md#what-is-sent-and-what-is-never-sent) goes to the provider, and the lock holds the result. If your store guide is empty, name the subtotal selector in the directive, quoted: `'Verify $73.42 in [data-testid="cart-subtotal"]'`. A compile that would drop a `Verify` sentence fails and names it.

Open `examples/api/journey/checkout.lock.yaml`. The recorded version expands to 27 steps. A new compilation can differ. Check these three points before running.

1. The title must match **Eco Handbook** and the photo must become visible. An image with the right alt text can still show the wrong scene.
2. The recorded photo step has `runtime: assert` in the lock and `steps[3] · runtime (lock)` in the plan. This schedules a fresh visual decision on each replay.
3. The recorded checkout expands into 21 actions. Check the **$73.42** subtotal assertion, five shipping fields, three mock payment fields, one order submission and the **Order Confirmed!** heading. The last source step saves the displayed order ID as `orderId`.

If the compiler chose a text check for the photo, replace that one AI step with the following mapping. Recompile and review the new lock. The explicit runtime mode makes the visual check mandatory.

```yaml
# Use this override only when the compiler does not preserve the visual check.
- ai:
    mode: runtime
    action: assert
    instruction: Verify the photo shows a person facing a mountain lake.
```

## Run once with a live evaluator

**This command can place a demo order.** Use a fresh results directory. The evaluator receives a masked screenshot and page metadata. Check your agent’s permissions and data handling before running. Frozen replay reuses the reviewed actions and field values while the photo verdict comes from the current page.

```sh
miniperf run examples/api/journey/checkout.yaml --frozen --progress --output checkout-results
```

Look for the runtime receipt with its outcome, decision count and reason code. A visual failure calls for checking what loaded before the evaluator ran. A failure after submission calls for checking the order first. Repeating the run can place another order.

## Explore the saved results

Open the terminal dashboard without visiting MaxoMart again.

```sh
miniperf inspect checkout-results
```

Select **guest**. Press **t** to move from the whole transaction to its steps, **f** to filter by outcome and **a** to explain the selection. One passing checkout confirms one journey. A single observation tells you little about latency under load.

For an agent or CI log, inspect assertion failures separately and export an offline summary. The export uses hashed labels and omits screenshots and model responses.

```sh
miniperf inspect checkout-results --tier=step --filter=failed_assertion --plain
miniperf project report checkout-results --output checkout-report.json --json
```

A zero count under the assertion filter can still hide an operational error. Check `transaction.passed`, `step.failedAssertion` and `step.failedErrorCode` in the report alongside the original run outcome.

## Try other MaxoMart journeys

These examples use plain sentences and the [store pages guide](../../examples/api/journey/maxomart-shop.md). Compile and replay them the same way.

- [Browse a category](../../examples/api/journey/browse.yaml)
- [Sign in and out](../../examples/api/journey/sign-in.yaml). Use a dedicated demo account. From the directory containing `examples/`, check `miniperf secret list` first. Setting an existing name replaces its value and project permissions.

Run these commands one at a time. Enter the demo credentials at the hidden prompts. Check that the list shows only the sign-in file beside both names.

The file [`sign-in.yaml`](../../examples/api/journey/sign-in.yaml):

<!-- file: examples/api/journey/sign-in.yaml -->
```yaml
# Sign in and out of an existing account
version: 1
scenarios:
  sign-in:
    steps:
      - go: https://demo.maxoperf.com/login
      - ai: "Type ${secret.SHOPPER_EMAIL} into #login-email"
      - ai: "Type ${secret.SHOPPER_PASSWORD} into #login-password"
      - ai: Click button "Sign in"
      - ai:
          instruction: Check Logout is visible
          directives: [{file: maxomart-shop.md}]
      - ai:
          instruction: Click Logout
          directives: [{file: maxomart-shop.md}]
```

```sh
miniperf secret set SHOPPER_EMAIL --for examples/api/journey/sign-in.yaml
miniperf secret set SHOPPER_PASSWORD --for examples/api/journey/sign-in.yaml
miniperf secret list
```

## Compile a guest checkout

The [MaxoMart project](../../examples/api/journey/checkout.yaml) opens Eco Handbook and asks a visual evaluator to inspect its photo. For `Perform checkout`, the agent infers the fields from the [store guide](../../examples/api/journey/maxomart.md) and proposes fictional values at compile time. [Connect your agent](local-agents.md) and run these commands with the MiniPerf CLI and Chrome.

The file [`checkout.yaml`](../../examples/api/journey/checkout.yaml):

<!-- file: examples/api/journey/checkout.yaml -->
```yaml
# One guest order with a visual check
# The store guide applies to every AI step. Let the compiler choose synthetic
# details for checkout. Save the confirmation after the order.
version: 1
name: MaxoMart guest checkout
browser: {name: chrome, timeout: 15s, viewport: {width: 1280, height: 800}}
scenarios:
  guest:
    directives: [{file: maxomart.md}]
    steps:
      - go: https://demo.maxoperf.com/catalog?category=Books
      - ai: Open Eco Handbook
      - ai: Check the title and wait up to 15s for the photo
      - ai: Verify the photo shows a person facing a mountain lake.
      - ai:
          instruction: Perform checkout
          data: synthetic
          directives: [Guest only, Verify $73.42]
      - storeText: {css: '[data-testid="order-id"]'}
        save: orderId
```

```sh
miniperf compile examples/api/journey/checkout.yaml --compile-provider codex
# Inspect checkout.lock.yaml before submitting a synthetic order.
miniperf run examples/api/journey/checkout.yaml --frozen --runtime-provider codex --json
```

Write the photo check as one line.

```yaml
- ai: Verify the photo shows a person facing a mountain lake.
```

With the default `auto` mode, the compile provider can decide that this needs a fresh look at the pixels. The Lab’s Compiled tab shows the result as `mode: runtime`. Review the generated lock for `runtime: assert` and check `miniperf plan examples/api/journey/checkout.yaml --explain` for `runtime (lock)`. Use a lock 1.2.0 reader. If the compiler chose a text check instead, set `mode: runtime` explicitly to require visual evaluation and recompile.

Each replay sends fresh evidence to your selected vision provider. Review the page and provider before running. The compiler can defer only a read-only assertion during offline compilation. Live compilation, tool use, typing and other runtime operations require explicit configuration.

When the Lab shows `compiled`, MiniPerf can replay that list directly in `auto` mode. You can omit `action` for these steps. At runtime, omitting it means `assert`. Specify `action: act` for a live click, `action: type` with `input` for typing, or `action: read` to extract a value.

The recorded checkout expands into 21 ordered actions. Fresh compilation can differ. Check the subtotal, all eight field bindings and the single order submission. The photo assertion still calls your visual provider on every run. If confirmation fails after submission, check the order before retrying.

Use `instruction` for the goal and `directives` for optional guidance. A short step like `- ai: Open Eco Handbook` is shorthand for an instruction. The guest scenario loads the public store guide once with `directives: [{file: maxomart.md}]`. Only checkout adds `Guest only` and `Verify $73.42`. Review the explicit price assertion to see what the replay enforces.

Compiling from page evidence works with an empty store guide only if the directive names the selector, quoted: `'Verify $73.42 in [data-testid="cart-subtotal"]'`. The shipped `maxomart.md` already names it. Use a journey 1.8.0 reader for file directives. Use `ai.data: synthetic` with a journey 1.7.0 or newer reader to generate public test data. Review the proposed fields and values before replay. Each generated fill needs a unique simple CSS ID. Values are 1–256 characters with fewer than 12 digits. Use demo payment controls only. The lock saves the chosen values, so frozen runs reuse them. Compile reads the form fields from the page when you pass `--allow-generated` (or answer yes on a terminal), or from the provider offline, so the source does not need a field map. Tools are not supported.

For exact values, use `ai.formInputs` or `ai.form-inputs` instead. Map each simple CSS ID to a literal string. Quote values with leading zeros. Each field must be typed once with its matching value. The compiler receives local input markers instead of these values; the lock binds the values locally. Keep credentials and real payment data out of both. Omit the mapping for inline compiled actions, tools and runtime AI. In a browser pass the mapping is accepted with `--allow-generated`.
