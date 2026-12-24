# JMeter settings

Settings for JMeter plans and for requests that MiniPerf generates. To run your first plan, follow [Run JMeter plans](../site/guides/jmeter.md).

## Set throughput, threads and iterations

For local generated JMeter requests, set a target in requests per second. The timer plugin paces requests across the workers. Actual throughput depends on response time and available workers.

```yaml
execution:
  - executor: jmeter
    scenario: catalog
    concurrency: 2
    throughput: {local: 1.75}
    rampUp: 1s
    holdFor: 4s
scenarios:
  catalog:
    requests:
      - http://127.0.0.1:8080/catalog
```

JMeter accepts both `1.75` and `"1.75"`. It uses up to three decimal places. Use whole seconds for each phase and a positive total duration. A `250ms` ramp fails before any requests. The generated timer is unavailable for distributed execution, live control and existing JMX scripts.

Generated Gatling accepts millisecond ramps. Numeric `1.75` selects 1 request per second. Quoted `"1.75"` and targets that truncate to zero fail validation. For native k6 scripts, configure pacing in the script. The default shortcut mode warns when it ignores a positive YAML throughput target.


For a local JMX file, set `concurrency` to scale the enabled standard thread groups in proportion to their original sizes. For example, groups of 1 and 3 threads with `concurrency: 10` run with 2 and 8 threads. Each group rounds independently, with ties going to the even integer. Each positive group keeps at least one thread. MiniPerf warns if the resulting total differs from your target. Leave concurrency in the script for distributed runs, plugin thread groups or dynamic thread counts.

On an authored JMX, a positive integer `iterations` sets the main loop count of each enabled standard thread group. The runner creates a private temporary JMX beside the source to preserve relative file lookups, and removes it during cleanup. The input directory must permit creation of that temporary file. Setup groups, teardown groups and nested loops retain their authored counts.

In local sessions, each directly launched JMeter, k6, Locust or Molotov workload receives an absolute `GRACEFUL` path in the run's artifact directory. The paths start as absent. At shutdown the runner creates the last workload's marker, keeps it visible to shell shutdown hooks, and removes it before shell post-processing. Multiple concurrent executions therefore receive distinct paths. A hook can check its own workload's path without polling the other paths.

On Linux, interrupting a running JMeter workload requests native shutdown so a held sampler can finish and write its JTL. The runner verifies ownership of the local management socket before sending a command. JMeter has up to five seconds each for `Shutdown` and `StopTestNow`. Process-group termination handles an unavailable listener or an expired wait. An external SIGTERM selects the process termination path.

Ctrl-C ends a native run with a non-zero exit and keeps the requests the engine already wrote: k6, JMeter, Locust, Vegeta, Gatling, ApacheBench, Siege, Tsung, Molotov and Grinder report them. ApacheBench and Siege receive SIGINT so they write their results. Only the Grinder agent is signalled, so its workers can flush their data logs. Gatling buffers `simulation.log` in 8 KiB blocks, so the last unflushed requests are lost and a very short interrupted run can report none.

## Adjust a supplied JMeter test plan

A scenario with `script: plan.jmx` accepts `modifications`, `properties`, `variables` and `headers`. MiniPerf edits a private copy beside the original and removes it after the run.

```yaml
execution:
  - scenario: shop
    concurrency: 50
    ramp-up: 1m
    hold-for: 5m
scenarios:
  shop:
    script: plan.jmx
    properties: { log_level.jmeter: DEBUG }
    variables: { home_label_name: Bookshop }
    headers: { X-Load-Test: "yes" }
    modifications:
      disable: [Constant Timer]
      set-prop: { "Home page>HTTPSampler.path": /new }
```

Both generated and supplied plans accept scenario `properties`. A `data-sources` path such as `${__P(csv_file)}` resolves at preparation time when that property is configured. `modules.jmeter.system-properties` passes Java system properties, such as proxy settings, through a private file. Local runs ignore execution `locations` with a warning.

`enable` and `disable` match element names with `*`, `?` and `[...]`. A name that matches nothing produces a warning. `ramp-up` and `hold-for` take whole seconds and apply to enabled standard thread groups. With either option and no `iterations`, the group loops until the schedule ends. `throughput` overrides are not supported for a supplied plan, and distributed runs take no load overrides.

## Set HTTP defaults and upload files with JMeter

For a local generated workload, save a small text file named `note.txt` beside `upload.yaml`. Use a local test server that accepts a multipart POST at `/upload` and a raw PUT at `/note`. Run `miniperf -n upload.yaml`.

```yaml
execution:
  - executor: jmeter
    scenario: upload
    iterations: 1
scenarios:
  upload:
    defaultAddress: http://127.0.0.1:8080
    httpDefaults: standard
    retrieveResources: false  # Keep traffic to the two authored requests.
    requests:
      - url: /upload
        method: POST
        body: { title: Forest }
        uploadFiles:
          - { param: attachment, path: note.txt, mimeType: text/plain }
      - url: /note
        method: PUT
        headers: { Content-Type: text/plain }
        bodyFile: note.txt
```

The standard profile enables the cache, cookie and DNS managers, with 30-second connect and response timeouts. Cache resets each iteration. Each thread retains its cookies. The DNS manager sets the JMeter JVM's `sun.net.inetaddr.ttl` to zero. Disable managers independently with `storeCache`, `storeCookie` and `useDnsCacheMgr` on the root scenario. Without the profile, the managers remain off unless enabled individually.

