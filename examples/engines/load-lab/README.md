# Compare CSV-driven load across engines

From the folder containing `examples/`, use the installed MiniPerf CLI. Start `node examples/engines/load-lab/server.mjs` in another terminal on port 8787. Review [k6.js](k6.js). MiniPerf can download k6 on first use. This example sends two local requests and writes to artifacts/k6.

```sh
miniperf -n -o settings.artifacts-dir=./artifacts/k6 examples/engines/load-lab/k6.yaml
```

Look for atlas and novel in the server log. Restore [items.csv](items.csv) if either is missing. Other recipes need their named runtime or browser. Stop the server with Ctrl+C and remove the disposable results.

[Watch k6 run both CSV rows](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/example-load-lab-k6-yaml.gif) · [Full-size still](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/example-load-lab-k6-yaml.png)

## Project files

- [Feed a generated Gatling test from a CSV file](gatling.yaml)
- [Check a book and an expected 404 with JMeter](jmeter-assertions.yaml)
- [Resize a JMeter test while recycling its data](jmeter-live.yaml)
- [Keep the workload definition in a JMX file](jmeter-script.yaml)
- [Generate a two-request JMeter workload](jmeter.yaml)
- [Change the size of a generated k6 test](k6-live.yaml)
- [Drive a k6 script with YAML load settings](k6.yaml)
- [Give each Locust reader a book list](locust.yaml)
- [Run two Playwright cases in isolated processes](playwright.yaml)
- [Turn CSV rows into isolated Selenium cases](selenium.yaml)

[All examples](../../README.md)
