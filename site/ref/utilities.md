# Converter commands

MiniPerf installs three standalone commands alongside `miniperf`. Each reads one local file and writes a workload configuration with `execution` and `scenarios`. Conversion sends no test traffic. Inspect the generated requests, schedule and warnings before running anything.

## Choose a command

| Command | Input | Default output | What to check first |
| --- | --- | --- | --- |
| `jmx2yaml books.jmx` | JMeter XML test plan | `books.jmx.yaml` | Thread groups, scheduling, controllers and external CSV files |
| `soapui2yaml shop.xml` | SoapUI project XML | `shop.xml.yaml` | Interface requests, case names, assertions and scripts |
| `swagger2yaml api.json` | Swagger 2.0 JSON or YAML | `api.json.yaml` | Host, interpolated parameters, credentials and missing bodies |

Run each executable directly. With a local npm install, the executables are under `node_modules/.bin/`. Use UTF-8 files up to 16 MiB. Both XML readers reject malformed XML, DTDs and entity declarations. All paths are relative to the shell’s current directory unless absolute.

## Shared options and aliases

| Short | Long | Effect |
| --- | --- | --- |
| `-h` | `--help` | Print usage and all options for that converter, then exit. |
| `-o FILE` | `--out FILE` | Write to this path. By default the converter appends `.yaml` or `.json` to the full input filename. |
| `-j` | `--json` | Write indented JSON. Without this flag the content is YAML, even if the chosen filename ends in `.json`. |
| `-q` | `--quiet` | Suppress progress and success messages on the terminal. Warnings and errors remain visible. |
| `-v` | `--verbose` | Report the source path before reading it. |
| `-l FILE` | `--log FILE` | Append progress, success, warnings and conversion errors to a log, including messages suppressed by quiet mode. |

Options can precede or follow the input. Group short switches, attach a short option’s value or use `--out=FILE`. A short option that takes a value consumes the rest of its group. Repeated value options use the last value. Unique long prefixes work, but full names are safer in automation.

```sh
# Quiet JSON conversion with a separate log and an explicit destination.
swagger2yaml -qj -oitems.json --log=convert.log api.yaml

# End option parsing before a filename that begins with a hyphen.
soapui2yaml -o reviewed.yaml -- -export.xml
```

Only the first positional filename is read. Additional filenames are ignored. Use a separate invocation for each file. A single `-` is a literal filename. The converters read and write files directly, so shell redirection captures diagnostics rather than the generated document.

**Choose fresh, distinct paths for the source, output, log and any JMX dump.** Output and dump files are overwritten without confirmation. Create parent directories first. New files request owner-only read and write permissions on POSIX. Replacing an existing file can preserve its previous permissions.

## Exit codes and diagnostics

| Exit | Meaning | Where to look |
| --- | --- | --- |
| `0` | Conversion finished, possibly with omissions. Help and missing input also return zero. | Standard output reports the destination unless quiet. With no input, it prints usage only. |
| `1` | File access, input size, parsing, conversion or write failure | Standard output contains `Error:` and the reason. Check the log if available. |
| `2` | Unknown or ambiguous option, missing option value or value attached to a switch | Standard error contains usage and the argument error. |

Warnings go to standard error even with `-q`. Identical warnings appear once per invocation. In CI, check the exit code, the existence of a fresh output file and the expected scenarios. A pre-existing file can survive a failed conversion.

The exporter replaces nonempty strings under keys ending in `password`, `secret` or `token`, ignoring case, with `********`. This includes variable placeholders. Check the generated bindings before execution. Other fields, embedded URLs, request bodies, scripts, logs and JMX dumps can still contain sensitive data. Keep them private.

## jmx2yaml

```sh
# From the examples checkout, keep the generated file beside items.csv.
jmx2yaml examples/engines/load-lab/books.jmx -o examples/engines/load-lab/books-converted.yaml

# Preserve a separate source copy while producing JSON.
jmx2yaml -j -d original.jmx -o reviewed.json visits.jmx
```

| Short | Long | Effect |
| --- | --- | --- |
| `-d FILE` | `--dump-jmx FILE` | Write the original, unmasked JMX text after conversion and before writing the generated configuration. A later output failure can leave this copy behind. |

