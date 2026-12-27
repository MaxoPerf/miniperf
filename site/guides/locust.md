# Run Locust tests

Start with one reader, grow to three and watch the Books server handle more requests. [locust.yaml](../../examples/engines/load-lab/locust.yaml) sets the 30-second run and four-user ceiling. [book_reader.py](../../examples/engines/load-lab/book_reader.py) defines the HTTP session and checks each response.

## Prepare the lab

Install the [MiniPerf CLI](https://miniperf.io/library/guide-installation.html) and Node.js 22.16 or later (not 23). On supported Linux x64 and arm64 hosts, MiniPerf can acquire Locust 2.47.0 on first use with CPython 3.11, venv and ensurepip available. For an existing installation, set `MINIPERF_LOCUST_PATH` to the absolute path of the Locust 2.47.0 executable.

Start two terminals at the project root. Keep the YAML, Python script, [items.csv](../../examples/engines/load-lab/items.csv) and [server.mjs](../../examples/engines/load-lab/server.mjs) together under `examples/engines/load-lab/`. Start the server in the first terminal if it is not already running.

```sh
node examples/engines/load-lab/server.mjs
```

Run the test in the second terminal. Leave this terminal interactive so the keyboard controls are available.

The file [`locust.yaml`](../../examples/engines/load-lab/locust.yaml):

<!-- file: examples/engines/load-lab/locust.yaml -->
```yaml
# Give each Locust reader a book list
# The YAML points to book_reader.py. Each Reader starts its own cycle over items.csv
# and waits one second between tasks. The task marks an HTTP 200 response as failed
# if the requested book is missing.
execution:
  - executor: locust
    scenario: books
    concurrency: 1  # Start with one reader.
    holdFor: 30s  # Resize while the clock is running.
    liveControl:
      maxVus: 4  # Accept targets from zero through four readers.
scenarios:
  books:
    script: book_reader.py  # The HttpUser reads items.csv beside this file.
reporting:
  - module: passfail
    criteria:
      - fail > 0%
```

```sh
miniperf -n -o settings.artifactsDir=locust-out examples/engines/load-lab/locust.yaml
```

Each new reader starts at the first CSV row, cycles through the books independently and waits one second between tasks. Expect `GET /?item=atlas` followed by `GET /?item=novel` for the first reader. To try different titles, copy the lab, keep the `item` header and enter one nonempty value per row. Restart the test to load edits.

## Change the reader count

1. After the first lookup, press `c` to open Controls. Type `3`, press Enter to preview and confirm with `y`.
2. Wait for the observed active count to reach three. Requests from different readers can interleave.
3. Set the target to `1` the same way. The newest readers finish their active tasks and retire. The remaining reader keeps its session and position in the CSV.
4. Try `0` to drain all readers. The clock keeps running. Increasing the target again starts fresh sessions. Press Esc to close Controls.

Live control requires a timed, single-process run with one concrete `HttpUser` class and ordinary method tasks. Omit ramp-up, iterations, throughput, distributed workers and custom load shapes. This example accepts integer targets from zero to four. It has no separate pause or resume command. If a change times out, check the observed count again before requesting another target.

## Verify the saved requests

After completion, press `q` to exit the terminal view. Use a fresh output directory for each run.

```sh
miniperf inspect locust-out --tier=request --plain
```

Look for `books (locust)` with a positive request count and `known failures 0`. The total depends on how long each reader was active. All lookups share the label `Look up book`, so changing the CSV does not create a separate timing series per title.

## Search a catalog with one CSV row per request

For a request list, MiniPerf can generate the Locust client from YAML. All users on a worker share one position in the file. Use this approach when each lookup should advance the search term. The Python example above gives each reader a separate position.

Keep the Books server running. In a new directory save these public test titles as `books.csv`. The server logs each URL, so use synthetic data only.

```csv
title
C++
Maps & Trails
```

Save `search.yaml` next to the file. One reader makes the order easy to check.

<!-- file: search.yaml -->
```yaml
execution:
  - executor: locust
    scenario: search
    concurrency: 1
    iterations: 3 # Three lookups share two rows.
scenarios:
  search:
    dataSources: [books.csv] # One file beside this YAML.
    requests:
      - url: http://127.0.0.1:8787/?q=${csv.title}
        label: Search books # Group all titles under one label.
```

Run the test from that directory and inspect the request count.

```sh
miniperf -n -o settings.artifactsDir=search-out search.yaml
miniperf inspect search-out --tier=request --plain
```

Look for three requests and zero failures. Check the server log for `q=C%2B%2B`, then `q=Maps%20%26%20Trails`, then `q=C%2B%2B` again. The server logs the query and returns 200. This checks how MiniPerf sends the titles. It does not check search results.

Use raw CSV values. MiniPerf encodes the plus signs and ampersand so the server receives one query value. Keep `${csv.title}` as the entire value. If you need a prefix, include it in the CSV cell. Use unique ASCII identifier headers such as `book_title` and update the placeholder to match.

To start at the second title locally, add `dataOffset: 1` under `search` beside `dataSources` and choose a fresh output directory. With more readers the worker still advances once per request. Concurrent requests can reach the server out of order.

Remove `dataOffset` before running `miniperf project pack search.yaml --json`. Check that the manifest includes the YAML and CSV. Replace the loopback target with an authorized address reachable by the workers and review the new revision before [managed execution](cloud-scale.md). With fixed iterations, managed workers receive consecutive starting offsets based on their request budgets. Rows repeat when the budget exceeds the dataset. Leave error body capture and Locust master mode off for this scenario.

For a [timed request list](time-package.md#time-a-locust-or-gatling-request-list), replace `iterations: 3` with `rampUp: 1s` and `holdFor: 3s`. Omit `loadSource`. Each worker cycles from the first CSV row for four seconds. The request count depends on response time.
