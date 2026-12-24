# Run TestNG source files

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

## Compile a Java suite for one run

Use a JDK with `java`, `javac` and `jar` from the same installation. Put TestNG 7.10.2 and its dependencies on `CLASSPATH` as described in the [TestNG source guide](testng-source.md). Save this class as `src/demo/BookTest.java`.

```java
package demo;

import org.testng.Assert;
import org.testng.annotations.Test;

public class BookTest {
    @Test public void checkout() {
        Assert.assertEquals(2 * 15, 30);
    }
}
```

Save the following as `books.yaml` and run `miniperf -n books.yaml`. The selection uses the fully qualified class name. Expect a single passing method.

```yaml
execution:
  - executor: testng
    scenario: books
    iterations: 1
scenarios:
  books:
    script: src  # Directory containing demo/BookTest.java.
modules:
  testng:
    testClass: demo.BookTest
    workingDir: unit  # Private build directory for this execution.
    jarName: books.jar
```

Source compilation normally uses `classes/compiled.jar` under a temporary run directory. Both JUnit and TestNG accept `workingDir` and `jarName` (also `working-dir` and `jar-name`). Give each a single name without path separators. The archive is temporary and the next compilation builds a fresh copy. Selecting a source class rebuilds it even when an older class file sits beside it. To use precompiled bytecode, point the scenario at a JAR or a directory containing only compiled classes. Keep your tests outside the runner helper names `MiniPerfJUnit` and `io.miniperf.testng.SuiteRunner`.

For a bridge project, the executor names are `remote-jmeter`, `remote-selenium`, `remote-junit`, `remote-pytest` and `remote-playwright`. Loopback protocol fixtures exercised the bridge contract. Live provider qualification is open. [Bridge setup and accepted input modes](remote.md)

Use the same result filter across engines. Unknown outcomes can still have measured latency. A case with known failure and missing duration can still affect a failure criterion. Choosing the passed population keeps only measurements whose outcome has been established. [Result semantics](results.md) · [Functional input and output details](functional-capabilities.json) · [Which workloads can grow and drain](live-control.md) · [Native tool installation](native-tools.md)

Generated Selenium scenarios accept native pointer actions (`doubleClick`, `contextClick`, `mouseDown`, `mouseUp`, `mouseMove`, `mouseOver`, and `mouseOut`), `submit`, `keys`, and `pauseFor`. For example, `doubleClickByID(canvas)` double-clicks the named element and `pauseFor(150ms)` waits within the measured transaction. Use `keysByID(field): KEY_BACKSPACE` to send a WebDriver key without clearing the input. The structured action form uses the same locator list as `click`.

Generated journeys and Python suites accept `concurrency`, `iterations`, `rampUp` and `holdFor`. Each user runs each repeat in its own pytest process and browser, with fresh variables. `holdFor` starts after `rampUp`, and journeys already running then are allowed to finish. With `iterations` as well, the first limit reached ends the run. `throughput` and `steps` are rejected. A Python suite with `runner: pytest` runs once as a whole suite instead. It takes `concurrency` but rejects `iterations` above 1, `rampUp` and `holdFor`.
