# Generated Gatling simulations

Use `executor: gatling` with a `requests` list to run an HTTP journey without writing Java. Miniperf generates a private Maven project, compiles it, launches Gatling and reads its binary simulation log. For an existing Java simulation under `src/test/java`, set `scenario.script` to its path and define the workload in the simulation.

```yaml
execution:
  - executor: gatling
    scenario: catalog
    concurrency: 2
    iterations: 3
scenarios:
  catalog:
    default-address: http://127.0.0.1:8080
    headers:
      Accept: application/json
    requests:
      - url: /items
        label: list items
        assert:
          - subject: http-code
            contains: 200
      - url: /orders
        label: submit order
        method: POST
        headers:
          Content-Type: application/json
        body:
          item: pencil
        assert:
          - contains: accepted
reporting:
  - module: passfail
    criteria:
      - 'fail>5%, continue as failed'
```

With a listening target, `miniperf -n catalog.yml` runs the two requests in order three times for each of two users. A repeated request can be served by Gatling's HTTP cache when the response permits caching. Set `store-cache: false` on the scenario to disable it.

## Maven and Java

The generated POM pins Gatling 3.13.5 and gatling-maven-plugin 4.16.1. Use a Java installation and a populated Maven repository, such as the official Gatling 3.13.5 Maven bundle’s repository and a compatible JDK. The local qualification used Linux x64, OpenJDK 21 and bundled Maven 3.9.9.

The runner invokes Maven in offline mode. For `loadSource: yaml`, set absolute paths in `MINIPERF_GATLING_PATH`, `MINIPERF_GATLING_MAVEN_REPOSITORY` and `MINIPERF_GATLING_JAVA_HOME`. Keep module settings at their defaults.

For the local generator without `loadSource`, MiniPerf uses `modules.gatling.path`, then `MINIPERF_GATLING_PATH`, then a project-local `mvnw`. Generated, JAR and standalone source runs also accept `mvn` on PATH when the project has no wrapper. Point `path` at a ready-to-run Maven executable or bootstrapped wrapper. Set `modules.gatling.java-home` and `modules.gatling.maven-repository` for installations outside the normal Java and Maven locations. Their environment equivalents are `MINIPERF_GATLING_JAVA_HOME` and `MINIPERF_GATLING_MAVEN_REPOSITORY`.

Each generated run compiles under its own temporary directory, removed after finalization. The artifact directory retains the native stdout, stderr and binary results. The user's project POM and sources are separate from the compilation.

## Run a portable request list

Portable requests send a `Referer` only when you provide one. This keeps values such as CSV parameters from a previous URL out of the next request. To model navigation, set a specific public URL in the request headers.

Set `loadSource: yaml` on a Gatling execution for a flat HTTP list. Save `search.yaml` beside [items.csv](../examples/engines/load-lab/items.csv). Start `node examples/engines/load-lab/server.mjs` from the repository root and run `miniperf -n search.yaml` from the directory containing both files.

```yaml
execution:
  - executor: gatling
    scenario: books
    loadSource: yaml # Generate the portable list.
    concurrency: 2
    iterations: 1
scenarios:
  books:
    defaultAddress: http://127.0.0.1:8787
    dataSources: [items.csv]
    requests:
      - /?q=${csv.item}
      - /?item=${csv.item} # Both requests use the same row.
```

Check the server for four GETs. Each book appears once under `q` and once under `item`. Use raw public values. MiniPerf encodes the cell and inserts it as the whole query value. For a fixed URL, remove `dataSources` and replace both placeholders with literal titles.

To measure throughput, replace `iterations: 1` with `rampUp: 1s` and `holdFor: 3s`. Gatling starts both users over one second. They share a four-second deadline, so later users run for less time. Gatling waits for the last active requests to finish. A final iteration can stop between the two GETs.

