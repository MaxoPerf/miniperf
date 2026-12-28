# Journey cheat sheet

The keys that most journey files use, one line each, with an example. The [journey reference](https://miniperf.io/library/ref-journey.html) has every key. A journey is a YAML file with `version: 1` and `scenarios`.

For editor help, put this comment on the first line:

```yaml
# yaml-language-server: $schema=https://miniperf.io/schemas/journey-v1.json
```

Workload files, which run JMeter, k6 and other engines, have their own [reference](https://miniperf.io/library/ref-workload.html). A workload file with `requests:` and `executor: miniperf` runs as steps: see [run a list of requests on the MiniPerf engine](../site/guides/request-lists.md).

## A complete file

<!-- file: journey.yaml -->
```yaml
version: 1
name: Library
baseURL: http://127.0.0.1:41417
headers:
  X-Reader: guest
execution:
  - {scenario: browse, concurrency: 2, iterations: 3}
scenarios:
  browse:
    steps:
      - transaction: Read books
        steps:
          - request: /api/books
            label: Books
reporting:
  - module: passfail
    criteria:
      - fail > 0%
      - p95 of Read books > 500ms
```

Save it as `journey.yaml` and check it before you run it:

```sh
miniperf check journey.yaml
```

## Project keys

| Key | Meaning | Example |
| --- | --- | --- |
| `version` | Format version. Always `1`. | `version: 1` |
| `name` | Name of the project. | `name: Library` |
| `baseURL` | Scheme, host and port put in front of addresses that start with `/`, also in a `refresh` read or a referenced `request` address. No path. A written `request` address must end up as an http or https address without credentials. | `baseURL: http://localhost:3000` |
| `scenarios` | Named journeys. Each has a list of steps. | See above. |
| `execution` | Which scenarios run, with how many users and for how long. | `- {scenario: browse, concurrency: 5, duration: 30s}` |
| `reporting` | [Failure criteria](failure-criteria.md). | `- {module: passfail, criteria: ["fail > 1%"]}` |
| `headers` | Headers sent with every request. | `headers: {X-Reader: guest}` |
| `headerRules` | Headers sent only to matching addresses. | `headerRules: {"http://localhost:3000/api": {X-Key: "${secret.KEY}"}}` |
| `variables` | Starting values of variables. | `variables: {bookId: 0}` |
| `variablesLifetime` | `iteration` or `virtualUser`: how long a variable is kept. | `variablesLifetime: virtualUser` |
| `config` | Values you read as `${config.NAME}`. | `config: {origin: "http://localhost:3000"}` |
| `profiles` | Named sets of `config` values, chosen with `--profile`. | `profiles: {local: {config: {origin: "http://localhost:3000"}}}` |
| `datasets` | Rows of test data for users and iterations. `exhaustion` is `error` (default), `reuse` or `stop`: with `stop` a user whose rows have run out ends without a failed sample, and the run completes when all users ended. A `file` is read with `delimiter`, one character or `tab` (default `,`). | `datasets: {people: {file: people.csv, allocation: unique-per-iteration, exhaustion: stop, delimiter: ";"}}` |
| `pages` | Named page elements from page map files or inline. | [Page maps](https://miniperf.io/library/guide-page-map.html) |
| `tools` | Your own functions, packages, MCP methods or HTTP tools. | `tools: {catalog: {module: ./catalog.mjs}}` |
| `mcp` | MCP servers that tools use. | `mcp: {servers: {shop: {url: "http://127.0.0.1:8787/mcp"}}}` |
| `hooks` | Calls made at run events such as `beforeRun` or `onFailure`. | `hooks: {beforeUser: [{call: catalog.reset}]}` |
| `browser` | Browser name or options for browser steps. | `browser: {name: chrome, viewport: {width: 1280, height: 720}}` |
| `ai` | How English steps are used. `mode` is `auto`, `compiled`, `compile-on-run`, `runtime` or `frozen`. | `ai: {mode: frozen}` |
| `directives` | Guidance files for the AI. | `directives: [{file: style.md}]` |
| `instructions` | Older name for a list of guidance files. Use `directives`. | `instructions: [style.md]` |
| `monitors` | Signals polled during the run, with criteria on them. | [Monitoring](https://miniperf.io/library/guide-monitoring.html) |
| `driverVersion` | Exact engine version a native API run requires. | `driverVersion: "0.52.0"` |
| `workspace` | `ai` and `directives` shared by the project's scenarios. | `workspace: {directives: [{file: style.md}]}` |

## Execution keys

| Key | Meaning | Example |
| --- | --- | --- |
| `scenario` | Scenario to run. | `scenario: browse` |
| `concurrency` | Number of users at once. | `concurrency: 10` |
| `iterations` | Times each user runs the scenario. | `iterations: 3` |
| `duration` | Total run time, ramp-up included. | `duration: 30s` |
| `rampUp` | Time to start all users. | `rampUp: 10s` |
| `holdFor` | Time after the ramp-up. Use it or `duration`. | `holdFor: 1m` |
| `arrivalRate` | New iterations per second. | `arrivalRate: 5` |
| `initialConcurrency` | Users at the start of a timed run. Needs `duration` and `concurrency`. You can change the number while it runs, also on several cores. | `initialConcurrency: 2` |
| `rampWorkers` | Ramp HTTP users on this many workers. Needs `executor: http` and `rampUp`. | `rampWorkers: 4` |
| `executor` | `journey`, `browser` or `http`. | `executor: http` |
| `driver` | Run the journey with `k6`, `jmeter`, `locust`, `gatling`, `playwright`, `selenium` or `k6-browser`. The HTTP engines need `executor: http`. | `driver: k6` |
| `browser` | Browser for this row. | `browser: chrome` |
| `onFailure` | What a user does after a failed step. `stop` (default) ends the user. `next-transaction` writes the failed sample, skips the rest of that transaction and goes on with the next one. A failure outside a transaction ends only that iteration. So does a browser that crashes: the next iteration opens a new one. Failed samples then leave the exit code alone, and failure criteria decide it. | `onFailure: next-transaction` |

```yaml
version: 1
execution:
  - {scenario: shop, executor: http, concurrency: 10, holdFor: 5m, onFailure: next-transaction}
scenarios:
  shop:
    steps:
      - transaction: login
        steps:
          - {label: login, request: {url: "https://shop.example/login", status: 200, assert: {matches: ["welcome .*"]}}}
      - transaction: cart        # runs although login failed
        steps:
          - {label: cart, request: {url: "https://shop.example/cart"}}
```

`--users` and `--duration` replace the load of a file with one execution row.

## Scenario keys

| Key | Meaning | Example |
| --- | --- | --- |
| `steps` | The list of steps. | `steps: [{request: /api/books}]` |
| `browser` | Browser options for this scenario. | `browser: {name: firefox}` |
| `browsers` | Run the scenario in each of these browsers. | `browsers: [chromium, firefox]` |
| `headers`, `headerRules`, `variables`, `variablesLifetime`, `hooks`, `ai`, `directives`, `instructions` | Same as the project key, for this scenario. | `variables: {page: 1}` |
| `thinkTime` | Wait after each passed HTTP request. | `thinkTime: 500ms` |
| `load` | Protocol and browser users of a mixed load test. | `load: {protocolVus: 9, browserVus: 1, duration: 1m}` |
| `runtimeAi` | Which users may ask AI during the run, and the budget. | `runtimeAi: {budget: {max_decisions: 30}}` |
| `flowSnapshot` | File that keeps a copy of the shared flows. | `flowSnapshot: flows.snapshot.json` |
| `recordedResponses` | Recorded responses used by `--deterministic`. MiniPerf writes it. | `recordedResponses: {sha256: "…", count: 12}` |

## Steps

One list item is one step. A plain line of text is an English step:

```yaml
version: 1
scenarios:
  visit:
    steps:
      - go: http://127.0.0.1:41417/record
      - Click Reserve book
```

An English step needs an AI provider the first time. `miniperf compile` turns it into actions and keeps them in a lock file, so later runs need no AI. Choose the provider with `miniperf ai use`. Every other step needs no AI. See [sentences that work](sentences.md) and [how AI reads your page and acts](../site/guides/compilation.md#how-ai-reads-your-page-and-acts).

| Step | Meaning | Example |
| --- | --- | --- |
| `request` | Send an HTTP request. An address alone means GET. | `- request: /api/books` |
| `websocket` | Connect, send and read messages. | `- websocket: {url: "ws://localhost:3000/ws", send: hi}` |
| `grpc` | Call a gRPC method. | `- grpc: {url: "grpc://localhost:50051", proto: shop.proto, method: shop.Catalog/List}` |
| `transaction` | Measure a group of `steps` under one name. | `- {transaction: Checkout, steps: [{request: /cart}]}` |
| `if` | Run `then` or `else`. | `- {if: '${iteration.id} == 1', then: [{request: /welcome}]}` |
| `switch` | Ask a question and run the steps of the answer under `cases`. | `- {switch: "Which state?", cases: {paid: [], open: []}}` |
| `while` | Repeat `steps` while a test holds. Needs `maxAttempts` and `timeout`. | `- {while: "Is there a next page?", maxAttempts: 5, timeout: 30s, steps: [{click: {text: Next}}]}` |
| `decide` | Ask one AI question and `save` the answer. | `- {decide: "Is it ready?", save: ready}` |
| `repeat` | Run `steps` a number of times. `counter` names the count. | `- {repeat: 3, steps: [{request: /api/books}]}` |
| `for-each` | Run `steps` for each item. `as` names the item. | `- {for-each: [1, 2], as: page, steps: [{request: "/api?page=${page}"}]}` |
| `use` | Run a shared flow. `with` passes values. | `- {use: sign-in, with: {READER: ada}}` |
| `call` | Call a tool. | `- {call: catalog.link, save: link}` |
| `ai` | English step with options, such as `mode: runtime`. | `- ai: {mode: runtime, instruction: Check six items show}` |
| `assert` | Fail when a comparison is false. | `- assert: '${bookId} == 17'` |
| `resetVariables` | Put variables back to their starting values. | `- resetVariables: [bookId]` |
| `publish` | Share a value with other users. | `- publish: {name: orderId, value: "17"}` |
| `await` | Wait for a shared value. | `- {await: {variable: orderId}, save: orderId}` |
| `increment` | Add to a shared counter. | `- increment: {name: orders}` |
| `push` | Put a value on a shared queue. | `- push: {queue: jobs, value: "17"}` |
| `pop` | Take a value from a shared queue. | `- {pop: {queue: jobs}, save: job}` |
| `barrier` | Wait until `count` users arrive. | `- barrier: {name: start, count: 5}` |

Any step can also have `label`, `id`, `save`, `sensitive`, `headers` and `hooks`.

## Request keys

A request is an address, or a mapping with `url` and more:

```yaml
version: 1
baseURL: http://127.0.0.1:41417
scenarios:
  books:
    steps:
      - request:
          url: /api/books
          headers: {X-Reader: guest}
          status: 200
          extract: {bookId: "$.books[0].id"}
          assertJsonpath:
            - {jsonpath: "$.books[0].id", expectedValue: 17}
```

| Key | Meaning | Example |
| --- | --- | --- |
| `url` | Address. | `url: /api/books` |
| `method` | HTTP method. GET if left out. | `method: POST` |
| `headers` | Headers of this request. | `headers: {X-Reader: guest}` |
| `params`, `query` | Query values. | `query: {page: "2"}` |
| `json` | JSON body. | `json: {user: ada}` |
| `body` | Text body, also with GET and HEAD. Without a `Content-Type` header the command sends `text/plain;charset=UTF-8`; a platform run (`--platform-run`) sends none. | `body: "a=1"` |
| `form` | Form fields. | `form: {user: ada}` |
| `multipart` | Multipart fields and files. | `multipart: {note: hello}` |
| `auth` | Bearer token, or user name and password. | `auth: {bearer: "${token}"}` |
| `sign` | HMAC-SHA256 signature of the request. | `sign: {secret: "${secret.KEY}"}` |
| `timeout` | Longest wait for the answer. | `timeout: 5s` |
| `thinkTime` | Wait after this request. | `thinkTime: 1s` |
| `followRedirects` | Follow redirects. | `followRedirects: false` |
| `cookies` | Keep cookies. On by default. | `cookies: false` |
| `cookieTransfer` | Carry cookies to or from the browser: `from-browser`, `to-browser` or `both`. | `cookieTransfer: both` |
| `retry` | Try a GET or HEAD again on 429, 502, 503 or 504. | `retry: {attempts: 3, delayMs: 200, statuses: [503]}` |
| `status` | Expected status code. | `status: 201` |
| `assert` | Text the body or headers must contain (`contains`) or match (`matches`, a list of regular expressions searched in the text, with the limits of `extractRegexp`). `not: true` turns both around. | `assert: {matches: ["welcome .*"]}` |
| `assertJsonpath` | JSON values to check. Paths take filters, `..`, `*`, slices and unions. A text `expectedValue` matches a number with the same text; a number `expectedValue` never matches a text. Add `first: true` to check only the first match, with its type. | `assertJsonpath: [{jsonpath: $.ok, expectedValue: true}]` |
| `extract`, `extractJsonpath` | Save values from the answer as variables. | `extract: {token: $.token}` |
| `extractRegexp`, `extractXpath`, `extractCssJquery` | Save values from text, XML or HTML. | [API assertions and extraction](https://miniperf.io/library/ref-journey.html#api-assertions-extraction-and-saved-responses) |
| `judge` | Ask a model to judge the response. | [Judge assertions](judge-assertions.md) |

Write `label` beside `request`, not inside it, to use it in a criterion.

A `label` and a transaction name may hold references such as `Order ${data.items.row_id}`. Each sample carries the value of its iteration. A reference that names nothing in the file, and `${secret.NAME}`, are refused when the file loads. A label is one line of at most 200 characters, and one written label takes at most 1,000 values in a run. See [Labels with references](https://miniperf.io/library/ref-journey.html#labels-with-references).

## Browser steps

Name a target as CSS text or as `{css: …}`, `{xpath: …}`, `{role: button, name: …}`, `{label: …}`, `{placeholder: …}`, `{testId: …}`, `{id: …}`, `{name: …}`, `{linktext: …}` or `{text: …}`. See [browser journeys](https://miniperf.io/library/ref-browser.html) for every argument.

| Steps | Meaning | Example |
| --- | --- | --- |
| `go`, `back`, `forward`, `reload` | Move between pages. | `- go: /record` |
| `openWindow`, `switchWindow`, `closeWindow`, `resizeWindow`, `maximizeWindow`, `switchFrame` | Tabs, window size and frames. | `- switchWindow: 0` |
| `click`, `doubleClick`, `contextClick`, `check`, `uncheck`, `submit` | Act on an element. | `- click: {role: button, name: Reserve book}` |
| `mouseDown`, `mouseUp`, `mouseOver`, `mouseOut`, `hover`, `drag`, `scroll` | Mouse and scrolling. | `- hover: "#menu"` |
| `type`, `typeSecret`, `keys`, `press`, `select`, `editContent`, `upload` | Enter data. | `- type: {target: {label: Email}, value: ada@example.com}` |
| `wait`, `waitFor`, `pauseFor` | Wait for an element, a state or a time. | `- pauseFor: 1s` |
| `assertText`, `assertValue`, `assertTitle`, `assertPageContains`, `assertEval` | Check the page. | `- assertTitle: Library` |
| `storeText`, `storeValue`, `storeAttribute`, `storeCookie`, `storeStorage`, `storeTitle`, `storeUrl`, `storeString`, `storeEval`, `read` | Save a value as a variable. | `- {storeText: {css: "#status"}, save: state}` |
| `setCookie`, `clearCookies`, `dialog`, `download`, `screenshot`, `scriptEval`, `echoString` | Cookies, dialogs, files and scripts. | `- screenshot: true` |

| Option | Meaning | Example |
| --- | --- | --- |
| `keystrokes` | `type` and `typeSecret` press each key. | `- type: {target: "#q", value: Ada, keystrokes: true}` |
| `text` | `keys` and `press` type words at the end of a field, in place of `key`. | `- keys: {target: "#q", text: " Lovelace"}` |
| `timeout` | `assertEval` repeats until the expression holds. | `- assertEval: {expression: window.ready, timeout: 10s}` |

`switchWindow` and `closeWindow` also take the name of a window. Typing, keys, `select` and `submit` wait up to 10 seconds for a control under a cover.

## Recipes

Both recipes expect an app where `POST /login` answers `{"token": "…"}` and the other addresses want `Authorization: Bearer TOKEN`. Change `baseURL` and the addresses to yours.

### A token from a login on all later requests

`extract` saves the token, and a project header sends it. `token: none` is its value before the login.

<!-- file: token.yaml -->
```yaml
# Log in, keep the token from the answer, send it on every later request.
version: 1
baseURL: http://127.0.0.1:41427
variables:
  token: none
headers:
  Authorization: "Bearer ${token}"
scenarios:
  shop:
    steps:
      - request:
          method: POST
          url: /login
          json: {user: reader}
          status: 200
          extract: {token: $.token}
      - request: /orders
      - request: /me
reporting:
  - module: passfail
    criteria:
      - fail > 0%
```

```sh
miniperf run token.yaml
```

### Log in once per user

`variablesLifetime: virtualUser` keeps the token between visits, so each user logs in on the first visit only.

<!-- file: login-once.yaml -->
```yaml
# Each user logs in on the first visit and keeps the token for the next ones.
version: 1
baseURL: http://127.0.0.1:41427
variablesLifetime: virtualUser
variables:
  token: none
headers:
  Authorization: "Bearer ${token}"
execution:
  - {scenario: shop, concurrency: 2, iterations: 3}
scenarios:
  shop:
    steps:
      - if: '${token} == "none"'
        then:
          - request:
              method: POST
              url: /login
              json: {user: reader}
              status: 200
              extract: {token: $.token}
      - request: /orders
reporting:
  - module: passfail
    criteria:
      - fail > 0%
```

```sh
miniperf run login-once.yaml
```

## Other accepted spellings

Old files keep working. New files use the first spelling.

| Use | Also accepted |
| --- | --- |
| camelCase keys such as `baseURL`, `rampUp`, `holdFor`, `arrivalRate`, `variablesLifetime`, `headerRules`, `thinkTime`, `assertJsonpath`, `expectedValue` | kebab-case: `base-url`, `ramp-up`, `hold-for`, `arrival-rate`, `variables-lifetime`, `header-rules`, `think-time`, `assert-jsonpath`, `expected-value` |
| `request: /path` | `request: {url: /path}` |
| A plain English step | `ai: Click Sign in` or `ai: {instruction: Click Sign in}` |
| A criterion as text | A mapping: `{subject: p95, label: Books, condition: ">", threshold: 500ms}`. Workload files also take `timeframe`, `logic`, `stop`, `fail` and `optional`. |
| `=` | `==` |
| `succ`, `fail` | `success`, `successes`, `failure`, `failures` |
| `steps` under `repeat` or `for-each` | `do` |
| `msedge` | `edge` |
