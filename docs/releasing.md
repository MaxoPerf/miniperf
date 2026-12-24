# Release and qualify MiniPerf

Steps and checks for maintainers who publish a release. To install a release, read [Install MiniPerf](../site/guides/installation.md).

## Promote and revert a public release

A published version is never replaced. Promotion only moves a tag, so it is reversible. Before moving any tag, confirm the reviewed archive digest: `sha256sum maxoperf-miniperf-<version>.tgz` must equal the independently reviewed value, and `npm view @maxoperf/miniperf@<version> dist.integrity` must match the archive. Record the old tag target, the new target and the digest in the release receipt.

Green pushes to `main` that change CLI inputs publish automatically. For an approved manual candidate, move the package tag with `npm dist-tag add @maxoperf/miniperf@<version> latest`.
Restore the previous npm version with `npm dist-tag add @maxoperf/miniperf@<previous-version> latest`. Remove a tag that should not exist with `npm dist-tag rm @maxoperf/miniperf <tag>`.

Promote the image by digest, never by a mutable tag: `docker buildx imagetools create --tag <image>:latest <image>@sha256:<digest>`. Revert by running the same command with the previous digest from the previous receipt. Verify afterwards with `docker buildx imagetools inspect <image>:latest`, which must print the intended digest.

## Qualification scope

`.github/workflows/native.yml` provisions pinned tools on Linux x64 and arm64 and runs `scripts/qualify-native.mjs`. It requires all named fixture paths and fails if a selected native test is skipped or missing. The selected cases cover real k6, JMeter, pytest, Playwright, Mocha, Newman, Robot, NUnit and xUnit execution. The Linux x64 profile additionally installs pinned Chrome for Testing, ChromeDriver, Selenium and WebdriverIO and runs the native script cases plus a generated Selenium form journey. The journey waits for a loopback response, selects a visible option and submits values read from the page. A second run holds the control disabled and checks both named transaction failures. A mixed-verdict fixture checks continued execution, early stop, passed-only latency histograms, HTTP error body attribution and ordinary pytest case counts. The workflow also tests a packed offline install and loopback k6 workload. A workflow definition is not evidence that a particular run or platform has passed. Other native engines, operating systems, managed deployment, hosted services and published registry or image promotion require separate qualification.

### Desktop native qualification

