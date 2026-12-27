# Run Gatling simulations

Make six book lookups with two virtual users. MiniPerf generates a Java simulation from [gatling.yaml](../../examples/engines/load-lab/gatling.yaml), compiles it in a temporary Maven project and reads the Gatling results.

## Prepare the offline build

Install the [MiniPerf CLI](https://miniperf.io/library/guide-installation.html), Node.js 22.16 or later (not 23) and a JDK such as OpenJDK 17. Use the Gatling 3.13.5 Maven bundle with its populated Maven repository. MiniPerf runs Maven offline, so the repository must already contain Gatling, the Gatling Maven plugin 4.16.1 and their build dependencies. A fresh Maven installation alone will fail on missing dependencies.

Start two terminals at the project root. Keep the YAML, [items.csv](../../examples/engines/load-lab/items.csv) and [server.mjs](../../examples/engines/load-lab/server.mjs) together under `examples/engines/load-lab/`. In the first terminal, start the Books server unless it is already listening on port 8787.

```sh
node examples/engines/load-lab/server.mjs
```

In the second terminal, set these paths for your JDK, Maven executable and unpacked bundle. A bootstrapped Maven wrapper also works as the executable.

```sh
export MINIPERF_GATLING_JAVA_HOME=/path/to/jdk-17
export MINIPERF_GATLING_PATH=/path/to/apache-maven-3.9.9/bin/mvn
export MINIPERF_GATLING_MAVEN_REPOSITORY=/path/to/gatling-bundle/.m2/repository
```

## Run and verify

The file [`gatling.yaml`](../../examples/engines/load-lab/gatling.yaml):

<!-- file: examples/engines/load-lab/gatling.yaml -->
```yaml
# Feed a generated Gatling test from a CSV file
# Two users make three passes each. The feeder cycles through items.csv and Gatling
# substitutes the item column in both the URL and the literal HTML assertion. The
# scenario disables caching.
execution:
  - executor: gatling
    scenario: books
    concurrency: 2  # Start two users together.
    iterations: 3  # Each user runs the request three times.
scenarios:
  books:
    defaultAddress: http://127.0.0.1:8787
    storeCache: false  # Send repeated lookups to the server.
    thinkTime: 1s
    dataSources:
      - path: items.csv
        loop: true  # Reuse the two rows across all six lookups.
    requests:
      - url: '/?item=#{item}'  # Gatling fills in the item column.
        label: Look up book
        assert:
          - subject: http-code
            contains: 200
          - contains: '<p id="item">#{item}</p>'
            regexp: false
reporting:
  - module: passfail
    criteria:
      - fail > 0%
```

```sh
miniperf -n -o settings.artifactsDir=gatling-out examples/engines/load-lab/gatling.yaml
```

The CSV header `item` supplies the Gatling expression `#{item}`. Each iteration takes one row. The feeder loops over `atlas` and `novel`, and the assertion checks that the server echoes the requested book. Expect six GETs, three for each title. Concurrent requests can arrive in either order.

After completion, exit the terminal view with `q` and inspect the saved transactions.

```sh
miniperf inspect gatling-out --tier=transaction --plain
```

Look for `books (gatling): 6 transactions` and `known failures 0`. Use a fresh output directory for another run.

## Change the load before launch

Gatling has no live resize, pause or resume control. To stop early, press `q` and confirm with `y`. To observe the CSV sequence with one user, edit `concurrency` to 1 and `iterations` to 4, then rerun. You should see atlas, novel, atlas, novel.

To try your own data, copy the lab, keep the `item` header and add one URL-safe book slug per line. Gatling inserts the value directly into the query. A native simulation supplied through `script` defines its own load schedule and feeder in code.

## Pack a generated Gatling request list

Use `loadSource: yaml` to run a fixed list locally and review the same files for a managed worker. This example searches for a title and then opens the same book. Leave the Books server running and keep the Maven settings above. In a new directory, save these public titles as `books.csv`.

```csv
title
C++
Atlas
Maps & Trails
Novel
```

Save `lookup.yaml` beside it. Each user runs the list twice.

<!-- file: lookup.yaml -->
```yaml
execution:
  - executor: gatling
    scenario: lookup
    loadSource: yaml # Generate a fixed request list.
    concurrency: 2
    iterations: 2
scenarios:
  lookup:
    defaultAddress: http://127.0.0.1:8787
    dataSources: [books.csv] # One public CSV beside the YAML.
    requests:
      - /?q=${csv.title}
      - /?item=${csv.title} # Reuse the row for this iteration.
```

From that directory, run the list and preview the package.

```sh
miniperf -n -o settings.artifactsDir=lookup-out lookup.yaml
miniperf inspect lookup-out --tier=request --plain
miniperf project pack lookup.yaml --json
```

Check the server log for eight GETs. Each title should appear once as `q` and once as `item`. Users can interleave. Look for `C%2B%2B` in both requests for C++. Keep cells raw. MiniPerf encodes the whole query value. Expect the labels `request-1` and `request-2` unless you supply your own.

The package should contain `lookup.yaml` and `books.csv`. Replace `REVISION` with the full preview hash. Use a new archive filename.

```sh
miniperf project pack lookup.yaml --revision REVISION --output lookup.json
miniperf project inspect lookup.json --revision REVISION --frozen --workers 1 --json
miniperf project inspect lookup.json --revision REVISION --frozen --workers 2 --json
```

Verify `plan.gatlingCsv: true`. One worker handles four iterations. With two workers, each runs two iterations. The first starts at row 1 and the second at row 3. Inspection sends no traffic. For a local run starting with Atlas, set `dataOffset: 1` beside `dataSources`. Remove it before packaging.

For a [timed request list](../../docs/journeys.md#time-a-portable-http-request-list), keep `loadSource: yaml` and replace `iterations: 2` with `rampUp: 1s` and `holdFor: 3s`. Each worker runs for four seconds and cycles from the first CSV row. Both requests still use the same title in each iteration. Expect a variable request count.

For [managed execution](../../docs/journeys.md#register-and-launch-a-managed-revision), replace the loopback address with an authorized reachable origin, test again and review the new revision. Confirm the deployment supports generated Gatling and CSV inputs. Keep failed-exchange capture off. Local packaging alone cannot confirm cloud availability.
