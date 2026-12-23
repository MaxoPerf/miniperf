# Chain requests and browser steps in the Books library

From the folder containing `examples/`, use the installed MiniPerf CLI. In another terminal start `node examples/api/journey/server.mjs` and wait for port 41417. The first command sends two local requests. The second previews the browser reservation without running it.

The file [`quoted-fields.yaml`](quoted-fields.yaml):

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

The file [`miniperf.yaml`](miniperf.yaml):

<!-- file: examples/api/journey/miniperf.yaml -->
```yaml
# Follow a book from API lookup to browser reservation
# The Reserve transaction imports lookup.yaml. Its bookId goes into catalog.link
# along with config.origin. The saved URL feeds go. The AI instruction specifies
# the #reserve selector.
version: 1
name: Reserve a book
config:
  origin: http://127.0.0.1:41417
headers:
  X-Reader: "reader-${user.id}"
tools:
  catalog: ./catalog.mjs
scenarios:
  reserve:
    browser: chrome
    steps:
      - transaction: Reserve
        steps:
          - use: ./lookup.yaml
          - call: catalog.link
            with:
              id: ${bookId}
              origin: ${config.origin}
            save: url
          - go: ${url}
          - id: reserve
            ai: "Click CSS #reserve"
          - assertText:
              locators: [{by: id, value: status}, {by: css, value: "output"}]
              expected: Reserved
reporting:
  - module: passfail
    criteria:
      - fail > 0%
```

```sh
miniperf run examples/api/journey/quoted-fields.yaml --json
miniperf plan examples/api/journey/miniperf.yaml --explain
```

Expect one completed iteration, then a Reserve transaction. For HTTP 401, restore the reader header. Keep the flows, CSV, page definitions and scripts in this directory. Stop the server with Ctrl+C and remove the disposable results.

[Watch the reservation plan](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/example-journey-miniperf-yaml.gif) · [Full-size still](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/example-journey-miniperf-yaml.png)

The clip runs, from the folder that holds `examples`:

```sh
miniperf run examples/api/journey/miniperf.yaml --trust-tools
```

Other files can launch Chrome, run code or send inputs to a model. Review the project before granting tool access. Planning the public shop examples is safe offline. Live checkout, login and browsing can submit data to a public store and incur charges. Use an authorized test environment.

## Project files

- [Set a Firefox viewport for a reservation](browsers.yaml)
- [Compile a guest checkout from a short instruction](checkout.yaml)
- [Resolve two buttons with the same label](choose.yaml)
- [Walk a range of CSV rows per user](cities.yaml)
- [Require a fresh click and two checks](compile-on-run.yaml)
- [Count down while the loop index goes up](counter.yaml)
- [Give each visit a distinct ticket](datasets.yaml)
- [Debug four runtime decisions in one form](debug-ai.yaml)
- [Follow an asynchronous profile update](debug-interactive.yaml)
- [Compare an API response with a browser profile](debug.yaml)
- [Visit both Reserve buttons in page order](elements.yaml)
- [Declare separate text and secret flow inputs](flows/Read%20with%20identity.yaml)
- [Extract a book ID and response format](flows/catalog-entry.yaml)
- [Rename outputs across nested flows](flows/find-book.yaml)
- [Combine a generated click with a visual check](forest-agent.yaml)
- [Check the artwork on a book cover](forest.yaml)
- [Compare a text assertion with a visual verdict](free-runtime.yaml)
- [Trace instructions from the workspace into a flow](guidance.yaml)
- [Call a warehouse tool directly and through AI](inventory.yaml)
- [Reuse a reservation instruction across two visits](live-loop.yaml)
- [Resolve a reservation button by its visible name](live.yaml)
- [Share a book lookup across scenarios](lookup.yaml)
- [Build a fresh URL before each loop pass](loop-hooks.yaml)
- [Review a reservation before moving to managed execution](managed-reservation.yaml)
- [Read an MCP resource through a named tunnel](mcp-tunnel.yaml)
- [Follow a book from API lookup to browser reservation](miniperf.yaml)
- [Choose a control by color in changing layouts](mixed.yaml)
- [Share selectors across reviewed actions](named-twins.yaml)
- [Pass a quoted title and a secret to a flow](named.yaml)
- [Use a nested flow’s return values in a request](outputs.yaml)
- [Limit the variables that page scripts can change](page-script.yaml)
- [Define a reusable button and status locator](pages/library.yaml)
- [Use different models for compilation and evaluation](providers.yaml)
- [Read JSON fields containing dots and spaces](quoted-fields.yaml)
- [Reuse a reservation with its own guidance](reserve.yaml)
- [Start small and change concurrency during a timed test](resize.yaml)
- [Read a fixed resource from a local MCP server](resource.yaml)
- [Retry temporary service failures with a fixed limit](retry.yaml)
- [Replay a keyboard reservation from reviewed actions](reviewed-form.yaml)
- [Check a book cover against warehouse stock](runtime-lookup.yaml)
- [Call an SDK extension from a loop hook](sdk-hooks.yaml)
- [Hand an order from one virtual user to another](shared-workers.yaml)
- [Remember an extracted value across visits](state.yaml)
- [Preview importing one MCP method](stock.yaml)
- [Bind a browser destination by tunnel name](tunnel.yaml)
- [Keep two distinct checks under one instruction](twins.yaml)
- [Browse a category and open a product](browse.yaml)
- [Sign in and out of an existing account](sign-in.yaml)

[All examples](../../README.md)
