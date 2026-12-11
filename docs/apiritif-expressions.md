# Expressions in generated Apiritif HTTP requests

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

The generated subset accepts absolute HTTP(S) URLs, scenario and request headers, string bodies, JSON objects or arrays with `Content-Type: application/json`, GET query mappings and form mappings. The native worker reports one timed case for each executed iteration. Nested function expressions, response extractors, scriptless ramps and duration-based scheduling are outside this subset.
