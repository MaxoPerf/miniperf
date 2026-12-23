# Run your first Books request

Use Node.js 22.12 or later and npm. Download the [repository ZIP](https://github.com/MaxoPerf/miniperf/archive/refs/heads/main.zip) into an empty folder, unzip it and open the extracted folder containing `examples/` in two terminals. In terminal A run `npm install -g @maxoperf/miniperf`, then `node examples/api/journey/server.mjs`. Wait for `Library ready at http://127.0.0.1:41417`. In terminal B run this local request.

The file [`books.yaml`](books.yaml):

<!-- file: examples/api/first-run/books.yaml -->
```yaml
# Check that the library returns the expected first book.
version: 1
headers:
  X-Reader: guest
scenarios:
  browse:
    steps:
      - request:
          url: http://127.0.0.1:41417/api/books
          status: 200
          assertJsonpath:
            - {jsonpath: "$.books[0].id", expectedValue: 17}
reporting:
  - module: passfail
    criteria:
      - fail > 0%
```

```sh
miniperf run examples/api/first-run/books.yaml --json
```

Expect `"completed":1` and `"failed":0`. The YAML checks HTTP 200 and verifies that `$.books[0].id` equals 17. Delete the two-line `headers` section for HTTP 401, then restore `X-Reader: guest` under `headers:` and rerun. Use Ctrl+C in A and discard the extracted copy, including its `.miniperf/results` directory.

[Watch the Books request pass](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/example-api-first-run-books-yaml.gif) · [Full-size still](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/example-api-first-run-books-yaml.png)

The clip runs, from the folder that holds `examples`:

```sh
miniperf run examples/api/first-run/books.yaml
```

## Project files

- [Run your first Books request](books.yaml)

[All examples](../../README.md)
