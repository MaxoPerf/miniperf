# Give each virtual user its own data
<!-- navigation {"group":"data"} -->

Choose which values follow a user into the next iteration. Test with synthetic readers on the Books server before using your own data.

## Keep values between visits

Run [state.yaml](../../examples/api/journey/state.yaml) with the library fixture running. From the checkout root, use `miniperf run examples/api/journey/state.yaml --json`. Expect two users and four completed iterations. Each user starts with book ID 0, extracts 17 from the catalog, and sees 17 at the start of their next visit. The reset restores 0 before the next lookup.

- The default `variablesLifetime: iteration` initializes plain variables on every visit. Use `virtualUser` to retain writes made by steps, extractions and hooks within one virtual user. Set it at the project level or override it in a scenario. Recompile a reviewed project after changing the lifetime.
- A declaration can depend on the current dataset row. Unless a step overwrote it, it still gets its current value on each iteration. A new dataset row never inherits an earlier user's state.
- Use `resetVariables: [bookId, coupon]` to restore declared defaults for the current iteration. A value created only by extraction or `save` becomes unset. Reading it before another write fails. Specify plain names. Nested paths and reserved scopes are rejected.
- A `scenario.name` value, such as `save: scenario.receipt`, lasts for one visit of the scenario. The next visit cannot read it, even with `variablesLifetime: virtualUser`. It is a separate name, so it never shadows a plain `receipt`, and `resetVariables` does not accept it. Declare starting values under `scenario.variables`, which override project `variables` of the same name.
- Use `user.cart` to retain one value independently of the plain variable policy. HTTP extractors accept the same explicit destination as a key, for example `extract: {user.cart: $.id}`. Only the form `user.<name>` is accepted besides plain names. Neither a reset nor a new iteration clears this explicit user scope. Use [shared operations](coordinate-workers.md#share-a-queue-across-two-local-workers) for deliberate coordination across users. A variable reset leaves cookies and browser storage intact.

## Assign data to users and visits

Start the [library server](../../examples/api/journey/server.mjs) with `node examples/api/journey/server.mjs`. In another terminal, try the [dataset example](../../examples/api/journey/datasets.yaml).

The file [`datasets.yaml`](../../examples/api/journey/datasets.yaml):

<!-- file: examples/api/journey/datasets.yaml -->
```yaml
# Give each visit a distinct ticket
# Three reader rows supply Ada, Sam and Lee. The visits generator builds a ticket
# from row.id with unique-per-iteration allocation. The request sends both values
# in separate headers.
version: 1
config:
  origin: http://127.0.0.1:41417
datasets:
  readers:
    rows: [{name: Ada}, {name: Sam}, {name: Lee}]
  visits:
    allocation: unique-per-iteration
    generate:
      ticket: "visit-${row.id}"
execution:
  - scenario: catalog
    concurrency: 3
    iterations: 2
scenarios:
  catalog:
    steps:
      - request:
          url: ${config.origin}/api/books
          headers:
            X-Reader: ${data.readers.name}
            X-Ticket: ${data.visits.ticket}
          status: 200
```

```sh
miniperf doctor examples/api/journey/datasets.yaml
miniperf run examples/api/journey/datasets.yaml --json
```

Expect six completed visits. Each reader keeps one account and sends a fresh ticket on every visit.

| User | X-Reader | First X-Ticket | Second X-Ticket |
| --- | --- | --- | --- |
| 1 | Ada | visit-1 | visit-4 |
| 2 | Sam | visit-2 | visit-5 |
| 3 | Lee | visit-3 | visit-6 |

Each dataset takes one source. Use `rows` for inline records, `file: readers.csv` for a project CSV with a header row, or `generate` with `${row.id}` for a one-based sequence. Access a field through `${data.readers.name}`. Compile again after editing a CSV before running a frozen revision.

For a fixed run, count users across all selected executions and browsers. The default `unique-per-user` needs one record per user. For `unique-per-iteration`, multiply users by iterations for each execution and add those totals. Each execution takes a block in YAML order. Within a block, every round assigns rows in global user order. Request timing and worker count do not affect the assignment. With two workers in this example, one handles users 1 and 3 and consumes four tickets. The other consumes two.

Run `miniperf plan`, `miniperf doctor` or the local MCP tool `project_validate` to check capacity. By default, a short fixed dataset fails before the first request or tunnel connection. Use `exhaustion: reuse` only when repeating records is acceptable. The sequence then wraps to the first record, so concurrent users can share an account. Empty datasets still fail.

If any execution has a time limit, the total demand depends on runtime. Each worker draws from its own stripe of rows as sessions or visits start. Size each stripe for peak demand, including replacement users after resizing. A stripe can run out while another worker still has spare rows.

## Read response keys containing dots or spaces

Start the [library server](../../examples/api/journey/server.mjs) with `node examples/api/journey/server.mjs`. In another terminal run the [catalog example](../../examples/api/journey/quoted-fields.yaml).

The file [`quoted-fields.yaml`](../../examples/api/journey/quoted-fields.yaml):

<!-- file: examples/api/journey/quoted-fields.yaml -->
```yaml
# Read JSON fields containing dots and spaces
# The first request checks the boolean field in stock under the first entry of
# book.list. Collect the catalog numbers and open the first matching book.
version: 1
name: Find a book by catalog number
config:
  origin: http://127.0.0.1:41417
headers:
  X-Reader: reader
scenarios:
  find:
    steps:
      - request:
          url: ${config.origin}/api/catalog
          status: 200
          assertJsonpath:
            - jsonpath: '$["book.list"][0]["in stock"]'
              expectedValue: true
          extract:
            bookIds: "$['book.list'][*]['catalog number']"
      - request:
          url: ${config.origin}/books/${bookIds.0}
          status: 200
          assert: {contains: 'Reserve book'}
```

```sh
miniperf run examples/api/journey/quoted-fields.yaml --output catalog-results --json
```

The response contains a field named `book.list`. The selector `$.book.list` would look for two nested fields. Brackets preserve the whole name. Both quote styles work in assertions and extracts.

```yaml
# Inside the first request, check one book and collect every catalog number.
assertJsonpath:
  - jsonpath: '$["book.list"][0]["in stock"]'
    expectedValue: true
extract:
  bookIds: "$['book.list'][*]['catalog number']"
```

The catalog returns one match, so `bookIds` is `[17]`. The next request uses `${bookIds.0}` to open `/books/17`. For a known position, `$["book.list"][0]["catalog number"]` returns the number directly.

Use `[*]` on arrays to collect matches in response order. For example, `$.orders[*].items[*].id` gathers IDs across orders. Missing fields are skipped. A JSON null counts as a match. If nothing matches, extraction fails unless you provide a fallback such as `{jsonpath: "$.orders[*].id", default: []}`. In an assertion, compare the whole list with `expectedValue: [17]`.

Use a plain destination name. Each user gets a separate list. By default a new iteration starts fresh. To keep the list for later visits, set `variablesLifetime: virtualUser`. Use `resetVariables: [bookIds]` to restore the declared default or remove the list. Keep private values out of URLs and shared variables. Generated API exports require a single public string and reject `[*]`.

Use a backslash before a matching quote or another backslash within a selector. Use YAML single quotes or a block scalar to preserve backslashes. For a literal template opener in a key, write `$${`. Object wildcards, filters, unions and recursive descent are unsupported.

## Give each native API user its own data

Declare `datasets` to bind CSV or inline rows into query parameters of a k6, JMeter, Locust or Gatling run. Add `rampUp` to stagger user starts. Save this as `catalog.yaml`, with `items.csv` beside it holding a `sku` header and four rows. Check it offline with `miniperf plan catalog.yaml --executor k6`.

```yaml
version: 1
datasets:
  items:
    file: items.csv
    allocation: unique-per-iteration  # Default: unique-per-user
execution:
  - {executor: http, scenario: shop, concurrency: 2, iterations: 2, rampUp: 4s}
scenarios:
  shop:
    steps:
      - request:
          url: http://127.0.0.1:8787/lookup
          status: 200
          query:
            sku: '${items.sku}'
```

Planning fails when the rows run out. Set `exhaustion: reuse` to start again from the first row. Row values are copied into the generated files, so use public test data only. `rampUp` lasts at most one hour, and JMeter requires whole seconds. Portable load projects and managed native drivers reject datasets. Portable projects also reject `rampUp`.

The SDK can cap how many runtime assertions call your provider at once. Pass `concurrency` and, optionally, `queueLimit` in the `runtime` options of `runNativeApi`. Waiting counts against the decision deadline and appears as `queueMs` on each receipt. On the command line, use `run --executor` with `--runtime-concurrency N` and, optionally, `--runtime-queue-limit N` next to `--runtime-provider` and `--runtime-budget`. MaxoPerf managed runs do not take these flags. A full queue records `RUNTIME_AI_OVERLOADED` and the run fails. Each receipt also reports `aiMs` (model time), `totalMs` (end to end inside the bridge) and `decisions` (model calls, which is the cost unit).

The `runtimeAi` block of a scenario applies to that scenario only: its sampling counts that scenario's users from 1, and verdict reuse never crosses scenarios. The budget of the first scenario that sets one applies to the whole run, and the run warns when another scenario sets a different one.

Pass `sampleRate` (0 to 1, exclusive of 0) to evaluate only a share of assertion decisions. The choice depends on the user, iteration and step, so a replay samples the same checks. Only an engine plugin that sends `X-MiniPerf-Skippable: 1` can be skipped. It receives `{"outcome":"skipped"}`, the receipt records `RUNTIME_AI_SAMPLED_OUT` and `runtime.skipped` counts it. A skipped check is never a pass. Act, type and tool steps are always evaluated, and an engine that did not declare support is evaluated in full. Pass `dedupe: true` to reuse a settled passed or failed assertion for identical status and body of the same step. A reused decision makes no provider call, spends no budget and carries `deduplicated: true`. An operational failure or uncertain decision is never reused.

[Journey YAML reference](https://miniperf.io/library/ref-journey.html) · [Back to the learning paths](../../docs/journeys.md#choose-a-learning-path)
