# Run a list of requests on the MiniPerf engine
<!-- navigation {"group":"load"} -->

A list of requests is a workload file with `requests:` in a scenario. Set `executor: miniperf` and the same file runs on the MiniPerf engine, the engine that runs steps. The command turns the list into steps in memory, so the file on disk does not change and no second file is left behind.

## Start the Books server

Install the [MiniPerf CLI](https://miniperf.io/library/guide-installation.html) and Node.js 22.16 or later (not 23). Start two terminals at the repository root. In the first, run [server.mjs](../../examples/engines/load-lab/server.mjs) and leave it running.

```sh
node examples/engines/load-lab/server.mjs
```

## Run the list

In the second terminal, run [miniperf-list.yaml](../../examples/engines/load-lab/miniperf-list.yaml). It reads [items.csv](../../examples/engines/load-lab/items.csv) beside it.

The file [`miniperf-list.yaml`](../../examples/engines/load-lab/miniperf-list.yaml):

<!-- file: examples/engines/load-lab/miniperf-list.yaml -->
```yaml
# Run a list of requests on the MiniPerf engine
# executor: miniperf turns the list into steps before the run. Each pass takes the next
# row of items.csv, and the users stop at the end of the file. The second request expects
# the status 404, which replaces the usual verdict of the status.
execution:
  - executor: miniperf
    scenario: books
    concurrency: 2
    iterations: 2
scenarios:
  books:
    defaultAddress: http://127.0.0.1:8787
    dataSources:
      - path: items.csv
        loop: false  # Stop a user at the end of the file.
    requests:
      - url: /?item=${item}
        label: Find book
        assert:
          - contains: '<h1>Books</h1>'
            regexp: false
      - url: /missing
        label: Missing book
        assert:
          - subject: http-code
            contains: '^404$'
            assume-success: true
reporting:
  - module: passfail
    criteria:
      - fail > 0%
```

```sh
miniperf run examples/engines/load-lab/miniperf-list.yaml --output ./artifacts/miniperf-list --plain
```

The server logs `GET /?item=atlas` and `GET /?item=novel`. It answers `/missing` with 404 and does not log it. The run completes with two passes, four transactions and no failed sample. Each request is a transaction with the label of the list, `Find book` and `Missing book`. A request that gets a status of 400 or more fails, as it does on JMeter, unless a check expects that status.

`miniperf FILE` and `miniperf run FILE` choose the engine the same way: by `executor: miniperf` on an execution row, or by `settings.default-executor: miniperf` for rows without an executor.

## What the engine does with the list

| In the list | On the MiniPerf engine |
| --- | --- |
| `url`, `method`, `label`, `headers`, `body`, `bodyFile`, `uploadFiles` | A request with the same values. A body mapping is a form on POST, PUT and PATCH, and the query on GET and HEAD. |
| `defaultAddress`, scenario `headers`, `timeout`, `thinkTime`, `followRedirects`, `storeCookie` | The same option on each request. The address is resolved for each request, so an included scenario keeps its own. |
| `variables`, `dataSources` | Variables, and a dataset that gives each pass the next row. `loop: false` ends a user at the end of the file. A value in quotes is always read as one value, also without `quoted: true`. |
| `assert`, `assertJsonpath` | Checks. `regexp` defaults to a regular expression, as in the list. |
| `extractJsonpath`, `extractRegexp`, `extractXpath`, `extractCssJquery` | Extraction. A path that finds nothing sets `NOT_FOUND`, as in the list. |
| `transaction`, `loop`, `includeScenario` | The same controls. |
| `if` | One comparison with `==` or `!=`, such as `'"${name}" == "ada"'`, or one variable that holds `true`. Both sides are compared as text. |
| `concurrency`, `rampUp`, `holdFor`, `iterations`, `throughput` | The same load. A failed request does not end the user. |

## When the engine cannot run a field

A field that only another engine can run stops the run before any request, with its place in the file:

```text
catalog.yaml: executor miniperf cannot run scenarios.books.requests.0.jsr223 (jsr223). Remove them or use another executor.
```

Nothing is dropped silently. `jsr223`, `${__function()}` expressions, other protocols, `while`, `foreach`, `setVariables`, `assertXpath`, JMeter properties, `modules` settings, and an `if` with `&&`, `||` or an order are examples. Remove the field, or run the file on JMeter.

A list without an executor still runs on JMeter, which is the default of the `miniperf` command. Set `executor: miniperf` on the row to change that for one file.

For tools that build the file, `requestListToSteps(config, read)` of the `@maxoperf/miniperf` package returns the steps file, or the list of fields that it cannot run. `read(path, max)` gives the function the files that the list names.
