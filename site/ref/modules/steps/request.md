# request step: send an HTTP request

The `request` step sends one HTTP request, checks the response and saves values from it. Use it for API and page calls.

The example needs the local book server: run `node examples/engines/load-lab/server.mjs` in another terminal.

```yaml
version: 1
scenarios:
  books:
    steps:
      - request:
          url: http://127.0.0.1:8787/?item=atlas
          status: 200
          assert: {contains: atlas}
```

Run `miniperf run request.yaml`. The run completes one iteration. `request: http://127.0.0.1:8787/` is short for a `GET` with only a `url`.

## Settings

Write these under `request`. Write `id`, `label`, `hooks`, `headers` and `save` beside it.

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `url` | string, required | HTTP or HTTPS address without credentials. A path that starts with `/` uses `baseURL`. |
| `method` | letters, `GET` | Sent in uppercase. |
| `params`, `query` | map or list of `[name, value]` | Added to the URL. A name cannot be in both. |
| `headers` | map | `null` removes an inherited header. |
| `auth` | `{bearer}` or `{username, password}` | Sets `Authorization`. |
| `json`, `body`, `form`, `multipart` | one of the four | Request body. |
| `sign` | `{secret, header}`, header `x-signature` | HMAC-SHA256 of method, path with query and body, in hex. Not for `multipart`. |
| `timeout` | duration, `30s` | One deadline for redirects, retries and reading. |
| `followRedirects` | boolean, `true` | Up to 20 redirects. `false` by default with a `location` extractor. |
| `cookies` | boolean, `true` | One cookie jar per user. |
| `cookieTransfer` | `from-browser`, `to-browser`, `both` | Shares cookies with the browser. Needs a browser. |
| `retry` | `{attempts, delayMs, statuses}`, off | Bodyless `GET` or `HEAD`. 2 to 5 attempts, 1 to 60000 ms, statuses 429, 502, 503, 504. |
| `status` | 100 to 599 | [Expected status](ref-check-status.html). |
| `assert`, `assertJsonpath` | checks | See [checks](ref-check-body.html). |
| `extract`, `extractJsonpath`, `extractRegexp`, `extractXpath`, `extractCssJquery` | name to selector | See [extractors](ref-extractor-jsonpath.html). |
| `judge` | mapping | A model [judges the response](../../../../docs/judge-assertions.md). |
| `thinkTime` | duration, up to 1 hour | Wait after the response. |

`save` stores `status`, `body` (text), `headers`, `extracted` and, with `retry`, `attempts`.

## Limits and errors

- A status of 400 or above fails the step unless `status` or a status check expects it.
- A response over 64 MiB fails. With `[*]`, regex, XPath or CSS the limit is 1 MiB.
- A cross-origin redirect of a request with a body or a method other than `GET` or `HEAD` is refused.
- A write that was sent but got no response can end as "HTTP delivery uncertain". Check the effect before you retry.

## Related

- [HTTP request keys](ref-journey.html#http-request-keys)
- [Retry, WebSocket and gRPC guide](../../../guides/protocols.md)
- [Books journey](../../../../examples/api/journey/checkout.yaml)
