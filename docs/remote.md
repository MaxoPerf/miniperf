# Remote bridge executors

The remote executors support limited native input modes on an explicitly configured Linux bridge. Set `modules.<executor>.bridge-url` to its URL and, if required by that bridge, `bridge-token` for a bearer token. Non-loopback HTTP URLs are rejected; use HTTPS for a remote bridge. The bridge must provide its Linux `rootPath` and implement `/info`, `/command`, `/upload`, and `/file`. The runner creates a unique working directory, uploads the specified script and optional relative `scenario.files`, then runs the engine already installed on that worker. It records the child exit status separately, pulls the result in bounded chunks and feeds the same readers used by local or replay execution. A missing exit status or result fails the run. Cancellation checks the returned PID's command identity before sending TERM, then waits for the wrapper to exit.

Supported inputs are deliberately narrow:

- `remote-jmeter`: a prepared JMX with `scenario.script`.
- `remote-pytest`: a single native pytest file; the worker needs Python and pytest.
- `remote-playwright`: a single native spec; the worker needs Node and Playwright installed. Include any required configuration and resources in `scenario.files`.
- `remote-junit`: a compiled test JAR in `scenario.script` plus a relative `scenario.console-jar` referring to a compatible JUnit platform console standalone JAR. This mode consumes the Jupiter XML report.
- `remote-selenium`: a native Selenium pytest file with `scenario.runner: pytest`; the worker needs its browser, driver, Python and pytest. Apiritif and other Selenium delegate modes are not implemented.

These paths do not generate or transform scripts, install tools, support execution load overrides, stream while tests run, or provide remote live control. Unsupported settings fail rather than being ignored. Legacy JTL may not distinguish response-code failures from assertion failures; the replay reader preserves those as unclassified. The native modes above differ from the stock bridge runners and do not establish parity. Local protocol-double tests record commands but do not execute them or establish interoperability with a real bridge; E20–E24 remain unqualified.

`MINIPERF_REAL_BRIDGE_PYTHON=/path/to/python node --test test/remote-live.test.mjs` runs a controlled bridge on loopback that starts a real local pytest process and consumes its XML. The named interpreter must have pytest installed. The fixture accepts only commands needed for its disposable working directory; this test is skipped when the interpreter is not supplied. It does not stand in for qualification against a deployed bridge or a remote worker.
