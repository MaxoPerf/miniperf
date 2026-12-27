# Install MiniPerf

Use Node.js 22.16 or later (not 23) and npm. Local execution needs no MaxoPerf account.

## Install the matching CLI and SDK

Run one command with npx or install the CLI globally to use `miniperf` in the rest of the guides.

```bash
npx @maxoperf/miniperf --help
npm install -g @maxoperf/miniperf
miniperf --version
miniperf --help
```

For CI, install an exact version in your project and commit the lockfile. On the build machine, restore the pinned packages and call the local executable.

```bash
npm install --save-dev --save-exact @maxoperf/miniperf
npm ci
npx miniperf --version
```

Check `miniperf --version` against the features you need. The bundled SDK and both long flag spellings require 0.1.1 or later.

The optional platform CLI installs with `npm install -g @maxoperf/cli`. Check `maxoperf miniperf review --help` for saved-test commands. The separate `@maxoperf/tunnel` client connects a port to a workspace tunnel.

## Verify the CLI without generating traffic

From the checkout root, replay the [recorded checkout](../../examples/performance/checkout/run.yml) into a fresh output directory. The recording contains an intentional failed assertion.

The file [`run.yml`](../../examples/performance/checkout/run.yml):

<!-- file: examples/performance/checkout/run.yml -->
```yaml
# Catch a checkout failure hidden behind HTTP 200
# The external results loader reads checkout.jtl. The passfail rule marks the run
# failed if any sample fails and lets processing continue.
execution:
  - executor: external-results-loader
    scenario: checkout
    data-file: checkout.jtl
scenarios:
  checkout: {}
reporting:
  - module: passfail
    criteria:
      - fail>0, continue as failed
```

```bash
miniperf -n -o settings.artifactsDir=./offline-results examples/performance/checkout/run.yml
```

Expect **exit 3**. Inspect the result in a separate command. One transaction failed its content check in 186 ms even though the HTTP response was successful.

```bash
miniperf inspect ./offline-results --plain --filter=failed_assertion
```

## Check automatic installations

MiniPerf checks an explicit tool path first, then searches `PATH`. Where a managed distribution exists, it can fetch and verify that distribution when no executable is found. A broken explicit path fails the check. MiniPerf leaves operating system packages to you.

| Test | What to provide | What MiniPerf can acquire |
| --- | --- | --- |
| k6 | A supported OS and CPU | k6 0.54.0 |
| JMeter | Java 8 or later, available on `PATH` or through `JAVA_HOME` | JMeter 5.6.3 and required pinned plugin files |
| Locust | CPython 3.11 with venv and ensurepip on supported Linux systems | Locust 2.47.0 and verified dependencies in a temporary environment |
| Molotov | An installed runner, or enable `modules.molotov.autoInstall` with the Python prerequisites | Molotov 2.6 when enabled |
| Mocha, Newman, pytest, Robot Framework | Node and npm for JavaScript, or Python 3.8+ for Python runners, plus project dependencies | On Linux x64 and arm64, pinned Mocha 11.1.0, Newman 6.2.1, pytest 8.3.4 or Robot Framework 7.2.2 |
| Browser journey | Install the selected browser and its system dependencies | Run `miniperf doctor examples/api/journey/tunnel.yaml --json` to check prerequisites offline |

The managed k6 and JMeter archives cover Linux and macOS on x64 and arm64, plus Windows x64. For managed Locust on Linux x64 or arm64, use glibc 2.26 or later. Molotov needs glibc 2.17 or later. The Playwright and Selenium lab scripts have their own project dependencies. Follow their setup instructions before running the YAML.

## Warm and check a cache
Use either `miniperf -install-tools` or `miniperf --install-tools`. Both spellings work for every built-in alias and long option. Keep short flags such as `-o` unchanged.

Run these commands in order. The first can download k6. The second requires an installed executable or verified local cache. Both exit before workload execution.

```bash
miniperf -install-tools -o modules.install-checker.include=k6
miniperf -install-tools -o modules.install-checker.include=k6 -o modules.install-checker.offline=true
```

Look for `k6: 0.54.0 (managed)` and zero samples. A tool discovered on `PATH` can satisfy the check without populating the managed cache. To prepare JMeter separately, run the following after installing Java.

```bash
miniperf -install-tools -o modules.install-checker.include=java
miniperf -install-tools -o modules.install-checker.include=jmeter
```

The JMeter check also verifies the baseline plugin set. Keep the built-in `-install-tools` alias available by leaving out `-n` for these checks.

The default native cache is `$XDG_CACHE_HOME/miniperf/tools` or `~/.cache/miniperf/tools`. To select an isolated cache, append `-o modules.k6.cacheDir=./native-cache` to **both** k6 checks and the actual local run. To block tool downloads during that run, also add `-o modules.k6.downloadsDisabled=true`. These settings leave test requests enabled. Follow the [offline bundle guide](../../docs/distribution.md) for a disconnected machine.

## Pin the executable and troubleshoot

To use an approved distribution, verify the binary against your approved checksum and set its absolute path. The native version checks accept compatible installed releases, so an exact CLI pin by itself leaves room for different executor versions.

```bash
export MINIPERF_K6_PATH=/opt/k6/bin/k6
export MINIPERF_JMETER_PATH=/opt/apache-jmeter-5.6.3/bin/jmeter
export JAVA_HOME=/opt/jdk-21
miniperf -install-tools -o modules.install-checker.include=k6
miniperf -install-tools -o modules.install-checker.include=jmeter
```

Replace the example paths with your installations. For Locust, `MINIPERF_LOCUST_PATH` selects the executable. Set `modules.locust.version` for an exact match or `modules.locust.autoInstall` to `false` to require a local installation.

- **Wrong CLI or missing option.** In Bash, run `type -a miniperf` and `miniperf --version`. Put your pinned project's `node_modules/.bin` first on `PATH`.
- **Missing or corrupt offline cache.** Check the cache root, OS and CPU. Warm a fresh directory on a connected machine using the same build. Keep checksum verification enabled.
- **Java or JMeter probe failed.** Check `"$JAVA_HOME/bin/java" -version` and the selected JMeter path. An invalid configured executable stops discovery.
- **Unknown alias or missing executor.** The `-n` option drops defaults. Use an explicit `executor` or supply `-o settings.defaultExecutor=jmeter` for the [mixed example](../../examples/performance/mixed-load/group.yaml).

See [native tool discovery](../../docs/native-tools.md) for archive verification, mirrors and the full prerequisite matrix.
