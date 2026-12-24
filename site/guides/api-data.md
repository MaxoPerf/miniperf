# Pass data between API requests

Look up a book once and reuse the extracted ID. Then compare a value that survives the next visit with a queue shared across workers. All HTTP requests in this lesson stay on loopback.

Install the [MiniPerf CLI](https://miniperf.io/library/guide-installation.html) and unpack the [projects](https://miniperf.io/assets/miniperf-examples.zip) in a fresh directory. In one terminal run the library server. Use the same starting directory for the commands in your other terminal.

```sh
node examples/api/journey/server.mjs
```

## Set headers and extract the ID

Read [state.yaml](../../examples/api/journey/state.yaml) alongside [lookup.yaml](../../examples/api/journey/lookup.yaml). The caller sets one base URL and a different X-Reader header for each virtual user. The flow requests the book list and saves the first ID from the JSON response.

The file [`state.yaml`](../../examples/api/journey/state.yaml):

<!-- file: examples/api/journey/state.yaml -->
```yaml
# Remember an extracted value across visits
# The virtualUser lifetime keeps bookId between iterations. Each visit checks its
# starting value, resets bookId to 0 and calls lookup.yaml to extract it again.
version: 1
config:
  origin: http://127.0.0.1:41417
headers:
  X-Reader: "reader-${user.id}"
variablesLifetime: virtualUser
variables:
  bookId: 0
execution:
  - scenario: returnVisit
    concurrency: 2
    iterations: 2
scenarios:
  returnVisit:
    steps:
      - if: '${iteration.id} == 1'
        then:
          - assert: '${bookId} == 0'
        else:
          - assert: '${bookId} == 17'
      - resetVariables: [bookId]
      - assert: '${bookId} == 0'
      - use: ./lookup.yaml
      - assert: '${bookId} == 17'
```

```sh
miniperf plan examples/api/journey/state.yaml --explain
miniperf run examples/api/journey/state.yaml --json
```

Two users make two visits each. Each visitor starts with bookId equal to zero. The first lookup saves 17. On the second visit that same visitor sees 17, resets it and repeats the lookup. The assertions check all three points. Remove the header in a disposable copy to see a 401 and confirm that the lookup no longer succeeds.

## Collect IDs with a JSONPath projection

Run [quoted-fields.yaml](../../examples/api/journey/quoted-fields.yaml) against the same server.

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
miniperf run examples/api/journey/quoted-fields.yaml --json
```

The first request reads the literal key `book.list`. The selector `[*]` collects all catalog numbers in order. Even one match gives a list, here `[17]`. The second request uses `${bookIds.0}` to open `/books/17`. Try a missing field in the extractor on a disposable copy. The first request should fail before the detail lookup. See [empty results and defaults](../../docs/journeys.md#read-response-keys-containing-dots-or-spaces).

## Reuse a flow without sharing its local names

Run [outputs.yaml](../../examples/api/journey/outputs.yaml). Its nested flow returns a book and a media type. The caller maps those names to selected and responseType, then uses them in the path and the X-Catalog-Format request header. A response must contain Available as well as returning HTTP 200.

The file [`outputs.yaml`](../../examples/api/journey/outputs.yaml):

<!-- file: examples/api/journey/outputs.yaml -->
```yaml
# Use a nested flow’s return values in a request
# The save mapping on find-book.yaml renames book to selected and media to
# responseType. The last request uses selected in its path and responseType in
# X-Catalog-Format.
version: 1
config:
  origin: http://127.0.0.1:41417
headers:
  X-Reader: reader-${user.id}
scenarios:
  browse:
    steps:
      - use: ./flows/find-book.yaml
        save: {book: selected, media: responseType}
      - request:
          url: ${config.origin}/books/${selected}
          headers:
            X-Catalog-Format: ${responseType}
          status: 200
          assert: {contains: Available}
```

```sh
miniperf run examples/api/journey/outputs.yaml --json
```

## Preserve repeated query parameters

Suppose an article search accepts several tags. A map such as `params: {page: 2, draft: false}` works for unique names. For two tags, give `params` or `query` an ordered list of pairs. Keep the names literal and use variables in the values.

Start a separate local server that replies with the path and query it received.

```sh
node -e "require('node:http').createServer((req,res)=>res.end(req.url)).listen(41419,'127.0.0.1')"
```

Save this built-in HTTP journey as `articles.yaml`.

<!-- file: articles.yaml -->
```yaml
version: 1
variables:
  topic: "full text"
scenarios:
  search:
    steps:
      - request:
          url: http://127.0.0.1:41419/articles?lang=en
          query:
            - [tag, "${topic}"] # MiniPerf encodes the space.
            - ["10", first] # Quoted names stay strings.
            - ["2", second]
            - [tag, "C++"] # Repeat tag without overwriting its first value.
          status: 200
          assert:
            contains: "/articles?lang=en&tag=full+text&10=first&2=second&tag=C%2B%2B"
```

Run it from another terminal.

```sh
miniperf run articles.yaml --json
```

The assertion checks that the original language stays first, both tags arrive and `10` precedes `2`. A space becomes `+` and a literal plus becomes `%2B`. Stop the echo server with Ctrl+C.

## Choose how data is shared

| Need | Use | Inspect |
| --- | --- | --- |
| A reader identity for each user | A dataset with three rows | [datasets.yaml](../../examples/api/journey/datasets.yaml) |
| A new ticket for each visit | Allocation set to unique-per-iteration | [datasets.yaml](../../examples/api/journey/datasets.yaml) |
| The same range of CSV rows for each user | A file loop with explicit row bounds | [cities.yaml](../../examples/api/journey/cities.yaml) |
| A value across visits by the same reader | virtualUser lifetime and resetVariables | [state.yaml](../../examples/api/journey/state.yaml) |
| An order handed between users | A queue, a counter and a barrier | [shared-workers.yaml](../../examples/api/journey/shared-workers.yaml) |

Use synthetic rows. Keep secrets in the runtime bindings supported by your destination. Inspect shared state separately from per-user variables and give every wait a timeout. See [flow composition](flows.md) and [distributed checks](performance.md) for the next steps.
