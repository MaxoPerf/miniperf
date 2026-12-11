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

The runner invokes Maven in offline mode. It uses `modules.gatling.path`, then `MINIPERF_GATLING_PATH`, then a project-local `mvnw`. Generated, JAR and standalone source runs also accept `mvn` on PATH when the project has no wrapper. Point `path` at a ready-to-run Maven executable or bootstrapped wrapper. Set `modules.gatling.java-home` and `modules.gatling.maven-repository` for installations outside the normal Java and Maven locations. Their environment equivalents are `MINIPERF_GATLING_JAVA_HOME` and `MINIPERF_GATLING_MAVEN_REPOSITORY`.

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

Static HTTP requests are supported. Data feeders, expressions, extractors, included scenarios, header assertions, nested controllers and resource inference require other implementations. Unsupported options fail during preparation. Native simulation inputs have separate build and selection rules.

## Results

Each HTTP request record in a generated simulation contributes one transaction with its native completion timestamp, duration, label and verdict. This makes request failures visible to transaction-based pass/fail criteria. A generated check name identifies authored assertion failures. The pinned native default status check identifies HTTP-code failures and their observed code. Other KO reasons remain observed failures with an unknown class. The log carries overall elapsed time and the first native failure message. It supplies no failed-exchange body or separate connection/first-byte timing. Raw Java simulations continue to report the native request tier.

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
