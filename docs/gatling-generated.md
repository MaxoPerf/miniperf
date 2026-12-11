# Generate a Gatling HTTP simulation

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

The runner invokes Maven in offline mode. It uses `modules.gatling.path`, then `MINIPERF_GATLING_PATH`, then a project-local `mvnw`. Generated runs also accept `mvn` on PATH when the project has no wrapper. Point `path` at a ready-to-run Maven executable or bootstrapped wrapper. Set `modules.gatling.java-home` and `modules.gatling.maven-repository` for installations outside the normal Java and Maven locations. Their environment equivalents are `MINIPERF_GATLING_JAVA_HOME` and `MINIPERF_GATLING_MAVEN_REPOSITORY`.

Each generated run compiles under its own temporary directory, removed after finalization. The artifact directory retains the native stdout, stderr and binary results. The user's project POM and sources are separate from the compilation.

## Request and load options

| Input | Behavior |
| --- | --- |
| String URL or `url`, `method`, `label` | HTTP and HTTPS. GET is the default. The fallback label is the authored URL. Relative paths append to `default-address`. |
| `headers`, `body` | Scenario and request headers merge case-insensitively. A request can send text, a JSON value under an application/json content type, or a mapping of simple form fields. |
| `assert` | Each entry checks a response body substring or regular expression, or an exact `http-code`. `contains` accepts a single expectation or a list. `not: true` negates each check. |
| `follow-redirects`, `think-time` | Request settings override scenario defaults. A fixed think time follows the request. Gatling's native throttling rules apply when throughput is enabled. |
| `timeout`, `store-cache` | Scenario-wide per-request timeout and native HTTP cache control. |
| `concurrency`, `iterations` | One virtual user and one iteration by default. Each user repeats the full chain. With a time cap and no positive iteration count, users repeat until the cap. |
| `ramp-up`, `hold-for`, `throughput` | Gatling injects users over the ramp or starts them together. The maximum runtime is ramp plus hold. A positive integer throughput caps requests per second and requires a time cap. |

Static HTTP requests are supported. Data feeders, expressions, extractors, included scenarios, header assertions, nested controllers and resource inference require other implementations. Unsupported options fail during preparation. Scala, JAR and multi-module project execution lie outside this generated path.

## Results

Each HTTP request record in a generated simulation contributes one transaction with its native completion timestamp, duration, label and verdict. This makes request failures visible to transaction-based pass/fail criteria. A generated check name identifies authored assertion failures. The pinned native default status check identifies HTTP-code failures and their observed code. Other KO reasons remain observed failures with an unknown class. The log carries overall elapsed time and the first native failure message. It supplies no failed-exchange body or separate connection/first-byte timing. Raw Java simulations continue to report the native request tier.
