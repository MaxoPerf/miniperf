# Vegeta request evidence

## Prepare Vegeta without sending traffic

Save this as `shop.yaml`. The same file selects the tool to prepare and defines the later load test.

<!-- file: shop.yaml -->
```yaml
modules:
  install-checker:
    include: [vegeta] # Check only the executor this test needs.
  vegeta:
    cacheDir: .tools # Keep managed binaries beside this file.
execution:
  - executor: vegeta
    scenario: shop
    throughput: 1 # One request per second.
    holdFor: 2s
scenarios:
  shop:
    requests:
      - http://127.0.0.1:8787/?item=atlas # Local test server.
```

```sh
# Resolve Vegeta and download the pinned release if needed.
miniperf --install-tools shop.yaml
# Verify it again with downloads disabled. Both checks exit before load starts.
miniperf -install-tools shop.yaml -o modules.install-checker.offline=true
# Start your local server on port 8787 before running this line.
miniperf shop.yaml -o modules.vegeta.downloadsDisabled=true
```

Check the reported source. An explicit `path`, `MINIPERF_VEGETA_PATH` or Vegeta on PATH takes precedence over the cache. To prove a restored cache works, run the second command without those overrides or a system Vegeta installation. Offline mode restricts tool downloads. The final command still sends HTTP traffic.

## Read the results

The final summary for this test reports two samples on the request tier. When a run includes transactions, MiniPerf summarizes those first and keeps individual requests available for inspection.

With Vegeta 12.13.0, each native result contributes one timed request. HTTP responses carry their measured status. A transport failure carries its error verdict and a null HTTP status. Vegeta supplies the request method and URL, response headers, and response bytes. Its result has no request headers or request body.

Set `settings.captureErrorBodies: true` to retain examples of failed requests. The shared evidence store redacts sensitive headers, query strings and text, stores binary prefixes in base64 and limits retained payloads to 64 KiB. It keeps first, last and recent examples per measured error group. The adapter stages generated targets and the native result file in a private temporary directory and removes them when the run finishes or fails. With capture disabled, Vegeta receives `-max-body=0`.

With capture enabled, Vegeta reads up to 65,537 response bytes. The extra byte distinguishes an exactly 64 KiB response from a longer prefix. For a larger response with a valid native `Content-Length`, the retained item reports the entity length and truncation. When the prefix fills and the native result lacks the full length, the response body is marked unavailable. An empty HTTP response records `known_empty`. A failed connection has no response body or headers.

To inspect the measured request population, run `miniperf inspect <artifacts-dir> --tier=request --filter=passed`. Add `--show-evidence` to the unfiltered or failed-request query for retained examples. The default pass/fail reporter evaluates transactions. A Vegeta-only run with the default `fail>0` rule can therefore exit successfully even when its request results include HTTP failures. To fail a run on request errors, use a pass/fail reporter with an explicit request-tier criterion.

```yaml
reporting:
  - module: passfail
    criteria:
      - tier: request
        subject: fail
        condition: ">"
        threshold: 0
        stop: false
```

With this rule, a measured failed request makes the finished run exit with code 3. Saved local results remain in the configured artifacts directory until it is removed.

## Share an address and headers across generated requests

Set `default-address` to an absolute HTTP or HTTPS URL. Add a trailing slash to keep a directory prefix. In this example, `items` resolves to `/api/items` and `/health` starts at the server root. Run the file with `miniperf -n catalog.yaml` against your local server.

```yaml
execution:
  - executor: vegeta
    scenario: catalog
    throughput: 2
    hold-for: 5s
scenarios:
  catalog:
    default-address: http://127.0.0.1:8080/api/
    headers:
      Accept: application/json
      X-Client: catalog
    requests:
      - items
      - url: /health
        label: health
        headers:
          x-client: probe
```

Header names match case-insensitively. The health request sends one `X-Client` value, `probe`, and inherits `Accept`. Use string values and quote numeric values. MiniPerf rejects malformed headers and URLs containing a username or password before starting Vegeta.

Shared headers apply only to the origin of `default-address` (scheme, host and port). An absolute URL on a different origin receives only its own configured headers. Without a base, supply absolute URLs and keep all targets on one origin when sharing headers.

**Redirects** are measured as the first 3xx response whenever the scenario has shared headers. MiniPerf passes `-redirects=-1` for the whole attack, including cohort runs, to prevent Vegeta forwarding custom headers to another origin. Generated workloads without shared headers keep Vegeta’s native redirect behavior. Use request-specific credentials only with trusted redirect destinations.

For an authored Vegeta target file, use `script` alone. Set the URLs and headers in that file. MiniPerf leaves its targets and redirect behavior unchanged.

## Resize a finite generated workload

Use an execution like this to control the number of requests that can be in flight. One iteration admits one generated request. Targets rotate in the order written, shared across the workers.

```yaml
execution:
  - executor: vegeta
    scenario: checkout
    throughput: 2
    iterations: 60
    concurrency: 1
    cohort-control:
      max-vus: 4
scenarios:
  checkout:
    requests:
      - url: http://127.0.0.1:8080/checkout
        label: checkout
```

The control target reports logical workers and the configured scenario-wide admission rate in requests per second. Growing from one to two workers allows an additional in-flight request. The rate ceiling still applies across the scenario. Throughput also depends on native startup time, target latency and available workers. Shrinking waits for retiring workers to finish their exchanges and deliver their results. A target of zero leaves pending iterations available for later admission. A new worker receives a fresh identity.

Vegeta 12.13.0 sets a native attack’s rate and worker bounds at startup. In this mode each admission launches a one-request native attack with a preloaded target. The surviving logical worker keeps its identity and its native `X-Vegeta-Attack` name across requests. Each request opens a fresh native process and connection pool. Its measured latency comes from Vegeta. Request failures and optional retained bodies follow the same rules as fixed attacks.

This mode accepts generated requests, up to 100,000 iterations and up to 64 workers, and exposes the concurrency control. A single decoded request must fit within 2 MiB. For ordinary fixed-duration attacks, continue to use `throughput` and `hold-for` with the native target file or generated requests.

## Send a body from a native targets file

Create a project with these three files. Start the example server from the repository with `node examples/engines/load-lab/server.mjs`. In a second terminal, run `miniperf -n orders.yaml` from your project. The server should log two POSTs.

Save the execution as `orders.yaml`.

```yaml
execution:
  - executor: vegeta
    scenario: orders
    throughput: 1  # One request per second
    holdFor: 2s
scenarios:
  orders:
    script: targets/orders.txt  # A native Vegeta HTTP targets file
```

Save the following three lines as `targets/orders.txt`. The body path starts at the project directory even though the targets file lives in a subdirectory.

```text
POST http://127.0.0.1:8787/?item=atlas
Content-Type: application/json
@data/order.json
```

Save the payload as `data/order.json`.

```json
{"item":"atlas","quantity":1}
```

Keep all three files together when sharing the project. A missing body file fails the run. The server logs the method and query string. To inspect what arrived in the body, use a test endpoint that records or verifies the payload.