The desktop workflow installs the CLI and SDK tarballs into a fresh npm project, scaffolds an extension and checks its installed package with the SDK. With Node.js 22.14.0 and Temurin 17.0.13+11, Windows x64 and macOS x64 and arm64 each ran k6 0.54.0 and JMeter 5.6.3 against a loopback HTTP server. The fixture verifies the independent request count, passed-only p95 from the saved LDJSON, the slower failed response and its captured 503 body. It checks a successful cold run, a failing threshold on warm offline reuse, and rejection of an empty offline cache before traffic starts. [Verified desktop run](https://github.com/MaxoPerf/miniperf/actions/runs/48783350858).

The same three desktop profiles ran the packed CLI with separately installed Mocha 11.1.0, pytest 8.3.4 and Robot Framework 7.2.2. A loopback server counted each request, and the fixture checked the saved transaction labels, verdicts and p95. On each platform a passing suite exited 0 and a p95 threshold on that suite exited 3. A completed Robot suite retained its failed assertion and exited 0. Applying a failure threshold to the same case returned 3. A Robot tag selection matching no cases returned 1 and recorded zero transactions. In the tested Mocha and pytest configurations a native assertion failure returned 1 and retained the failed transaction. [Desktop functional qualification results](https://github.com/MaxoPerf/miniperf/actions/runs/48786891707).

### Native load engine qualification

The `Native load engines` workflow runs three independent profiles on Linux x64 and Linux arm64. Each profile runs native adapter tests and starts the standalone CLI from a YAML project. The tests count requests at a loopback server and check the resulting observations or CLI artifacts. Qualification requires the exact number of selected tests with zero skips.

| Profile | Native tool versions | What the tests exercise | Cases per architecture |
| --- | --- | --- | ---: |
| Classic | ApacheBench 2.3 (apache2-utils 2.4.66-2ubuntu2, revision 1923142, and 2.4.72-1~deb12u1, no revision), Siege 4.1.6, Tsung 1.8.0, Vegeta 12.13.0 | ApacheBench single-response and homogeneous-population classification, pinned ApacheBench exchange-v1 mixed-status attribution and capture, Siege CSV success and failure on one URL, Tsung protocol observations, Vegeta fixed-rate results, request evidence and finite cohort resizing, and CLI execution of all four engines plus an external command | 24 |
| Python | Locust 2.47.0 and Molotov 2.6 on CPython 3.11.15 | Native request events, failed transactions, multiprocess execution, and failed HTTP exchanges, managed budgets, cancellation, live control and both native runners through the CLI | 18 |
| JVM | Gatling 3.13.5 and 3.9.5 on Temurin 21.0.9+10 and The Grinder 3.11 on Temurin 8u472-b08 | Generated HTTP Gatling scenarios, Java and Scala source, standalone JARs, class or resource selection, failing compilation and an instrumented Grinder script, plus both native runners through the CLI | 29 |

The classic jobs verify SHA-256 for the Ubuntu packages and the upstream Vegeta archive before installation. Python jobs install from PyPI using a hash-locked dependency list in a fresh virtual environment. JVM jobs verify the SHA-256 of all three Maven Central distributions, then execute the Gatling fixture against the bundled Maven repository in offline mode. The jobs provision the tools in their own test environments. See the [native load workflow](https://github.com/MaxoPerf/miniperf/actions/workflows/native-load.yml).

### Run the complete local qualification suite

From a source checkout, run `npm ci`, configure the native engines, then run `npm run test:qualification`. It builds the CLI and SDK and runs every test file in both packages. The TAP output includes each workload and the final totals. A skipped case, a pending case, a failure or a cancelled run produces an unsuccessful exit. The ordinary `npm test` command remains available for development with a subset of the native tools installed.

The [Linux native workflow](https://github.com/MaxoPerf/miniperf/blob/fa1c12684e868af90189e12b4282c83056f0760e/.github/workflows/native.yml) and [load engine workflow](https://github.com/MaxoPerf/miniperf/blob/fa1c12684e868af90189e12b4282c83056f0760e/.github/workflows/native-load.yml) contain the pinned setup commands for their profiles. Some desktop, hosted and remote environments require separate qualification. The TAP totals describe the tests and fixtures exercised locally.

## Verify the runtime used in an image

After `npm ci` and `npm run pack:cli`, create a clean installation from the same checkout.

```sh
node scripts/locked-runtime.mjs ./runtime-check
cmp release/maxoperf-miniperf-0.1.1.tgz runtime-check/maxoperf-miniperf-0.1.1.tgz
docker build -t miniperf:local .
docker run --rm --network none --entrypoint cat miniperf:local /opt/runtime/runtime.json > image-runtime.json
cmp runtime-check/runtime.json image-runtime.json
```

Use a new directory. The script builds one scoped CLI archive with the SDK inside and installs production dependencies offline with lifecycle scripts disabled. A missing cache entry stops the build. Run `npm ci` on a connected build machine to populate its cache.

The receipt contains the SHA-256 digest and npm SHA-512 integrity value of the scoped archive and SHA-256 digests for the source and production lockfiles. Build from a clean checkout with matching Node and npm versions. Keep the receipt and archive with the immutable image digest. Compare receipts before accepting a managed runner build, then verify the installed files and run the workload checks. A receipt alone cannot establish who built the image.

## Inspect the release inventory

The `reviewed-cli-ATTEMPT` workflow artifact includes the scoped archive, a CycloneDX dependency graph, license notices and `SHA256SUMS`. After downloading and extracting it, run `sha256sum --check SHA256SUMS` in the extracted directory. Compare the archive digest with the independently approved value. The checksum list alone cannot authenticate a download.

To reproduce an automatic release, use Node.js 22.22.0 and npm 10.9.4 in a fresh checkout with full history and tags. Set `RELEASE_SHA` to the exact main push commit from the publishing run. Run these commands once to set the patch version and include the [release notes](https://miniperf.io/releases/) in the package README and changelog. For v0.1.1 only, omit the second command. The first release, v0.1.0, predates both steps.

```sh
GITHUB_SHA="$RELEASE_SHA" node scripts/ci/main-version.mjs
GITHUB_SHA="$RELEASE_SHA" node scripts/ci/release-notes.mjs prepare
```

For a manually staged candidate, keep the checked-in version and skip that command. In either case build and compare the resulting SHA-256 with the reviewed artifact before using the package or building an image.

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run pack:cli
node scripts/ci/release-inventory.mjs
sha256sum release/maxoperf-miniperf-*.tgz
```

The inventory step uses the local npm cache and the source lockfile. In `release/runtime.cdx.json`, the root component identifies the exact CLI archive by SHA-256. The graph includes the embedded SDK. Repeated copies share a component with one path per installation. This covers the locked production install. Other npm resolutions, system packages, browser downloads, native executors and container layers need separate inventories.

`release/runtime-notices.txt` lists each installation and copies the license and notice files supplied at its package root. For a package that publishes no license file, commit the full text from its tagged upstream release as `third-party-licenses/<name>@<version>.LICENSE`, with `+` in place of `/`. Any installation without a license text fails the build. Inventory generation neither signs nor publishes the package.

## Dry run a runtime plugin release

`node scripts/plugin-release.mjs CHECKOUT NEW_DIR 1.0.0` writes one archive per engine plus `SHA256SUMS` from the public `load-testing-plugins` revision pinned in `scripts/runtime-plugins.rev`. It writes local files only. Tags and public releases need the maintainer's approval.
