# Locust settings and workers

Request lists, CSV data and several workers with Locust. To run your first test, follow [Run Locust tests](../site/guides/locust.md).

## Run a Locust request list

Start a local HTTP service that returns 200 on GET /health and accepts POST /form. Save the following as `load.yaml`, install Locust in your active Python environment and run `miniperf -n load.yaml`. Set `MINIPERF_LOCUST_PATH` to select a specific Locust executable.

```yaml
execution:
  - executor: locust
    scenario: smoke
    concurrency: 1
    iterations: 3
    hold-for: 10s
scenarios:
  smoke:
    default-address: http://127.0.0.1:8080
    headers:
      X-Scope: global
    requests:
      - url: /health
        assert:
          - subject: http-code
            contains: ['200']
      - url: /form
        method: POST
        headers:
          X-Scope: local
        body:
          value: form
```

This sends GET, POST, GET. Each client request consumes one of the shared `iterations × concurrency` slots. A redirect chain uses one slot. Nested `transaction` groups execute their `do` lists in order and emit individual request samples. The budget applies to local HttpUser and FastHttpUser clients. Custom transports and distributed Locust workers are outside this guarantee.

The time limit includes ramp-up and hold time, rounded down to whole seconds. A ramp starts users at concurrency divided by ramp seconds. With just a duration the test runs until time expires. With just iterations the default deadline is ten seconds. With neither setting the default budget is one request per user across the group. When both limits apply, the first one reached stops execution.

Use absolute HTTP(S) URLs or paths beginning with a single slash under `default-address`. Request headers override scenario headers case-insensitively. Set `timeout` (default 30 seconds), `follow-redirects` (default true) or `think-time` on a scenario or request. Set `keepalive: false` on the scenario to send Connection close. A mapping body sends form data. A text body overrides a project-relative UTF-8 `body-file`. Protect the generated `requests.json` in the artifacts directory because it contains resolved headers and bodies.

A string assertion searches the response body as a Python regular expression. Use `regexp: false` for literals, `not: true` to exclude matches or `subject: http-code` to inspect the status. To check a response header, use `assert: [{subject: headers, contains: "X-State: ready", regexp: false}]`. Locust joins the response header pairs with line breaks. Matching preserves case. Use `(?i)` in a regex to ignore it. Failed assertions retain the HTTP status in response code counts and are reported as `failed_assertion`, but like the reference runner they alone do not change the exit code: a request that expects HTTP 404 and receives 200 records the failure and exits 0. Real request errors such as connection failures and HTTP error statuses still exit 1. Add a failure criterion such as `fail>0` to fail the run on assertions. It exits 3. Locust measures no transactions, so a criterion that judges transactions, the default, judges each Locust request. `tier: request` selects the same requests. A request that expects 404 and receives 404 passes. The ramp never starts more than the configured request budget, so two users with 15 iterations each send exactly 30 requests. For extraction, use [portable Locust API steps](../site/guides/portable-export.md#export-a-portable-locust-api-project).

For local Python tasks replace the scenario with `script: work.py` and an optional `default-address`. [Live resizing](live-control.md#authored-locust-http-sessions) requires a timed Python scenario without a request cap.

### Rotate search terms in generated Locust requests

Save a UTF-8 `books.csv` with a `title` header and two rows, `C++` and `Maps & Trails`. Put this file next to the YAML. Start `node examples/engines/load-lab/server.mjs` from the repository root. In another terminal run `miniperf -n search.yaml` from the directory containing both files.

```yaml
# search.yaml
execution:
  - executor: locust
    scenario: search
    concurrency: 1
    iterations: 3
scenarios:
  search:
    dataSources: [books.csv]
    requests:
      - url: http://127.0.0.1:8787/?q=${csv.title} # Entire query value
        label: Search books
```

Check the server log for the first title, the second and then the first again. The worker shares one cursor across users and consumes a row per client request. Supply raw values and let MiniPerf URL-encode them. Use one adjacent public CSV with unique ASCII identifier headers. Keep private data out of query strings. The scenario also accepts `data-sources`.

Set scenario `dataOffset: 1` locally to begin with the second row. Omit the offset in [portable plans](../site/guides/pack-requests.md#package-a-generated-locust-request-list). Managed workers receive consecutive ranges of request positions. CSV input excludes Locust master mode and error body capture.

## Coordinate Locust workers

Use `master: true` to run a Locust controller and connect workers you start yourself. Install the same Locust version on each machine. For a loopback check, start an HTTP service on port 8080 that returns 200 for `/health`. Save this file as `work.py` next to `load.yaml`.

```python
from locust import HttpUser, constant, task

class Shop(HttpUser):
    wait_time = constant(1)

    @task
    def health(self):
        self.client.get("/health")
```

```yaml
execution:
  - executor: locust
    scenario: shop
    master: true
    workers: 2
    concurrency: 4
    holdFor: 30s
    env:
      LOCUST_MASTER_BIND_HOST: "127.0.0.1"
      LOCUST_MASTER_BIND_PORT: "5557"
      LOCUST_EXPECT_WORKERS_MAX_WAIT: "60"
scenarios:
  shop:
    defaultAddress: http://127.0.0.1:8080
    script: work.py
```

Run `miniperf -n load.yaml`. In two more terminals, run the following command once per terminal.

```sh
locust -f work.py --worker --master-host 127.0.0.1 --master-port 5557
```

MiniPerf defaults to a loopback controller with a 60-second wait for workers. For separate hosts, choose a reachable private bind address on a trusted network and use a target URL reachable from each worker. Distribute the same script and dependencies to all workers. For generated scenarios, copy `generated_locust.py` and its adjacent `requests.json` from the execution artifact directory and use that Python file on the workers.

**Check the load before starting.** The imported master schedule divides concurrency by the expected worker count and rounds up. The example asks Locust for two total users across two workers. Five configured users with two workers yield three total users. Ramp rate and the optional iteration limit use that adjusted count. Workers report in batches, so stopping at a request limit can overshoot. Use a timed run for predictable duration. Local live resizing requires a local runner.

Inspect the completed run with `miniperf inspect ARTIFACT_DIRECTORY --tier=request`. MiniPerf merges repeated worker reports at shutdown, including late arrivals for earlier seconds. Counts and failure totals come from Locust. The reader apportions elapsed time and bytes across seconds by request count, preserving report totals. Concurrency reflects the worker's user count at reporting time and can reach zero on shutdown. Locust supplies error text per batch. Per-request status codes, bodies, variance and percentiles are unavailable. The reader limits worker reports to 64 MiB per execution.
