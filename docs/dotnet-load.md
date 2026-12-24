# Run .NET test assemblies under load

Use a compiled .NET 8 test assembly with the `nunit` or `xunit` executor. The native load host uses NUnit Engine 3.17 with NUnit 4.1 or xUnit v2 2.7 runner APIs. It builds with the installed .NET SDK and restores its packages against the shipped NuGet lock file. Configure the normal NuGet cache and sources for your environment.

```yaml
execution:
  - executor: nunit
    scenario: checkout
    concurrency: 2 # Two independent suite workers.
    rampUp: 3s
    iterations: 3 # Run the entire assembly three times per worker.
scenarios:
  checkout:
    script: build/CheckoutTests.dll
```

The TypeScript executor admits each worker, sends one suite invocation at a time, and checks its count and the shared deadline when the native host acknowledges completion. The CLR bridge retains a framework runner handle per worker and forwards native callback fields. TypeScript converts those fields into functional cases and transaction samples. Each worker runs the whole assembly three times in this example. All workers share one test assembly process. The one-second gap between worker launches comes from integer division of the three-second ramp by two workers. Worker IDs identify the native runners that received the test callbacks. Parallel methods within an assembly remain subject to the framework’s own settings.

`hold-for` is truncated to whole seconds and measured from the start of the worker group. Each worker finishes an iteration before checking its own count and the shared deadline. With fixed capacity, the first reached limit stops that worker. A ramp or a positive hold shorter than one second with no iteration limit can leave both native stop limits at zero. Supply an iteration limit for a bounded run.

The saved `case-events.ndjson` records each native terminal verdict, worker admission time, worker ID, measured duration and callback receipt time. The CLI uses the callback time for live statistics. NUnit also supplies the native start time. xUnit supplies no wall-clock start in its terminal callback, and skipped xUnit tests have no reported duration. Skips appear in functional reports. Executed tests contribute once to transaction counts.

### Keep multiple NUnit properties on a case

You can assign the same property name more than once. For example, two teams can share responsibility for a checkout test.

```csharp
[Test, Property("Team", "checkout"), Property("Team", "payments")]
public void OrderHasItems()
{
    Assert.That(new[] { "Book" }, Is.Not.Empty);
}
```

Look for the case in `case-events.ndjson`. Its `properties` array keeps both values. MiniPerf preserves them when you reload the file through `external-results-loader`. A property describes the case and does not add another request or transaction to the results. Keep credentials out of test metadata.

A completed scheduled assembly with failed assertions exits 0 unless a configured criterion fails. A failed criterion exits 3. An empty, interrupted or failed native host cannot claim successful completion. A stop request closes worker admission, allows an active iteration up to three seconds to finish, and preserves completed callbacks.

## Check fractional schedules and file copies

The host schedules in whole seconds. A `holdFor` of `1.9s` sets a one-second deadline. A `rampUp` of `0.5s` adds zero seconds between admissions. Use an iteration limit when you need a predictable upper bound. The same schedule accepts `hold-for` and `ramp-up`.

```yaml
execution:
  - executor: xunit
    scenario: checkout
    concurrency: 2 # Two independent suite workers.
    iterations: 1
    holdFor: 1.9s
    rampUp: 0.5s
scenarios:
  checkout:
    script: build/CheckoutTests.dll
```

With this schedule two workers can start immediately. Each runs the suite once. MiniPerf sets `CopyRetryCount=100` for the .NET host build, the test process and the VSTest path so MSBuild can retry file copies during concurrent builds. The parent environment and other executors keep their own settings. The retry count applies to file copies only. It never requests another test iteration.

## Run a standalone assembly once

Keep the generated `CheckoutTests.deps.json` beside `CheckoutTests.dll`. For one invocation omit the schedule or set `iterations: 1`. MiniPerf reads the manifest before starting a test. When it lists the selected NUnit or xUnit package without a test SDK, test host or adapter, MiniPerf runs the assembly once through the native host. Check `case-events.ndjson` in the executor artifact directory. Set a failure criterion if failed assertions should fail CI.

```yaml
execution:
  - executor: xunit
    scenario: checkout
scenarios:
  checkout:
    script: build/CheckoutTests.dll
reporting:
  - module: passfail
    criteria: [fail>0]
```

Single-run projects, filtered runs with `testFilter`, assemblies with VSTest dependencies and assemblies without a matching manifest use VSTest and TRX. A malformed manifest fails before execution. MiniPerf never retries a missing TRX report with another host. Check that you copied the manifest from the same build and that the selected executor matches the assembly.

Scheduled runs accept compiled assemblies. Build a single target framework first. The qualified fixtures use .NET 8 on Linux with NUnit 4 and xUnit v2. HTTP capture is unavailable for these case callbacks.

## Live assembly controls

Scheduled assemblies expose concurrency and graceful stop to the local control channel. The target is the requested number of suite workers, from zero to 1000 or the initial concurrency if it is higher. The active count comes from native runner start and disposal acknowledgements. A decrease lets each retiring worker finish its entire current suite. The remaining workers keep their IDs and native handles. A target of zero parks the shared assembly process. Raising it admits fresh workers with new IDs. A command that times out can still take effect as blocked suites return.

The first resize replaces the remaining initial ramp with the requested target. For a finite run, the original concurrency times the authored per-worker iteration limit is the total suite budget. A resize distributes the remaining invocations across available workers. Rows include the native worker ID and its iteration number. A timed run keeps its original deadline even while parked. Graceful stop drains the current suites and finalizes results. One-shot VSTest and filtered project runs use their separate process lifecycle.
