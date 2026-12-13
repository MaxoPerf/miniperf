# Feed a Gatling simulation from CSV

Make six book lookups with two virtual users. MiniPerf generates a Java simulation from [gatling.yaml](../../examples/load-lab/gatling.yaml), compiles it in a temporary Maven project and reads the Gatling results.

## Prepare the offline build

Install the [MiniPerf preview](#preview), Node.js 22.12 or later and a JDK such as OpenJDK 17. Use the Gatling 3.13.5 Maven bundle with its populated Maven repository. MiniPerf runs Maven offline, so the repository must already contain Gatling, the Gatling Maven plugin 4.16.1 and their build dependencies. A fresh Maven installation alone will fail on missing dependencies.

Start two terminals at the project root. Keep the YAML, [items.csv](../../examples/load-lab/items.csv) and [server.mjs](../../examples/load-lab/server.mjs) together under `examples/load-lab/`. In the first terminal, start the Books server unless it is already listening on port 8787.

```sh
node examples/load-lab/server.mjs
```

In the second terminal, set these paths for your JDK, Maven executable and unpacked bundle. A bootstrapped Maven wrapper also works as the executable.

```sh
export MINIPERF_GATLING_JAVA_HOME=/path/to/jdk-17
export MINIPERF_GATLING_PATH=/path/to/apache-maven-3.9.9/bin/mvn
export MINIPERF_GATLING_MAVEN_REPOSITORY=/path/to/gatling-bundle/.m2/repository
```

## Run and verify

```sh
miniperf -n -o settings.artifactsDir=gatling-out examples/load-lab/gatling.yaml
```

The CSV header `item` supplies the Gatling expression `#{item}`. Each iteration takes one row. The feeder loops over `atlas` and `novel`, and the assertion checks that the server echoes the requested book. Expect six GETs, three for each title. Concurrent requests can arrive in either order.

After completion, exit the terminal view with `q` and inspect the saved transactions.

```sh
miniperf inspect gatling-out --tier=transaction --plain
```

Look for `books (gatling): 6 transactions` and `known failures 0`. Use a fresh output directory for another run.

## Change the load before launch

This Gatling executor has no live resize, pause or resume control. To stop early, press `q` and confirm with `y`. To observe the CSV sequence with one user, edit `concurrency` to 1 and `iterations` to 4, then rerun. You should see atlas, novel, atlas, novel.

To try your own data, copy the lab, keep the `item` header and add one URL-safe book slug per line. Gatling inserts the value directly into the query. A native simulation supplied through `script` defines its own load schedule and feeder in code.
