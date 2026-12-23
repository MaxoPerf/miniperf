# Compile and run JUnit tests locally

From the folder containing `examples/`, use the installed MiniPerf CLI. Install a JDK with java, javac and jar. Place the JUnit Platform console standalone 1.10.2 JAR here as `console.jar`. Review [BookTest.java](src/demo/BookTest.java).

The file [`run.yaml`](run.yaml):

<!-- file: examples/engines/jvm-junit/run.yaml -->
```yaml
# Needs a JDK (java, javac, jar) and a JUnit Platform console standalone jar.
# Download it once: junit-platform-console-standalone-1.10.2.jar from Maven Central, saved as console.jar.
# Run from this directory: miniperf -n run.yaml
modules:
  junit:
    consoleJar: console.jar
execution:
  - executor: junit
    iterations: 1
    scenario:
      script: src
reporting:
  - module: passfail
    criteria:
      - fail > 0%
```

```sh
cd examples/engines/jvm-junit
miniperf -n run.yaml
```

Expect zero failures. Repeat with `JAVA_TOOL_OPTIONS=-Dminiperf.example.fail=true` to fail one assertion. Unset the option and discard the working copy.

[Watch the JUnit cases run](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/example-jvm-junit-run-yaml.gif) · [Full-size still](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/example-jvm-junit-run-yaml.png)

The clip runs:

```sh
miniperf run.yaml
```

## Project files

- [Run a JUnit test as a load step](run.yaml)

[All examples](../../README.md)
