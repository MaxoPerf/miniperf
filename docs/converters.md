# Configuration converters

`jmx2yaml`, `soapui2yaml`, and `swagger2yaml` read a local source and write a miniperf configuration. With no input they print usage. Use `-o` to choose an output path, `-j` for JSON (YAML is the default), `-q` to suppress the success message, `-v` for progress, and `-l` to append messages to a log. Grouped short flags such as `-qj`, attached output paths such as `-oout.json`, and `--` before an input beginning with a hyphen are supported. The default output is the input filename followed by `.yaml` or `.json`. Conversion errors return 1; invalid command options return 2. A conversion does not execute the generated configuration.

Each format supports the following features.

- `jmx2yaml` handles thread groups with HTTP samplers, conditional, loop, while, transaction, once and foreach controllers, raw and form bodies, response and duration assertions, header and cache managers, and common extractors. `-d` writes a copy of the input JMX, replacing an existing dump. The converter reports omitted sampler and listener features, incomplete extractors and nondefault extractor scopes on stderr; those omissions can change the test. Other controllers, sampler children and complex sampler properties may require manual migration. The reference maps a duration assertion to a request timeout; check the resulting behavior for your test.
- `soapui2yaml` reads REST and SOAP interfaces, nested resources, named test cases, HTTP/REST/SOAP requests, request headers, properties, and simple response assertions. `-t NAME` keeps the project interface scenario and every matching test case across suites. Response transfers targeting a properties step become XPath or JSONPath extractors. A Groovy step becomes a pause action with a JSR223 script. Conversion preserves its text without running it. Warnings identify unsupported assertions and transfers. Running a generated script or extractor requires executor support for that feature.
- `swagger2yaml` reads Swagger 2.0 JSON or YAML, including the version string `"2.0"` under `openapi`. An OpenAPI 3 document produces a version error. `--parameter-interpolation` defaults to `values`. Choose `variables` for named placeholders or `none` for uninterpolated paths. `--scenarios-from-paths` creates a scenario for each interpolated path. The converter follows chained local parameter references. External, missing and cyclic references fail offline. An operation overrides the matching path parameter only for that method. Header names are case insensitive. Query, path and header parameters with the same name stay separate. It emits required query parameters, form data, and headers with their declared types. Required body schemas need a supplied payload. In variables mode the generated body is `${body}`. Basic and API-key authentication use placeholders. Warnings identify omitted security definitions such as OAuth2.

The comparison suite exercised all nine bundled Swagger inputs (eight JSON files and one YAML file) and all eight SoapUI project XML files. Across 60 converter invocations, it checked parsed configuration, exit status, output and log file creation, advertised flags, and routing of usage and errors. The matrix included input and option failures, three interpolation modes, a misspelled mode, per-path output, and matching and missing test-case names. The comparison checks conversion. Executing a generated project is a separate test.

For compatibility, the CLI replaces nonempty string values under keys ending in `password`, `secret`, or `token` with `********` in exported configurations. This applies to placeholders too. Supply the intended runtime values when running the result.

### JMX elements

- A disabled element is ignored together with everything below it.
- Constant timers become request `think-time`. JMeter scoping applies: every timer on the plan, thread group, controller and sampler levels that covers a request is added up. A delay written as an expression is omitted with a warning.
- Response, duration, JSONPath and XPath assertions and extractors apply to every sampler in their scope. JSONPath and XPath assertions become `assert-jsonpath` and `assert-xpath`, which the generated JMeter executor runs.
- Test Plan variables and User Defined Variables become `variables` on every scenario. As in JMeter, a later definition wins wherever it sits, and a value can use the variables defined above it. The generated JMeter plan keeps their order.
- A Concurrency Thread Group becomes an execution entry with its target, ramp-up, steps, hold and iterations. A blank hold is zero.
- A thread group load setting written as `${__P(name,default)}` converts to the default, with a warning. Other expressions are replaced by the value named in the warning, or left out.
- Authorization managers and JSR223, BeanShell and BSF pre- and post-processors are omitted with a warning. Add the credentials or the request change yourself.
- As in the reference converter, these no longer stop a conversion: a CSV data set placed under a sampler becomes a scenario data source; a Variable Throughput Timer under a sampler is omitted with a warning; an extractor without a variable name, expression or delimiters is omitted with a warning; a blank match number means 0; a duplicate extractor name keeps the last one; a Set Variables action becomes `set-variables`; a WorkBench is ignored; a sampler connect timeout becomes the request `timeout`; multipart encoding is omitted with a warning.
- A GET argument that is not URL-encoded (or has no `=`) is appended to the URL as written. For other methods it is still refused, as are duplicate form argument names and file uploads mixed with form arguments.

### JMX conversion warnings

A Stepping Thread Group or Ultimate Thread Group contributes no requests or execution entry to the converted configuration. If the plan also has ordinary thread groups, conversion succeeds for those groups and prints a warning naming each omitted group type. A plan containing only unsupported thread groups fails.

The converter processes children of unsupported control-flow wrappers such as Interleave, Random, Switch, Throughput, Runtime and Critical Section in file order. It warns that the generated requests omit the wrapper’s scheduling, selection or synchronization behavior. When two ordinary groups share a name, both execution entries refer to the last group’s request list. The warning identifies the duplicate name.

Inspect stderr even with `-q`. To preserve plugin scheduling or controller behavior, run the original JMX with the required JMeter plugins.

Review generated requests before running them. Complex security schemes, scripting, schema generation, custom controllers and extraction rules require manual migration. Basic and header API-key security use placeholders that must be replaced with suitable credentials. XML inputs with DTD or entity declarations are rejected.

### Run a converted HTTP thread group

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