Review the files with `miniperf project pack search.yaml --json`. See [frozen review and worker offsets](../site/guides/pack-requests.md#package-generated-gatling-requests) before sharing.

The options below apply when you omit `loadSource`. Use this local mode for Gatling expressions such as `#{item}`, custom feeders, checks and throughput limits. The portable list uses a smaller set of request fields and disables failed-exchange capture.

## Request and load options

| Input | Behavior |
| --- | --- |
| String URL or `url`, `method`, `label` | HTTP and HTTPS. GET is the default. The fallback label is the authored URL. Relative paths append to `default-address`. |
| `headers`, `body` | Scenario and request headers merge case-insensitively. A request can send text, a JSON value under an application/json content type, or a mapping of simple form fields. |
| `assert` | Each entry checks a response body substring or regular expression, or an exact `http-code`. Body checks treat numeric expectations as text. `contains` accepts a single expectation or a list. `not: true` negates each check. A status check still compares the literal HTTP code when `regexp: true` is present. |
| `follow-redirects`, `think-time` | Request settings override scenario defaults. A fixed think time follows the request. The shared `uniform(a,b)`, `gaussian(a,b)` and `poisson(a,b)` forms use the first duration, truncated to seconds, as in the pinned generator. For example, `uniform(1500ms, 90s)` pauses one second. Gatling's native throttling rules apply when throughput is enabled. |
| `retrieve-resources` | On the execution scenario, `true` enables Gatling’s HTML resource inference. An omitted or empty `retrieve-resources-regex` retrieves all inferred assets. When retrieval is disabled, that filter has no effect. |
| `timeout`, `store-cache` | Scenario-wide per-request timeout and native HTTP cache control. |
| `concurrency`, `iterations` | One virtual user and one iteration by default. Each user repeats the full chain. With a time cap and no positive iteration count, users repeat until the cap. |
| `ramp-up`, `hold-for`, `throughput` | Gatling injects users over the ramp or starts them together. The maximum runtime is ramp plus hold. A positive integer throughput caps requests per second and requires a time cap. |

## Use a UTF-8 body file

The pinned Python Gatling generator accepts `body-file` and uses only the inline `body` value when it builds the HTTP request. With no inline body, it sends an empty request body. Miniperf follows this behavior by default, including when a file is missing or a URL would return 404.

To use file contents as the request payload, enable the miniperf extension in the Gatling module.

```yaml
# part of a file
modules:
  gatling:
    miniperf-read-body-files: true
scenarios:
  checkout:
    default-address: http://127.0.0.1:8080
    requests:
      - url: /checkout
        method: POST
        headers:
          Content-Type: application/json
        body-file: checkout.json
```

With this option, a nonempty inline body takes precedence. An empty string, zero, false, an empty list or an empty mapping lets `body-file` supply the payload. A local absolute path is used directly. A relative name is searched in the process working directory, the project directory and the directories of the supplied configuration files, in order. `~/` refers to the current user's home directory.

An explicit HTTP or HTTPS URL downloads a text template during preparation. The runner stages the UTF-8 text in its private Maven project and converts CRLF and CR to LF. A byte-order mark is preserved. Gatling applies recognized session references, such as a prior response capture, when it sends a request. Missing files, invalid UTF-8 and HTTP download errors stop preparation. The result stream counts measured Gatling exchanges. Template acquisition happens before the load and contributes no KPI sample.

## Feed each iteration from CSV

Place a UTF-8 data file next to the scenario, with a header row and one record per set of values. For example, `stock.csv` can contain:

```csv
sku,department
blue,writing
green,drawing
```

```yaml
execution:
  - executor: gatling
    scenario: stock
    concurrency: 1
    iterations: 3
scenarios:
  stock:
    default-address: http://127.0.0.1:8080
    data-sources:
      - path: stock.csv
        loop: true
    requests:
      - set-variables:
          action: reserve
      - url: /stock/${sku}?action=#{action}
        label: stock ${sku}
        headers:
          X-Department: ${department}
```

This example requests blue, green and blue again. Gatling takes one record from each source at the start of each iteration. All requests in that iteration use the same session values. Each source defaults to circular consumption. With `loop: false`, its queue is shared by the virtual users and exhaustion stops the native run with a failing exit.

A string entry such as `- stock.csv` uses comma separation. A mapping accepts `path`, `delimiter` and `loop`. A project-relative or absolute path must identify a local regular file. A delimiter is a single character, with `tab` and `\t` accepted for tab-separated files. Referenced columns use simple names such as `item_id`. Other headers can remain in the file unused. The header record can occupy up to 64 KiB. The loader snapshots each file in the private Maven project and checks its header. A short row can omit an unused trailing column. A request using an absent column stops the run before that request is sent. Earlier completed requests retain their measurements. Quoted cells can contain delimiters, doubled quotes and newlines.

Use `${name}` or Gatling’s `#{name}` for a simple feeder column, preceding `set-variables` string assignment, or saved response value. Values can appear in URL paths and queries, labels, header values, raw string bodies, serialized JSON values, form values and body checks. Configuration-level `settings.env` expansion happens before scenario generation; use `#{name}` for a session key that also occurs there. URL origins, methods, header names and HTTP-code checks remain static. In a structured JSON body, Gatling substitutes session values after serialization. A value with quotes or newlines must already be escaped for its position in that JSON text.

## Correlate requests across scenarios

A successful response extractor saves a string in the current virtual user's session. Later requests in an included scenario or back in the calling scenario can use that value.

```yaml
execution:
  - executor: gatling
    scenario: catalog
    iterations: 1
scenarios:
  catalog:
    default-address: http://127.0.0.1:8080
    requests:
      - url: /order
        extract-jsonpath:
          order_id:
            jsonpath: order.id
            default: unassigned
      - include-scenario: receipt
      - url: /orders/${order_id}/audit
        headers:
          X-Channel: ${channel}
  receipt:
    requests:
      - set-variables:
          channel: email
      - url: /orders/${order_id}/receipt?channel=${channel}
```

The included scenario reads the captured `order_id` and sets `channel` to `email`. The caller then sends `X-Channel: email` on its audit request. Each assignment takes effect where it appears and replaces any previous value for that virtual user. Returning from an include keeps the new value. The assignment itself sends no request.

Use simple variable names and literal strings in `set-variables`. Put dynamic references in the requests that consume the values. Assignments inside includes are a MiniPerf extension. For compatibility with the pinned Python generator for Scala, move the assignment into the caller immediately before the include in this example.

| Request field | Selector | Saved string |
| --- | --- | --- |
| `extract-jsonpath` | `jsonpath: order.id` | Gatling evaluates a JMESPath expression and extracts a string. A JSONPath root such as `$.order.id` is invalid here. |
| `extract-regexp` | `regexp: 'pin=(.+?)!'` | The first capture of the first match. The reference accepts `match-no` and `template` without changing that selection. |
| `extract-xpath` | `xpath: /stock/sku/text()` | First matching XML value. |
| `extract-css-jquery` | `expression: '.item'` | Text of the first matching HTML element. |

Each extractor accepts a nonempty string `default` for a missing match. With an empty or omitted default, a missing match fails the native check. A later request that needs the absent value fails expression resolution. Subsequent independent requests still run. The generated Java adapter also accepts a selector string directly and passes regex syntax to Gatling. The pinned Scala generator escapes parts of authored regex syntax when it writes source. Use a simple capture such as the one above when sharing a scenario between runners.

`include-scenario` expands each named request list in order, and nested includes share the virtual user's current session. A child can specify its own `default-address`. With no address, the first included scenario inherits the execution scenario's address. Deeper includes fall back to that first included scenario's effective address. Protocol headers, feed data, caching and resource inference come from the execution scenario. A request can override headers. The owning scenario supplies its default think time and redirect behavior. Unknown and recursive includes stop preparation.

### Generated scenario limits

| Input | Observed behavior |
| --- | --- |
| Enabled `retrieve-resources` with a nonempty `retrieve-resources-regex` | Both pinned Python generators emit `BlackList` and `WhiteList`. Gatling 3.13.5 fails to compile those names. Miniperf reports the incompatible option before sending a request. |
| `assert` with `subject: headers` | The Python generator omits the request's entire assertion list. Miniperf reports that subject as unsupported during preparation. |
| `if`, `once`, `loop`, `while`, `foreach`, `transaction`, `action`, `setup`, `teardown` | The Python request parser recognizes them. The Gatling generator fails while looking up an included scenario for those blocks. |
| Request `body-file` | The pinned Gatling compiler leaves the file unread. The explicit `modules.gatling.miniperf-read-body-files` extension stages text files for generated requests. |
| Scenario or request `keepalive`, per-request `timeout` | The pinned script builder emits no connection or timeout change for these inputs. Miniperf accepts the scenario-wide timeout option. |
| Session expressions and extractor modifiers | Generated interpolation accepts simple names. Arbitrary Gatling expression functions, feeder transforms, CSS attribute capture, XPath namespace maps and non-first regex captures fall outside the generated grammar. Use an authored native simulation for these cases. |

## Results

For `loadSource: yaml`, inspect the request tier with `miniperf inspect ARTIFACT_DIRECTORY --tier=request --plain`. For fixed runs, expect one measurement per label per scheduled iteration. For timed runs, compare completed request counts and elapsed time.

With `loadSource` omitted, each HTTP request record in a generated request list contributes one transaction with its native completion timestamp, duration, label and verdict. This makes request failures visible to transaction-based pass/fail criteria. A generated check name identifies authored assertion failures. The pinned native default status check identifies HTTP-code failures and their observed code. Other KO reasons remain observed failures with an unknown class. The log carries overall elapsed time and the first native failure message. It supplies no failed-exchange body or separate connection/first-byte timing. Raw Java simulations continue to report the native request tier.

## Run a JAR compiled against Gatling 3.9.5

If a compiled simulation reports a Gatling `NoSuchMethodError`, check the version in the project's build file. A simulation compiled against 3.9.5 can load on 3.13.5 and still fail when it constructs a scenario. For a trusted 3.9.5 JAR, unpack the Gatling 3.9.5 distribution, install JDK 21 and point MiniPerf at both.

```yaml
modules:
  gatling:
    version: "3.9.5"
    path: /opt/gatling-charts-highcharts-bundle-3.9.5
    javaHome: /opt/jdk-21
execution:
  - executor: gatling
    scenario: checkout
scenarios:
  checkout:
    script: compiled/catalog.jar
    simulation: catalog.Checkout
    additionalClasspath: [shared-libraries]
```

Run `miniperf -n suite.yml`. The simulation defines its own destinations and load. Inspect them before running. Omit `simulation` if the input JAR contains exactly one concrete simulation. Both `java-home` and `additional-classpath` are also accepted. Use only one spelling per option.

MiniPerf stages the input and dependency JARs in a private directory. The JDK runs a small Java source launcher against the distribution libraries and writes a 3.9.5 text log. The native reader keeps grouped requests, timestamps and failure messages. Review the Gatling artifact directory for stdout, stderr and the native log. This path requires no Maven repository. It accepts compiled JARs only. Leave `version` unset for the default 3.13.5 Maven path, including generated HTTP, source trees and current JARs.

## Run a compiled JAR or a source tree

Use `script` for the JAR, Java source directory, Scala source directory, or individual Scala file. `simulation` selects the fully qualified class. When omitted, Gatling selects a single simulation on its assembled classpath. Batch mode reports an error if several simulations qualify.

```yaml
execution:
  - executor: gatling
    scenario: catalog
scenarios:
  catalog:
    script: compiled/catalog.jar
    simulation: catalog.Checkout
    additional-classpath:
      - dependencies/checkout-helpers.jar
modules:
  gatling:
    additional-classpath:
      - shared-libraries
```

The runner combines the scenario and module classpath lists. Each entry is a JAR or a directory containing JARs directly. A private Maven project stages the JARs under separate names, including dependencies with identical filenames. Java resources packaged in each JAR remain available through the class loader. An existing single-file Java scenario under `src/test/java` continues to use its original Maven project and POM.

For source-directory inputs, point `script` at a plain Java or Scala source tree with an optional `resources/` directory, a conventional `src/test/java` or `src/test/scala` directory, or a Maven-layout project containing those directories. The runner compiles the chosen language and copies resources to the test classpath. For a conventional layout it uses `src/test/resources`. Source and resource subtrees must consist of regular files and directories. Use a compiled JAR for mixed-language or custom-build projects. Native simulation inputs retain their own workload schedules and produce request-tier measurements.

### Prepare Scala for offline runs

The Gatling 3.13.5 bundle includes the Scala 2.13.16 runtime. Compiling a Scala source additionally requires `net.alchim31.maven:scala-maven-plugin:4.8.1`, `org.scala-lang:scala-compiler:2.13.16` and their Maven dependencies. A compiled JAR uses the runtime directly.

The repository’s `test/fixtures/gatling-scala-seed` contains a compile-only Maven fixture. Copy the bundle’s Maven repository and this fixture to a private directory. Use a configured Maven installation with access to Maven Central once to prepare that repository. For example, from a checkout:

```sh
seed_dir=$(mktemp -d)
cp -R "$GATLING_BUNDLE/.m2/repository" "$seed_dir/repository"
cp -R test/fixtures/gatling-scala-seed "$seed_dir/seed"
mvn -B -ntp -C "-Dmaven.repo.local=$seed_dir/repository" -f "$seed_dir/seed/pom.xml" test-compile
```

Set `modules.gatling.maven-repository` or `MINIPERF_GATLING_MAVEN_REPOSITORY` to that repository for normal CLI runs. The dedicated native fixture accepts `MINIPERF_GATLING_SCALA_MAVEN_REPOSITORY` to qualify the extra Scala compiler independently. The simulation launch uses Maven offline.

## Failed HTTP exchanges

With default capture enabled and `loadSource` omitted, generated HTTP scenarios install a private Logback appender for Gatling’s failed request dumps. The saved exchange includes the native label, failure message, HTTP status, and headers. A content assertion can fail on a successful HTTP status. Evidence uses the same error key as the measured failure. Request and response text are retained when their encoding and declared byte length can be verified. An unavailable body or duration stays unavailable. KPI counts come from the simulation log.

For local portable tests with `loadSource: yaml` or reviewed HTTP steps, static requests can also retain failed exchanges. Look under the request tier, including for a failed assertion on HTTP 200. If a URL includes a query, the result replaces the query with `?[REDACTED]` and withholds headers and bodies. CSV and correlated plans skip the appender because a response can echo private input. Check the diagnostic before relying on body evidence. Managed Gatling still requires capture to be disabled.

Set `settings.captureErrorBodies: false` to disable the appender. Authored simulations use their existing logging. For generated scenarios, a nonempty `JAVA_OPTS`, an explicit JVM Logback configuration property, or a Logback XML file in the project root or standard Maven resources directories also suppresses injection. A diagnostic identifies that choice.

The asynchronous appender samples under load. It keeps one 20 MB rollover beside the active log in the private temporary Maven project. The reader skips ambiguous dumps and JSON events over 1 MiB. The runner removes the temporary project during cleanup and applies the ordinary evidence redaction and retention limits to published exchanges.


The bundled configuration supplies `gatling.data.file.bufferSize` as 256 bytes. The executor passes this property on the Maven launcher command line. The selected scenario’s `properties` mapping can override the module value. With Gatling 3.13.5 and Maven plugin 4.16.1, the forked JVM observed the native FileDataWriter setting of 8192 bytes for both a 256-byte declaration and a 1024-byte override.

## Run a generated Gatling request list

For a flat list of HTTP requests, choose `executor: gatling`, `loadSource: yaml` and fixed positive `concurrency` and `iterations`. Each user repeats the entire list. An optional adjacent public CSV supplies one row per iteration. See the [local example](#run-a-portable-request-list) and [cloud readiness checks](../site/guides/pack-requests.md#package-generated-gatling-requests). For deterministic API `steps` with extraction, use the export below.
