# browser step: drive a web page

A browser step is one browser action, such as `go`, `click`, `type` or `assertText`. All of them are the `browser` part. Use it to test what a person does in a page.

The example needs Chrome and the library server: run `node examples/api/journey/server.mjs` in another terminal.

```yaml
version: 1
browser:
  name: chrome
  baseURL: http://127.0.0.1:41417
scenarios:
  books:
    steps:
      - go: /record
      - click: {role: button, name: Reserve book}
      - assertText: {css: '#status', expected: Reserved}
```

Run `miniperf run browser.yaml`. The run completes one iteration.

## Settings

Write one action per step. `id`, `label`, `headers`, `hooks`, `save` and `sensitive` go beside it.

| Group | Actions |
| --- | --- |
| Navigation and windows | `go`, `back`, `forward`, `reload`, `openWindow`, `switchWindow`, `closeWindow`, `resizeWindow`, `maximizeWindow`, `switchFrame` |
| Pointer and forms | `click`, `doubleClick`, `contextClick`, `hover`, `mouseDown`, `mouseUp`, `mouseOver`, `mouseOut`, `drag`, `scroll`, `submit`, `type`, `typeSecret`, `keys`, `press`, `select`, `editContent`, `check`, `uncheck`, `upload`, `download`, `dialog` |
| Waits and assertions | `wait`, `waitFor`, `pauseFor`, `assertText`, `assertValue`, `assertTitle`, `assertPageContains`, `assertEval` |
| Read and store | `read`, `storeText`, `storeValue`, `storeAttribute`, `storeTitle`, `storeUrl`, `storeCookie`, `storeStorage`, `storeString`, `storeEval`, `setCookie`, `clearCookies`, `screenshot`, `scriptEval`, `echoString` |

Choose the browser and its timeout under `browser` (default `chrome`, `15s`). The [browser reference](ref-browser.html) lists each action, selector and option.

## Limits and errors

- A selector that matches several elements can fail with a strict locator error.
- Scripts, uploads, screenshots and recording need `--trust-tools`. The fixed scripts that MiniPerf writes for a sentence, such as a scroll or a count, do not.
- MiniPerf never replays a sent click on another candidate selector.

## Related

- [Record a browser test](../../../guides/record-browser.md)
- [Browser journey](../../../../examples/api/journey/checkout.yaml)
