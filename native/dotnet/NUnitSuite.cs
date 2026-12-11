using System.Globalization;
using System.Xml.Linq;
using NUnit.Engine;

sealed class NUnitSuite : Suite, ITestEventListener
{
    readonly ITestRunner runner;
    readonly CaseReport report;
    readonly string worker;
    int cases;
    public NUnitSuite(ITestRunner runner, CaseReport report, string worker)
    {
        this.runner = runner; this.report = report; this.worker = worker;
    }
    public override void Run()
    {
        var before=cases;
        runner.Run(this, TestFilter.Empty);
        if (cases==before) throw new InvalidOperationException("NUnit completed without reporting any test cases.");
    }
    public override void Dispose() => runner.Dispose();
    public void OnTestEvent(string xml)
    {
        var node = XElement.Parse(xml);
        if (node.Name != "test-case") return;
        Interlocked.Increment(ref cases);
        var status = (string?)node.Attribute("result") switch {
            "Passed" => "passed", "Failed" => "failed", "Skipped" => "skipped", _ => "unknown"
        };
        string? failureKind = status != "failed" ? null : node.Attribute("label") == null ? "assertion" : "unknown";
        var detail = node.Element("failure") ?? node.Element("reason");
        var label = node.Attribute("classname")?.Value + "::" + node.Attribute("name")?.Value;
        var hasStart = DateTimeOffset.TryParse((string?)node.Attribute("start-time"),CultureInfo.InvariantCulture,
            DateTimeStyles.AssumeUniversal, out var start);
        var hasDuration = double.TryParse((string?)node.Attribute("duration"), CultureInfo.InvariantCulture, out var duration);
        report.Add(worker,label,status,hasDuration ? duration*1000 : null,hasStart ? start.ToUnixTimeMilliseconds() : null,
            failureKind,(string?)detail?.Element("message"),(string?)detail?.Element("stack-trace"));
    }
}
