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
        var detail = node.Element("failure") ?? node.Element("reason");
        report.Add(worker, new {
            result=(string?)node.Attribute("result"), name=(string?)node.Attribute("name"),
            classname=(string?)node.Attribute("classname"), label=(string?)node.Attribute("label"),
            start=(string?)node.Attribute("start-time"), duration=(string?)node.Attribute("duration"),
            message=(string?)detail?.Element("message"), stacktrace=(string?)detail?.Element("stack-trace")
        });
    }
}
