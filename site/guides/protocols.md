# Retry HTTP and call WebSocket or gRPC
<!-- navigation {"group":"data"} -->

Use one response in a second call. Start with a local HTTP read, then switch to services you control for gRPC and WebSocket.

The retry example uses the [Books server](first-api.md#start-the-books-server). For the second example, supply your own orders.proto, gRPC service and event socket at the addresses shown.

## Retry a busy HTTP endpoint

Use [retry.yaml](../../examples/api/journey/retry.yaml) with the [local library server](../../examples/api/journey/server.mjs). Start the server with `node examples/api/journey/server.mjs`, then run `miniperf run examples/api/journey/retry.yaml --output retry-results --json`. A healthy server returns 200 immediately. To test recovery, use a fixture that returns 503 once and then 200.

```yaml
- request:
    url: http://127.0.0.1:41417/record
    status: 200
    retry:
      attempts: 3
      delayMs: 200
      statuses: [429, 502, 503, 504]
  save: reply  # Optional. Add to retry.yaml to read reply.attempts in a later step.
```

By default MiniPerf sends a request once. This policy allows **three attempts total** for a bodyless GET or HEAD. Choose 2–5 attempts, a delay of 1–60000 milliseconds and one or more distinct statuses from the list above. The editor uses journey schema 1.9.0. You can also spell `delayMs` as `delay-ms`. Pick one spelling per policy.

Only enable retries when repeating the read is safe. Budget for the extra traffic on every virtual user, including during live compilation. MiniPerf retries the current URL after a redirect. It waits at least the configured delay and honors a longer valid `Retry-After` up to 60 seconds. A malformed or longer server delay ends retries. One request timeout covers the whole operation. Cancellation interrupts the wait. Network errors, failed assertions and writes never trigger another attempt.

The request hooks and `elapsedMs` cover the whole operation, including waits. MiniPerf checks assertions and extracts values from the final response. A retryable status can repeat even if you expected that status. Remove the policy when testing the first response. With a retry policy, read `reply.attempts` or inspect `step.response.attempts` in the after-request hook to count attempts. Redirects do not increase that count.

### Measure HTTP header latency

Open `retry-results/maxoperf-kpis.ldjson` and find a row with `sample_kind` set to `request`. Each logical request adds up the time from dispatch to response headers across redirects and retries. The SDK exposes that sum as `latencyMs`. The saved row reports its mean in milliseconds as `Latency` and in seconds as `avg_lt`. Retry delays, reading the final body, cookie transfer, assertions and AI evaluation are outside this measurement.

Step and transaction response times leave out the start of the browser, AI inference and AI tool time. When a step spends that time, the artifact directory also holds `wall-times.ldjson`. Each line pairs `elapsedMs` with `wallMs` for one step or transaction.

If a connection fails before the final headers arrive, the sample has no latency. A failed assertion after a response keeps its measured latency. The mean covers the requests that have a latency, and `latency_count` says how many those are when some failed without one. The writer omits the mean when a passed request lacks a measurement. Check response codes and errors before comparing runs.

To estimate transfer time, subtract the header latency from `elapsedMs` for the same sample. The remainder covers reading the final body, retry delays, hooks, assertions and extraction, so use a request with no retries or hooks when you want body transfer alone. MiniPerf records no separate transfer-duration field, which keeps the KPI row and public schema unchanged.

## Call WebSocket and gRPC services

`websocket` and `grpc` are journey steps next to `request`. They share variables, header scopes, step hooks, `assert`, `assert-jsonpath`, `extract`, `save` and `timeout` (default 30 seconds).

```yaml
version: 1
scenarios:
  orders:
    steps:
      - grpc:
          url: grpc://127.0.0.1:50051
          proto: orders.proto
          method: shop.Orders/Get
          message: {id: '42'}
          extract: {orderId: $.id}
      - websocket:
          url: ws://127.0.0.1:8080/events
          send: {order: '${orderId}'}
          assert-jsonpath: [{jsonpath: '$[0].order', expected-value: '42'}]
```

A WebSocket step connects, sends `send` (one value or a list, objects as JSON text), reads `receive` messages and closes with code 1000. `receive` defaults to 1 when the step sends something. The body is a JSON list of the received messages, so the first one is `$[0]`. Set `status` to a close code to wait for the server to close and expect that code. `protocols` selects subprotocols. Only text messages are supported. Upgrade requests carry the user's API cookies for the same origin.

A gRPC step uses `grpc://` for plain text or `grpcs://` for TLS. `proto` names a project file or a list of files, including every imported file. `message` uses the field names from the proto. Unknown fields and mistyped values fail before anything is sent. Project and scenario headers travel as metadata. `status` accepts a name such as `NOT_FOUND` or its number and defaults to `OK`. The body of a unary call is the reply object. A server streaming call returns a list of replies, and `receive` stops the stream after that many. 64-bit integers are returned as strings. Client streaming and bidirectional streaming are not supported.

Extracted credentials are redacted the same way as in `request` steps. Add `sensitive: true` to an extractor to redact another value.

A timeout, cancellation or lost connection after a message was sent is reported as `uncertain`. Check the effect before retrying. A gRPC method declared with `idempotency_level = NO_SIDE_EFFECTS` or `IDEMPOTENT` reports a plain timeout instead. Failure messages include the close or status code and leave out server text and header values.

## Check the example

Run [retry.yaml](../../examples/api/journey/retry.yaml) from the directory containing `examples/`. Start the [Books server](first-api.md#start-the-books-server) in another terminal first.

The file [`retry.yaml`](../../examples/api/journey/retry.yaml):

<!-- file: examples/api/journey/retry.yaml -->
```yaml
# Retry temporary service failures with a fixed limit
# The request expects HTTP 200 from /record. The retry block allows three attempts
# in total and waits 200 milliseconds between attempts for 429, 502, 503 or 504.
# Compare elapsed with Latency in the saved request rows. Only elapsed includes
# the delay between attempts. Latency sums the waits for response headers.
version: 1
name: Check the library
scenarios:
  ready:
    steps:
      - request:
          url: http://127.0.0.1:41417/record
          status: 200
          retry:
            attempts: 3
            delayMs: 200
            statuses: [429, 502, 503, 504]
```

```sh
miniperf run examples/api/journey/retry.yaml --json
```

The local readiness check passes. The fixture returns HTTP 200 on the first attempt.

[Journey YAML reference](https://miniperf.io/library/ref-journey.html)
