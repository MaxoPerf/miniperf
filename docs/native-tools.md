# Native tool discovery

The native resolver checks an explicitly configured absolute executable first, then `PATH`, and finally its pinned managed cache or download when a distribution is available. It runs each candidate's version command before use. An invalid configured executable fails with a prerequisite error. k6 must be at least 0.54.0, JMeter at least 5.6.3, and Java at least 8. JMeter requires Java; miniperf never installs system packages or escalates privileges. `MINIPERF_K6_PATH` and `MINIPERF_JMETER_PATH` select explicit executables. Java can be selected with `javaPath` or `JAVA_HOME`.

Managed downloads are currently offered for Linux x64 and arm64 only. k6 uses the platform-specific 0.54.0 archive; JMeter uses its 5.6.3 binary archive for both architectures. Other platforms require an installed executable. The cache defaults to `$XDG_CACHE_HOME/miniperf/tools`, or `~/.cache/miniperf/tools` when `XDG_CACHE_HOME` is absent. The resolver accepts an alternate cache, HTTP(S) proxy, mirror base URL and cancellation signal. A mirror is tried first; the pinned upstream URL is a fallback. Archive SHA-256, extracted contents and version are checked before use, including on warm cache reads. Downloads-disabled and offline operation permit verified cache hits and fail when no usable executable or cache is available.

## Functional runners

On Linux x64 and arm64, a YAML execution that selects `mocha`, `newman`, `pytest` or `robot` can acquire its runner on first use. Supply the test script in the scenario. The JavaScript runners need Node.js and npm on `PATH`. The Python runners need Python 3.8 or newer at `python3`.

| Executor | Managed version | Download and verification |
| --- | --- | --- |
| Mocha | 11.1.0 | npm installs the bundled lockfile into a temporary directory and checks SHA-512 integrity for each required package. |
| Newman | 6.2.1 | npm uses the same isolated installation process with Newman's own lockfile. |
| pytest | 8.3.4 | miniperf verifies the SHA-256 of pytest and its pinned dependency wheels from PyPI. The runner imports the wheels directly. |
| Robot Framework | 7.2.2 | miniperf verifies the Robot wheel and the PyYAML 6.0.3 source archive from PyPI. It loads PyYAML's portable implementation for YAML variable files. |

To warm the default cache, run the suite once with downloads enabled. To use the cache offline, add the following module settings for the executor in your YAML. `cache-dir` can also point to a cache restored from an offline bundle. Project-specific test libraries remain project prerequisites.

```yaml
modules:
  mocha:
    cache-dir: /srv/test-cache/miniperf/tools
    downloads-disabled: true
```

A managed run uses a private working directory and checks its packages on every launch. The npm install disables package lifecycle scripts, places its dependencies in the run directory and stores tarballs in the dedicated tool cache. The Python cache contains the original distributions with their license files. The npm mirror setting accepts a registry base URL. A Python mirror serves the original files by basename. Both use the official upstream as a fallback and retain the same pinned hashes. The module's `proxy` setting accepts an HTTP(S) proxy URL.

For an existing installation, set `modules.<executor>.path` to an absolute executable path, or use `MINIPERF_MOCHA_PATH`, `MINIPERF_NEWMAN_PATH`, `MINIPERF_PYTEST_PATH` or `MINIPERF_ROBOT_PATH`. The runner probes the configured path before use. Without an override, it probes the executable on `PATH` before using its managed distribution. The existing `command` setting selects a custom launcher. Choose either `path` or `command` for a module. The `install-checker` service can include any of the four runners to warm or verify its cache before running a suite.

The pinned k6 checksums come from the [0.54.0 release checksum file](https://github.com/grafana/k6/releases/download/v0.54.0/k6-v0.54.0-checksums.txt). The JMeter archive's SHA-256 was calculated from the official 5.6.3 distribution after verifying its [published SHA-512](https://downloads.apache.org/jmeter/binaries/apache-jmeter-5.6.3.tgz.sha512). These are independent third-party downloads; their included licenses and notices remain in the extracted distributions.

`resolveNativeTool(name, options)` returns `{ path, version, source, env }`. Pass the returned `env` when launching the tool; it carries the selected Java home. `source` is `configured`, `path`, or `managed`. Programmatic callers may supply a trusted, digest-pinned alternate manifest. The same resolver should be used by both execution and install checking so that discovery and version requirements agree.
