# Run one Selenium test per CSV row

Check two books in headless Chrome. Each pytest case opens the local Books page, checks its heading and compares the rendered item with the value it sent. MiniPerf runs the cases one at a time until you change concurrency.

## Prepare Chrome and pytest

Install the [MiniPerf CLI](https://miniperf.io/library/guide-install.html), Node.js 22.12 or later, Python 3.13, Chrome and a matching ChromeDriver on your PATH. These commands use a POSIX shell. Unpack the [example projects](https://miniperf.io/assets/miniperf-examples.zip) and start both terminals in the directory containing `examples`, or keep the following files together under `examples/engines/load-lab/`.

- [selenium.yaml](../../examples/engines/load-lab/selenium.yaml) selects the pytest executable and enables case isolation.
- [test_books.py](../../examples/engines/load-lab/test_books.py) reads [items.csv](../../examples/engines/load-lab/items.csv) and gives each row its own test ID.
- [server.mjs](../../examples/engines/load-lab/server.mjs) serves the page on port 8787.

In the first terminal, start the server and leave it running. Reuse it if you already started it for another guide.

```sh
node examples/engines/load-lab/server.mjs
```

In the second terminal, install the test dependencies. The YAML resolves `./.venv/bin/pytest` relative to its own directory, so you can skip shell activation.

```sh
python3 -m venv examples/engines/load-lab/.venv
examples/engines/load-lab/.venv/bin/python -m pip install pytest==9.2.0 selenium==4.37.0
```

## Run and verify

The file [`selenium.yaml`](../../examples/engines/load-lab/selenium.yaml):

<!-- file: examples/engines/load-lab/selenium.yaml -->
```yaml
# Turn CSV rows into isolated Selenium cases
# The YAML selects test_books.py and the pytest command in the local virtual
# environment. The script reads items.csv, starts headless Chrome for each item and
# checks the heading and item ID.
execution:
  - executor: selenium
    scenario: books
    concurrency: 1  # Start one pytest case at a time.
scenarios:
  books:
    script: test_books.py  # Each CSV row becomes one independent Chrome session.
modules:
  selenium:
    command: ./.venv/bin/pytest  # Resolve from the directory containing this YAML.
    caseIsolation: true  # Allow live changes while cases are still queued.
```

```sh
miniperf -o settings.artifacts-dir=./artifacts/selenium examples/engines/load-lab/selenium.yaml
```

Let the run finish. The server should log `GET /?item=atlas` and `GET /?item=novel`. Each case checks that the heading says `Books` and that `#item` displays the corresponding value. The test closes Chrome even if an assertion fails.

```sh
miniperf inspect ./artifacts/selenium --plain
```

Look for `books (selenium): 2 transactions` and `known failures 0`. These timings cover pytest cases. For a noninteractive run, add `-n` to the run command and use a fresh artifacts directory.

## Change how many cases run together

On a second run, press `c` while the first case runs. Enter `2`, press Enter to preview and confirm with `y`. MiniPerf can now start the queued case in a separate pytest process. Check the observed worker count. If both cases have started, the change has no more work to admit.

In the controls panel, use `p` to pause, `r` to resume or `s` to stop gracefully. Confirm each preview with `y`. Reducing concurrency, pausing and stopping let active browsers finish their cases. Increasing concurrency never repeats completed rows.

For more time to try the controls, use a separate copy of the lab and add more item names to its CSV. The Playwright example expects the original two rows. Use whole-suite mode by removing `caseIsolation` and `concurrency` if your own tests share a session fixture, depend on earlier tests or use a retry plugin. Whole-suite mode gives up these per-case controls.
