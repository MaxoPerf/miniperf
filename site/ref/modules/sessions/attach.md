# attach session: connect to a browser you already run

Connects to a browser that another process started and leaves it running when the run ends. Use it for a browser you launched with special options or that another team operates.

The example needs `node examples/engines/load-lab/server.mjs`, a loopback server on port 8787 and Chrome started with a debugging port, for example `google-chrome --headless --remote-debugging-port=9222 about:blank`.

<!-- file: books.yaml -->
```yaml
version: 1
browser:
  name: chrome
  cdp: http://127.0.0.1:9222
scenarios:
  books:
    steps:
      - go: http://127.0.0.1:8787/?item=atlas
      - assertTitle: Books
```

```sh
miniperf run books.yaml --trust-tools --output results
```

The journey completes one iteration and Chrome keeps running. `--trust-tools` confirms that you reviewed the connection.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `browser.cdp` | HTTP or WebSocket URL | DevTools endpoint of a Chromium browser. |
| `browser.wsEndpoint` | `ws` or `wss` URL | Playwright browser server. |
| `--browser-cdp ENV`, `--browser-endpoint ENV` | variable name | The same two, read from a variable on the command line. |

From Node, `attachedSessionProvider(browser, endpoint)` takes `chromium`, `firefox` or `webkit` and an HTTP or WebSocket endpoint. An HTTP endpoint is read as DevTools and a WebSocket one as a Playwright server.

## Limits and errors

- Choose one of `cdp`, `wsEndpoint` and `provider`. A remote session takes no `headless` or `executablePath`.
- An attached session takes no version or headless option and cannot be paused or taken over.
- MiniPerf does not stop the browser.

## Related

- [Test in several browsers](../../../guides/browser-sessions.md): the session manager, pause and takeover.
- [Browser selection and options](ref-browser.html#browser-selection-and-options)
- [Example project: browser choices](../../../../examples/api/journey/browsers.yaml)
