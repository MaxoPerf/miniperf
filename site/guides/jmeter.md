# Run JMeter plans

Generate a JMeter test from YAML, compare it with a native JMX plan and change concurrency during a timed run. All three examples read the same two book IDs.

## Start the Books server

Install the [MiniPerf CLI](https://miniperf.io/library/guide-installation.html), Node.js 22.16 or later (not 23) and Java. This lab works with JDK 21. Set `JAVA_HOME` to the JDK directory if needed. MiniPerf can download JMeter on supported platforms. To use your own JMeter (5.6.3 or later), put it on your PATH or set `MINIPERF_JMETER_PATH` to its absolute executable path.

Start two terminals at the repository root. In the first, run [server.mjs](../../examples/engines/load-lab/server.mjs) and leave it running. Reuse it if you already started another load lab.

```sh
node examples/engines/load-lab/server.mjs
```

## Generate a plan from YAML

In the second terminal, run [jmeter.yaml](../../examples/engines/load-lab/jmeter.yaml) and inspect the saved results.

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
miniperf -n -o settings.artifacts-dir=./artifacts/jmeter examples/engines/load-lab/jmeter.yaml
miniperf inspect ./artifacts/jmeter --plain
```

The server should log `GET /?item=atlas` and then `GET /?item=novel`. Look for `books (jmeter): 2 transactions` and `known failures 0`. These requests measure HTTP results. Check the server log to verify which IDs JMeter sent.

The `dataSources` entry points to [items.csv](../../examples/engines/load-lab/items.csv). JMeter reads the header `item` as a variable name. At the start of each iteration it reads a row and substitutes the value in `/?item=${item}`. With `loop: false`, a thread stops when it runs out of rows. Threads in the same JMeter process share the sequential file cursor.

To try a third book, copy the lab directory, append another URL-safe ID to the CSV and change `iterations` to `3` in the copy. With a single thread, the new ID should appear last in the log.

## Package the generated requests

For a fixed runtime, use the [timed JMeter example](time-package.md#budget-time-for-jmeter). For a predictable request count, keep the iteration limit in this lab.

```sh
miniperf project pack examples/engines/load-lab/jmeter.yaml --json
```

Check for exactly `jmeter.yaml` and `items.csv`. The scenario can use `dataSources: [items.csv]` to accept the load test defaults, including recycling. Keep the mapping below to stop at the end of the file.

```yaml
# Under scenarios.books
dataSources:
  - path: items.csv
    loop: false
```

Use a literal adjacent CSV filename. A mapping also accepts `delimiter`, `quoted`, `variableNames` and `randomOrder`. Supply `variableNames` only when the first row is data. Every worker reads its own copy, so `loop: false` cannot enforce unique IDs across workers.

The Books server listens only on loopback. For a remote run, replace the origin in the absolute request URL with one the workers can reach. Keep the `${item}` substitution in the query and omit `defaultAddress`, which requires literal URLs. Check the revised manifest before uploading. The native JMX and timed variants below are local examples.

## Run a native plan

[jmeter-script.yaml](../../examples/engines/load-lab/jmeter-script.yaml) points to [books.jmx](../../examples/engines/load-lab/books.jmx). Keep the CSV beside the JMX. The plan defines the thread group, two loops, CSV Data Set and HTTP sampler. When adapting an existing JMX, configure concurrency, ramp time and duration inside the plan. To run a plan without a YAML file, use `miniperf run plan.jmx`.

The file [`jmeter-script.yaml`](../../examples/engines/load-lab/jmeter-script.yaml):

<!-- file: examples/engines/load-lab/jmeter-script.yaml -->
```yaml
# Keep the workload definition in a JMX file
# The YAML selects JMeter and points the books scenario at books.jmx. That file
# defines one Reader thread, two loops and a CSV Data Set that stops the thread at
# the end of items.csv.
execution:
  - executor: jmeter
    scenario: books
scenarios:
  books:
    script: books.jmx  # The JMX owns the thread count, loops and CSV input.
```

```sh
miniperf -n -o settings.artifacts-dir=./artifacts/jmeter-script examples/engines/load-lab/jmeter-script.yaml
miniperf inspect ./artifacts/jmeter-script --plain
```

Expect the same two requests in order and zero known failures.

## Resize a timed run

On Linux, run [jmeter-live.yaml](../../examples/engines/load-lab/jmeter-live.yaml) in an interactive terminal. This generated plan recycles the CSV for 30 seconds. MiniPerf downloads and verifies two concurrency plugin JARs on first use. For an offline installation, set `pluginsDir` under `liveControl` to the absolute directory containing `casutg-3.1.1.jar` and `cmn-0.6.jar`.

The file [`jmeter-live.yaml`](../../examples/engines/load-lab/jmeter-live.yaml):

<!-- file: examples/engines/load-lab/jmeter-live.yaml -->
```yaml
# Resize a JMeter test while recycling its data
# The books execution starts one reader, sets a 30-second hold and allows up to four
# virtual users. The CSV source loops so new requests can keep using atlas and novel.
execution:
  - executor: jmeter
    scenario: books
    concurrency: 1
    holdFor: 30s  # Give the operator time to change the target.
    liveControl:
      maxVus: 4
scenarios:
  books:
    dataSources:
      - path: items.csv
        loop: true  # Recycle both books for the full duration.
    requests:
      - url: http://127.0.0.1:8787/?item=${item}
        label: Find book
```

```sh
miniperf examples/engines/load-lab/jmeter-live.yaml
```

1. Wait for the first requests, press `c` to open controls and use `t` to select the runner if needed.
2. Type `2`, press Enter to preview and press `y` to apply or `n` to cancel. Check that two workers are observed.
3. Repeat with `1`. The retiring thread finishes its current iteration before it exits. Check that the observed thread count returns to one.

The example accepts targets from zero through four. Zero drains all threads. Increasing from zero starts fresh sessions while the clock keeps running. If a change times out, check the observed count before issuing another command. This mode requires generated requests with `holdFor` and no iteration limit. Imported JMX plans cannot use it. It supports concurrency changes only, so pause, resume and forced stop are unavailable in the control panel.

Stop the Books server with Ctrl+C when you finish the lab.