Each enabled standard thread group produces a named scenario and execution entry. The Books example produces this execution block. Its scenario also contains a GET labeled `Find book` and a relative reference to `items.csv`. The converter leaves the CSV in place.

```yaml
# Generated execution excerpt from books.jmx.
execution:
  - scenario: Reader
    concurrency: 1
    iterations: 2
    ramp-up: 0s  # The source explicitly sets zero ramp time.
```

| JMX input | Output and limits |
| --- | --- |
| Thread count and thread-group loops | Numeric values become `concurrency` and `iterations`. Missing values default to one. Unsupported values, including a thread-group loop count of `-1`, warn and fall back to one. |
| Ramp and scheduler | A missing ramp or a value of one produces `60s`. For an enabled scheduler with numeric duration, `hold-for` subtracts the source ramp, except that the one-second default subtracts zero. Check both times before replay. |
| HTTP samplers | The URL includes the sampler’s scheme when a domain is present. GET is the default. Check the label, redirects and request headers. A raw body takes one argument. |
| Form fields | Named HTTP arguments become a `body` mapping. Conversion rejects empty or duplicate names, numeric keys that would reorder fields, and nonstandard argument encoding. |
| File POST | A single unnamed file with no per-file MIME type becomes `body-file`. Conversion records the path only. Check it from the output project and set the request’s `Content-Type` header. Conversion rejects multipart uploads, files combined with form fields and paths containing JMeter expressions. |
| HTTP defaults and managers | Plan-level defaults, headers and data sources can carry into thread scenarios. Cookie, cache and DNS managers become `store-cookie`, `store-cache` and `use-dns-cache-mgr`. Review custom policies separately. |
| CSV Data Set | Path, delimiter, quoting, variable names and recycle or stop-thread behavior. Check relative paths if the output moves. |
| Controllers | If, While, Loop, Transaction, Once Only and ForEach preserve nested requests. A nested Loop count of `-1` becomes `forever`. Generic controllers contribute their children in order. |
| Assertions | Body, response headers and HTTP code support Contains, Matches, Substring and Equals, including negation. Matches and Equals use `whole: true`. Substring and Equals use `regexp: false`. Unsupported combinations fail conversion. A duration assertion becomes a request timeout, which can interrupt a slow request. |
| Extractors | Regex, JSONPath, XPath, boundary and CSS retain match numbers and supported scopes. If a variable source is missing, the converter warns and drops the scope. Incomplete CSS definitions are skipped with a warning. Unknown scopes fail conversion. |

