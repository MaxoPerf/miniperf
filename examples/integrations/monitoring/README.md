# Correlate local requests with Graphite metrics

From the folder containing `examples/`, use the installed MiniPerf CLI. Start `node examples/integrations/monitoring/server.mjs` in another terminal on port 8789. k6 may download on first use. Two users send local requests for 12 seconds.

```sh
cd examples/integrations/monitoring
miniperf -n books.yaml
node timeline.mjs books-results
```

Look for a 450 ms delay window followed by recovery to about 80 ms. Restart the fixture for each run. Stop it with Ctrl+C and remove books-results after review.

[Watch the monitored bookstore run](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/example-monitoring-books-yaml.gif) · [Full-size still](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/example-monitoring-books-yaml.png)

## Project files

- [Correlate a slow request with target metrics](books.yaml)
- [Compare three monitoring sources](three-sources.yaml)

[All examples](../../README.md)