**Check resource destinations before enabling this profile.** Standard mode also fetches embedded resources with four concurrent downloads. A page can link to other hosts. Use `retrieveResources: false` to disable these requests or set `retrieveResourcesRegex` to filter URLs and `concurrentPoolSize` to adjust the pool. In standard mode included HTTP scenarios inherit these options, `timeout` and `contentEncoding`. Local values take precedence. Individual requests can override timeout and character encoding.

A POST accepts multiple named files and optional form fields. A PUT uses the first upload as the raw entity and ignores its parameter name and any remaining files. Supply `mimeType` for the exact media type. Common extensions have built-in defaults and unknown extensions use `application/octet-stream`. A nonempty upload list takes precedence over `bodyFile`. Without uploads an inline body takes precedence, including an empty string. GET ignores `bodyFile`. POST, PUT, PATCH and DELETE stream the original file bytes.

Use literal local file paths. Relative paths resolve from the project directory and configuration search paths. Upload only files you intend to send. These options apply to generated JMeter HTTP workloads. They do not add local file uploads to managed portable projects.

## Check generated JMeter responses

Run [the assertion example](../examples/engines/load-lab/jmeter-assertions.yaml) from the repository root with Java and JMeter available. In one terminal start the local Books server.

```sh
node examples/engines/load-lab/server.mjs
```

In a second terminal, run two requests and inspect the results.

<!-- file: examples/engines/load-lab/jmeter-assertions.yaml -->
```yaml
# Local generated HTTP checks. Start node examples/engines/load-lab/server.mjs first.
execution:
  - executor: jmeter
    scenario: books
    concurrency: 1
    iterations: 1
scenarios:
  books:
    defaultAddress: http://127.0.0.1:8787
    requests:
      - url: /?item=atlas
        label: Find atlas
        assert:
          - subject: http-code
            contains: 200
          - subject: headers
            contains: 'Content-Type: text/html'
            regexp: false
          - contains: ['<h1>Books</h1>', '<p id="item">atlas</p>']
            regexp: false  # Match both strings literally.
          - contains: 'out of stock'
            not: true
      - url: /missing
        label: Missing book
        assert:
          - subject: http-code
            contains: '^404$'
            assumeSuccess: true  # Replace the normal HTTP verdict with this check.
reporting:
  - module: passfail
    criteria: ['fail>0']  # Fail the run if either request fails.
```

```sh
miniperf -n -o settings.artifacts-dir=./artifacts/checks examples/engines/load-lab/jmeter-assertions.yaml
miniperf inspect ./artifacts/checks --plain
```

Expect two transactions and zero failures. The first request checks the HTTP status, response headers and HTML. The second requests a missing path and expects HTTP 404. The lab server only logs requests to `/`, so use the report to verify both transactions.

```yaml
# On an individual generated HTTP request
assert:
  - subject: http-code
    contains: '^404$'
    assumeSuccess: true
```

JMeter normally treats HTTP 404 as a failure even when a pattern matches its status. Use `assumeSuccess` only with an explicit expected status. MiniPerf resets the original HTTP verdict once before checking the list, so a later check cannot erase an earlier failure.

To exercise a failure, change the expected status to `'^410$'` in a copy. Expect one failed transaction and exit code `3` from the example's `passfail` rule. Without a failure criterion, a completed JMeter process can exit successfully with failed samples. Inspect the results even when the command succeeds.

These checks run on local generated JMeter HTTP requests. Frozen load bundles reject `requests[].assert`. For a managed test that checks an exact status, use a [portable JMeter API project](../site/guides/portable-export.md#export-a-portable-jmeter-api-project). Keep body and header assertions in the local test until you can preserve them in the target format.

## Run a plan on JMeter servers

Use `distributed` with an existing group of JMeter servers. Each server runs the whole plan. With two servers, one thread and one iteration, the target should receive two requests.

```yaml
modules:
  jmeter:
    properties:
      plan.id: default
execution:
  - executor: jmeter
    scenario: orders
    distributed: [east.example:1099, west.example:1099]
    concurrency: 1
    iterations: 1
scenarios:
  orders:
    properties:
      plan.id: checkout
    requests:
      - url: https://shop.example/orders
        headers:
          X-Plan: '${__P(plan.id,missing)}'
```

Replace the example hosts and target with authorized endpoints. Use a DNS name or IPv4 address with an optional registry port (default 1099). Configure RMI connectivity, callback addresses and TLS trust on the controller and each server. Install matching JMeter versions, plugins and data files on every server. MiniPerf can also send an existing plan using `script: orders.jmx` in place of `requests`.

Scenario properties override module properties. Both servers receive `checkout` in this example. Use strings or booleans and keep credentials out of these files and artifacts. Configure RMI settings separately in JMeter. An unavailable registry fails startup. Omit `distributed` to run locally.

MiniPerf reads concurrency by host and thread group. Enabling `settings.captureErrorBodies` collects XML and transfers response data to the controller, which increases network usage. Local live control, feedback pacing and the local JMX ramp controller require local execution. This option connects directly to JMeter servers. For managed placement, use MaxoPerf.
