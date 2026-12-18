# Compile and run JUnit tests locally

From the folder containing `examples/`, use the installed MiniPerf CLI. Install a JDK with java, javac and jar. Place the JUnit Platform console standalone 1.10.2 JAR here as `console.jar`. Review [BookTest.java](src/demo/BookTest.java).

```sh
cd examples/engines/jvm-junit
miniperf -n run.yaml
```

Expect zero failures. Repeat with `JAVA_TOOL_OPTIONS=-Dminiperf.example.fail=true` to fail one assertion. Unset the option and discard the working copy.

[Watch the JUnit cases run](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/example-jvm-junit-run-yaml.gif) · [Full-size still](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/example-jvm-junit-run-yaml.png)

## Project files

- [Run a JUnit test as a load step](run.yaml)

[All examples](../../README.md)