A JSON extractor with several semicolon-separated variable names and paths becomes one `extract-jsonpath` entry per variable. Check that the names and paths pair up. Missing trailing match numbers default to zero. Extra or invalid match numbers stop conversion. For boundary extractors, native `BoundaryExtractor` default and match properties take priority over legacy `RegexExtractor` properties. See the [JMeter workload examples](ref-workload.html#jmeter-forms-and-file-uploads).

**Review every omitted group and controller.** Stepping and Ultimate thread groups lose their entire workload. Conversion fails if no supported groups remain. Duplicate group names leave two execution entries pointing to the last scenario with that name.

Critical Section, Include, Interleave, Module, Random, Random Order, Recording, Runtime, Switch and Throughput wrappers lose their control behavior. Their embedded children are visited in order. This can turn a choice into several requests. Debug samplers and many listeners are omitted with warnings. Unsupported sampler properties, unknown sampler children and nested managers can fail conversion. Keep the original JMX when its plugins or controller semantics are essential.

## Run a SoapUI case locally

Review the XML and any embedded scripts before running a project. Save this file beside `shop.xml` as `find.yaml`, then run `miniperf find.yaml`.

```yaml
execution:
  - executor: k6
    scenario: catalog
    iterations: 1  # Use this schedule for the selected HTTP case.
scenarios:
  catalog:
    script: shop.xml
    testCase: Find book  # Exact case name. test-case is also accepted.
```

Omit the selector to run the project interface. Local execution stops before traffic if an explicit case is missing or ambiguous, the selected request list is empty or conversion reports omissions. Use the converter below to inspect those warnings. Choose an executor that supports the converted steps, including JMeter for Groovy.

## soapui2yaml

```sh
# Quote the exact case name, including spaces.
soapui2yaml shop.xml --test-case "Find book" --out find.yaml
soapui2yaml -t "Find book" -j -o find.json shop.xml
```

| Short | Long | Effect |
| --- | --- | --- |
| `-t NAME` | `--test-case NAME` | Keep every nonempty case whose name matches exactly across all suites. The project interface scenario always remains. |

A project named `Shop` with a suite named `Catalog` and a case named `Find book` can produce both `Shop` and `Catalog-Find book`. **A missing case still returns success** with the interface scenario alone. Check the scenario list before replay. Filtering happens after case parsing, so an invalid unselected case can still cause an error.

| SoapUI input | Output and limits |
| --- | --- |
| Project interfaces | One project scenario with one user, one iteration and a ten-second hold. Check the first endpoint and resource paths, especially for nested resources. The request list may be empty. |
| Test cases | Each retained case adds a `suite-case` scenario with one user by default. The first load test supplies numeric `threadCount` and `testLimit` as concurrency and hold time. |
| HTTP and REST | Request labels, endpoints, headers and supported bodies. HTTP parameters replace a raw body. REST parameters fill matching path tokens and remaining parameters become a body mapping. |
| SOAP | POST with an XML content type and optional request body. Missing operation endpoints and SOAP request assertions produce omission warnings. |
| Properties and transfers | Project, suite and case variables use the prefixes `#Project#`, `#TestSuite#` and `#TestCase#`. A response transfer into a properties step can become an XPath or JSONPath extractor with default `NOT_FOUND`. |
| Assertions | HTTP and REST Simple Contains and Simple NotContains checks become body assertions with the configured regex setting. Unsupported checks and transfers produce warnings. |
| Groovy | A nonempty script becomes a zero-duration pause on the current thread with a Groovy JSR223 script. Conversion preserves the script for later execution. Review it before granting a runner access. |

## swagger2yaml

```sh
# Make a separate scenario for each resolved path.
swagger2yaml api.yaml --parameter-interpolation=variables --scenarios-from-paths -o routes.yaml
```

Use a Swagger 2.0 document with a `paths` mapping. In YAML, quote the version string as `swagger: "2.0"`. The converter also accepts `openapi: "2.0"` when `swagger` is absent. OpenAPI 3 documents fail conversion.

| Long option | Effect |
| --- | --- |
| `--parameter-interpolation MODE` | Choose `values`, `variables` or `none`. The default is `values`. |
| `--scenarios-from-paths` | Group operations by interpolated path. Each resulting scenario gets its own execution entry. |

Neither option has a short alias. For the path `/items/{id}` with an integer path parameter and a required string query parameter named `q`, inspect the generated request URL.

| Mode | Generated URL | Other values |
| --- | --- | --- |
| `values` | `/items/1?q=some_string` | Numbers and integers use 1, strings use `some_string`, booleans use true and arrays use `[1, 2, 3]`. Unsupported parameter types can fail conversion. |
| `variables` | `/items/${id}?q=%24%7Bq%7D` | Named placeholders appear in the path, headers and form fields. Query placeholders are URL-encoded. Verify the outgoing query before replay. |
| `none` | `/items/{id}?q=None` | Path tokens remain literal. Required header and form values become null. Replace them before execution. |

A misspelled mode currently behaves like `none`. Check the spelling in automation. Required body schemas do not generate example payloads. In `variables` mode the body becomes `${body}`. Other modes omit it with a warning.

| Input | Generated behavior |
| --- | --- |
| Title and load | By default the scenario name uses the API title with spaces replaced by hyphens, falling back to `Swagger`. Each execution starts with concurrency one and a one-minute hold. Review the total load when splitting paths. |
| Destination | `settings.env` supplies `default-address` from the first scheme and host, plus `default-path` when a base path exists. The default scheme is HTTP. A missing host produces a warning and the placeholder `HOST`. |
| Operations | GET, PUT, POST, DELETE, OPTIONS, HEAD and PATCH are processed in that order within a path. GET uses the implicit method. `operationId` becomes the label. Distinct paths that resolve to the same URL can replace earlier operations with a warning. |
| Parameters | Path parameters affect interpolation. Only required query, header, form and body parameters are emitted. Method overrides match both location and name. Header names compare case-insensitively. |
| References | Chained local parameter references are supported. Missing, malformed, cyclic and external references fail without fetching external files. |
| Authentication | Only the first security requirement object is read. Basic authentication and supported API keys use placeholders. Global header keys become scenario headers. Query keys go into the request body mapping. Operation-level header keys and unsupported schemes such as OAuth2 can be omitted. Verify the effective authorization for each endpoint. |

## What each converter reads

`jmx2yaml`, `soapui2yaml`, and `swagger2yaml` read a local source and write a miniperf configuration. With no input they print usage. Use `-o` to choose an output path, `-j` for JSON (YAML is the default), `-q` to suppress the success message, `-v` for progress, and `-l` to append messages to a log. Grouped short flags such as `-qj`, attached output paths such as `-oout.json`, and `--` before an input beginning with a hyphen are supported. The default output is the input filename followed by `.yaml` or `.json`. Conversion errors return 1; invalid command options return 2. A conversion does not execute the generated configuration.

Each format supports the following features.

- `jmx2yaml` handles thread groups with HTTP samplers, conditional, loop, while, transaction, once and foreach controllers, raw and form bodies, response and duration assertions, header and cache managers, and common extractors. `-d` writes a copy of the input JMX, replacing an existing dump. The converter reports omitted sampler and listener features, incomplete extractors and nondefault extractor scopes on stderr; those omissions can change the test. Other controllers, sampler children and complex sampler properties may require manual migration. The reference maps a duration assertion to a request timeout; check the resulting behavior for your test.
- `soapui2yaml` reads REST and SOAP interfaces, nested resources, named test cases, HTTP/REST/SOAP requests, request headers, properties, and simple response assertions. `-t NAME` keeps the project interface scenario and every matching test case across suites. Response transfers targeting a properties step become XPath or JSONPath extractors. A Groovy step becomes a pause action with a JSR223 script. Conversion preserves its text without running it. Warnings identify unsupported assertions and transfers. Running a generated script or extractor requires executor support for that feature.
- `swagger2yaml` reads Swagger 2.0 JSON or YAML, including the version string `"2.0"` under `openapi`. An OpenAPI 3 document produces a version error. `--parameter-interpolation` defaults to `values`. Choose `variables` for named placeholders or `none` for uninterpolated paths. `--scenarios-from-paths` creates a scenario for each interpolated path. The converter follows chained local parameter references. External, missing and cyclic references fail offline. An operation overrides the matching path parameter only for that method. Header names are case insensitive. Query, path and header parameters with the same name stay separate. It emits required query parameters, form data, and headers with their declared types. Required body schemas need a supplied payload. In variables mode the generated body is `${body}`. Basic and API-key authentication use placeholders. Warnings identify omitted security definitions such as OAuth2.

For compatibility, the CLI replaces nonempty string values under keys ending in `password`, `secret`, or `token` with `********` in exported configurations. This applies to placeholders too. Supply the intended runtime values when running the result.

## Run a converted HTTP thread group

<!-- file: visits.yml -->
```yaml
# Example of converter output. Yours follows your JMX file.
scenarios:
  Visitor:
    requests:
      - url: http://127.0.0.1:8787/
        method: GET
        label: Visit
execution:
  - scenario: Visitor
    concurrency: 1
    iterations: 2
```

```sh
jmx2yaml visits.jmx -o visits.yml
# Review the target URLs, generated requests, and any conversion warnings first.
miniperf -n visits.yml -o settings.default-executor=jmeter
```

For generated JMeter requests, use whole seconds for `ramp-up` and `hold-for`. Two users with a four-second ramp start roughly two seconds apart. With `iterations: 3` and no hold, each user completes three iterations. With a hold, the scheduler stops the group after the ramp plus the hold, even if an iteration limit remains. A positive ramp alone runs repeated iterations for the ramp duration. With both times zero and no iteration count, each user runs once.

Generated JMeter plans run `jsr223` scripts from a scenario, a request or a thread action, with `language` (default `groovy`), `script-text` or `script-file`, `parameters`, `execute: before` or `after`, and `compile-cache`. A request URL that starts with a variable, such as `${url}?page=1`, needs no `default-address`; JMeter resolves it when the request runs.

The converter writes three boolean settings on each scenario. Enable `store-cookie` to retain each thread’s cookies across iterations, `store-cache` to honor cache expiry within an iteration, and `use-dns-cache-mgr` to use JMeter’s DNS manager. Set these on the top-level HTTP scenario. Included scenarios share its managers. The flags preserve manager presence only. Check custom cookies, cache policies and DNS servers separately.

## JMX conversion warnings

A Stepping Thread Group or Ultimate Thread Group contributes no requests or execution entry to the converted configuration. If the plan also has ordinary thread groups, conversion succeeds for those groups and prints a warning naming each omitted group type. A plan containing only unsupported thread groups fails.

The converter processes children of unsupported control-flow wrappers such as Interleave, Random, Switch, Throughput, Runtime and Critical Section in file order. It warns that the generated requests omit the wrapper’s scheduling, selection or synchronization behavior. When two ordinary groups share a name, both execution entries refer to the last group’s request list. The warning identifies the duplicate name.

Inspect stderr even with `-q`. To preserve plugin scheduling or controller behavior, run the original JMX with the required JMeter plugins.

Review generated requests before running them. Complex security schemes, scripting, schema generation, custom controllers and extraction rules require manual migration. Basic and header API-key security use placeholders that must be replaced with suitable credentials. XML inputs with DTD or entity declarations are rejected.

## JMX elements

- A disabled element is ignored together with everything below it.
- Constant timers become request `think-time`. JMeter scoping applies: every timer on the plan, thread group, controller and sampler levels that covers a request is added up. A delay written as an expression is omitted with a warning.
- Response, duration, JSONPath and XPath assertions and extractors apply to every sampler in their scope. JSONPath and XPath assertions become `assert-jsonpath` and `assert-xpath`, which the generated JMeter executor runs.
- Test Plan variables and User Defined Variables become `variables` on every scenario. As in JMeter, a later definition wins wherever it sits, and a value can use the variables defined above it. The generated JMeter plan keeps their order.
- A Concurrency Thread Group becomes an execution entry with its target, ramp-up, steps, hold and iterations. A blank hold is zero.
- A thread group load setting written as `${__P(name,default)}` converts to the default, with a warning. Other expressions are replaced by the value named in the warning, or left out.
- Authorization managers and JSR223, BeanShell and BSF pre- and post-processors are omitted with a warning. Add the credentials or the request change yourself.
- As in the reference converter, these no longer stop a conversion: a CSV data set placed under a sampler becomes a scenario data source; a Variable Throughput Timer under a sampler is omitted with a warning; an extractor without a variable name, expression or delimiters is omitted with a warning; a blank match number means 0; a duplicate extractor name keeps the last one; a Set Variables action becomes `set-variables`; a WorkBench is ignored; a sampler connect timeout becomes the request `timeout`; multipart encoding is omitted with a warning.
- A GET argument that is not URL-encoded (or has no `=`) is appended to the URL as written. For other methods it is still refused, as are duplicate form argument names and file uploads mixed with form arguments.

## Review before execution

Compare generated scenario names and request counts with the source. Check every destination, method, data file, script, assertion and credential binding. Then check concurrency, iterations and hold time together. If a converter omitted behavior that matters to the test, restore it or keep the source workload.

For an approved loopback target, start the Books fixture in a separate terminal with `node examples/engines/load-lab/server.mjs`. The following command **starts traffic** using the reviewed JMX conversion from above. Here `-o` belongs to the MiniPerf runner and sets a configuration override.

<!-- file: books-converted.yaml -->
```yaml
# What jmx2yaml wrote from books.jmx.
scenarios:
  Reader:
    requests:
      - url: http://127.0.0.1:8787/?item=${item}
        method: GET
        label: Find book
        follow-redirects: true
    store-cookie: false
    store-cache: false
    use-dns-cache-mgr: false
    data-sources:
      - path: items.csv
        delimiter: ","
        quoted: false
        loop: false
execution:
  - scenario: Reader
    concurrency: 1
    iterations: 2
    ramp-up: 0s
```

```sh
miniperf -n examples/engines/load-lab/books-converted.yaml -o settings.default-executor=jmeter
```

Expect one reader and two lookups, first atlas and then novel. Confirm the request order in the server log and compare the run results with the original JMX.
