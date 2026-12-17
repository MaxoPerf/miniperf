using System.Reflection;
using System.Text.Json;
using NUnit.Engine;

try { await Run(args); return 0; }
catch (Exception error) { Console.Error.WriteLine(error); return 1; }

static async Task Run(string[] args)
{
    if (args.Length != 4) throw new ArgumentException("Expected framework, assembly, report path and channel.");
    var framework = args[0];
    var target = Path.GetFullPath(args[1]);
    // Test output remains available on stderr. These streams belong to the controller.
    var commands = Console.In;
    var acknowledgements = Console.Out;
    void Acknowledge(string message) => acknowledgements.WriteLine("\n" + args[3] + " " + message);
    Console.SetIn(TextReader.Null);
    Console.SetOut(Console.Error);
    Assembly.LoadFrom(target);
    using var report = new CaseReport(args[2]);
    using var engine = framework == "nunit" ? TestEngineActivator.CreateInstance() : null;
    var package = new TestPackage(target);
    if (engine != null)
    {
        using var discovery = engine.GetRunner(package);
        if (discovery.CountTestCases(TestFilter.Empty) == 0) throw new InvalidOperationException("No NUnit tests discovered.");
    }
    var suites = new Dictionary<int,Suite>();
    var running = new Dictionary<int,Task>();
    Acknowledge("READY");
    try
    {
        while (await commands.ReadLineAsync() is string line)
        {
            var command = JsonSerializer.Deserialize<Execute>(line) ?? throw new InvalidDataException("Missing suite command.");
            if (command.Retire)
            {
                await running[command.Worker];
                running.Remove(command.Worker);
                suites[command.Worker].Dispose();
                suites.Remove(command.Worker);
                report.Retire($"worker_{command.Worker}");
                Acknowledge($"RETIRED {command.Worker}");
                continue;
            }
            if (!suites.TryGetValue(command.Worker, out var suite))
            {
                var id = $"worker_{command.Worker}";
                suite = framework == "nunit" ? new NUnitSuite(engine!.GetRunner(package), report, id)
                    : new XunitSuite(target, report, id);
                suites.Add(command.Worker, suite);
            }
            running.TryGetValue(command.Worker, out var prior);
            running[command.Worker] = Task.Run(async () =>
            {
                try
                {
                    if (prior != null) await prior;
                    report.Begin($"worker_{command.Worker}", command.AdmittedAtMs, command.Iteration);
                    if (command.Iteration == 1) Acknowledge($"START {command.Worker}");
                    suite.Run();
                    Acknowledge($"DONE {command.Worker} {command.Iteration}");
                }
                catch (Exception error)
                {
                    Console.Error.WriteLine(error);
                    Acknowledge("ERROR");
                    throw;
                }
            });
        }
        await Task.WhenAll(running.Values);
    }
    finally { foreach (var suite in suites.Values) suite.Dispose(); }
    if (report.Count == 0) throw new InvalidOperationException("No native test results were received.");
    File.WriteAllText(args[2] + ".complete", report.Count.ToString());
}

record Execute(int Worker, int Iteration, long AdmittedAtMs, bool Retire = false);

abstract class Suite : IDisposable
{
    public abstract void Run();
    public abstract void Dispose();
}

sealed class CaseReport : IDisposable
{
    readonly StreamWriter file;
    readonly Dictionary<string,(long admission, int iteration)> admissions = new();
    public void Begin(string worker, long admittedAtMs, int iteration)
    {
        lock (file) admissions[worker]=(admittedAtMs, iteration);
    }
    public void Retire(string worker) { lock (file) admissions.Remove(worker); }
    public int Count { get; private set; }
    public CaseReport(string path) { file = new StreamWriter(path) { AutoFlush = true }; }
    public void Add(string workerId, object callback)
    {
        lock (file)
        {
            var timestampMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            file.WriteLine(JsonSerializer.Serialize(new {workerId,workerAdmittedAtMs=admissions[workerId].admission,iteration=admissions[workerId].iteration,timestampMs,callback}));
            Count++;
        }
    }
    public void Dispose() => file.Dispose();
}
