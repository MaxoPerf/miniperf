# download session: serve a Playwright browser build

Starts the Chromium, Firefox or WebKit build that Playwright downloads and hands out its endpoint. Use it when the machine has no installed browser or you need Firefox or WebKit.

The example needs the Firefox build (`miniperf browser install firefox`) and `node examples/engines/load-lab/server.mjs`, a loopback server on port 8787.

<!-- file: books.yaml -->
```yaml
version: 1
browser: firefox
scenarios:
  books:
    steps:
      - go: http://127.0.0.1:8787/?item=atlas
      - assertTitle: Books
```

Keep a browser open in one terminal:

```sh
miniperf browser serve firefox --lease 10m
```

It prints a JSON line with an `endpoint`. In a second terminal put that value in a variable and run the journey:

```sh
export BROWSER_ENDPOINT='ENDPOINT_FROM_THE_JSON_LINE'
miniperf run books.yaml --browser-endpoint BROWSER_ENDPOINT --output results
```

The journey completes one iteration in that browser.

## Settings

The provider has no YAML key. `miniperf browser serve chromium`, `firefox` or `webkit` selects it, and Node code uses `downloadedSessionProvider()`.

| Option of `browser serve` | Default | Meaning |
| --- | --- | --- |
| `--lease DURATION` | until Ctrl+C | Closes the browser after this time. |
| `--version VERSION` | any | Refuses any other browser version. |
| `--headed` | headless | Shows the window. |
| `--cdp` | off | Also opens a DevTools endpoint. Chrome, Edge and Chromium only. |
| `--webdriver` | off | Also starts `chromedriver` (from `MINIPERF_CHROMEDRIVER` or `PATH`). Implies `--cdp`. |

## Limits and errors

- `miniperf browser install NAME` downloads `chromium`, `firefox` or `webkit`. `miniperf browser list` shows what is present.
- A missing build stops the launch and prints the install command.
- `--cdp` and `--webdriver` do not work with Firefox or WebKit.
- Endpoints listen on loopback. Anyone who reaches one controls the browser.
- While serving, type `inspect`, `pause`, `takeover`, `resume` or `close`. `takeover` needs `--headed`.

## Related

- [Test in several browsers](../../../guides/browser-sessions.md): the session manager, pause and takeover.
- [Browser selection and options](ref-browser.html#browser-selection-and-options)
- [Example project: browser choices](../../../../examples/api/journey/browsers.yaml)
