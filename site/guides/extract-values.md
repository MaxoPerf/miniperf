# Extract and protect response values
<!-- navigation {"short":"Extract and protect response values","group":"data"} -->

Pick a selector that matches the response. Review which values can appear in diagnostics before sending them to another request.

## Extract with a regex, XPath, CSS selector or cookie

`request.extract` accepts these selectors next to JSONPath, headers, forms and text fields:

```yaml
extract:
  nonce: {regex: 'nonce="(\w+)"'}               # template: '$1$', subject: body, headers, http-code or url
  sku: {xpath: '//item/@sku', match-no: 2}
  csrf: {css: 'input[name=csrf]', attribute: value}
  sid: {cookie: sid}                             # set by this request or one of its redirects
```

`match-no` starts at 1, and 0 picks a random match. A miss fails the request unless the selector has a `default`.

The keys `extract-regexp`, `extract-xpath` and `extract-css-jquery` keep the JMeter behavior. A miss stores `NOT_FOUND` or the `default` string. A negative `match-no` also stores `name_1`, `name_2` and `name_matchNr`. The default `match-no` is 1 for a regex, -1 for XPath and 0 for CSS. Extractor `scope`, XML validation and the tolerant parser are not supported.

Regex patterns use JavaScript syntax with an optional leading `(?ims)` group. These three selector types read at most 1 MiB and stop after one second. XML namespaces declared on the root element can be used as prefixes. Set `use-namespaces: true` to keep the default namespace.

### Keep extracted credentials private

Cookie values, and values whose variable, header or field name looks like a credential, are masked in failure messages and runtime AI inputs. Set `sensitive: true` to mask any other value, or `sensitive: false` to opt out. Values under four characters are masked only with `sensitive: true`. When a `call` step receives a sensitive value, its result is treated as sensitive too. Add `sensitive: true` to a step or hook that uses `save` to mark its result, for example `{read: "#code", save: code, sensitive: true}`. Marks follow values that workers publish or push through [shared operations](coordinate-workers.md#share-a-queue-across-two-local-workers).

In a browser step, runtime AI gets a screenshot and element names. MiniPerf blacks out the page text that holds a masked value, including text split across elements, and redacts element names that contain it. It cannot find a value drawn in an image, canvas or video, added by CSS, shown in a different format or placed in a closed shadow root. Mark such elements with `data-runtime-ai-redact`. Secret and environment values under four characters are not blacked out unless you mark them with `sensitive: true`.

## Preserve repeated query parameters

For a built-in HTTP request, use a map such as `params: {page: 2, draft: false}` for unique names. Use an ordered list of pairs when the server needs repeated names or a specific order.

```yaml
- request:
    url: http://127.0.0.1:41419/articles?lang=en
    query:
      - [tag, "full text"]
      - ["10", first] # Quote numeric names and keep 10 before 2.
      - ["2", second]
      - [tag, "C++"] # Send a second tag.
    status: 200
```

The server receives `/articles?lang=en&tag=full+text&10=first&2=second&tag=C%2B%2B`. Supply raw values so MiniPerf encodes them once. Both `query` and `params` accept either form. Keep repeated names in one list. Pair names must be static strings. Values can use variables. To see the order on the wire, start this echo server in a second terminal before running the request. Stop it with Ctrl+C.

```sh
node -e "require('node:http').createServer((req,res)=>{console.log(req.url);res.end(req.url)}).listen(41419,'127.0.0.1')"
```

### Branch, repeat, upload and clean up in a native HTTP plan

A native plan (`compile --executor`) accepts these on top of ordered requests. MiniPerf flattens each block into ordered steps before it writes any engine file, so every step keeps one label that maps back to the YAML in `source-map.json`.

```yaml
# part of a file
scenarios:
  admin:
    steps:
      - id: me
        request: {url: https://shop.example/me, status: 200, extract: {role: $.role}}
      - if: {var: role, equals: admin}
        then:
          - request: {url: https://shop.example/admin, status: 200}
        else:
          - request: {url: https://shop.example/home, status: 200}
      - repeat: 3
        do:
          - request: {url: https://shop.example/ping, status: 200}
      - request:
          url: https://shop.example/upload
          method: POST
          status: 201
          upload: {field: report, filename: report.txt, contentType: text/plain, content: "ok"}
      - request: {url: https://shop.example/session, method: DELETE, status: 200, cleanup: true}
```

- `if` reads a variable an earlier step extracted. `then` runs when it equals the literal and `else` when it does not. A step inside a block cannot extract, and a block holds plain request steps only.
- `repeat` takes 1 to 20 copies. The copies are numbered `step-N.M.r1`, `r2` and so on.
- `retry` uses the journey keys `attempts` (2 to 5 sends in total), `delayMs` and `statuses`. It applies to a bodyless GET or HEAD.
- `upload` sends one multipart part of at most 32 KiB of literal content.
- `cleanup: true` steps come last. They run even after an earlier step failed, and the run still fails.
- k6, JMeter, Locust and Gatling write `if`, `retry`, `upload`, `cleanup` and `repeat`. Portable projects reject them before any request, naming the step. Only k6 accepts them beside runtime assertions.

Selective recompile applies to request intents (`ai: {action: request, instruction: "GET https://… and expect 200"}`). `compile --executor … --compile-provider …` writes `<project>.intent-lock.json` beside the project with one content hash per step. A later compile asks the provider only about steps whose instruction changed, so a changed target invalidates just that step and hand-written requests stay as you wrote them. Add `--only STEP` (repeatable) to recompile exactly those steps. `--frozen` replays from the lock, fails on a missing or changed step and never contacts a provider.

## Check the example

Inspect the plan for [quoted-fields.yaml](../../examples/api/journey/quoted-fields.yaml) from the directory containing `examples/`. The preview reads the project without starting traffic.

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
miniperf plan examples/api/journey/quoted-fields.yaml --explain
```

Inspect the execution plan for quoted-fields.yaml.

[Journey YAML reference](https://miniperf.io/library/ref-journey.html) · [Back to the learning paths](../../docs/journeys.md#choose-a-learning-path)
