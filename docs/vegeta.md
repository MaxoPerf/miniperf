# Vegeta request evidence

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
