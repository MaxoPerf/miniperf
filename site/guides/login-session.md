# Reuse a login across API and browser steps
<!-- navigation {"short":"Reuse a login across API and browser steps","group":"data"} -->

Share cookies only with the intended destination. Restrict signed requests and headers to trusted origins.

## Carry a login between API and browser steps

The [session transfer example](../../examples/browser/guided/session-transfer.yaml) uses an HTTP login and then checks both the browser and the API. The recording uses a local fixture on port 41418. Set `SHOP_URL` only to a compatible service you control.

To suppress automatic API cookies, set `headers: {Cookie: null}` at project, scenario, transaction or request scope, or remove the header in a hook. Removal covers redirects and browser cookie imports for this request. A more specific explicit value can override it. The jar still records response cookies for later requests. This applies to live compilation and replay.

Each user has an API cookie jar and a browser context. To let the browser reuse a login that returns a session cookie, add `cookieTransfer: to-browser` to that request. To call the API with the browser's current cookies, choose `from-browser`. For example, with a service that sets its session on POST and exposes the current account, use the following project.

```yaml
version: 1
scenarios:
  account:
    steps:
      - request:
          method: POST
          url: https://shop.example/login
          json: { username: alice, password: "${secret.PASSWORD}" }
          cookieTransfer: to-browser
      - go: https://shop.example/account
      - request:
          url: https://shop.example/api/account
          cookieTransfer: from-browser
          status: 200
```

Save your adapted example as `login.yaml`, then store `PASSWORD` on MiniPerf 0.1.1 or later with `miniperf secret set PASSWORD --for login.yaml`. Choose `both` for both directions on one request. The browser snapshot applies only to that request chain. Transfer stops at cross-origin redirects. The API accepts exact-host cookies and excludes partitioned cookies. The setting does not copy local storage or authorization headers. Move those with explicit steps. To call the API with a token the page stored, save it and send it on the request. To open a page with a token the API returned, extract it and set it on the `go` step:

```yaml
version: 1
scenarios:
  account:
    steps:
      - go: https://shop.example/app
      - storeStorage: { area: local, key: auth }
        save: browserToken
        sensitive: true
      - request: { url: "https://shop.example/api/account", auth: { bearer: "${browserToken}" } }
      - request:
          url: https://shop.example/api/session
          extract: { apiToken: { jsonpath: "$.token", sensitive: true } }
      - go: https://shop.example/account
        headers: { Authorization: "Bearer ${apiToken}" }
```

Run it with `--trust-tools`, which `storeStorage` requires.

## Sign an HTTP request

Add `sign` to a built-in HTTP request when the service checks a signature. MiniPerf computes HMAC-SHA256 over the method, the path with its query, and the body exactly as sent, joined by line breaks. It writes the hex digest to `x-signature`, or to the header named in `header`.

```yaml
version: 1
scenarios:
  order:
    steps:
      - request:
          method: POST
          url: https://shop.example/api/orders
          json: { book: 17 }
          sign: { secret: "${secret.SIGNING_KEY}", header: x-shop-signature }
```

Each same-origin redirect is signed again. A redirect to another origin receives no signature. Multipart bodies cannot be signed. Browser, WebSocket, gRPC and native load driver requests do not support `sign`. Use a [request hook](request-hooks.md#add-a-hook-to-every-http-request) for another signature scheme.

For an order test, extract the ID on the create request with `extract: {id: "$.id"}` and use `cookieTransfer: to-browser`. Open `/orders/${id}` on the same host and check the displayed order. If the page rotates the session cookie, add `cookieTransfer: from-browser` to the DELETE request. Otherwise the API can send the older cookie and get a 403. Use a teardown hook when you need cleanup after a failed page check.

A browser cookie can apply across ports on the same host. Check the cookie's host and path before following links to another service. Plain browser `headers` only apply to the first navigated origin. Use [header rules](#send-headers-to-selected-addresses) for other addresses. The [request hook](request-hooks.md#add-a-hook-to-every-http-request) can replace or remove API headers without changing the browser's headers.

## Send headers to selected addresses

Use `headerRules` to send a header only where it belongs, such as a token for your API. Each key is an HTTP(S) origin with an optional path, and each value is a header mapping.

```yaml
config: {shop: "http://127.0.0.1:4000"}
headers: {X-Run: nightly}
headerRules:
  ${config.shop}/api:
    Authorization: "Bearer ${secret.TOKEN}"
  http://127.0.0.1:4001:
    X-Edge-Key: "${secret.EDGE_KEY}"
    X-Run: null
scenarios:
  buy:
    steps:
      - go: ${config.shop}/
      - request: {url: "${config.shop}/api/orders", status: 200}
```

The rules apply to browser navigations, page requests and built-in HTTP requests.

- A rule covers its path and everything below it. `/api` matches `/api/orders` and leaves `/apis` alone. Scheme, host and port must match exactly. Wildcards are not supported.
- Set rules on the project or a scenario. A rule overrides plain `headers` at the same level. Scenario settings override project settings, and transaction, step, request and hook values override both. Where several rules match, the later one wins. `null` removes a header.
- Redirects are checked again at each address. A value leaves a redirect only when a rule names the destination, so one origin's token never follows a redirect to another.
- Plain `headers` keep their existing reach. HTTP requests send them to the address you wrote, and browsers send them to the first navigated origin. Put credentials in a rule to keep them off other addresses.

Browsers follow redirects themselves. Chrome, Chromium and Edge apply rules to each redirect, except in cross-site frames and the first redirect of a window opened by the page. Plain headers stay on redirects until the chain leaves the first navigated origin. Firefox and WebKit block a redirected request that needs a rule or would lose a plain header, and fail the step. Open the destination directly there. WebSocket connections and native load drivers do not use header rules.

A service worker could answer or send a request without these headers. While browser headers apply, MiniPerf rejects service worker registration in the page and fails the step if a worker is already registered.

Where interception cannot be guaranteed, MiniPerf fails the step with a stated reason instead of sending the request without the header. If a service worker is already registered, the message reads "a service worker is already registered, so headers cannot reach its requests"; declare the headers on the project or scenario so they apply before the first page load. Firefox and WebKit block a redirected request that needs a rule or would lose a plain header; open the destination directly. In Chrome, Chromium and Edge, cross-site frames and the first redirect of a window opened by the page are outside interception, so navigate to those addresses with a `go` step.

Authentication moves between the API and the browser only as cookies, through `cookieTransfer`. Authorization headers, bearer tokens and local storage values never move on their own. Extract the token from the API response and send it with a header rule, or set it on a `go` step, as the earlier example shows.

[Journey YAML reference](https://miniperf.io/library/ref-journey.html) · [Back to the learning paths](../../docs/journeys.md#choose-a-learning-path)
