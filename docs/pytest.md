# Run pytest with several workers

Run a pytest suite as a workload and keep one result per test case.

## Run pytest with multiple workers

```yaml
execution:
  - executor: pytest
    concurrency: 2
    iterations: 1
    scenario:
      script: suite
```

With two workers, pytest-xdist distributes groups of tests by Python module or class
(`--dist=loadscope`). Each collected test runs once. A single group may leave a worker
idle. The managed installation includes xdist. If you supply your own pytest command,
install pytest-xdist in the same environment. One worker runs ordinary pytest.

Use `concurrency: auto` to let pytest-xdist choose the worker count on the execution host. For a fixed count, MiniPerf caps the request at the controller’s logical CPU count, even for [remote pytest](remote.md). A single test module or class can still run on just one worker.

To select tests, place `additionalArgs` inside the scenario. The following command line selects tests matching the keyword expression and the marker expression. Each expression stays a single argument.

```yaml
execution:
  - executor: pytest
    concurrency: auto
    scenario: smoke
scenarios:
  smoke:
    script: tests
    additionalArgs: '-k "checkout and not expired" -m small'
```

You can supply one `-k` expression, one `-m` expression or both. MiniPerf rejects other flags, duplicate selectors and malformed quoting before launch. The older spelling `additional-args` works too. Use one spelling per mapping. Case isolation has its own scheduler and cannot combine with these selectors.

Functional results distinguish a skipped test from a broken setup. Performance
statistics omit skipped tests and count setup failures as errors. Use the separate
`caseIsolation` option for live control over individually launched cases.
