# Pack a request list with its data
<!-- navigation {"short":"Pack a request list with its data","group":"engines"} -->

Build a portable request list and check the CSV files each worker receives. Inspect the package locally before uploading it.

## Package generated k6 requests

Use [requests.yaml](../../examples/performance/mixed-load/requests.yaml) to send two GETs per iteration without writing JavaScript. The following example uses generated k6 load plans. For an existing script, use the [mixed project](plan-workers.md#package-jmeter-requests-and-k6-together).

```yaml
execution:
  - executor: k6
    scenario: library
    loadSource: yaml
    concurrency: 3
    iterations: 4
scenarios:
  library:
    defaultAddress: http://127.0.0.1:41417
    headers:
      X-Reader: demo
      X-Edition: paperback
    requests:
      - url: /api/books
        label: List books
      - url: /books/17
        label: Book details
        headers:
          x-reader: detail
```

**Check the load before running.** Portable generated k6 requires `loadSource: yaml` on the execution and positive integer `concurrency` and `iterations`. Three users share 3 × 4 = 12 iterations. Each iteration calls both endpoints, giving 24 requests against this fixture. Omitting `loadSource` keeps the older local budget of four iterations total and prevents packing. See [k6 scheduling](../../docs/executors.md#count-generated-k6-requests).

For portable generated k6, use a URL string for a GET, or a mapping with `url` and optional `method`, `label`, `body` and `headers`. Use GET, POST, PUT, PATCH, DELETE, HEAD or OPTIONS. Supply a nonblank label and a string body when present. Leave out URL fragments, credentials and execution `env`. Limit substitutions to the CSV query values below. For an authored k6 script, put `script` in the scenario. For a fixed iteration count, its execution may omit `loadSource` or set it to `yaml`. For [timed scripts](#package-a-timed-native-k6-script), use `loadSource: yaml`. Declare [CSV inputs](#package-csv-inputs-for-k6-and-jmeter) explicitly.

### Use CSV query values with k6

For a generated `requests` list, put `dataSources: [books.csv]` or `data-sources: [books.csv]` on the scenario. Keep `loadSource: yaml` on the execution. Omit `files`, live control and error body capture. Use one adjacent public UTF-8 CSV and fill a whole query value such as `?q=${csv.title}`. [Try two requests per row](../../docs/executors.md#reuse-one-csv-row-across-generated-k6-requests).

All requests in an iteration read the same row. The next iteration advances one row and wraps at the end of the file. Omit the local `dataOffset` when packing. Managed workers receive consecutive offsets based on their iteration budgets. For example, two workers with three iterations and two requests per iteration start at offsets 0 and 3. Each sends six requests. Review the full CSV and target before approving the revision. Frozen inspection reports `plan.k6Csv: true`. If a Locust execution uses the same CSV, expect one copy in the package and both `plan.k6Csv` and `plan.locustCsv` set to true. Each engine advances independently.

### Group requests in portable load tests

In [the grouped example](../../examples/performance/mixed-load/grouped-requests.yaml), each iteration of the generated k6 test opens the catalog and fetches one book. You can group related actions and nest groups without changing request order.

```yaml
requests:
  - transaction: Browse
    do:
      - url: /api/books
        label: List books
      - transaction: Read
        do:
          - url: /books/17
            label: Book details
            headers:
              x-reader: detail
```

The archive preserves the YAML tree. Each worker checks every destination and header in that tree. Use literal, nonblank group names and nonempty `do` lists. The portable limit is 63 levels of grouping.

| Engine | Execution with three users and four iterations |
| --- | --- |
| k6 with `loadSource: yaml` | 12 passes through the list, 24 requests. Only requests produce timings. |
| Locust | 12 requests in total. Groups consume no extra request slots. |
| JMeter | 12 passes through the list, 24 requests. Each named group becomes a transaction controller. |

For JMeter, set `includeTimers: true` to include timers in controller duration or `forceParentSample: true` to report a parent sample. The alternate spellings are `include-timers` and `force-parent-sample`. Omit these flags for k6 and Locust. When switching to JMeter or Locust, remove `loadSource`.

### Share an origin across requests

In portable generated JMeter, k6, Gatling and Locust scenarios, set `defaultAddress` beside `requests` to choose one origin. The example resolves `/api/books` to `http://127.0.0.1:41417/api/books`. Changing the origin moves both requests together. Existing lists of absolute HTTP or HTTPS URLs work without `defaultAddress`.

- Use a literal lowercase origin such as `https://library.example` or `http://127.0.0.1:41417`. Omit the trailing slash, path, query, fragment and credentials. Put any shared path prefix on each request.
- Start each path with exactly one slash. An absolute URL must match the configured scheme, host and port. For example, `http://localhost:41417/books/17` uses a different host from the sample origin.
- With `defaultAddress`, portable projects reject `books/17`, `//other.example/books`, backslashes, fragments, dot segments such as `/books/../admin` and variable substitutions except for CSV query values in [k6](#use-csv-query-values-with-k6), [Gatling](#package-generated-gatling-requests) or [Locust](#use-csv-query-values-with-locust). Omit `defaultAddress` from script scenarios.

### Set headers for a request list

Generated JMeter, Locust, Gatling and k6 lists accept `headers` on the scenario and on individual requests. A request overrides a matching name regardless of case for that request alone. Here both requests send `X-Edition: paperback`. The first sends `X-Reader: demo` and the second sends `x-reader: detail`.

Use public literal strings only. Anyone with the bundle can read the values. Keep names unique within each map, including case variants. Omit credentials, cookies, variable substitutions, leading whitespace and line breaks.

To reuse this list with JMeter or Locust, change `executor` and remove `loadSource`. JMeter runs the list four times on each thread. [Locust](#package-a-generated-locust-request-list) counts individual client requests, so the same settings allow 12 requests.

### Run locally and preview two workers

From the repository root, start the [library server](../../examples/api/journey/server.mjs) in one terminal.

```sh
node examples/api/journey/server.mjs
```

In another terminal, with [k6 available](../../docs/native-tools.md), run the file directly. Expect 12 successful calls to each URL. Stop the server with Ctrl+C when finished.

The file [`requests.yaml`](../../examples/performance/mixed-load/requests.yaml):

<!-- file: examples/performance/mixed-load/requests.yaml -->
```yaml
# Generate k6 traffic with a shared origin and headers
# The YAML load source selects generated k6 traffic. Both paths inherit X-Edition.
# The detail request overrides X-Reader with the lowercase spelling x-reader and
# the value detail.
execution:
  - executor: k6
    scenario: library
    loadSource: yaml
    concurrency: 3
    iterations: 4
scenarios:
  library:
    defaultAddress: http://127.0.0.1:41417
    headers:
      X-Reader: demo
      X-Edition: paperback
    requests:
      - url: /api/books
        label: List books
      - url: /books/17
        label: Book details
        headers:
          x-reader: detail
```

```sh
miniperf -n examples/performance/mixed-load/requests.yaml
```

Packing and inspection work offline without the server or k6. Preview the manifest first.

```sh
miniperf project pack examples/performance/mixed-load/requests.yaml --json
```

Check that the only file is `requests.yaml`. Substitute the returned `revision` for `REVISION` below and choose a fresh output file.

```sh
miniperf project pack examples/performance/mixed-load/requests.yaml --revision REVISION --output requests.json
miniperf project inspect requests.json --revision REVISION --frozen --workers 2 --json
```

Look for `plan.version` equal to 2. Read `workers[].executions[].totalIterations` for each worker's share. The last column follows from the two URLs in this list.

| Worker index | Users | Shared iterations | Expected requests |
| --- | ---: | ---: | ---: |
| 0 | 2 | 8 | 16 |
| 1 | 1 | 4 | 8 |

Before [managed execution](launch.md#register-and-launch-a-managed-revision), replace the loopback `defaultAddress` with an authorized origin reachable from the workers. Review the new revision and verify that the API and worker build support generated k6 requests, scenario headers and shared origins. Local inspection starts no workers.

## Package CSV inputs for k6 and JMeter

The [k6 script](../../examples/engines/load-lab/k6.js) and [generated JMeter plan](../../examples/engines/load-lab/jmeter.yaml) use the same [items.csv](../../examples/engines/load-lab/items.csv). Each plan runs one user twice. The fixture accepts book IDs `atlas` and `novel`. Keep the files together under `examples/engines/load-lab`.

| Plan | CSV declaration | Files to expect in the manifest |
| --- | --- | --- |
| [Native k6](../../examples/engines/load-lab/k6.yaml) | `files: [items.csv]` alongside `iterations` on the execution. The script calls `open('./items.csv')`. | `k6.yaml`, `k6.js`, `items.csv` |
| [Generated JMeter](../../examples/engines/load-lab/jmeter.yaml) | `dataSources` alongside `requests` in the scenario. Use a string filename or a mapping with `path`. | `jmeter.yaml`, `items.csv` |

For a local npm installation, run the following from the directory containing `examples`. With a global install, use `miniperf` in place of `npx miniperf`. Packing reads the files without running the script or contacting the target.

The file [`k6.yaml`](../../examples/engines/load-lab/k6.yaml):

<!-- file: examples/engines/load-lab/k6.yaml -->
```yaml
# Drive a k6 script with YAML load settings
# The loadSource field gives YAML control of concurrency and iterations. One user
# makes two passes through k6.js. The script indexes items.csv with the current
# iteration number and checks the response body.
execution:
  - executor: k6
    scenario: books
    loadSource: yaml  # MiniPerf passes the load settings to the script.
    concurrency: 1
    iterations: 2     # One reader makes two lookups.
    # Timed alternative: remove iterations, set concurrency to 4 and uncomment both lines.
    # holdFor: 6s     # Total time, including the ramp.
    # rampUp: 2s      # Four seconds remain at the target load.
    files: [items.csv]  # Include the CSV when packaging this script.
scenarios:
  books:
    script: k6.js     # The script reads items.csv beside it.
reporting:
  - module: passfail
    criteria:
      - fail > 0%
```

The file [`jmeter.yaml`](../../examples/engines/load-lab/jmeter.yaml):

<!-- file: examples/engines/load-lab/jmeter.yaml -->
```yaml
# Generate a two-request JMeter workload
# One thread runs two iterations. The header in items.csv defines item and the
# request inserts it into the query string. The data source stops at the end of the
# file.
execution:
  - executor: jmeter
    scenario: books
    concurrency: 1  # One reader visits both books in order.
    iterations: 2
scenarios:
  books:
    dataSources:
      - path: items.csv
        loop: false  # Stop this thread at the end of the file.
    requests:
      - url: http://127.0.0.1:8787/?item=${item}  # Column name from the header.
        label: Find book
reporting:
  - module: passfail
    criteria:
      - fail > 0%
```

```sh
npm install --save-dev --save-exact @maxoperf/miniperf
npx miniperf project pack examples/engines/load-lab/k6.yaml --json
npx miniperf project pack examples/engines/load-lab/jmeter.yaml --json
```

Check the manifest against the table. To inspect the k6 package, replace `REVISION` with its full revision hash. Choose a new output file. For JMeter, use its own YAML, hash and output filename.

```sh
npx miniperf project pack examples/engines/load-lab/k6.yaml --revision REVISION --output books-k6.json
npx miniperf project inspect books-k6.json --revision REVISION --frozen --workers 1 --json
```

Both plans have room for one worker. Expect two planned iterations. A different CSV changes the revision, so review all rows before approving the new package. The archive contains the full data. Use public synthetic values and keep credentials out of filenames, headers and records.

### Choose the CSV declaration

For native k6, set `loadSource: yaml` on the execution. It is optional for a fixed iteration count and required for a timed script. Give the scenario a single `script` key pointing to a `.js` or `.ts` file in the project directory or a folder below it (`.ts` needs k6 1.x or newer). The packer follows relative `import`, `export ... from` and `require` statements and `open()` calls whose path is a string literal, resolved against the file that contains them, and stops when such a file is missing or outside the project. It reads the parsed script, so text in comments and strings is ignored, and a script with a syntax error cannot be packed. It does not evaluate computed paths, so list those files and `.proto` definitions under `files`. Files must be UTF-8 text. k6 `.tar` archives and binary inputs cannot be packed.

```yaml
execution:
  - executor: k6
    scenario: books
    loadSource: yaml
    concurrency: 1
    iterations: 2
    files: [items.csv]  # Explicit package dependencies
scenarios:
  books:
    script: k6.js
```

For generated JMeter, `dataSources: [items.csv]` uses the load defaults, including row recycling. Use a mapping for a finite input. This scenario uses the header row for the variable name.

```yaml
execution:
  - executor: jmeter
    scenario: books
    concurrency: 1
    iterations: 2
scenarios:
  books:
    dataSources:
      - path: items.csv
        loop: false  # Stop this thread at end of file
    requests:
      - url: http://127.0.0.1:8787/?item=${item}
        label: Find book
```

A JMeter mapping accepts `path`, string `delimiter` and `variableNames`, and booleans `loop`, `quoted` and `randomOrder`. See [JMeter CSV options](../../docs/jmeter-csv.md). To substitute a column in the URL, keep the origin literal and omit `defaultAddress`. A portable JMeter plan with `defaultAddress` requires literal request URLs. Generated [k6](#use-csv-query-values-with-k6), [Gatling](#package-generated-gatling-requests) and [Locust](#use-csv-query-values-with-locust) request lists accept one CSV filename under `dataSources` for query values.

### Review file paths and worker behavior

- List each file once per declaration. For JMeter and Locust use a plain `.csv` filename such as `items.csv`, next to the YAML. Native k6 `files` also accepts relative `.csv`, `.json`, `.proto`, `.js`, `.ts`, `.xml` and `.graphql` paths. URL downloads, globs, generated paths, symbolic links and hard links are excluded.
- Use regular UTF-8 files. The portable load bundle allows up to 100 distinct assets besides the YAML, including scripts. Avoid names that differ only by case. The combined decoded size limit is 16 MiB including the entry file.
- Every worker receives the complete dataset. The worker split divides the workload without partitioning CSV rows. JMeter threads share a sequential cursor within one process. A separate worker starts its own cursor. The k6 lab uses each virtual user's `__ITER`. Repeated IDs are possible even with `loop: false` on JMeter.
- For local execution, start `node examples/engines/load-lab/server.mjs` and run `npx miniperf -n examples/engines/load-lab/k6.yaml` or `npx miniperf -n examples/engines/load-lab/jmeter.yaml` in another terminal. Check the server log for both IDs. Stop the fixture with Ctrl+C.
- The lab binds only to loopback. Before a remote run, change the target in `k6.js` or the JMeter request to an authorized endpoint reachable from every worker. Check the response format and local run again. Review the new revision and use a deployment that supports these assets.

### Let a k6 script own its load

Set `loadSource: script` when `options.scenarios` defines the schedule, including `k6/browser` scripts. `concurrency` declares the peak VUs and `holdFor` the duration. Omit `iterations` and `rampUp`. See [managed script load](../../docs/executors.md#choose-the-k6-schedule) for the checks and limits.

```yaml
execution:
  - executor: k6
    scenario: shop
    loadSource: script
    concurrency: 20   # Declared peak VUs
    holdFor: 600s     # Declared duration
    k6Version: "2"
scenarios:
  shop:
    script: tests/shop.js
```

## Package a timed native k6 script

Use a native `.js` file for a time-based load. This timed book lookup reuses the script and CSV above. Copy [k6.yaml](../../examples/engines/load-lab/k6.yaml) to `examples/engines/load-lab/timed.yaml` and replace its execution list with this one.

```yaml
execution:
  - executor: k6
    scenario: books
    loadSource: yaml
    concurrency: 4
    holdFor: 6s # Includes the ramp. Remove iterations entirely.
    rampUp: 2s
    files: [items.csv]
```

Use whole-second strings from `1s` to `864000s` for `holdFor`. The optional `rampUp` defaults to `0s` and cannot exceed either `86400s` or the hold. Keep the scenario to `script: k6.js`. Generated k6 request lists and portable HTTP exports still need iterations.

Pack from the directory containing `examples`. Replace `REVISION` with the full preview hash and choose a new output file.

Your `timed.yaml` looks like this:

<!-- file: timed.yaml -->
```yaml
execution:
  - executor: k6
    scenario: books
    loadSource: yaml # Required for a portable timed script.
    concurrency: 4
    holdFor: 6s # Total time. Omit iterations.
    rampUp: 2s  # Reach four readers, then hold for four more seconds.
    files: [items.csv]
scenarios:
  books:
    script: k6.js
```

```sh
miniperf project pack examples/engines/load-lab/timed.yaml --json
miniperf project pack examples/engines/load-lab/timed.yaml --revision REVISION --output timed.json
miniperf project inspect timed.json --revision REVISION --frozen --workers 2 --json
```

Expect `iterations: null` in the timed plan execution and `totalIterations: null` in each worker execution. Each worker gets two users, `durationMs: 6000` and `rampMs: 2000`. The ramp leaves four seconds at the target. Use observed results to count completed requests.

Before [registration](launch.md#register-and-launch-a-managed-revision), confirm timed k6 support on the target deployment. Check the script and all files, replace loopback with an authorized reachable target, then retest and repack. MaxoPerf placement allows up to 86,400 seconds **including overhead**. Leave time for startup and completion. Review the limit, user count and cost estimate before authorizing a launch.

## Package a JMeter terminal session

Use the [terminal example](../../docs/executors.md#jmeter-terminal-sessions) for a one-user, one-iteration session. All three synthetic profiles can use the same portable request sequence. Choose the protocol and terminal model together.

| `rteProtocol` | `rteConfig.terminalType` |
| --- | --- |
| `VT420` | `VT420-7` |
| `TN3270` | `IBM-3278-M2` |
| `TN5250` | `IBM-3179-2` |

Keep exactly three root keys for this example. Alongside `execution` and `scenarios`, include this handler registration.

```yaml
modules:
  jmeter:
    protocolHandlers: {rte: rte} # The only portable module setting.
```

You can spell the key `protocol-handlers` instead. Keep binary paths, plugin lists and installation checks in separate local settings.

- Set `executor: jmeter`, a scenario name and fixed positive integer `concurrency` and `iterations`. Use `protocol: rte` in that scenario.
- Give `rteServer` a literal hostname or IPv4 address and port. Include only `ssl`, `terminalType` and an optional `connectionTimeout` in `rteConfig`. Choose `TLS` for a compatible encrypted endpoint or `NONE` for a plaintext fixture. Keep every value static and public.
- Start with `CONNECT`, send one or more `SEND_INPUT` actions with `attentionKey: ENTER` and finish with `DISCONNECT`. Label each action. Omit `fields` or pass `[]`. On CONNECT or SEND_INPUT, use `waitFor: {text: {regex: READY, timeout: 2s}}` for an optional screen check. Use simple literal text and include a timeout with each wait.
- Leave out dynamic placeholders, credentials, text entry, custom samplers, extractors and control flow. Keep failed-exchange capture off.

Follow the [pack and frozen inspection commands](../../docs/executors.md#jmeter-terminal-sessions). Check the revision, `plan.jmeterRte: true`, worker split and planned users before sharing. A successful local inspection confirms the archive shape. It cannot verify server reachability or worker support.

For [project exchange](exchange.md#exchange-projects-with-maxoperf), replace loopback with a reachable authorized target, rerun locally, then repack and inspect the new revision. Upload `terminal.yaml` under a fresh project entry name. Use a MaxoPerf release and worker image certified for this terminal profile. At [registration](launch.md#register-and-launch-a-managed-revision), select `--workers 1` for this example. Omit runtime AI, project tools, public environment bindings, workspace secrets and tunnels. Review the saved test and obtain separate launch approval before sending traffic.

## Time a portable HTTP request list

For JMeter, Locust or Gatling, choose an explicit executor and replace `iterations` with `holdFor`. Keep `concurrency`. Only Gatling in this group needs `loadSource: yaml`. Use whole seconds, for example `rampUp: 1s` and `holdFor: 3s`. Each worker runs the full four seconds. Check for `rampMs: 1000`, `durationMs: 4000` and `totalIterations: null` in the worker inspection.

Timed workers each cycle through their own copy of the CSV from row one. Use fixed iterations for predictable offsets. Gatling waits for the current request to finish at the deadline. Locust can cancel an active request per user. Budget extra time for setup and shutdown in the managed run limit. Use the [Gatling example](../../docs/gatling-generated.md#run-a-portable-request-list) to compare both schedules.

## Package generated Gatling requests

Start with the [two-user Gatling example](../../docs/gatling-generated.md#run-a-portable-request-list). Its `search.yaml` and `items.csv` are the entire project. Run the first command from their directory and substitute the returned hash for `REVISION`. Pick a new archive filename.

This is `search.yaml`:

<!-- file: search.yaml -->
```yaml
execution:
  - executor: gatling
    scenario: books
    loadSource: yaml # Generate the portable list.
    concurrency: 2
    iterations: 1
scenarios:
  books:
    defaultAddress: http://127.0.0.1:8787
    dataSources: [items.csv]
    requests:
      - /?q=${csv.item}
      - /?item=${csv.item} # Both requests use the same row.
```

```sh
miniperf project pack search.yaml --json
miniperf project pack search.yaml --revision REVISION --output search.json
miniperf project inspect search.json --revision REVISION --frozen --workers 1 --json
miniperf project inspect search.json --revision REVISION --frozen --workers 2 --json
```

Expect `plan.gatlingCsv: true` for CSV input. The preview reads the frozen files without starting Gatling.

| Workers | User assignment | Iterations per worker | Starting row offsets |
| --- | --- | --- | --- |
| 1 | Both users together | 2 | 0 |
| 2 | One user each | 1 | 0 and 1 |

With fixed iterations, a worker starts at the number of users assigned to earlier workers multiplied by `iterations`. It reuses one row for all requests in an iteration and wraps at the end of the file. The [four-row walkthrough](gatling.md#pack-a-generated-gatling-request-list) shows how the offsets change with two iterations per user.

- Set `executor: gatling` and `loadSource: yaml`. Choose 1–10,000 users and either a [time budget](#time-a-portable-http-request-list) or a positive integer iteration count. For fixed runs, users times iterations must fit within 2,147,483,647. Omit live control, execution overrides and scripts.
- Use a flat `requests` list of URL strings or mappings with `url` and optional `method`, `label`, `headers` and string `body`. Choose GET, POST, PUT, PATCH, DELETE, HEAD or OPTIONS. Keep labels unique, including defaults such as `request-1` for the first item. Omit assertions and transaction groups.
- For CSV, set scenario `dataSources: [items.csv]` and use a whole query value such as `?item=${csv.item}`. Include one adjacent public UTF-8 CSV with unique ASCII identifier headers. Keep data raw for URL encoding. Leave out `files`, feeder mappings, native expressions and custom offsets.

Before [upload](exchange.md#exchange-projects-with-maxoperf), replace loopback with an authorized reachable origin, test the change and review the new revision. For [registration](launch.md#register-and-launch-a-managed-revision), confirm that the MaxoPerf version and worker image support generated Gatling requests and the selected CSV profile. Keep failed-exchange capture off. Check the region, worker count and request budget before approving launch. Successful local inspection cannot establish hosted availability.

## Package a generated Locust request list

Use [locust.yaml](../../examples/performance/mixed-load/locust.yaml) to review five users and a budget of 20 client requests. The example uses two URLs on the local library server. Pack and inspect from the repository root without starting the server or installing Locust.

The file [`locust.yaml`](../../examples/performance/mixed-load/locust.yaml):

<!-- file: examples/performance/mixed-load/locust.yaml -->
```yaml
# Count requests in a generated Locust test
# Five users share a budget of five times four requests. The list alternates a
# simple /record URL with an API request labeled List books that includes X-Reader.
execution:
  - executor: locust
    scenario: library
    concurrency: 5
    iterations: 4
scenarios:
  library:
    requests:
      - http://127.0.0.1:41417/record
      - url: http://127.0.0.1:41417/api/books
        label: List books
        headers:
          X-Reader: demo
```

```bash
miniperf project pack examples/performance/mixed-load/locust.yaml --json
```

Check that the only asset is `locust.yaml`. Copy the returned `revision` into both commands in place of `REVISION`. Choose a fresh output filename.

```bash
miniperf project pack examples/performance/mixed-load/locust.yaml --revision REVISION --output locust.json
miniperf project inspect locust.json --revision REVISION --frozen --workers 2 --json
```

Look for `plan.version: 2` and `executor: locust`. For Locust, `totalIterations` counts **client requests**. Each worker shares its budget across its users. Each request in the list consumes one slot, including a request that follows redirects. The list repeats in order until the budget runs out or time expires. A user might stop halfway through the list.

| Worker index | Users | Iterations setting | Request budget |
| --- | ---: | ---: | ---: |
| 0 | 3 | 4 | 12 |
| 1 | 2 | 4 | 8 |

To try the example locally, install [Locust](../../docs/executors.md#run-a-locust-request-list) and start `node examples/api/journey/server.mjs` in a separate terminal. Run `miniperf -n examples/performance/mixed-load/locust.yaml` and look for 20 passing requests. Stop the library server with Ctrl+C.

### Choose portable Locust settings

- Set `executor: locust`, a unique scenario name, and positive integer `concurrency`. Choose positive integer `iterations` or a [time budget](#time-a-portable-http-request-list). A load plan accepts up to 100 executions and 10,000 users in total. Every worker needs at least one user per scenario.
- Give the scenario a nonempty `requests` list. Use an absolute HTTP or HTTPS URL or a [path under `defaultAddress`](#share-an-origin-across-requests) for a GET, or a mapping with `url` and optional `method`, `label`, `body`, and `headers`. Omit credentials and fragments from URLs. Choose GET, POST, PUT, PATCH, DELETE, HEAD, or OPTIONS.
- Use nonblank labels, text bodies, and string header values. Keep header names unique regardless of case. Avoid leading whitespace and line breaks in values. Leave credentials, cookies and environment settings out of the project. Limit substitutions to the CSV query values below.
- Keep Python scripts, assertions and custom timing in a [local Locust configuration](../../docs/executors.md#run-a-locust-request-list). Portable Locust accepts only generated request lists. Add JMeter and k6 as separate executions in the same load plan.

### Use CSV query values with Locust

For a generated `requests` list, set `dataSources: [books.csv]` or `data-sources: [books.csv]` on the scenario. Put one public UTF-8 CSV next to the YAML and use a whole query value such as `?q=${csv.title}`. MiniPerf URL-encodes each raw title. [Run the local example](../../docs/executors.md#rotate-search-terms-in-generated-locust-requests) and remove any local `dataOffset` before packing. Review the CSV in the package and disable error body capture. Locust master mode cannot use this input.

Each worker shares a cursor among its users. With fixed iterations, managed execution assigns contiguous request positions. For example, two workers with three requests each start at offsets 0 and 3. With four rows, the first worker draws rows 1, 2, 3 and the second draws 4, 1, 2. Completion order can differ. Use at least one row per planned request if you need to avoid cycling.

The default Locust deadline is ten seconds. Local runs stop at the first limit. A managed run that ends below its request budget fails even if Locust exits successfully. Reduce the budget if the target needs more time.

Before requesting a managed run on a development MaxoPerf installation, check that the certified worker advertises `miniperf-locust-v1` and supports every other executor in the plan. Replace loopback addresses with authorized targets reachable from the workers. Review the new revision before [uploading](exchange.md#exchange-projects-with-maxoperf) and [registering](launch.md#register-and-launch-a-managed-revision) with `--workers 2`. Local inspection gives no assurance of hosted availability.

[Workload YAML reference](https://miniperf.io/library/ref-workload.html) · [Back to the learning paths](../../docs/journeys.md#choose-a-learning-path)
