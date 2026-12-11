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
        string Label(TestInfo item) => item.TypeName + "::" + item.TestDisplayName;
        runner.OnTestPassed = item => report.Add(worker,Label(item),"passed",(double)item.ExecutionTime*1000,null);
        runner.OnTestFailed = item => report.Add(worker,Label(item),"failed",(double)item.ExecutionTime*1000,null,
            item.ExceptionType.StartsWith("Xunit.Sdk.",StringComparison.Ordinal) ? "assertion" : "unknown",item.ExceptionMessage,item.ExceptionStackTrace);
        runner.OnTestSkipped = item => report.Add(worker,Label(item),"skipped",null,null,null,item.SkipReason);
        runner.OnErrorMessage = item => error = item.ExceptionMessage;
        runner.OnExecutionComplete = item => { total = item.TotalTests; completed.Set(); };
    }
    public override void Run()
    {
        completed.Reset();
        runner.Start();
        while (!completed.Wait(50))
            if (runner.Status == AssemblyRunnerStatus.Idle) throw new InvalidOperationException(error ?? "xUnit stopped before completing the suite.");
        // ExecutionComplete precedes the state transition permitting the next Start.
        SpinWait.SpinUntil(() => runner.Status == AssemblyRunnerStatus.Idle);
        if (error != null || total == 0) throw new InvalidOperationException(error ?? "No xUnit tests discovered.");
    }
    public override void Dispose() { runner.Dispose(); completed.Dispose(); }
}
