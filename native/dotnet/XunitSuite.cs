using Xunit.Runners;

sealed class XunitSuite : Suite
{
    readonly AssemblyRunner runner;
    readonly ManualResetEventSlim completed = new(false);
    string? error;
    int total;
    public XunitSuite(string assembly, CaseReport report, string worker)
    {
        runner = AssemblyRunner.WithoutAppDomain(assembly);
        // xUnit v2 has a terminal callback per outcome. TestFinished also follows failures and skips.
        runner.OnTestPassed = item => report.Add(worker, new {
            result="Passed", classname=item.TypeName, name=item.TestDisplayName, duration=item.ExecutionTime
        });
        runner.OnTestFailed = item => report.Add(worker, new {
            result="Failed", classname=item.TypeName, name=item.TestDisplayName, duration=item.ExecutionTime,
            exception=item.ExceptionType, message=item.ExceptionMessage, stacktrace=item.ExceptionStackTrace
        });
        runner.OnTestSkipped = item => report.Add(worker, new {
            result="Skipped", classname=item.TypeName, name=item.TestDisplayName, message=item.SkipReason
        });
        runner.OnErrorMessage = item => error = item.ExceptionMessage;
        runner.OnExecutionComplete = item => { total = item.TotalTests; completed.Set(); };
    }
    public override void Run()
    {
        completed.Reset();
        runner.Start();
        while (!completed.Wait(50))
            // The completion callback can run between the timeout and the Idle read.
            if (runner.Status == AssemblyRunnerStatus.Idle && !completed.IsSet)
                throw new InvalidOperationException(error ?? "xUnit stopped before completing the suite.");
        // ExecutionComplete precedes the state transition permitting the next Start.
        SpinWait.SpinUntil(() => runner.Status == AssemblyRunnerStatus.Idle);
        if (error != null || total == 0) throw new InvalidOperationException(error ?? "No xUnit tests discovered.");
    }
    public override void Dispose() { runner.Dispose(); completed.Dispose(); }
}
