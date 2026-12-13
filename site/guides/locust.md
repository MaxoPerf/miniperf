# Resize a running Locust test

Start with one reader, grow to three and watch the Books server handle more requests. [locust.yaml](../../examples/load-lab/locust.yaml) sets the 30-second run and four-user ceiling. [book_reader.py](../../examples/load-lab/book_reader.py) defines the HTTP session and checks each response.

## Prepare the lab

Install the [MiniPerf preview](#preview) and Node.js 22.12 or later. On supported Linux x64 and arm64 hosts, MiniPerf can acquire Locust 2.47.0 on first use with CPython 3.11, venv and ensurepip available. For an existing installation, set `MINIPERF_LOCUST_PATH` to the absolute path of the Locust 2.47.0 executable.

Start two terminals at the project root. Keep the YAML, Python script, [items.csv](../../examples/load-lab/items.csv) and [server.mjs](../../examples/load-lab/server.mjs) together under `examples/load-lab/`. Start the server in the first terminal if it is not already running.

```sh
node examples/load-lab/server.mjs
```

Run the test in the second terminal. Leave this terminal interactive so the keyboard controls are available.

```sh
miniperf -n -o settings.artifactsDir=locust-out examples/load-lab/locust.yaml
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
