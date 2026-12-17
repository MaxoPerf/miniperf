// Run the real suite against a runner that completes during the status read.
using (var late = new XunitSuite("late", new CaseReport(), "worker"))
{
    late.Run();
    late.Run();
}
using var missing = new XunitSuite("missing", new CaseReport(), "worker");
try { missing.Run(); }
catch (InvalidOperationException e) when (e.Message == "xUnit stopped before completing the suite.") { return; }
throw new Exception("Idle without completion must fail.");

abstract class Suite : IDisposable
{
    public abstract void Run();
    public abstract void Dispose();
}
class CaseReport { public void Add(string worker, object result) {} }

namespace Xunit.Runners
{
    enum AssemblyRunnerStatus { Idle }
    record Info(string TypeName = "", string TestDisplayName = "", decimal ExecutionTime = 0,
        string ExceptionType = "", string ExceptionMessage = "", string ExceptionStackTrace = "",
        string SkipReason = "", int TotalTests = 1);

    class AssemblyRunner(string assembly) : IDisposable
    {
        public static AssemblyRunner WithoutAppDomain(string assembly) => new(assembly);
        public Action<Info>? OnTestPassed { get; set; }
        public Action<Info>? OnTestFailed { get; set; }
        public Action<Info>? OnTestSkipped { get; set; }
        public Action<Info>? OnErrorMessage { get; set; }
        public Action<Info>? OnExecutionComplete { get; set; }
        bool pending;
        public void Start() => pending = true;
        public AssemblyRunnerStatus Status
        {
            get
            {
                if (pending && assembly == "late") OnExecutionComplete!(new Info());
                pending = false;
                return AssemblyRunnerStatus.Idle;
            }
        }
        public void Dispose() {}
    }
}
