# Choose Firefox and override the viewport

From the folder containing `examples/`, use the installed MiniPerf CLI. In another terminal start `node examples/api/journey/server.mjs` and wait for port 41417. Install Playwright Firefox for the local browser run.

```sh
miniperf run examples/browser/browser-selection/firefox.yaml --json
```

Firefox clicks Reserve in a 720 × 800 viewport. If launch fails, check the installed browser version. Stop the server with Ctrl+C and remove the disposable results.

[Preview the Firefox transaction without launching a browser](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/example-browser-selection-firefox-yaml.gif) · [Full-size still](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/example-browser-selection-firefox-yaml.png)

## Project files

- [Choose the browser per project and per scenario](firefox.yaml)

[All examples](../../README.md)
