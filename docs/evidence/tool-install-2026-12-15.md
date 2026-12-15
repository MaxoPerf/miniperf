# Tool installation audit, 2026-12-15

Linux x64 (Ubuntu 26.04), Node 22.22.0, empty `HOME` and `XDG_CACHE_HOME`, a `PATH` without preinstalled test tools. Every acquisition ran through `miniperf --install-tools` with `modules.install-checker.include=<tool>` unless noted. The offline check used `HTTPS_PROXY=http://127.0.0.1:9` or `downloads-disabled`.

## Results

| Tool | How MiniPerf gets it | Clean install | Checksum enforced | Blocked network | Smoke | Gaps |
| --- | --- | --- | --- | --- | --- | --- |
| k6 0.54.0 | GitHub release archive, pinned SHA-256 per OS and CPU | Pass | Yes. A wrong pin is refused with `SHA-256 mismatch` and nothing is cached | Names `ECONNREFUSED`, proxy, mirror and cache options after about 60 s of retries. A dead mirror falls back to upstream | 1 iteration | No Windows arm64 build. xk6 builds are not supported |
| Vegeta 12.13.0 | GitHub release archive, pinned | Pass, also with `cacheDir` from YAML | Same installer as k6 | Same as k6 | 2 samples | No Windows arm64 pin |
| JMeter 5.6.3 | Apache archive, pinned, then `archive.apache.org` | Pass with a JDK 17 JRE on `PATH` | Yes, plus extracted-tree comparison on every warm read | Same as k6, once per URL | 1 iteration | Needs Java. Without it: `Java 8 or newer is required` |
| Java | System only (`PATH`, `JAVA_HOME`, `java-path`) | Not installed by MiniPerf | Not applicable | Not applicable | Version probe | A clean machine needs a JRE first |
| JMeter plugins (9 default, 5 support JARs, protocol plugins) | Maven Central, GitHub and pinned raw URLs | Pass for the 14 baseline JARs | Yes, per JAR. A wrong digest stops preparation | Same message as other package files | Version probe of JMeter | The plugins manager is not used |
| Locust 2.47.0 | Pinned wheels from PyPI into a temporary venv | Pass with CPython 3.11 | Yes, `pip --require-hashes` and SHA-256 cache | Names the network code and options | 1 iteration | Managed install needs CPython 3.11 on Linux. Python 3.14 alone is refused. Set `python-path` |
| Molotov 2.6 (`auto-install: true`) | Pinned wheels and source archive | Pass with CPython 3.11 | As Locust | As Locust | Version probe | As Locust, and opt-in |
| Mocha 11.1.0, Newman 6.2.1 | `npm ci` from the bundled lockfile | Pass | npm SRI (SHA-512) per package | Names the options. npm 10 printed no error code behind the blocked proxy | Packaged qualification ran each one, then again offline | Linux only for managed installs |
| pytest 8.3.4, Robot 7.2.2 | Pinned wheels (and the PyYAML sdist) | Pass | SHA-256 | As Locust | As Mocha | Linux only for managed installs. A program on `PATH` wins over the managed one |
| Playwright 1.59.1 browsers and ffmpeg | Not acquired by MiniPerf. `doctor` detects them and prints the install command | Firefox, WebKit and ffmpeg downloaded into an empty `PLAYWRIGHT_BROWSERS_PATH`. Chromium failed with HTTP 403, `not available in your location`, from this host | Playwright's own | Playwright's own | Firefox launched and recorded video. WebKit lacks system libraries here. Chromium untested | Ubuntu 26.04 needs `PLAYWRIGHT_HOST_PLATFORM_OVERRIDE`. Chrome and Edge are system installs |
| Gatling | System: `MINIPERF_GATLING_PATH`, Maven repository and JDK | Not run | None by MiniPerf | Not applicable | Not run | No install-checker entry |
| Selenium, ChromeDriver, geckodriver | System | Not run | None by MiniPerf | Not applicable | Not run | No install-checker entry |
| JUnit, TestNG 7.10.2 | User `CLASSPATH` | Not run | None by MiniPerf | Not applicable | Not run | No install-checker entry |
| Siege, ApacheBench, Tsung, Grinder | System (`PATH`, `MINIPERF_*_PATH`, `MINIPERF_GRINDER_HOME`) | Not run | None by MiniPerf | Not applicable | Not run | No install-checker entry |

`install-checker` accepts k6, jmeter, java, vegeta, mocha, newman, pytest, robot, locust, molotov and plugin installers. Any other name fails the check.

## Pin reachability

`HEAD` requests returned success for all 97 URLs in the native manifests (Linux, macOS and Windows, x64 and arm64), the Apache archive mirror and the three Python pin files, and for the baseline and protocol JMeter plugin URLs. No other-platform archive was downloaded or executed.

## Defects fixed in this change

1. `HTTPS_PROXY`, `HTTP_PROXY` and `NO_PROXY` were ignored for archive, JAR and wheel downloads.
2. A blocked network reported only `fetch failed`, and locked npm and wheel failures gave no next step.
3. A broken program on `PATH` failed as `Could not verify the pytest executable` without saying which program. Found with a stale `~/.local/bin/pytest`.
4. `doctor` told users to run unversioned `npx playwright-core install`, which can fetch another release with other browser revisions.
5. `doctor` did not check the video encoder, and a missing encoder ended the run with an uncaught Playwright exception.

## Already failing on the base branch

`test/journey-native-purity.test.mjs`, "native journey engine closure", fails with `ENOENT` for `keys/maxoperf-plugin-root.pub.pem`. The file is absent in the base worktree too.

## Test runs

A run of the doctor, install, tool, browser, recording, functional and docs test files had 324 tests: 236 passed, 87 were skipped and 1 failed. The failure is `test/plugin-tools.test.mjs`, "packed CLI selects external installers in YAML": the CLI refused an unsigned fixture plugin. This change does not touch plugin trust. The test was not re-run on the base branch. The full suite was not run.
