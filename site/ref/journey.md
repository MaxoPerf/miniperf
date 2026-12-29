# Journey YAML

A journey combines named scenarios, a schedule and ordered steps in one YAML file. Use this reference to place configuration, pass data between steps and control how MiniPerf makes HTTP requests. It covers the native journey runner. External load executors use their own workload settings.

Compare [Journey YAML and Workload YAML](ref-cli.html#choose-a-yaml-format). Follow [API requests and variables](guide-api-data.html) or open the [runnable Books lookup](examples-journey-lookup-yaml.html).

See [all steps and their fields](ref-steps.html).

## Smallest useful API journey

Save this as `books.yaml` next to the unpacked `examples` directory. Start `node examples/api/journey/server.mjs` in another terminal. This lookup runs without a browser, model or account.

<!-- file: books.yaml -->
```yaml
version: 1
config:
  origin: http://127.0.0.1:41417
headers:
  X-Reader: "reader-${user.id}"  # Required by the library fixture
scenarios:
  browse:
    steps:
      - id: lookup
        label: List books
        request:
          url: ${config.origin}/api/books
          status: 200
          assertJsonpath:
            - {jsonpath: "$.books[0].id", expectedValue: 17}
          extract:
            bookId: $.books[0].id
            media: {header: Content-Type}
        save: response  # Store the complete response separately
      - assert: 'response.status == 200 && bookId == 17'
      - request:
          url: ${config.origin}/books/${bookId}
          headers: {X-Catalog-Format: "${media}"}
          assert: {contains: "Reserve book"}
```

```sh
miniperf plan books.yaml --explain
miniperf compile books.yaml
miniperf run books.yaml --frozen --output books-results --json
miniperf inspect books-results --tier=request --plain
```

Expect one completed iteration with two requests and three steps. Generate an editor schema with `miniperf project schema > journey.schema.json`. A plan resolves structure and dependencies. Runtime checks still apply to resolved arguments and server responses.

## Check a latency budget after warm-up

Each rule says what a failure looks like. The run fails when a rule matches. See [failure criteria](ref-results.html#passfail-rules) for the text form. Check the file with `miniperf plan budget.yaml` before sending traffic.

Use the same library server as above. Save this file as `budget.yaml`. The two transaction names separate connection warm-up from the five measured lookups. The request anchor keeps the URL and checks identical.

<!-- file: budget.yaml -->
```yaml
version: 1
headers:
  X-Reader: reader-1
scenarios:
  browse:
    steps:
      - transaction: Warm up
        steps:
          - &lookup
            request:
              url: http://127.0.0.1:41417/api/books
              status: 200
              assertJsonpath:
                - {jsonpath: "$.books[0].id", expectedValue: 17}
      - repeat: 5
        steps:
          - transaction: List books
            steps: [*lookup]
reporting:
  - module: passfail
    criteria:
      - p100 of List books>=600ms, continue as failed
      - hits of List books!=5, continue as failed
      - fail>0, continue as failed
```

```sh
miniperf run budget.yaml --output budget-results --json
miniperf inspect budget-results --tier=transaction --plain
```

Expect six transactions. Only the five named `List books` count toward the latency limit. A measured p100 of exactly 600 ms fails. Change `repeat` to 4 or 6 and run again with a fresh output directory. The count rule fails with exit 3 in both cases. Restore the count to 5 to recover. A failed HTTP status or JSON assertion can end the journey earlier with exit 1. The terminal names the step, file, line and cause. See [why did my run fail](../../docs/result-diagnosis.md#why-did-my-run-fail), including where response values are hidden. A failed `assert` condition shows the condition.

Put rules under a project-level `passfail` module in `reporting`, as [criteria text](ref-results.html#passfail-rules):

```yaml
criteria:
  - p95 of Get order > 500ms
  - fail > 1%
```

Journeys accept `p0` to `p100`, `avg-rt`, `avg-lt`, `avg-ct`, `stdev-rt`, `bytes`, `hits`, `succ`, `fail` and `rc…`. A rule with a time window or `stop`, such as `avg-rt > 250ms for 30s, stop as failed`, is checked every second while the run goes on and ends it about a second after it is met. A rule without a written action never stops the run. Other rules are checked at the end. Run the entire project on one worker.

A label names a transaction first, or the scenario when a step stands outside the transactions, then a request step by its `label` or `id`. Write `label` beside `request`, not inside it. `tier: request` selects the request when both have the name. `rc…` rules always read requests, and a request without an answer matches no code. A label that nothing in the file can carry stops the run before traffic.

### Labels with references

The `label` of a request step and the name of a transaction may hold references, such as `Order ${data.items.row_id}` or `Order ${row}`. Each sample then carries the label with the value of its iteration, in the result rows, the live view, the report file and the step events, on one core and on several. A label without a reference is used as written and costs nothing extra.

| Rule | What happens |
| --- | --- |
| Unknown reference | The file is refused before any traffic, with the line. A reference must name a dataset that the file declares (`data.NAME.COLUMN`), a built-in scope (`user`, `iteration`, `loop`, `run`, `config`, `env` and so on) or a name that the file sets. |
| Secret | `${secret.NAME}` in a label is refused when the file loads. A label is written to results and logs. A value that equals a secret is masked like everywhere else. |
| Value missing during the run | The reference stays as written and the run goes on. |
| Shape | One line, control characters removed, at most 200 characters. |
| Number of values | One written label takes at most 1,000 different values in a run, shared by the cores and the workers of the run. Later values are counted under the label as written, and the run warns once. |
| Failure criteria | A rule may name the label as written, which counts every value, or one final label such as `Order 2`. A rule without a label counts each sample once. |
| Capture of failed exchanges | It needs fixed labels. A platform run goes on without it and says so once. A reviewed managed run is refused. |

Use references in labels for a few meaningful values, such as an order class. A label that is different in nearly every iteration fills the tables with rows and hides the totals.

A `fail` rule is also an error budget. A step that fails in a sample such a rule counts ends the iteration, not the user: the user starts the next iteration, the run ends with `Completed 198 iterations, 2 failed within the limit`, and the rules decide the result. Without such a rule, the failed step ends that user and the run exits 1. A stop, the end of the data, a missing value, a hook error, a lost browser or a refusal by the AI provider always ends the run.

## Project and scenario keys

Use camelCase or kebab-case for MiniPerf’s multiword keys. Pick one spelling per option. Scenario names, headers, payload keys, argument names and values such as `virtualUser` retain their spelling. Use a single mapping per step with exactly one action.

| Key | Where | Meaning |
| --- | --- | --- |
| `version`, `name` | Project | Use numeric version `1` and an optional display name. |
| `scenarios` | Project | Required map from scenario name to scenario definition. |
| `reporting` | Project | [Check a latency budget after warm-up](#check-a-latency-budget-after-warm-up) with cumulative transaction failure criteria. |
| `execution` | Project | List of schedules. Omit to run each scenario once with one user per browser. |
| `baseURL` | Project | Scheme, host and port, without a path, put in front of `request`, `refresh`, `websocket` and `go` addresses that start with `/`, also when a `request` address comes from a reference. A written `request` address must end up as an http or https address without credentials. `browser.baseURL` wins for `go`. A value that is only a reference, such as `${tunnel.app}`, cannot serve a relative `websocket` address. |
| `steps` | Scenario | Required ordered list. A selected scenario needs executable steps after expansion. |
| `config`, `profiles` | Project | Base settings and optional named overrides selected with `--profile`. |
| `driverVersion` | Project | Exact engine version a native API run requires. |
| `datasets` | Project | Named row sources assigned to users or visits. |
| `variables`, `variablesLifetime` | Project or scenario | Declared values and persistence policy. Scenario settings override project defaults. |
| `ai_fallback`, `heal` | `ai` block or step | `ai_fallback: false` forbids model calls when a pinned step cannot replay. `heal: forbidden` or `{max_attempts, confidence, review_diff}` bounds repairing a broken pin. See [AI compiler](intent.md#compiler-scope-and-locks). |
| `load` | Scenario | Mixed protocol and browser load: `protocolVus`, `browserVus`, `duration` and `regions`. |
| `runtimeAi` | Scenario | Sample which iterations spend runtime AI decisions (`sampling`) and cap them with a hard `budget`. |
| `recordedResponses` | Scenario | Pins the sibling `NAME.recordedResponses.json` manifest (`sha256`, `count`) that `--deterministic` serves instead of the network. |
| `headers` | Project, scenario, transaction | Inherited headers. Override an API request inside `request.headers`. |
| `tools`, `mcp` | Project | Namespaces for callable methods and `mcp.servers` connections. |
| `hooks` | Project, scenario or executable step | Ordered tool calls attached to lifecycle events. |
| `browser` | Project or scenario | Browser name or options. Scenario settings overlay project settings. |
| `browsers` | Scenario | Distinct browser names for a matrix. `--browsers` overrides the list. |
| `pages` | Project | Named page map files for reusable browser targets. |
| `workspace` | Project | Portable defaults for `ai.mode`, `directives` and `instructions`. |
| `ai`, `directives`, `instructions` | Project or scenario | Set `ai.mode` here. Place shared guidance alongside `ai`. |
| `plugins` | Project | Installed packages or project files such as `./plugins/burst.ts`, whose parts the journey can name. Preview. See [Engine plugins](../guides/engine-plugins.md). |
| `x-…` | Project | Notes of your own, such as `x-owner: shop team`. MiniPerf accepts them and does nothing with them. |
| `outputs` | Project | List of `{plugin, with}` entries that receive every sample. MiniPerf still writes its own result files. |
| `transport` | Scenario | `{plugin, with}` that sends this scenario's HTTP `request` steps. `websocket` and `grpc` steps bypass it. |
| `requestHooks` | Scenario | List of `{plugin, with}` entries that change each request and response of HTTP `request` steps. `websocket` and `grpc` steps bypass them. |
| `flowSnapshot` | Scenario | Digest of a reviewed dependency snapshot written by `project pin-flows`. |

## Execution and pacing

See [Workload YAML](ref-workload.html#execution-fields) for external executors. The schedules below apply only to Journey YAML.

Each schedule selects one scenario. Use `--scenario browse` to select entries for just that scenario. For duration fields, bare numbers mean seconds. Explicit units include `ms`, `s`, `m`, `h` and `d`. Combine units as `1m30s`. Fields ending in `Ms` take milliseconds.

| Execution key | Values and defaults |
| --- | --- |
| `scenario` | Required name from `scenarios`. |
| `executor` | `journey` by default. Also accepts `http` and `browser`. Actions determine whether a browser is needed. |
| `driver` | Optional. For reviewed [AI controls](#ai-flow-control), use `k6`, `jmeter`, `gatling` or `locust` with HTTP and `playwright`, `selenium` or `k6-browser` with browser. Omit for built-in execution. |
| `concurrency` | 1–10,000 users per browser, default 1. The local total across executions and browsers cannot exceed 10,000. |
| `iterations` | Positive cap per user. Defaults to one without a time limit and unlimited within a time limit. |
| `rampUp` | Stagger first starts across this interval. Default zero. |
| `holdFor` | Admission time after the ramp. |
| `duration` | Total admission time including ramp. Choose either this or `holdFor`. In-flight work may finish after the deadline. |
| `rampWorkers` | Optional integer from 1 through `concurrency`. Split the `http` ramp into groups matching the worker count. Omit for one shared ramp. |
| `browser` | Select one browser by name for this execution. |
| `onFailure` | What a user does after a failed step. `stop` (default) ends the user. `next-transaction` writes the failed sample, skips the rest of that transaction and goes on with the next one. A failure outside a transaction ends only that iteration. So does a browser that crashes: the next iteration opens a new one. Failed samples then leave the exit code alone, and failure criteria decide it. |
| `scheduler` | `{plugin, with}` that decides when users start. Needs `duration` or `holdFor`, and replaces `rampUp`, `rampWorkers`, `arrivalRate` and `initialConcurrency`. |
| `arrivalRate` | Positive iteration starts per second shared across users and browsers in this execution. Slow visits can reduce throughput. |
| `initialConcurrency` | Start with 1 to `concurrency` users per browser. Requires a timed run without `iterations`. Press **c** in the terminal to adjust active users within the reserved capacity. Works on several cores; a command during `rampUp` changes the number of users that may exist and never starts one ahead of the ramp ([details](../guides/pace-users.md#users-on-several-cores-and-during-a-ramp)). |

## Configuration, profiles and value scopes

```yaml
# Project settings for the lookup above
config:
  origin: http://127.0.0.1:41417
  books: ${config.origin}/api/books
profiles:
  local:
    region: local
  smoke:
    extends: local
    region: smoke
variables:
  bookId: 0
  user: {visits: 0}
  shared: {finished: 0}
```

Select `--profile smoke` to resolve `${config.region}` to `smoke`. Each profile is a flat mapping of overrides. `extends` takes a name or ordered list. MiniPerf visits parents first, applies each once and replaces whole keys. Unknown parents, cycles and missing references fail. Forward references in declarations are allowed.

| Reference | Availability |
| --- | --- |
| `${config.books}` | Read-only resolved configuration. |
| `${env.REGION}`, `${secret.TOKEN}` | Explicit environment bindings supplied with `--env REGION` and `--secret TOKEN`. Keep values out of source, logs and prompts. |
| `${tunnel.APP}` | Tunnel origin. Bind an existing origin with `--tunnel APP=ORIGIN_ENV` or publish a local port with `--expose APP=41417` after reviewing public exposure. |
| `${run.id}` | Run identifier. Run hooks have no current user. |
| `${user.id}`, `${iteration.id}` | One-based user and visit identifiers. |
| `${bookId}` | Plain variable from a declaration, extraction, counter or `save`. |
| `${user.visits}` | User state retained across visits. Write with `save: user.visits`. |
| `${shared.finished}` | Run-wide value. Declare under project `variables.shared` and change through shared actions. |
| `${data.readers.name}` | Field of the current dataset row. |
| `${scenario.note}`, `${iteration.note}` | Named fields saved within the current iteration. |
| `${step.response.status}` | Request metadata available to hooks after a checked response. Step state resets before the next step. |

An exact reference preserves type, including objects and arrays. In longer strings, interpolate only scalar values. `$${name}` produces literal `${name}`. Mapping keys stay literal. Resolved data is never evaluated a second time.

`variablesLifetime: iteration` restores plain defaults each visit. `virtualUser` retains writes across visits while unwritten defaults can follow fresh dataset rows. `resetVariables: [bookId, coupon]` restores the current iteration’s declared defaults and removes undeclared saved values. Use plain names only. User fields, cookies and shared state survive this reset.

## Datasets and allocation

```yaml
# Three users visiting twice need three reader rows and six tickets
datasets:
  readers:
    rows: [{name: Ada}, {name: Sam}, {name: Lee}]
  visits:
    allocation: unique-per-iteration
    generate: {ticket: "visit-${row.id}"}
```

| Dataset key | Meaning |
| --- | --- |
| `rows` | Inline list of mappings. Choose exactly one of `rows`, `file` and `generate`. |
| `file` | Project CSV file. Use unique column names and equal row widths. Fields are strings. |
| `generate` | Mapping evaluated with a one-based `${row.id}`. |
| `allocation` | `unique-per-user` by default. `unique-per-iteration` assigns a new record each visit. |
| `exhaustion` | `error` by default. `reuse` wraps finite records and can assign the same identity concurrently. |

Fixed schedules reserve blocks in execution order, then assign each round in global user order. Count every browser. Timed schedules consume rows as sessions or visits start. A worker can exhaust its slice while another still has rows. Budget for replacement users when resizing.

## Engine plugin parts

These keys are in preview. They run in local MiniPerf only, and a project file or a package named under `plugins` needs `--trust-tools`. Every part is written `{plugin: "id:name", with: {...}}`. [Engine plugins](../guides/engine-plugins.md) shows each one.

| Place | Syntax |
| --- | --- |
| Step | `- plugin: id:name` with optional `with`, `save`, `label` and `timeout` |
| Dataset | `datasets.users: {plugin: "id:name", with: {...}}`, with optional `allocation` and `exhaustion` |
| Extraction | `extract: {token: {plugin: "id:name"}}`, with optional `sensitive: true` |
| Check | `assert: [{plugin: "id:name"}]` |

## HTTP request keys

Place these inside `request`. Put a step’s `id`, `label`, `hooks` and `save` alongside `request`. The measured step uses its outer `label`, then `id`, then a positional label. A nested `request.label` is accepted but does not set the measured step label.

| Key | Value and behavior |
| --- | --- |
| `url` | Required absolute HTTP or HTTPS URL without embedded credentials. |
| `method` | Alphabetic method, default `GET`. Converted to uppercase. |
| `params`, `query` | A map or a nonempty list of `[name, value]` pairs appended after existing URL parameters. Values accept strings, numbers, booleans and variable interpolation. Pair names must be nonempty literal strings. A name cannot appear in both fields. |
| `headers` | String, number, boolean or null per header. Null removes an inherited value. |
| `auth` | Either `{bearer: "${secret.TOKEN}"}` or `{username: demo, password: "${secret.PASSWORD}"}`. Sets Authorization. |
| `body` | Raw string, sent as written, also with `GET` and `HEAD`. Choose at most one body format. Without a `Content-Type` header, the `miniperf` command sends `text/plain;charset=UTF-8`. A run that a platform started (`--platform-run`) sends no content type of its own. Set the header when the server needs one. |
| `json` | JSON value. Sets application/json unless a content type already exists. |
| `form` | Scalar fields encoded as URL form data. |
| `multipart` | Scalar fields or file entries with `filename`, `content`, optional `type` and `encoding`. Use `utf8` by default or `base64`. MiniPerf supplies the boundary. |
| `timeout` | Default `30s`. One deadline covers redirects, retry delays and response reading. |
| `followRedirects` | Default true. Up to 20 redirects. Cross-origin redirects drop custom headers, automatic cookies and trace propagation. A remaining body or mutation blocks a cross-origin redirect. |
| `cookies` | Default true. The API cookie jar belongs to one user and matches exact origins and cookie paths. |
| `cookieTransfer` | `from-browser`, `to-browser` or `both`. Requires a browser and cookies enabled. An explicit Cookie header conflicts with importing browser cookies. |
| `retry` | Bodyless GET or HEAD only. All three policy keys below are required. |

For a [native API export](../guides/native-api.md), send a single file part with `request.upload`. For example, put `upload: {field: report, filename: report.txt, content: "Demo"}` inside a POST request. Omit `body`, `json` and the Content-Type header. Use public text only. The separate [browser upload action](browser.md#pointer-and-form-actions) takes paths to files in the project.

For built-in HTTP, `query: [[tag, a], ["10", first], ["2", second], [tag, b]]` sends `tag=a&10=first&2=second&tag=b`. Lists preserve order and repeated names. When either field is a list, MiniPerf appends `params` before `query`. Two maps merge first, so integer keys such as `"2"` and `"10"` sort numerically.

For k6, JMeter, Locust and Gatling exports, use one field with public literal pairs, for example `params: [[tag, forest], [page, 2], [tag, travel]]`. MiniPerf compiles these into the URL. Keep spelling consistent and avoid names already in the URL. Requests that extract values require unique names. For a value extracted by an earlier request on the same origin, use a mapping such as `query: {order: "${order}"}`.

Header precedence runs from project to scenario, enclosing transactions, request, request authentication and finally a hook’s `step.headers`. Inherited header mappings take strings or null. Names match case-insensitively. Limit sensitive headers to the narrowest applicable request.

```yaml
# Inside request. Three attempts includes the first request.
retry:
  attempts: 3
  delayMs: 250
  statuses: [429, 503]
```

Use 2–5 total attempts, 1–60,000 milliseconds and a nonempty unique subset of 429, 502, 503 and 504. A valid Retry-After can extend the delay. An invalid delay or one exceeding 60 seconds ends retries and evaluates the current response. Transport errors do not trigger this policy.

## Key checks before traffic

Every step kind has a closed list of keys. `check`, `plan` and `compile` report these problems with the file, line and column, also inside a flow. They exit 1, except when `comment_cut` is the only one:

| Code | Problem | `run` and `ci` in this release |
| --- | --- | --- |
| `unknown_key` | A key that nothing reads, such as `lable`. | Stops the run. A managed run of a stored project warns with the position only. |
| `invalid_request` | An unknown `request` field or an unusable value. | Stop before any request. |
| `invalid_profile` | A profile sets `execution`, `scenarios` or `reporting`. Move it out of the profile. | Stop before any request. |
| `comment_cut` | A plain English step lost its end to a `#` comment. | A warning. An error in every command when only one word is left. Quote the step. |

A managed run does not stop for these new checks. It prints the step position only.

## API assertions, extraction and saved responses

`request: /orders` or `request: https://shop.example/orders` is short for a mapping with that `url`, and sends GET.

| Request key | Shape and behavior |
| --- | --- |
| `status` | Exact integer from 100 to 599. Responses of 400 or above fail unless a positive status check explicitly covers them. |
| `assert` | One check or a list. Each needs `status` or `contains`. Choose `subject: body` (default), `headers` or `http-code`. |
| `assert.contains` | One literal substring or a nonempty list. Every substring must occur. With `not: true` each must be absent. Negation also inverts a status comparison. |
| `assertJsonpath` | List of checks with `jsonpath`, optional `expectedValue` and `validate`. With no expected value, check existence. Set `validate: false` to invert the match. |
| `assertJsonpath.expectedValue` | Optional JSON value to compare at the selected path. The same check works inside `websocket` and `grpc`. You can also write `assert-jsonpath` and `expected-value`. |
| `assertJsonpath` as a map | `{$.state: confirmed}` is short for one check per path with that `expectedValue`. |
| `extract`, `extractJsonpath` | Destination maps. Use unique plain identifiers across both maps. Select a path directly, `{jsonpath: "$.id", default: 0}` or `{header: ETag, default: ""}`. |
| `extractRegexp` | Map of names to a pattern or `{regexp, template, subject}`. `template` picks a capture group, 1 by default. `subject` is `body` (default), `headers`, `http-code` or `url`. |
| `extractXpath` | Map of names to an XPath or `{xpath, useNamespaces}`. The response must be well-formed XML. |
| `extractCssJquery` | Map of names to a CSS selector or `{expression, attribute}`. Without `attribute`, the text of the element is saved. |
| Outer `save` | Save the response mapping containing `status`, text `body`, `headers`, `extracted` and, when retry is configured, `attempts`. Treat the full response as potentially sensitive. |

The three keys <a id="field-request-extractRegexp"></a>`extractRegexp`, <a id="field-request-extractXpath"></a>`extractXpath` and <a id="field-request-extractCssJquery"></a>`extractCssJquery` follow the JMeter defaults and also accept `matchNo`, `default` and `sensitive`. With no match they save `default`, or `NOT_FOUND` when it is missing, and the step continues. To fail on a miss, use the same selectors under `extract` without a default, as in [extract values from a response](../guides/extract-values.md).

### JSONPath syntax

JSON paths start with `$`. Use `$.books[0].id` for simple fields or `$["book.list"][0]["in stock"]` for punctuation and spaces. A missing extraction fails unless a default is present. A JSON null counts as a present value. A default cannot repair malformed JSON.

| Syntax | Meaning |
| --- | --- |
| `$.a.b`, `$["a b"]`, `$.list[0]`, `$.list[-1]` | A field, a quoted field, an index, an index from the end. One match. |
| `$.list[*]`, `$.object.*` | `[*]` takes the entries of an array and nothing from an object. `.*` takes the entries of an array and the values of an object. |
| `$.list[1:3]`, `$.list[:2]`, `$.list[::2]`, `$.list[::-1]` | A slice: start, end and step. |
| `$.list[0,2]`, `$["a","b"]` | A union of indexes or fields, in the order written. |
| `$..id`, `$.tree..id`, `$..[0]`, `$..*` | Recursive descent: the selector applies to the value and every level below it. |
| `$.list[?(@.kind=='a')]` | A filter. `@` is the entry under test and `$` the whole document. |

A filter compares with `==`, `!=`, `<`, `<=`, `>` and `>=`, combines tests with `&&` and `||`, negates with `!` and groups with parentheses: `$.items[?(@.kind=='a' && (@.price>10 || @.id==1))].id`. A path alone, as in `[?(@.tags)]`, tests that it exists. Text is quoted with `'` or `"`. Numbers, `true`, `false` and `null` are written as in JSON. Both sides of a comparison are single values. MiniPerf reads a filter itself and never runs it as script, so `eval`, calls, arithmetic and regular-expression operators are not part of the syntax and a path that uses them is refused when the file loads.

**How values compare.** In a filter a number and a text never convert: `@.id==1` does not match the text `"1"`, and `<` or `>` order two numbers or two texts only. In `expectedValue`, a text compares with the text form of a single number, boolean or null at the path, so `expectedValue: "2"` matches the number `2` and `expectedValue: "2.0"` does not. A number or any other value compares by deep equality, so `expectedValue: 2` does not match the text `"2"`. An object or an array is never equal to a text. A path with several matches gives a list, and the expectation must equal the whole list, including types and order.

### JSONPath array projections

Use `$.books[*].id` to collect IDs in array order. A path that can match several values (`*`, slices, unions, `..` and filters) gives a list. An assertion compares the entire list, including types and duplicates. Missing fields contribute no match. Zero matches count as missing. Use `{jsonpath: "$.books[*].id", default: []}` to accept an empty result. Add `first: true` to an extract or a check to take the first match instead of the list. Such a check compares types too, so the number 17 does not equal the text "17".

A request with projections allows 16 projected paths of up to 32 segments each. Assertions and extracts together may look at 4,096 entries through `*`, slices, unions and filters, including repeated visits. Recursive descent may visit 100,000 nodes, and one step may match at most 4,096 values. A request that goes past a limit fails and names it. The JSON response must have unique object keys and fit within 1 MiB, 32 nesting levels, 32,768 keys and 32,768 containers. A smaller configured byte limit still applies. Reduce the page size or select a specific index if you reach a limit.

## Control flow and conditions

| Action | Required and optional keys |
| --- | --- |
| `transaction: Checkout` | Group `steps` under a measured transaction. Optional `headers` and `hooks`. MiniPerf omits the implicit scenario transaction when every top-level step is a transaction, a positive literal repeat of transactions, or an `if` with only transactions in its branches. Mixed steps and zero repeats keep the scenario transaction. An `if` whose condition breaks gives one failed scenario transaction. |
| `websocket`, `grpc` | [Protocol steps](../../site/guides/protocols.md#call-websocket-and-grpc-services) with the same assertions and extraction as `request`. |
| `request` | Send an HTTP request with a required URL. See [request fields](#http-request-keys) for headers, body and retries. |
| `ai` | Supply an instruction string or mapping. See [AI intent](ref-intent.html#step-syntax) for permissions and runtime limits. |
| `if` | Condition plus `then` list and optional `else` list. Only the chosen branch runs. |
| `decide` | Ask one [AI question](#ai-flow-control). Require `save`. Optional `choices` returns a label. |
| `switch` | Ask a question with one step list per label under `cases`. |
| `while` | Test before each body. Require `maxAttempts` and `timeout`. |
| `assert` | Boolean, expression or comparison mapping. A false result records an assertion failure. The separate `{css: ..., text: ...}` form checks a browser element. |
| `repeat` | Nonnegative integer or exact numeric reference. Optional `index` alias and `counter`. For [AI `until`](#poll-or-repeat-with-a-limit) use a positive literal and `timeout`. |
| `plugin: id:name` | A step type from an [engine plugin](../guides/engine-plugins.md). Optional `with` sets its options and `save` keeps the result. Preview, local only. |
| `forEach` or `for-each` | Array, array reference, CSV window or `{elements: ...}` for browser targets. `as` defaults to `item`. Optional `index` names the zero-based index. |
| `resetVariables` | List of plain variable names to restore or remove. |
| `use` | Expand a shared flow before compilation. |
| `call` | Execute a declared tool. Pass `with` and optionally `save` the result. |

Each loop uses one body key, `steps` or `do`. `loop.index` starts at zero and `loop.number` at one. Use `loop.count`, `loop.first`, `loop.last` and `loop.parent` for nested iteration. A repeat counter needs a literal count, a distinct plain `name`, integer `start` and optional nonzero integer `step` (default 1). Its value is saved as a string and persists after the loop.

```yaml
# A steps fragment. The counter writes strings, while the index is numeric.
- repeat: 2
  index: position
  counter: {name: ticket, start: 7, step: 1}
  steps:
    - if: loop.first
      then:
        - assert: {actual: "${ticket}", equals: "7"}
      else:
        - assert: 'position == 1 && ticket == "8"'
```

For `forEach: {file: cities.csv, from: 2, to: 3}` every user visits data rows 2 and 3 inclusive. Supply a literal project CSV path. Omit bounds to visit all rows. After a bounded CSV loop the alias can hold the next row because the reader binds it before checking the limit. Array item and index aliases restore their previous bindings. Save any needed value explicitly inside the loop.

| Condition style | Syntax |
| --- | --- |
| Expression | A string such as `'bookId > 0 && !loop.last'` or `{expression: 'user.id == 1'}`. Use dotted names or exact references, quoted literals, numbers, booleans and `null`. |
| Operators | Parentheses, `!`, ordered comparisons, equality, logical AND and logical OR. Both `==` and `===` use deep equality without type conversion. Both inequality forms invert it. Logical operators require booleans and short-circuit. |
| Comparison mapping | `actual` plus exactly one of `equals`, `notEquals`, `gt`, `gte`, `lt`, `lte` or `contains`. Ordered comparisons require two numbers or two strings. `contains` checks a substring or deep array membership. |

Use `notEquals` or `not-equals` with `actual` inside `if` or `assert` to check for inequality. For example, `assert: {actual: "${bookId}", notEquals: 0}` fails when the book ID is zero.

Expressions are limited to 8,192 characters and 512 tokens. Use the mapping form for containment. Expression operands are data, so a response cannot introduce new operators.

## AI flow control

Use a **static question** when a response or page needs interpretation. MiniPerf resolves it to a reusable rule or evaluates it at runtime, returning a boolean or one of your labels. The evaluator cannot add a step or invoke a tool. MiniPerf executes the selected steps in order. [Try a complete order example](../guides/http-decisions.md#choose-a-branch-with-ai).

A plain question such as `if: "Is the order confirmed?"` is shorthand for `if: {ai: "Is the order confirmed?"}`. With the short form, write any options such as `mode`, `choices` or `maxAttempts` beside the key. Without a mode, AI [decides for each question](../guides/http-decisions.md#let-ai-choose-a-rule-or-a-live-answer) when you compile. A question about one exact field, status or text becomes a fixed rule that needs no AI during the run. A question that needs judgement, such as `Is this reply polite?`, is answered live on every visit. `compile` marks those lines with `live:` and the reason. Before a run sends the first request it needs your consent for live answers: a terminal asks, and CI needs `--runtime-provider NAME`. Set `mode: compiled` to refuse live answers, or `mode: runtime` to always ask. `compile-on-run` also works, and a mode on the control overrides an inherited one. `run` with `--runtime-provider` and no provider to compile answers every question without a mode live. A lock written by an older version keeps its live questions until you change the file. Guidance can describe a deterministic translation, such as comparing `$.status` with `confirmed`. Review the resulting rule and both branches before replay. A compiled rule evaluates fresh evidence on each visit; it does not freeze the answer. See [mode and guidance resolution](intent.md#mode-and-guidance-resolution). With `compile --live` the AI gets the whole visit, not one response: [show it the whole visit](../guides/http-decisions.md#show-the-ai-the-whole-visit).

### Rules a question can have

The kind of the step right before a question decides which rule it can have, never what a visit saw, so a frozen run and an uploaded lock verify without a visit. Each rule is checked in the lock by its `version`, and an older MiniPerf refuses a version it does not know.

| Step before the question | Rule | Tests |
| --- | --- | --- |
| A request or a plugin call that returns text or a JSON object | Version 1, `domain: http` | `status`, `json` field, `text` of the body |
| A page step | Version 1 with `text` and `element`, or version 2, `domain: browser` | `text`, `element`, `says`, `value`, `page` (address or title) and `count`; each may be negated with `not` |
| A WebSocket step | Version 3, `protocol: websocket` | `closeCode`, `json` and `text` of any message or of the message at `message` |
| A gRPC step | Version 3, `protocol: grpc` | `grpcStatus`, `trailer`, `json` and `text` of any message or of the message at `message` |

A rule of version 2 or 3 is kept over a live answer only when `miniperf compile` has made a visit that shows it gives the same answer on the step before the question. The rule never says "not there" from evidence that is incomplete. After a plugin call that returns neither text nor a JSON object the compile stops and names the step. A native executor refuses a question about a reply at plan time and names itself.

When a question has no rule in the lock, `miniperf compile` and `miniperf run` make the visit by default: on a terminal one question names the visit ("MiniPerf runs the steps of FILE once against ORIGIN and sends what it sees to PROVIDER. Continue?"), and without a terminal `--allow-generated` is the consent. With neither there is no visit and the question may be answered live. `--live` names the visit explicitly and is still valid. The AI also gets the steps before the question with their results and the steps after it as written. It may [look closer](../guides/http-decisions.md#let-the-ai-look-closer) at most six times for each question. When the visit has ended, every question that got a fixed rule and has a step after it is asked once more with the results of those steps, at most one call, without looks and without a new visit. The final rule replaces the first one only if it answers the same on the step before the question; otherwise the first stays. Nothing is sent to the target and the lock verifies with `--frozen`. A question answered live, a question with a mode, a question after the last step, an existing lock and a test with page sharing off get no second call. Read [choose again with the results of the later steps](../guides/http-decisions.md#choose-again-with-the-results-of-the-later-steps).

At run time the engine reads the reply of the step right before the question. A live answer sees it masked, under the same approval, budget and limits as after an HTTP request. A frozen run, a lock and a question with a mode make no AI call at compile time and no visit.

### Fields in AI conditions

These names use the mapping form. After a plain question, the same fields go beside `if` or `waitFor`.

| Field | Where to use it |
| --- | --- |
| `if.ai` | Ask one yes-or-no question before choosing a branch. |
| `waitFor.ai` | Ask a yes-or-no question until it succeeds or reaches a limit. |
| `waitFor.maxAttempts` | Set the maximum number of checks, including the first. |
| `waitFor.timeout` | Set one deadline for the whole wait. |
| `waitFor.interval` | Optionally change the one-second pause between checks. |
| `waitFor.refresh` | Supply this request for HTTP only. Browser waits observe the page. |
| `waitFor.refresh.url` | Use a literal, same-origin status URL. |
| `waitFor.refresh.method` | Use GET or HEAD. GET is the default. |

### Branch, classify or save

These are independent browser step examples after navigation. For HTTP, place a one-shot question directly after a request in the same step list. A `decide` can keep that response available for another question. A different step, flow, transaction, branch or iteration cannot supply it.

```yaml
- if: "Is there a delivery warning?"
  then: [{click: {css: "#details"}}]
- switch: "Which order state is shown?"
  cases:
    confirmed: [{click: {css: "#receipt"}}]
    pending: [{click: {css: "#notify"}}]
    cancelled: [{click: {css: "#return"}}]
- decide: "Which order state is shown?"
  choices: [confirmed, pending, cancelled]
  save: state
- if: '${state} == "confirmed"'
  then: [{click: {css: "#receipt"}}]
```

- A question must be nonblank, at most 2,000 characters, without `${...}` substitutions. Keep secrets out of questions and labels. Do not mix `ai` with an expression, selector or action in the same condition.
- A valid false answer runs `else` when present. Without it, execution continues after the branch. A refusal, malformed answer, stale observation or failed acknowledgement stops the path. If the model reports insufficient evidence, MiniPerf stops with `RUNTIME_AI_DECISION_UNCERTAIN`. Neither branch runs.
- `cases` and `choices` require 2–100 unique labels. Quote YAML boolean-like labels in both lists and case keys, for example `"true"` and `"false"`. Use 1–63 ASCII letters, digits, underscores or hyphens, beginning with a letter or underscore. Avoid `__proto__`, `prototype` and `constructor`. Matching is exact. Each case must hold a step list.
- Without `choices`, `decide` saves a boolean. With them it saves one declared string. Use a writable variable such as `order.state`. Reserved namespaces including `step` and `loop` cannot hold the result. Evaluation clears the destination first, so a failed decision leaves no old value. Successful values belong to the current user and iteration, even with persistent variables. Reading one again costs no decision.

Return a typed value from a [flow](#shared-flow-files-and-calls) by declaring its output and mapping the caller's `save`. For example, save this as `flows/check.yaml`.

```yaml
outputs: [answer]
steps:
  - decide: "Is the receipt ready?"
    save: answer
```

Call it after browser navigation. Both checks use the same answer, including a saved `false`.

```yaml
- use: check
  save: {answer: ready}
- if: '${ready}'
  then: [{click: {css: "#receipt"}}]
- if: '${ready} == false'
  then: [{click: {css: "#notify"}}]
```

### Poll or repeat with a limit

A browser check uses a fresh masked viewport and matching element evidence. A page change during evaluation can invalidate the answer. Wait for a stable view before asking. Use a [selector wait](browser.md#waits-and-assertions) when an element alone is sufficient.

```yaml
- waitFor: "Is the order list visible?"
  maxAttempts: 3
  timeout: 15s
- while: "Is another results page available?"
  maxAttempts: 4
  timeout: 20s
  steps: [{click: {css: "#next"}}]
- repeat: 2
  until: "Is the summary visible?"
  timeout: 12s
  steps: [{click: {css: "#expand"}}]
```

For HTTP, supply `refresh` beside `waitFor`, `while` or `until`. Every observation sends a new same-origin, bodyless GET (default) or HEAD. Use a static absolute HTTP(S) URL without credentials, fragments or `${...}` substitutions. Redirects are disabled. The refresh counts as an application request. Keep the initiating POST outside the loop.

```yaml
- waitFor: "Is delivery confirmed?"
  refresh: {url: "https://shop.example/orders/17/status", method: GET}
  maxAttempts: 4
  timeout: 12s
  interval: 1s
```

| Form | Check order and stopping condition |
| --- | --- |
| `waitFor` with a question | Check immediately. Stop on true, including the last allowed check. |
| `while` | Check before each body. False permits zero passes. True on the final check runs the last body, then fails on exhaustion without another check. |
| `repeat` with `until` | Run the body before each check, at least once. True on the last check succeeds. |

Use an integer from 1 to 30 for `maxAttempts` in a wait or while loop, or for `repeat` in an until loop. All three require a positive `timeout` covering refreshes, model calls, bodies and sleeps. Use milliseconds or a duration such as `500ms`, `5s` or `1m`. Both `timeout` and `interval` must resolve to a whole number of milliseconds from 1 to 2,147,483,647. The interval defaults to one second. Use `steps` or `do` for a loop body. Alternate spellings include `wait-for` and `max-attempts`. Duplicate spellings fail even when equal.

Exhaustion, timeout and cancellation stop further work. Check earlier effects before retrying. A loop can fail after a successful observation or a completed write. See [AI control diagnostics](../../docs/errors.md#ai-flow-control).

### Review demand and permission

Run `miniperf plan journey.yaml --explain` to validate all paths offline, including skipped alternatives. A live question costs one check; a compiled rule makes no runtime model call. For branches add the most expensive arm. A wait costs at most its attempt limit. For each loop, budget `limit × (1 + checks in the body)`. Add sequential costs and multiply by users, iterations and browser count. A question with alternatives costing one and three checks needs up to 16 checks for two users and two iterations. Unknown demand or demand above 30 decisions per run fails before traffic. Skipped steps spend nothing. Do not sample decisions.

Review the question, both the selected and unselected actions, every origin, masked evidence and provider cost. Masking cannot identify all private information. Use `--runtime-provider NAME` to consent locally. Saved defaults and free assertion access cannot authorize decisions. Planning and import do not answer controls. Compilation can produce a reusable rule without evaluating the current observation; live evaluation during compilation requires `--evaluate-runtime`. A frozen run evaluates the reviewed rule against fresh evidence, or invokes the evaluator for a live control. For zero inference, use `run --frozen --strict-replay`, which refuses live controls before traffic.

[HTTP and browser plans](../../examples/ai/flow-control/README.md#review-a-larger-project) · [Native driver restrictions](cli.md#native-ai-control-exports) · [Managed approval](../guides/approve-runtime.md#approve-managed-runtime-ai)

## Shared state and synchronization

Declare initial values under `variables.shared`. Variables, FIFO queues and barriers have separate namespaces. A shared variable accepts a single key with or without the `shared.` prefix. Use `save` on the outer step for returned values.

| Action | Fields | Result |
| --- | --- | --- |
| `publish` | `name`, `value` | Replace a shared value and wake all current readers. |
| `await` | `variable`, optional timeout | Return a copy immediately if the variable exists, otherwise wait for publication. An initial zero already exists. |
| `increment` | `name`, optional integer `by` (default 1) | Atomically add to a safe integer and return the new value. Missing counters start at zero. |
| `push` | `queue`, `value` | Deliver one copy to a waiting reader or enqueue it. |
| `pop` | `queue`, optional timeout | Remove and return the oldest available item. |
| `barrier` | `name`, positive integer `count`, optional timeout | Release participants together. Counts must agree. A lost participant breaks the waiting group. |

For a wait, choose `timeout` (default `30s`) or `timeoutMs` (also `timeout-ms`), up to 2,147,483,647 positive integer milliseconds. Keep shared runs on one worker unless all partitions use a common coordinator. Coordinated runs exclude hooks and project tools.

## Shared flow files and calls

```yaml
# flows/lookup.yaml
parameters:
  READER: {type: string, default: guest}
outputs: [bookId]
steps:
  - request:
      url: ${config.origin}/api/books
      headers: {X-Reader: "${READER}"}
      extract: {bookId: "$.books[0].id"}
```

```yaml
# Caller steps in a project with config.origin
- id: first
  use: lookup
  with: {READER: reader-1}
  save: {bookId: selected}
- assert: 'selected == 17'
```

| Key | Resolution |
| --- | --- |
| Flow `steps` | Nonempty list expanded into the caller. A flow shares the caller’s variables. Give temporary writes distinct names. |
| Flow `parameters` | Map names to `string`, `number`, `boolean`, `secret`, `inferred` or `{type: ..., default: ...}`. Simple references without a matching write can become inferred inputs. |
| Flow `outputs` | Names callers may rename. Use step saves, API extraction or nested flow outputs to populate them. |
| Call `use` | A name resolves to `flows/NAME.yaml` under the project root. A `flows/` path is project-relative. A `./` path is relative to the declaring file. |
| Call `with` | Parameter mapping. Supply all required inputs. Bind a secret with an exact reference such as `${secret.READER}`. |
| Call `id` | Prefix for expanded child IDs. A child named `submit` becomes `first.submit` under `id: first`. |
| Call `save` | Map declared output names to distinct plain aliases. A single declared output also accepts one string. Unmapped outputs keep their names. |
| Call `sha256` | Exact lowercase SHA-256 digest of the referenced file. A mismatch stops expansion. |
| Flow or call `mode`, `directives`, `instructions` | Flow guidance precedes call guidance. Call mode overrides flow mode. Each more specific explicit step or AI mode takes precedence. |

Named shorthand such as `Use Read with identity with TITLE="New, with notes", PASSWORD=secret:READER` accepts quoted strings and unquoted `var:NAME` or `secret:NAME` references. Prefer explicit mappings for typed literals. Dependencies stay inside the project, without symlinks. Cycles fail. A root flow can make up to five nested calls. For example, A → B → C → D → E → F is valid. A further call from F exceeds the limit. Flow, page and instruction dependencies share a limit of 128 files, 1 MiB per file and 8 MiB total per resolution.

Preview a snapshot with `miniperf project pin-flows books.yaml --scenario browse --json` after adding a flow call. Apply with `--apply --revision REVISION` using the reviewed revision. Keep snapshots, source and regenerated lock together. Use `--only PATH` for a single-file refresh or `--restore SNAPSHOT` to recover a prior snapshot, reviewing the matching preview each time.

### External flow snapshot migration

A nested call such as `./form.yaml` inherits its parent’s external source and revision. If a legacy child pin points to a local path, follow the [offline migration review](../../site/guides/pinned-flows.md#migrate-a-snapshot-that-used-local-child-paths) before restoring. Never substitute a local file by name.

## Tool declarations and calls

Review code and destinations before enabling `--trust-tools`. Local code runs with your permissions. Each entry under `tools` selects one source. A path string abbreviates `module`.

| Source | Related keys |
| --- | --- |
| `module` or `package` | Project module path or installed package. Optional `class` requires `inject: [page]`. |
| `command` | Executable with optional `args` list. |
| `python` | Python file with optional `interpreter`. |
| `http` | HTTP(S) endpoint with optional `headers`. |
| `mcp` | Alias under `mcp.servers`. Choose `command` with optional `args` and `env`, `url` with optional `headers`, or `tunnel` with `path`. |

For any of these connections, set `expectedVersion` or `expected-version` on the named server to require an exact version match. Quote the version as a string of one to four numeric parts, such as `"1.2.0"` (40 characters maximum). If the check fails, verify the server release before changing the version.

| Option | Requirement and default |
| --- | --- |
| `class`, `inject` | A class name requires the list `[page]` for browser access. |
| `args` | Optional list of string arguments for a command. |
| `interpreter` | Optional executable name or path for a Python tool. |
| `headers` | Optional mapping for an HTTP connection. |
| `description` | Optional string describing the tool. |
| `timeoutMs` | Optional integer from 1 to 2,147,483,647 milliseconds. Default 60,000. |
| `functions` | Optional map of method names to method declarations. |

When provided, `functions` restricts the available methods. Function metadata accepts `description`, `parameters` and `ai`. A fixed MCP `resource` URI requires a parameterless read. An AI tool also needs an explicit per-step grant.

```yaml
# part of a file
# Project fragment using examples/api/journey/catalog.mjs
tools:
  catalog:
    module: ./examples/api/journey/catalog.mjs
    functions: {link: {}}
    timeoutMs: 5000
scenarios:
  links:
    steps:
      - call: catalog.link
        with: {origin: "https://example.test", id: 17}
        save: detail
      - assert: 'detail == "https://example.test/books/17"'
```

## Lifecycle hooks

Each `hooks` entry maps an event to a list of `{call, with, save}` mappings. Only `call` is required. Calls run in order. Hook arguments can use `${hook.scope}` and `${hook.event}`. Run hooks receive run-level state. Scenario hooks wrap each iteration.

| Location | Accepted events |
| --- | --- |
| Project | Prefix each phase with `before` or `after`. Phases are `Run`, `User`, `Iteration`, `Transaction`, `Loop`, `LoopItem`, `Branch`, `Step`, `Request`, `Tool`, `Decision` and `Browser`. Example events include `beforeRequest` and `afterIteration`. |
| Scenario, transaction, branch, loop or leaf step | `before` and `after`. Put hooks on the expanded steps inside a flow or on an enclosing transaction. |
| Loop only | `beforeEach` and `afterEach` wrap each pass with its current loop bindings. |
| Project and local scopes | `onFailure`, `onCancel` and `teardown`. Project cleanup runs at run scope. |

```yaml
# A loop step using the catalog namespace above
- forEach: [17, 23]
  as: book
  hooks:
    beforeEach:
      - call: catalog.link
        with: {origin: "https://example.test", id: "${book}"}
        save: detail
  steps:
    - assert: {actual: "${detail}", contains: "/books/"}
```

Project phase endings, scenario `after` and loop `afterEach` run during cleanup even on failure. Other local `after` calls follow successful work. Cleanup attempts remaining calls after a failure and reports errors. Use `teardown` for unconditional local cleanup.

A `beforeRequest` hook can return a header mapping via `save: step.headers`. The request specification has already resolved at that point. Use a step’s `before` hook to supply variables referenced in its URL or body. For response values created by extraction, use the step’s `after` hook. Project `afterRequest` runs before extraction writes reach the variable scope.

Each event key is optional. Its value is an ordered list of hook calls. Leave it out to run no calls at that point. For custom plugin events, see [SDK hooks](#plugin-hook-events).

| Hook key | Value |
| --- | --- |
| `call` | Required string naming a declared tool method. |
| `with` | Optional mapping of method arguments. |
| `save` | Optional string naming the destination for the returned value. |
| `sensitive` | Optional boolean. Use `true` to mask the saved result in failure messages and runtime AI inputs. |

## Plugin hook events

A packed extension subscribes a hook to events by name. Plugin hooks see every project phase above and the host phases that project YAML cannot hook. Unknown names are rejected at load. Each `before` event is closed by its `after` event, also when the phase fails. See the reporter, panel and hook example in `examples/extensions/reporter-panel-hook`.

| Group | Events | When |
| --- | --- | --- |
| Run and user | `beforeRun`, `afterRun`, `beforeWorker`, `afterWorker`, `beforeUser`, `afterUser`, `beforeIteration`, `afterIteration`, `beforeScenario`, `afterScenario` | Around the journey run, each worker, user, iteration and scenario. |
| Steps | `beforeTransaction`, `afterTransaction`, `beforeStep`, `afterStep`, `beforeLoop`, `afterLoop`, `beforeLoopItem`, `afterLoopItem`, `beforeBranch`, `afterBranch`, `beforeRequest`, `afterRequest`, `beforeTool`, `afterTool` | Around each transaction, step, loop, pass, branch, request and tool call. |
| AI and browser | `beforeDecision`, `afterDecision`, `beforeInference`, `afterInference`, `beforeBrowser`, `afterBrowser`, `beforeNavigation`, `afterNavigation` | Around each runtime AI decision and model call, browser and page load. |
| Project processing | `beforeLoad`, `afterLoad`, `beforeValidate`, `afterValidate`, `beforeResolve`, `afterResolve`, `beforeCompile`, `afterCompile`, `beforeLine`, `afterLine`, `beforeQuestion`, `afterQuestion` | Around loading, validating, resolving and compiling the project, each AI line and compile question. |
| Session and results | `beforeSession`, `afterSession`, `beforePage`, `afterPage`, `beforeSample`, `afterSample`, `beforeAggregate`, `afterAggregate`, `beforeReport`, `afterReport`, `beforeExport`, `afterExport` | Around each browser session and opened page, each sample, aggregation, reporting and export. |
| Failure and cleanup | `onFailure`, `onCancel`, `teardown` | After a failed step, after a cancelled run and once at the end. |
| Retry and skip | `onRetry`, `onSkip` | Before a retried request and when a condition skips a branch. |

## Cumulative transaction criteria

The project parser validates each `reporting` module before execution. The native runner sends transaction observations to the same cumulative evaluator used by workloads. It does this before any display rollup can double count a sample. For a final `hits != N` comparison, a label with no observations has zero hits. An unavailable rule still fails the journey. The local verdict retains the rule position. A worker reports the process exit code. The frozen plan limits execution to one worker because the evaluator needs the full population. External driver exports and the restricted assistant run profile have separate grammars.

## Ordered compiled actions

The project 1.1.0 schema accepts a list in `ai.compiled`. The YAML file still uses `version: 1`. A single mapping stays readable under 1.0.0. The compiler validates all children before the browser starts. For an active pin, `compiledTwin` derives the operation from each validated child. It checks any explicit intent without rewriting the source. A named read passes the parent's save destination to its child. The MCP fixture debugger applies its own narrower action allowlist to each expanded child. In runtime mode, journey schema 1.10.0 defaults a missing action to `assert`. The resolver checks inactive pins against that action. It rejects a conflicting click or type before contacting a provider. The normalized assertion uses the same runtime node ID, broker mode and receipt as an explicit assertion. The source digest includes child order, inputs, expectations and locator priority. Changing any of them invalidates frozen replay.

A sequence becomes a transaction with one measured step per action. Local hooks surround the group once. Child IDs use the parent ID and a local name or ordinal. Live compilation dispatches the same children in order through the parent browser session. A named page binding records the source path, including the zero-based list index. Runtime selection strips the entire alternative. A failed runtime evaluation never dispatches a compiled fallback.

Provider-generated clicks, input and text checks can carry ordered `locators`. These locks use the 1.1.0 schema with file version 1. The schema catalog retains 1.0.0 for older readers. Compile and replay with matching builds. The compiler checks variable references inside every locator, including lower-priority alternatives, and checks the action type again on cached replay. An assertion instruction accepts only generated `assertText` entries. A provider can return several checks in one response. Their samples use the same parent and numbered child labels as authored sequences.

## Choose a YAML key spelling

Native MiniPerf journeys accept camelCase and kebab-case for multiword directives. Use camelCase in new projects. Keep the existing spelling when editing a file. These two examples describe the same schedule and checks.

```yaml
execution:
  - {scenario: catalog, rampUp: 2s, holdFor: 10s, arrivalRate: 5}
scenarios:
  catalog:
    steps:
      - go: https://example.org
      - assertText: {locators: [{by: id, value: title}, {by: css, value: h1}], expected: Example Domain}
```

```yaml
execution:
  - {scenario: catalog, ramp-up: 2s, hold-for: 10s, arrival-rate: 5}
scenarios:
  catalog:
    steps:
      - go: https://example.org
      - assert-text: {locators: [{by: id, value: title}, {by: css, value: h1}], expected: Example Domain}
```

You can mix styles across different settings. Writing both `holdFor` and `hold-for` on the same execution is an error, even with identical values. To repeat an action, add another list item. The same rule applies in shared flows, compiled steps, hook names, browser options like `baseURL` / `base-url` and tool settings like `timeoutMs` / `timeout-ms`.

A name you supply stays literal. For example, `headers: {arrival-rate: "5"}` sends the original header name. Scenario names, variables, JSON bodies, MCP arguments and enum values keep their spelling. Use exact source keys in edit paths. After changing a file, recompile before frozen replay. Third-party configuration and legacy executor files follow their own grammars.
