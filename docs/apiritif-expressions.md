# Generated Apiritif requests

A scenario can use `${name}` and `${object.key}` in request URLs, headers and bodies. Define values under `scenario.variables`. A virtual user evaluates these definitions once at the beginning of each iteration. Expressions written directly in a request run when that user reaches the request. Setting positive integer `execution.concurrency` and `execution.iterations` starts that many native users and runs that many iterations per user.

| Expression | Result |
| --- | --- |
| `${__Random(5,7)}` | Integer 5 or 6. The upper bound is exclusive. |
| `${__RandomString(8,ab)}` | Eight characters drawn from `a` and `b`. Omitting the alphabet uses Python’s printable character set. |
| `${__base64Encode(text)}`, `${__base64Decode(dGV4dA==)}` | Base64 encoding and UTF-8 decoding. |
| `${__time()}`, `${__time(yyyy-MM-dd)}` | Epoch milliseconds as text or the date in the worker’s local timezone using Apiritif’s date formatter. |
| `${__urlencode(A B/C)}` | `A+B%2FC`. |
| `${__UUID()}` | A new UUID version 4. |

A whole expression keeps its native type in JSON. An expression embedded in text uses its string representation. In an interpolated string, double literal braces as `{{` and `}}`. Inside a function argument a backslash before a comma keeps both characters in the argument. Optional result-variable arguments on the random and date functions are ignored by this generator.

`settings.env` substitutions follow the normal configuration rules. Reserved `${MAXOPERF_RUNTIME__NAME}` placeholders read the generated worker’s environment at execution time. A missing value fails the iteration. For sensitive values, inherit the variable from the invoking process and keep the placeholder in the configuration.

The generated subset accepts absolute HTTP(S) URLs, scenario and request headers, string bodies, JSON objects or arrays with `Content-Type: application/json`, GET query mappings and form mappings. The native worker reports one timed case for each executed iteration. Nested function expressions are outside this subset.

A generated test also accepts execution `ramp-up` and `hold-for`. With either one and no `iterations`, users repeat until the time ends. A scenario accepts `timeout`, `think-time` and CSV `data-sources`. A request accepts `label`, `think-time`, `follow-redirects`, `params`, `assert-jsonpath` and `extract-jsonpath`. A `timeout` on one request is not accepted.

## Reuse connections per virtual user

Generated scenarios use one HTTP session per virtual user. The connection pool lasts across requests and iterations and closes when the user stops. Cookies clear before every request by default. To keep a login cookie across requests and iterations for the same user, set `storeCookie: true`.

```yaml
execution:
  - executor: apiritif
    scenario: account
    concurrency: 2
    iterations: 3
scenarios:
  account:
    storeCookie: true
    requests:
      - https://example.test/login
      - https://example.test/account
```

Replace the example endpoints with your own. This sends twelve requests across six iterations if every check succeeds. Each user has a separate cookie jar. A server may close a connection at any time.

Set `MAXOPERF_APIRITIF_SESSION_REUSE=0` to diagnose implicit connection reuse. Explicit cookie storage still needs a session. The generated worker queues case status, timing, name and error message without the request and response trees. The separate evidence channel can still retain failed exchanges. Authored Python scripts manage their own sessions.

## Check a response

Each generated request can include an assertion list. A string is a Python regular expression applied to the body. For literal text or a negated check, use a mapping.

```yaml
requests:
  - url: https://example.test/removed
    assert:
      - {subject: http-code, contains: 404, regexp: false}
      - {contains: "Listing removed", regexp: false}
      - {contains: "debug dump", not: true}
```

A positive status expectation can accept an expected error response. With only body or negated checks, HTTP errors still fail. To require an HTTP success even when checking a status, set `autoAssertOk: true` on the scenario. Set `autoAssertOk: false` to rely on your own checks for every request. With that setting a 500 response can pass if no check rejects it. The spellings `auto-assert-ok` and `store-cookie` also work. Choose one spelling per option.

The worker validates patterns before sending requests. A mismatch stops the rest of the iteration.

## Failed HTTP exchanges

On POSIX, the Apiritif adapter can record HTTP 400 and higher responses and transport failures from the worker’s Python requests session. This works for generated requests and authored pytest scripts. It records the original Apiritif address across redirects. Direct requests calls use the prepared URL. A transport failure has no HTTP status. The native case or iteration report supplies the verdict, including an assertion failure on HTTP 200. A request can produce transport evidence inside a passing test case.

The hook reads only cached response bytes. An unread stream remains available to the caller. A private pipe delivers observations to the ordinary evidence store, which applies redaction and byte and sampling limits. With `settings.captureErrorBodies: false`, the worker starts without the capture plugin or pipe. The Windows worker currently reports transport evidence unavailable.

For a generated journey using private runtime variables, an exchange retains its owning case, method, status and observation time. The address, headers, payloads and native failure text are withheld because a runtime value can appear in any of them.
