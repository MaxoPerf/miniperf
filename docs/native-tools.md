# How engine tools are found and installed

The native resolver checks an explicitly configured absolute executable first, then `PATH`, and finally its pinned managed cache or download when a distribution is available. It runs each candidate's version command before use. An invalid configured executable fails with a prerequisite error. k6 must be at least 0.54.0, JMeter at least 5.6.3, and Java at least 8. JMeter requires Java; miniperf never installs system packages or escalates privileges. `MINIPERF_K6_PATH` and `MINIPERF_JMETER_PATH` select explicit executables. Select Java with `modules.jmeter.java-path` in YAML or with `JAVA_HOME`.

| Platform | k6 0.54.0 | JMeter 5.6.3 | Vegeta 12.13.0 |
| --- | --- | --- | --- |
| Linux x64 and arm64 | CPU-specific release tarball | `bin/jmeter` from the Apache binary tarball | CPU-specific tarball |
| macOS x64 and arm64 | CPU-specific release ZIP | Java runs `bin/ApacheJMeter.jar` from the same Apache tarball | CPU-specific tarball |
| Windows x64 | `k6.exe` from the Windows x64 release ZIP | Java runs `bin/ApacheJMeter.jar` from the same Apache tarball | Windows x64 ZIP |

The resolver pins SHA-256 for each downloaded archive. The k6 values come from the release checksum list. The Apache tarball was also checked against its published SHA-512. Linux CI exercises k6, JMeter and Vegeta. Desktop CI ran k6 and JMeter through a clean installation of the packed CLI on macOS x64, macOS arm64 and Windows x64. Each engine ran cold and again from its verified cache with downloads disabled. [Desktop qualification results](https://github.com/MaxoPerf/miniperf/actions/runs/48783350858) · [k6 release checksums](https://github.com/grafana/k6/releases/download/v0.54.0/k6-v0.54.0-checksums.txt) · [Apache distribution checksum](https://downloads.apache.org/jmeter/binaries/apache-jmeter-5.6.3.tgz.sha512)

See [preparing Vegeta for offline use](vegeta.md#prepare-vegeta-without-sending-traffic) for a complete example. Use `MINIPERF_VEGETA_PATH` to select an installed binary.

On Windows, the resolver searches each directory in `Path` for `k6.exe`, `java.exe`, or JMeter's `jmeter.exe` and `jmeter.bat`. A configured Apache `bin/jmeter.bat` selects the adjacent `ApacheJMeter.jar`. You can also configure that JAR directly. miniperf launches it through the verified Java executable with individual arguments, including paths containing spaces. The managed macOS distribution also uses this Java entrypoint for paths containing spaces. For JVM settings, use `JAVA_TOOL_OPTIONS` with the direct JAR launcher. Customizations in `setenv.bat` apply only when running the batch script itself. On other OS and architecture pairs, configure an installed native executable.

Downloads of archives, plugin JARs and Python distributions use the module's `proxy` setting. Without one they read `HTTPS_PROXY` (`HTTP_PROXY` for an `http:` URL) and honor `NO_PROXY`, as curl does. npm receives the same environment. A failed download names the network error code and never prints the URL. On an air-gapped machine, restore a warmed cache and set `MINIPERF_DISABLE_DOWNLOADS=1`, or point `mirror` at an internal server. Connection failures are retried for about a minute per URL before that message appears. When several hosts are listed, a host that delivers no bytes for 60 seconds, or less than 100 KB per second over at least 60 seconds, is abandoned and the next one is tried. The last host may be as slow as it is. Plugin JARs also try Google's Maven Central mirror (`maven-central.storage-download.googleapis.com`), so restrictive egress allowlists need that host.

A program found on `PATH` takes precedence over the managed distribution. If it fails its version check, MiniPerf stops and names that program. Repair or remove it, or set `modules.<executor>.path`.

The cache defaults to `$XDG_CACHE_HOME/miniperf/tools`, or `~/.cache/miniperf/tools` when `XDG_CACHE_HOME` is absent. The resolver accepts an alternate cache, HTTP(S) proxy, mirror base URL and cancellation signal. MiniPerf tries the mirror first, then the upstream URL. For the built-in JMeter distribution it also tries `dlcdn.apache.org`, the Apache archive and the copy of that archive at `repo.huaweicloud.com`, with the same version and checksum. Custom distributions keep their own source URLs. Archive SHA-256, extracted contents and version are checked before use, including on warm cache reads. Downloads-disabled and offline operation permit verified cache hits and fail when no usable executable or cache is available.

## Install engines into a folder

To bake engines into an image or to prepare an offline machine, install them from pinned files into one folder. Each engine goes to `TOOLS_DIR/<engine>/<version>/`, and `tools.json` lists the name, version, source and SHA-256 of every downloaded file. Node packages are listed with their npm integrity value instead. That value is a SHA-512 digest of the package file, which npm checks on install, and it is accepted as the integrity check for these packages. The versions apiritif 1.1.3 and selenium 4.55.0 are the latest at lock time; they are accepted pins.

```bash
miniperf --install-tools k6,jmeter@5.5,jmeter@5.6.3,gatling,grinder,locust,apiritif,selenium,pytest,playwright,robot,mocha,vegeta,molotov,cpython,java,java8,maven,dotnet,chrome,chromedriver,firefox,geckodriver,edge,msedgedriver,junit,testng \
  --tools-dir /opt/maxoperf/tools
```

`--tools-dir` makes the word after `--install-tools` an engine list. Without it, that word is a config file and the present check runs. The same install works with `-o modules.install-checker.include=LIST -o modules.install-checker.tools-dir=DIR`.

To let the `ab`, `siege` and `tsung` executors use the installed copy, set `MINIPERF_TOOLS_DIR` to the same folder. Order of choice: the `path` setting, `MINIPERF_AB_PATH` (or `_SIEGE_PATH`, `_TSUNG_PATH`), the copy in `MINIPERF_TOOLS_DIR`, the program on `PATH`, then the copy that MiniPerf downloads into its cache on the first run. The Tsung executor then also uses the DTD that ships in the archive.

| Engine | Version | Where it lands |
| --- | --- | --- |
| `k6` | 0.54.0 | `k6/0.54.0/k6` |
| `vegeta` | 12.13.0 | `vegeta/12.13.0/vegeta` |
| `jmeter` | 5.6.3 (default) or `jmeter@5.5` | `jmeter/<version>/`, with the default plugins, their libraries and the protocol plugins in `lib/ext` |
| `gatling` | 3.9.5 | `gatling/3.9.5/` (needs Java to run) |
| `grinder` | 3.11 | `grinder/3.11/` (needs Java to run) |
| `mocha`, `playwright` | 11.1.0, 1.63.0 | `<engine>/<version>/node_modules/`, installed by `npm ci` from a lock file. Playwright browsers are not part of it |
| `cpython` | 3.11.18 | `cpython/3.11.18/`, a private CPython 3.11 (python-build-standalone) |
| `java` | 17.0.21.1 | `java/17.0.21.1/`, an Eclipse Temurin 17 JDK with `javac` (on macOS the home is `Contents/Home`). A `java` on PATH counts only when it works: on macOS `/usr/bin/java` and `/usr/bin/javac` are placeholders until a JDK is installed, so MiniPerf then installs its own JDK |
| `java8` | 8u514 | `java8/8u514/`, Eclipse Temurin 8 (Azul Zulu 8 on Apple silicon). Grinder 3.11 does not start on Java 9 or newer |
| `maven` | 3.9.9 | `maven/3.9.9/`, Apache Maven for the generated Gatling build |
| `dotnet` | 8.0.428 | `dotnet/8.0.428/`, the .NET 8 SDK |
| `chrome`, `chromedriver` | 159.0.8154.112 | `<engine>/159.0.8154.112/`, Chrome for Testing and the ChromeDriver of the same version. Install both: a driver must match its browser |
| `ab`, `siege`, `tsung` | 2.4.66, 4.1.6, 1.8.0 | `<engine>/<version>/bin/<engine>`. These projects publish source only, so MiniPerf builds them from pinned source in `.github/workflows/classic-builds.yml` and publishes checksummed archives (`<tool>-<version>-<os>-<arch>.tar.gz`, release `tools-<date>`). Siege and Tsung are GPL: the release holds their source and the build scripts. Tsung carries its own Erlang/OTP 27. Each archive holds the licence texts of what it links or ships (OpenSSL, APR, Erlang/OTP) in `licenses/`, and a build fails without them. A system without a published build stops with the reason and a container command |
| `firefox`, `geckodriver` | 153.9.0esr, 0.37.1 | `firefox/153.9.0esr/` (Mozilla ESR) and the driver for it |
| `edge`, `msedgedriver` | 159.0.4402.72 | `edge/<version>/`, Microsoft Edge 159 unpacked from the official `.deb` (Linux x64) or `.pkg` (macOS) without administrator rights, and the driver of the same version. Windows ships Edge, so `edge` has no Windows build (see below) |
| `junit`, `testng` | 1.14.5, 7.10.2 | `junit/<version>/` holds the JUnit console launcher jar. `testng/<version>/` holds TestNG, and its JCommander, SLF4J and jQuery jars in `lib/ext/`. Both come from Maven Central |
| `apiritif`, `selenium`, `pytest`, `robot`, `locust`, `molotov` | 1.1.3, 4.55.0, 8.3.4, 7.2.2, 2.47.0, 2.6 | one shared folder `python/`, also for the packages they need. Put it on `PYTHONPATH` |

A name without a version installs the first version of that row. An unknown engine or version stops with its name. A changed byte in a download, an archive entry that leaves the folder and a link in an archive all stop the install for that engine, and the other engines still run. Archives unpack only inside the folder.

The Python packages are locked wheels for CPython 3.11 on Linux x64 and arm64, macOS x64 and arm64, and Windows x64, plus three source packages that build offline. A row of the lock that names a system replaces the general row of the same package for that system. macOS has no wheel of gevent 26.9.0, so macOS locks gevent 25.5.1 with geventhttpclient 2.5.1, and macOS x64 locks cryptography 48.0.1 with pyOpenSSL 26.2.0, the newest sets that have wheels. Windows adds colorama. The install uses `python3.11` (or `python3` or `python` of that version) with pip when the machine has one. Without it MiniPerf installs its own `cpython` into the same folder first and uses that.

### Runtimes that engines need

An engine that needs Java or .NET finds it on `PATH` first. A machine without one gets the pinned copy in `~/.cache/miniperf/tools` (or `$XDG_CACHE_HOME/miniperf/tools`), and nothing else on the machine changes. JMeter, JUnit, TestNG, NUnit and xUnit do this on their first run. JMeter 5.5 and 5.6.3, Gatling 3.9.5, Grinder, JUnit and TestNG all run on the one JDK 17, and JUnit and TestNG compile, so the install is a JDK and a Java runtime alone does not count. With `MINIPERF_DISABLE_DOWNLOADS=1` a missing runtime stops the run before any traffic and names the program. A system without a build (for example Windows on ARM) stops with `java has no build for windows-arm64. Use the container image.`

| Runtime | Linux x64, arm64 | macOS x64, arm64 | Windows x64 |
| --- | --- | --- | --- |
| CPython 3.11.18 | yes | yes | yes |
| JDK 17.0.21.1 | yes | yes | yes |
| JDK 8u514 (Grinder) | yes | yes | yes |
| Maven 3.9.9 (Gatling) | yes | yes | yes |
| .NET SDK 8.0.428 | yes | yes | yes |
| Chrome for Testing 159 with ChromeDriver, Firefox ESR 153.9.0 with geckodriver 0.37.1 | yes | yes | yes |
| Microsoft Edge 159 with msedgedriver 159 | yes (x64; Microsoft has no arm64 build) | yes | the installed Edge (Windows ships it), with msedgedriver 159 |
| JUnit console launcher 1.14.5, TestNG 7.10.2 with its libraries | yes | yes | yes |

Archives may contain links (macOS Chrome and the runtimes do). MiniPerf accepts a link only when it is relative and points inside the same archive, and only for these downloads.

The runtimes are separate third-party downloads that keep their own licences and notices inside the unpacked folder.

| Runtime | Source | Licence | Pinned by |
| --- | --- | --- | --- |
| CPython | [python-build-standalone 20261215](https://github.com/astral-sh/python-build-standalone/releases/tag/20261215) | Python Software Foundation License, with the licences of the bundled libraries in the archive | SHA-256 from the release `SHA256SUMS` |
| Eclipse Temurin JDK 17 | [temurin17-binaries jdk-17.0.21.1+2](https://github.com/adoptium/temurin17-binaries/releases/tag/jdk-17.0.21.1%2B2) | GPL-2.0 with the Classpath Exception | SHA-256 from the release `.sha256.txt` files |
| Chrome for Testing | [googlechromelabs.github.io/chrome-for-testing](https://googlechromelabs.github.io/chrome-for-testing/) | Chrome and ChromeDriver terms; the licences are in the archive | SHA-256 computed on the downloaded file, because the project publishes no checksums |
| geckodriver | [mozilla/geckodriver v0.37.1](https://github.com/mozilla/geckodriver/releases/tag/v0.37.1) | MPL-2.0 | SHA-256 from the release page |
| Eclipse Temurin JDK 8 and Azul Zulu 8 | [temurin8-binaries jdk8u514-b01](https://github.com/adoptium/temurin8-binaries/releases/tag/jdk8u514-b01), [cdn.azul.com](https://cdn.azul.com/zulu/bin/) | GPL-2.0 with the Classpath Exception | SHA-256 from the Temurin `.sha256.txt` files and from the Azul metadata API |
| Apache Maven 3.9.9 | [repo1.maven.org](https://repo1.maven.org/maven2/org/apache/maven/apache-maven/3.9.9/), then [archive.apache.org](https://archive.apache.org/dist/maven/maven-3/3.9.9/binaries/), then the copy of that archive at [repo.huaweicloud.com](https://repo.huaweicloud.com/apache/maven/maven-3/3.9.9/binaries/) | Apache-2.0 | Apache publishes SHA-512 only; the ZIP was checked against it and the SHA-256 computed then is the pin |
| Firefox ESR | [archive.mozilla.org](https://archive.mozilla.org/pub/firefox/releases/153.9.0esr/) | MPL-2.0 with the licences of its components in the archive | SHA-256 from the release `SHA256SUMS` |
| msedgedriver | [msedgedriver.microsoft.com](https://msedgedriver.microsoft.com/) | Microsoft Edge WebDriver licence (in the archive) | SHA-256 computed on the downloaded file, because Microsoft publishes no checksums |
| Microsoft Edge | [packages.microsoft.com](https://packages.microsoft.com/repos/edge/) (Linux), the Microsoft Edge download feed (macOS) | Microsoft Edge terms; the licence is in the package | SHA-256 from the official release feed `edgeupdates.microsoft.com` |
| JUnit console launcher, TestNG, JCommander, SLF4J, jQuery | [repo1.maven.org](https://repo1.maven.org/maven2/) | EPL-2.0 (JUnit), Apache-2.0 (TestNG, JCommander), MIT (SLF4J, jQuery) | SHA-256 published next to each file, or computed on the downloaded file where Central has none |
| .NET SDK 8 | [builds.dotnet.microsoft.com](https://dotnet.microsoft.com/download/dotnet/8.0) | MIT, with the third-party notices in the archive | SHA-512 from the official `releases.json` was checked on each archive, and the SHA-256 computed then is the pin |

A second install changes nothing and downloads nothing. With `MINIPERF_DISABLE_DOWNLOADS=1` an installed folder passes and an empty one fails with the engine name.

## Browsers and drivers

Selenium, WebdriverIO and Playwright tests install the browser that they name, and the driver that matches it, on first use. They run from the MiniPerf cache, and nothing else on the machine changes. A second run needs no network.

| Browser | Where it comes from | Driver |
| --- | --- | --- |
| Chrome | Chrome for Testing 159 in the cache; or the Chrome that the test names (`chromeBinary`, `goog:chromeOptions.binary`) | ChromeDriver of the same major version |
| Firefox | Firefox ESR 153.9.0 in the cache. Linux unpacks the `.tar.xz` with `tar` and `xz`, or with Python's `tarfile` when the machine has no `xz` (the Python on `PATH`, else MiniPerf's own); macOS mounts the disk image read-only; Windows runs Mozilla's installer silently into the cache folder (no administrator rights; it has no extract-only mode, so the options turn off shortcuts, the maintenance service and the default-browser agent) | geckodriver 0.37.1 |
| Edge | The installed Edge. Without one, Linux x64 gets Edge 159 from Microsoft's official `.deb` and macOS from the official `.pkg` (`pkgutil --expand-full`), both unpacked into the cache without administrator rights and without installing anything. Windows ships Edge: when it is missing the run stops with the link to install it. Linux arm64 has no Edge build | msedgedriver of the Edge's major version (159 is pinned) |

A browser that the test names gets the driver of its version. When MiniPerf has none for that major version, Selenium or WebdriverIO downloads the one that fits, so a Chrome or Edge that updated itself keeps working. With downloads off the run stops and says which version MiniPerf has. A `driverPath` or a `wdio:*driverOptions.binary` that the test sets is used as it is. A `SE_CHROMEDRIVER` of a container image, a remote grid or a cloud provider leaves everything unchanged. With `MINIPERF_DISABLE_DOWNLOADS` and nothing in the cache, the system's own browser handling stays in charge.

- Selenium (generated and your own Python tests): your test code is scanned for `webdriver.Chrome`, `Firefox` and `Edge` (and their options classes). Drivers go first on `PATH`; a single named browser is passed as `SE_BROWSER_PATH`.
- WebdriverIO: every `capabilities` entry that names `chrome`, `firefox` or `MicrosoftEdge` gets the binary and the driver binary, unless it names them.
- Playwright: `playwright.config.*` is scanned for the browsers it names (Chromium by default). They are installed with the project's own `playwright install`, into Playwright's own cache, so an install that is already there is reused. As root on Linux the system libraries come with it (`--with-deps`).
- MiniPerf's own browser steps use the same rule: Playwright's cache first, then its install. A missing browser or video encoder is installed before the test starts, so the download takes no time from the test.
- On Linux the browser in the cache (Chrome, Firefox and Edge) needs system libraries, GTK for Firefox among them. As root MiniPerf installs them the way `playwright install-deps` does. Otherwise it stops before the test and prints the one command, `npx playwright-core@<version> install-deps <browser>`. It never asks for a password.
- Playwright tests that name the `msedge` channel run MiniPerf's own Edge by path when the machine has none.
- A k6 script that imports `k6/browser` gets the pinned Chrome from the cache as `K6_BROWSER_EXECUTABLE_PATH`, unless you set that variable or k6 finds a Chrome or Chromium itself.
- JUnit uses the console launcher jar of `moduleSettings.consoleJar` when you set one, otherwise the pinned jar from the cache. TestNG uses `testngClasspath`, `additional-classpath`, `CLASSPATH` or `/opt/maxoperf/testng` when present, otherwise the pinned TestNG with its libraries from the cache.

### A browser that Ubuntu does not start

Ubuntu 23.10 and later stop the sandbox of a Chrome or Edge that is not installed system-wide. Selenium then reports `Chrome instance exited`, k6 exits with code 108, and WebdriverIO ends without a sample. MiniPerf prints a warning and leaves the sandbox on. Allow only the browsers in the MiniPerf cache, once, as root. Save this file as `/etc/apparmor.d/miniperf-browsers`:

```text
abi <abi/4.0>,
include <tunables/global>

profile miniperf-browsers /home/*/.cache/miniperf/tools/runtimes/{chrome,edge}/** flags=(unconfined) {
  userns,
}
```

Then load it with `sudo apparmor_parser -r /etc/apparmor.d/miniperf-browsers`. It stays after a restart. If `XDG_CACHE_HOME` moves the cache, change the path in the profile. A Chrome or Edge that comes from its own package needs none of this: name Chrome with `chromeBinary`, and an installed Edge is used first. Firefox and Playwright tests are not affected.

An installed Edge can stop with `Chrome instance exited` on Ubuntu 24.04 too: Ubuntu and the package of Edge each bring an AppArmor profile for it, and with two profiles neither applies. Turn off the one from Ubuntu: `sudo ln -s /etc/apparmor.d/msedge /etc/apparmor.d/disable/ && sudo apparmor_parser -R /etc/apparmor.d/msedge`.

## JMeter plugins

The packaged `modules.jmeter.plugins` list contains nine entries in this order.

| Plugin | Version | Plugin | Version | Plugin | Version |
| --- | --- | --- | --- | --- | --- |
| `jpgc-casutg` | 3.1.1 | `jpgc-dummy` | 0.4 | `jpgc-ffw` | 2.0 |
| `jpgc-fifo` | 0.2 | `jpgc-functions` | 2.2 | `jpgc-json` | 2.7 |
| `jpgc-perfmon` | 2.1 | `jpgc-prmctl` | 0.4 | `jpgc-tst` | 2.6 |

A generated or authored plan loads baseline components referenced by their JMX class or function. For a component referenced indirectly by a script, explicitly add the pinned ID, for example `modules.jmeter.plugins: [jpgc-functions=2.2]`. The JMeter install checker verifies all nine default plugins and their five supplementary JARs. It uses the same SHA-256 cache as execution. Configure `modules.jmeter.mirror` for a mirror serving the original Maven filenames, or set `downloads-disabled: true` to require verified cache hits. Plugin JARs load from a private per-run directory. A missing or corrupt offline JAR stops preparation before JMeter starts.

The nine IDs use the common plugin library 0.7. When a plan combines a baseline component with a generated control or Random CSV Data Set, the JVM loads a single common library. The JMeter 5.6.3 qualification exercised a Dummy Sampler response, a JSONPath extraction and the uppercase function in one plan. A separate HTTP server received the extracted value. [Dummy Sampler](https://jmeter-plugins.org/wiki/DummySampler/)

The `jpgc-json` 2.7 JSON-to-XML sampler also requires XOM. The baseline omits XOM. Direct JMeter 5.6.3 execution of that sampler recorded zero samples and logged `NoClassDefFoundError: nu/xom/ParentNode`, despite process exit 0. Check the native log and sample count when using this optional converter.

## Functional runners

On Linux, macOS and Windows, a YAML execution that selects `mocha`, `newman`, `pytest` or `robot` acquires its runner on first use. Supply the test script in the scenario. The JavaScript runners need Node.js and npm on `PATH`. The Python runners use a Python 3.8 or newer on `PATH` (`python3`, on Windows `python`); without one, MiniPerf installs its own pinned CPython into the tools folder and never changes the system. Managed pytest and Robot start as `python -m pytest` and `python -m robot` on every system, with their locked wheels on `PYTHONPATH`.

| Executor | Managed version | Download and verification |
| --- | --- | --- |
| Mocha | 11.1.0 | npm installs the bundled lockfile into a temporary directory and checks SHA-512 integrity for each required package. |
| Newman | 6.2.1 | npm uses the same isolated installation process with Newman's own lockfile. |
| pytest | 8.3.4 | miniperf verifies the SHA-256 of pytest and its pinned dependency wheels from PyPI. Python imports the wheels directly. |
| Robot Framework | 7.2.2 | miniperf verifies the Robot wheel and the PyYAML 6.0.3 source archive from PyPI. It loads PyYAML's portable implementation for YAML variable files. |

To prevent MiniPerf from fetching missing tools and packages across an entire run, set `MINIPERF_DISABLE_DOWNLOADS=1`. Every nonempty value, including `0`, disables downloads. Unset the variable to allow downloads again. This setting controls dependency acquisition and also keeps MiniPerf from sending [usage data](telemetry.md). Tests can still contact their targets.

To warm the default cache, run the suite once with downloads enabled. To use the cache offline, add the following module settings for the executor in your YAML. `cache-dir` can also point to a cache restored from an offline bundle. Project-specific test libraries remain project prerequisites.

```yaml
modules:
  mocha:
    cache-dir: /srv/test-cache/miniperf/tools
    downloads-disabled: true
```

A managed run uses a private working directory and checks its packages on every launch. The npm install disables package lifecycle scripts, places its dependencies in the run directory and stores tarballs in the dedicated tool cache. The Python cache contains the original distributions with their license files. The npm mirror setting accepts a registry base URL. A Python mirror serves the original files by basename. Both use the official upstream as a fallback and retain the same pinned hashes. The module's `proxy` setting accepts an HTTP(S) proxy URL.

For an existing installation, set `modules.<executor>.path` to an absolute executable path, or use `MINIPERF_MOCHA_PATH`, `MINIPERF_NEWMAN_PATH`, `MINIPERF_PYTEST_PATH` or `MINIPERF_ROBOT_PATH`. The runner probes the configured path before use. Without an override, it probes the executable on `PATH` before using its managed distribution. The existing `command` setting selects a custom launcher. Choose either `path` or `command` for a module. The `install-checker` service can include any of the four runners to warm or verify its cache before running a suite.

For an installed Mocha on Windows, set `modules.mocha.path` to the absolute path to `node_modules/mocha/bin/mocha.js` in your project. The CLI uses Node for the version check and the workload. For pytest and Robot, the Windows qualification used the absolute paths to `Scripts/pytest.exe` and `Scripts/robot.exe` in the project virtual environment. [Desktop qualification](releasing.md#desktop-native-qualification)

The pinned k6 checksums come from the [0.54.0 release checksum file](https://github.com/grafana/k6/releases/download/v0.54.0/k6-v0.54.0-checksums.txt). The JMeter archive's SHA-256 was calculated from the official 5.6.3 distribution after verifying its [published SHA-512](https://downloads.apache.org/jmeter/binaries/apache-jmeter-5.6.3.tgz.sha512). These are independent third-party downloads; their included licenses and notices remain in the extracted distributions.

`resolveNativeTool(name, options)` returns `{ path, version, source, env }`. Pass the returned `env` when launching the tool; it carries the selected Java home. `source` is `configured`, `path`, or `managed`. Programmatic callers may supply a trusted, digest-pinned alternate manifest. The same resolver should be used by both execution and install checking so that discovery and version requirements agree.

The install checker and native runs reuse pinned plugin JARs already present in the selected Apache JMeter distribution. Plugin classes are discovered in `lib/ext`. Dependencies may also reside in `lib`. miniperf verifies the SHA-256 of every matching installed filename, including its canonical release name. A mismatched digest stops preparation. Missing JARs follow the configured cache and download policy.

Generated JMeter gRPC scenarios use the pinned native sampler and the same tool cache. [gRPC schema paths and plugin installation](jmeter-grpc.md)

## Python load runners

Locust and Molotov use an existing executable on `PATH` or acquire their pinned distributions (2.47.0 and 2.6) automatically on Linux, macOS and Windows. For either runner, `modules.<executor>.path` or `MINIPERF_LOCUST_PATH` / `MINIPERF_MOLOTOV_PATH` selects a particular executable. The runner probes the selected tool before starting the workload. Use `version` to require an exact version. Use `auto-install: false` to require an existing installation.

Managed installations use CPython 3.11 with venv and ensurepip support: one on `PATH`, or the private CPython 3.11.18 that MiniPerf installs into `<cache-dir>/runtimes` when there is none. They run on Linux x64 and arm64 (Locust needs glibc 2.26 or later, Molotov glibc 2.17 or later), macOS x64 and arm64, and Windows x64. Every package has a wheel with a SHA-256 for each of these systems; where a package has no wheel for a system, the newest version that has one is pinned (macOS uses gevent 25.5.1 and geventhttpclient 2.5.1). The workload starts the module with the environment's Python (`python -m locust`) on every system. Set `python-path` to the interpreter if it is outside `PATH`. Each run verifies the original wheels and the Molotov source archive against SHA-256, installs them into a temporary virtual environment, then removes the environment after the workload. Molotov builds using the pinned setuptools and wheel distributions. The original verified files stay in the shared Python tool cache. Cache, mirror, proxy and downloads-disabled settings work as above. Mirrors serve the original files by basename.

```yaml
modules:
  molotov:
    version: '2.6'
    cache-dir: /srv/test-cache/miniperf/tools
    downloads-disabled: true
```

With a warm cache this example downloads nothing. Set `MINIPERF_DISABLE_DOWNLOADS=1` or `MINIPERF_TELEMETRY=0` too, so that MiniPerf does not try to send [usage data](telemetry.md) at the end. A missing or corrupt cached file stops the run before the workload starts. An `install-checker` include for either runner uses the same discovery and verification. CI tests the managed installations on both Linux architectures. The local loopback qualification ran on Linux x64 with CPython 3.11.15. The macOS and Windows files are checked with `pip download --platform` for each system against their hashes; they have not run on those systems yet.

## Workload settings for k6 scripts

For a native k6 entry script, `concurrency: 2` and `iterations: 3` request six total iterations. A positive `hold-for` selects duration. A positive `ramp-up` selects stages. With no load settings the default is one iteration. The native arguments from `modules.k6.cmdline` follow the generated settings.

For a [portable timed script](../site/guides/time-package.md#package-a-timed-native-k6-script), set `loadSource: yaml`, positive integer `concurrency` and `holdFor` in whole seconds such as `30s`. Omit `iterations`. The hold includes any `rampUp`.

When `loadSource` is omitted and the entry script contains the literal `externally-controlled`, its declared scenarios own the load. The check reads the entry file, including comments. A declaration in a separately imported file requires the literal in the entry file for this behavior.
