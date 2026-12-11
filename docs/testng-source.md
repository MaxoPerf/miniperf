# Java TestNG source workloads

A Selenium execution can compile a Java source file or source directory and run its TestNG methods. Install a JDK with both `java` and `javac`. Put TestNG 7.10.2, its runtime dependencies and the Selenium Java client on `CLASSPATH`, or list their paths under `additional-classpath` in the scenario or TestNG module. Browser workloads also need a compatible installed browser and driver.

```yaml
execution:
  - executor: selenium
    runner: testng
    iterations: 3
    scenario:
      script: CheckoutTest.java
```

Source compilation defaults to Java 8 bytecode. Set `modules.testng.compile-target-java` to change the source and target levels. You can select a JDK by setting `modules.testng.command` to its Java executable. The adapter uses the adjacent compiler and builds the test in a private temporary directory.

Each iteration runs the complete selected suite in a new TestNG instance inside the same JVM. Static fields therefore persist between iterations. With no iteration count or duration the suite runs once. A positive `hold-for` stops after the first complete suite that reaches the deadline. With both limits the first limit reached ends the run. Set `execution[].testng-xml` to choose a native suite XML file. The adapter also checks for `testng.xml` next to the script path unless `modules.testng.autodetect-xml` is false.

Completed TestNG methods produce their native method names, timings and outcomes. A failed assertion becomes a failed sample. To make it fail the command, configure a pass/fail criterion such as `fail>0`. Compilation errors and interrupted suites fail the command. The direct `executor: testng` interface also supports an existing compiled class directory with `modules.testng.testClass` and `modules.testng.testngClasspath`.
