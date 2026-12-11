using System.Diagnostics;
using System.Reflection;
using System.Text.Json;
using NUnit.Engine;

try { await Run(args); return 0; }
catch (Exception error) { Console.Error.WriteLine(error); return 1; }

static async Task Run(string[] args)
{
    if (args.Length != 7) throw new ArgumentException("Expected framework, assembly, report, iterations, duration, workers and ramp.");
    var framework = args[0];
    var assembly = Path.GetFullPath(args[1]);
    Assembly.LoadFrom(assembly);
    using var report = new CaseReport(args[2]);
    var iterations = int.Parse(args[3]);
    var duration = int.Parse(args[4]);
    var workers = int.Parse(args[5]);
    var ramp = int.Parse(args[6]);
    using var engine = framework == "nunit" ? TestEngineActivator.CreateInstance() : null;
    var package = new TestPackage(assembly);
    if (engine != null)
    {
        using var discovery = engine.GetRunner(package);
        if (discovery.CountTestCases(TestFilter.Empty) == 0) throw new InvalidOperationException("No NUnit tests discovered.");
    }
    var clock = Stopwatch.StartNew();
    var tasks = new List<Task>();
    var spacing = ramp / workers;
    var stop = args[2] + ".stop";
    using var abort = new CancellationTokenSource();
    try
    {
        for (var index = 1; index <= workers && !File.Exists(stop); index++)
        {
            var worker = $"worker_{index}";
            Suite suite = framework == "nunit"
                ? new NUnitSuite(engine!.GetRunner(package), report, worker)
                : new XunitSuite(assembly, report, worker);
            report.Admit(worker);
            tasks.Add(Task.Run(() =>
            {
                try
                {
                    using (suite)
                    for (var iteration = 1; !File.Exists(stop) && !abort.IsCancellationRequested; iteration++)
                    {
                        suite.Run();
                        if ((iterations > 0 && iteration >= iterations) || (duration > 0 && clock.Elapsed.TotalSeconds > duration)) break;
                    }
                }
                catch { abort.Cancel(); throw; }
            }));
            if (spacing > 0 && index < workers)
            {
                var next = clock.Elapsed + TimeSpan.FromSeconds(spacing);
                while (!File.Exists(stop))
                {
                    var remaining = (next - clock.Elapsed).TotalMilliseconds;
                    if (remaining <= 0) break;
                    await Task.Delay(TimeSpan.FromMilliseconds(Math.Min(remaining, 100)), abort.Token);
                }
            }
        }
    }
    finally { await Task.WhenAll(tasks); }
    if (report.Count == 0) throw new InvalidOperationException("No native test results were received.");
    File.WriteAllText(args[2] + ".complete", report.Count.ToString());
}

abstract class Suite : IDisposable
{
    public abstract void Run();
    public abstract void Dispose();
}

sealed class CaseReport : IDisposable
{
    readonly StreamWriter file;
    readonly Dictionary<string,long> admissions = new();
    public void Admit(string worker)
    {
        lock (file) admissions.Add(worker, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
    }
    public int Count { get; private set; }
    public CaseReport(string path) { file = new StreamWriter(path) { AutoFlush = true }; }
    public void Add(string workerId, string label, string status, double? elapsedMs, long? startTimeMs,
        string? failureKind = null, string? message = null, string? stacktrace = null)
    {
        lock (file)
        {
            // Ordered completion callbacks supply event time even when a framework has no start clock.
            var timestampMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            file.WriteLine(JsonSerializer.Serialize(new {workerId,workerAdmittedAtMs=admissions[workerId],label,status,elapsedMs,startTimeMs,timestampMs,failureKind,message,stacktrace}));
            Count++;
        }
    }
    public void Dispose() => file.Dispose();
}
