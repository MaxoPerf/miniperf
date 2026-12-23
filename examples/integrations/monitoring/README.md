# Correlate local requests with Graphite metrics

From the folder containing `examples/`, use the installed MiniPerf CLI. Start `node examples/integrations/monitoring/server.mjs` in another terminal on port 8789. k6 may download on first use. Two users send local requests for 12 seconds.

The file [`books.yaml`](books.yaml):

<!-- file: examples/integrations/monitoring/books.yaml -->
```yaml
# Compare the generator's counters with a controlled delay in the target.
# Start server.mjs in this folder first. Restart it before repeating the test.
settings:
  artifactsDir: books-results
  checkInterval: 250ms
execution:
  - executor: k6
    scenario: browse
    concurrency: 2
    holdFor: 12s
scenarios:
  browse:
    requests:
      - url: http://127.0.0.1:8789/books
        label: Books
services:
  - module: monitoring
    local:
      - label: generator
        metrics: [cpu, mem, disk-space, engine-loop]
        interval: 1s
        logging: true  # Write the local CSV even with no remote reporter.
    graphite:
      - label: application
        address: http://127.0.0.1:8789
        metrics: [books.delay_ms, books.active]  # Values come from the target.
        interval: 1s
        logging: true
reporting:
  - module: final-stats
```

```sh
cd examples/integrations/monitoring
miniperf -n books.yaml
node timeline.mjs books-results
```

Look for a 450 ms delay window followed by recovery to about 80 ms. Restart the fixture for each run. Stop it with Ctrl+C and remove books-results after review.

[Watch the monitored bookstore run](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/example-monitoring-books-yaml.gif) · [Full-size still](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/example-monitoring-books-yaml.png)

The clip runs:

```sh
miniperf books.yaml
```

## Project files

- [Correlate a slow request with target metrics](books.yaml)
- [Compare three monitoring sources](three-sources.yaml)

[All examples](../../README.md)
