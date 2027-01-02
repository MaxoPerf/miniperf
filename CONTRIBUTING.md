# Contributing to MiniPerf

Start with [AGENTS.md](AGENTS.md) and [the boundary between MiniPerf and the MaxoPerf CLI](docs/cli-boundaries.md). MiniPerf owns test behavior. Keep local authoring, execution and inspection usable without a MaxoPerf account. MaxoPerf owns platform resources, authorization, scheduling and admission.

## Documentation placement

Use the [maintainer skill](.cursor/skills/miniperf-docs/SKILL.md) for every change. During design, select all applicable rows and find the existing article ID, owner and format. Reuse an entry before adding one. Update the linked material in the same change.

| Change | Canonical home | Also check |
| --- | --- | --- |
| First use or installation | Get started and the [README quickstart](README.md) | Compare installation and the first verdict on GitHub, npm and the website. |
| Task or troubleshooting | Guides in `site/guides/` and mapped articles in `docs/` | Link the exact reference and a runnable project. Show failure and recovery. |
| YAML field or action | Schema or grammar and the [Journey](site/ref/journey.md), [browser](site/ref/browser.md) or [Workload](site/ref/workload.md) reference | Check both spellings, exact anchor, format, version, guide and example. |
| CLI or output | Command declaration, [option discovery](site/options.mjs) and [CLI](site/ref/cli.md) or [results](site/ref/results.md) reference | Verify help, aliases, defaults, errors, JSON and exit status. A changed default needs a reference edit even if the name stays the same. |
| Engine, monitoring or plugin | Registry, [the part's own page](site/ref/modules/), [executor](site/ref/executors.json), [module](site/ref/modules.md) or [SDK](packages/sdk/README.md) reference | Document prerequisites, capabilities and limits. Link [Extending MiniPerf](site/guides/extending.md) to a runnable sample and recording. Check activation and the result. |
| Provider, MCP or assistant | Guides under Agents and editors, [the part's own page](site/ref/modules/) and [generated tool reference](agent-skill/references/tools.md) | Check agent discovery, permissions, SDK and the [extension examples](site/guides/extending.md). |
| Managed interaction | [MiniPerf handoff](docs/maxoperf.md) under Run on MaxoPerf and MaxoPerf hosted docs | Cross-link with tested versions and cloud limits. Keep shared syntax in MiniPerf. |
| Example or media | Examples in `examples/<topic>/<project>/`, project index, [notes](site/example-notes.json) and [captures](site/captures.json) | Check prerequisites, canonical paths, consumers, accurate demonstration, poster, alt text, source and ZIP. |
| Internal work only | Developer internals when affected | Explain why reader guidance still applies and show the checks that support that conclusion. |

Authors link destinations and verification in the PR or explain each unchanged decision with evidence. Reviewers follow those links as readers and agents, compare the reference with help and runtime, inspect recordings and reproduce a success and failure. Request corrections before approval. Confirm the checks in the PR narrative or a review comment outside the feature parity table. Placement depends on manual review.

For every MiniPerf.io change, follow the [SEO and Google Search review](.cursor/skills/miniperf-docs/SKILL.md#seo-and-google-search) from design through publication. Compare the old and new URLs, rendered text, metadata, links, robots rules and sitemap. Include the local audit and manual findings in the PR. Track live checks separately.

After editing an input with an existing compatibility copy, run `node scripts/ci/sync-example-inputs.mjs --write` from the repository root, then omit `--write` to compare them. This refreshes only tracked compatibility files.

### Keep the documentation current

Every change that alters behavior, a default, a limit, a key, a flag or an error updates its documentation in the same pull request. An outdated page is a defect that blocks the merge.

1. Load the [Diátaxis skill](.cursor/skills/diataxis/SKILL.md) and the [maintainer skill](.cursor/skills/miniperf-docs/SKILL.md). Decide whether the text is a lesson, a guide, reference or an explanation, and put it on the page with that job.
2. Give every built-in part its own page in `site/ref/modules/`: executors, schedulers, provisioners, services such as `passfail`, monitoring sources, reporters, aggregators, readers, steps, transports, data sources, extractors, checks, browser sessions, AI providers and MCP tool groups. Each page has a complete, checked YAML example, all settings with defaults, and limits. The site build fails when a registered part has no page. Only executors need a recording of their own on that page.
3. Update the part's page when its source changes, not only the longer guide that mentions it.
4. Keep every published address working. `site/check_addresses.py` fails when an old page or section no longer leads anywhere.

### Where changes ship

Use a public branch of [MiniPerf](https://github.com/MaxoPerf/miniperf) for the engine, local clients, docs, examples and site. Keep managed integration in the private MaxoPerf repository. Develop shared runtime plugins in the [public plugin repository first](#share-native-assertion-plugins). Keep secrets and internal evidence off all public branches and out of PRs.

A qualifying push to `main` [publishes the CLI](#release-the-cli) to npm, creates a GitHub Release and refreshes MiniPerf.io. For a site-only update, dispatch the [Site workflow](.github/workflows/site.yml) with `deploy=true`. For a manually staged release, obtain approval and [verify the public candidate](#verify-each-public-installation) before [manual promotion](#promote-a-release-and-roll-it-back). Verify `latest` after either release path. Check each channel independently before recommending a new command or download.

## THE BIG 6

Six executor families require seven independent checks. Review JMeter, k6 HTTP, k6 browser, Gatling, Locust, Selenium and Playwright in design, implementation, testing and documentation. Check each new execution feature against all seven targets in local MiniPerf and managed MaxoPerf.

The baseline for each target is multiple tested versions with exact pins, automatic executor and dependency installation, native plugin installation, generation from basic YAML, native input **and** runnable export, inline native extensions and targeted native plan changes. Use shared YAML operations with engine-specific snippets and validation. These are contributor requirements. Describe current support only where verified.

For **every documentation change**, including examples, generated references, help, recordings and agent guidance, check all seven targets. Give readers comparable prerequisites, runnable examples, results and limits. Link to shared material and show the target-specific differences. Label the tested versions, local and managed behavior and any gaps. A page about one executor may link to the comparison. Keep the two k6 paths separately discoverable.

Complete each target row in the pull request. Link to success and failure evidence and the relevant documentation for affected features. Cite existing proof for unchanged behavior. Explain why unrelated edits have no effect. A missing implementation is a gap and cannot be marked out of scope to pass review. Block omissions and unsupported claims.

## The install matrix

Every executor installs itself with everything it needs (runtimes such as Java, packages, browsers and the driver that matches each browser) on Linux, macOS and Windows. [`test/install-matrix.test.mjs`](test/install-matrix.test.mjs) proves it on a machine that has only Node.js. The rows come from the executor list in `src/builtin-modules.ts`, so an executor without a row fails the build.

Each row installs the packed package, hides Java, Python, .NET, browsers and drivers (a PATH of a few system tools and an environment built from a short list), starts with an empty cache, runs one real test against a local server, checks that what it needs is in the MiniPerf cache, then runs the same test again with downloads off and every proxy dead. A browser row also checks that the page was loaded by that browser and that browser and driver have the same major version.

To add or change an executor:

1. Add its sample to [`samples.mjs`](test/install-matrix/samples.mjs): the smallest real test that needs everything the executor installs.
2. Add it to `executors` in [`rows.mjs`](test/install-matrix/rows.mjs) with the paths whose change must run its rows (`sources`), the folders it must have in the MiniPerf cache and, for a browser, the browsers it opens.
3. A pair that the tool really cannot support (no build for the system) is an entry in `unsupported` with its reason and the message the run must print. An executor that starts nothing of its own goes in `nothingToInstall` with the reason. Size or effort is no reason.
4. Run your rows from a clean machine: `MINIPERF_INSTALL_ROWS=NAME:SYSTEM MINIPERF_INSTALL_PACKAGES=DIR node --test test/install-matrix.test.mjs`, where DIR holds the tarballs of the package and of `packages/sdk` (`npm pack --pack-destination DIR` in each).

A pull request runs the rows whose sources changed, plus the cheap row (`vegeta`) of each system. `main`, release tags, the nightly run and a `[ci full-tests]` run use every row.

Edge rows install Edge too: Linux x64 unpacks the official `.deb` and macOS expands the official `.pkg` into the MiniPerf cache without root, and MiniPerf installs the msedgedriver of the same version. Windows ships Edge; a hosted Windows runner has it. An Edge that is already installed is used as it is. Linux arm64 has no Edge build and its Edge rows are in `unsupported`.

## MiniPerf and MaxoPerf test ownership

**Decide by the behavior under test.** Every supported MiniPerf capability needs proof in MiniPerf, including features MaxoPerf does not expose. Every place MaxoPerf uses or exposes MiniPerf needs separate proof in MaxoPerf. This includes implicit uses in services and runners. Shared features need both proofs. Reuse fixtures and expected outcomes across repositories.

| Owner | Required proof | Test boundary |
| --- | --- | --- |
| MiniPerf | Unit tests for parsing, validation, compilation, transformations, aggregation and individual adapters | Isolate one behavior. No deployed platform. |
| MiniPerf | Integration tests for module interactions, plugins, credentials, data, CLI, SDK, TUI, agents, MCP, AI, tunnels, cloud clients and result readers | Exercise real components against controlled peers. Test rejection, cleanup and compatibility. Label any simulated service. |
| MiniPerf | Local end-to-end runs for each supported workflow, including installation, offline use, native plans, browser journeys, mixed workloads, live controls and exports | Start the actual packaged entry point. Observe effects, failures, results and artifacts. Use actual engines for native claims. |
| MiniPerf | Qualification of supported versions, host platforms, dependency pins, plugins, package and container installs, examples and documentation | Exercise every advertised combination. Include separate k6 HTTP and k6 browser runs. Require an actual browser action in the latter. |
| MaxoPerf | Unit and integration tests of platform-owned code at each use point | Cover editor serialization, conversions, API and CLI mappings, agent entry points, authorization, quotas, protected data, scheduling, worker selection, packaging, version compatibility and result ingestion where supported. |
| MaxoPerf | Deployed end-to-end tests for every supported path, including hosted CLI, Connect, tunnels, storage, lifecycle, reporting and failures | Use public API tests plus browser tests for UI. Trace the reviewed revision through the actual runner and verify observed results, isolation, redaction and recovery. Reject unsupported peers before work. |

For example, MiniPerf proves that a CSV drives the expected iterations. MaxoPerf proves the upload, permissions, binding to the correct revision, delivery to a managed runner and resulting report. A simulated cloud response proves only the client contract. A successful cloud run cannot replace the local suite. Keep internal engine permutations in MiniPerf. In MaxoPerf test each supported integration, including adverse paths and interactions that can change the outcome.

### Test tiers

Every test file names its tier in one of its first five lines, for example `// tier: unit`.

| Tier | What a test of this tier does |
| --- | --- |
| `unit` | Calls the code in its own process. It starts no command, server or browser |
| `integration` | Runs real MiniPerf parts together, against local peers that the test controls |
| `e2e` | Starts the real `miniperf` command, with a real engine or browser where the feature needs one |

A comment directly above a test says which features the test proves on the tier of its file: `// feature: cliFlags/output cliFlags/json`. In an `e2e` file, `// integration feature: area/name` marks a test that does not start the command. Several features can share one test when each one has an assertion that fails without it. A test that only shows that a name is accepted proves nothing. One exception is the `unit` test of a feature whose whole job is to start a program, such as `watch`. It checks the options, defaults and refusals, and the other tiers check the program. The `unit` test of a hook event checks that the event reaches the plugin, and the other tiers check when a run sends it.

| Features | Tiers they need |
| --- | --- |
| Commands, MCP tools, step actions, executors, modules, plugin contributions, hook events | `unit`, `integration` and `e2e` |
| Keys in YAML, command flags, error codes | `unit` and `e2e` |

- An `e2e` test covers success and failure. It checks what the target received or what the user gets, not only that MiniPerf reports success.
- A claim about JMeter, k6 HTTP, k6 browser, Gatling, Locust, Selenium or Playwright needs that real engine.
- A bug fix adds a test that failed before the fix, on the lowest tier that catches the bug.
- When a MaxoPerf test finds a MiniPerf bug, the MiniPerf test comes first, then the fix.
- A MaxoPerf test never counts as proof here. Both repositories may test the same behavior.
- [test/tier-gaps.json](test/tier-gaps.json) lists the known gaps. The list can only get shorter, so a new feature is complete when it merges.
- A file with a test in [unrun-tests.json](test/unrun-tests.json) that runs on no machine proves nothing, also with its other tests. Put such a test in a file of its own.

`node scripts/tier-gaps.mjs` counts the gaps, and `--area cliFlags` lists those of one area. After you close one, run it with `--write`. CI runs `node scripts/tier-gaps.mjs --check --base COMMIT` with the commit that your change started from.

### Proof for a lifted limit

A change that lets an engine do what it refused or could not do before needs all of these, on the [tiers](#test-tiers) of the feature:

1. **Reproduction.** A test that fails on the old limit and passes after the change.
2. **Real effect.** The test checks what the page or API received, not only that a step was accepted or reported success.
3. **Negative control.** A wrong target, value or page still fails. What has to stay refused is still refused, with the right reason.
4. **Edges.** The new limit itself, one below it and one above it.
5. **Prompts.** When a sentence or a model is involved, add several wordings to the [prompt sets](prompts/README.md), prove them on a demo site and run them with a real model. Record the pass rate before and after. Scripted answers alone do not prove an AI behavior.
6. **No damage.** Saved locks replay as before, and prompts that passed still pass.

### Evidence and rollout

1. List the changed capabilities and every consuming surface. For each, record the owning repo, test tier, case ID, revision, version, environment, command, expected and actual effects, and sanitized evidence. State why an absent platform surface is inapplicable. It stays a gap if the feature is promised.
2. Keep the existing required checks green. Track each mandatory skip by stable case ID, target, version and host. Require a matching successful qualification on the same revision. A different engine or version, a mock, a missing report or an empty selection cannot close it.
3. For THE BIG 6, publish the seven targets by seven capabilities from observed results. Keep input and export distinct within their shared cell. Compare supported managed results to the same pinned fixture, revision and expected outcome. Record failures, missing coverage and unsupported combinations explicitly.
4. Enforce each new check as soon as its positive and negative controls are verified. Block regressions, missing evidence for enforced checks and attempts to remove a requirement silently. Keep uncovered cells visible without blocking unrelated work during rollout. Block a claim of full parity while any required evidence is missing. Require passing mandatory checks on the exact candidate before release.

## Native executor parity

For every test feature, compare browser and API behavior for intent, ordered compilation, runtime decisions, providers, shared flows, state, correlation, user tools, MCP, hooks, locks and diagnostics. Keep portable behavior in the shared YAML and engine. Test the same fixture on each applicable path and explain any domain-specific differences.

For every supported API executor, require a deterministic export to its own runnable script or configuration. Keep native options namespaced and third-party keys verbatim. Support native dependencies and plugins, user-owned code before, between and after steps, tool plugins with typed inputs and outputs, custom thread groups or equivalent, and native schedulers. Persist source mappings and dependency and permission manifests. Preserve custom code during regeneration. Reject unsupported combinations before starting traffic. Document the effective load split, hooks and precedence.

Compare exported execution on the native engine, the local CLI and managed workers. Check observed traffic, timing, isolation, credentials, lifecycle, assertions, failure criteria and artifacts. Require the external results loader to read every supported native result file using shared readers. Capture stream-only observations for replay and label unavailable data. Include failure cases, working examples, genuine terminal recordings and client parity evidence. Apply this review to new targets and existing targets whenever they change.

Require a tested native runtime plugin per executor for live API decisions. Route decisions through the configured MiniPerf runtime. Keep model credentials, tool permissions and budgets in the runtime. Never charge business KPIs for bridge requests. Exercise real plugins under concurrency, explicit denial, timeout, cancellation, provider failure and worker loss. Prove frozen replay needs no inference.

For executor or report changes update `src/executors/report-inventory.ts` with the actual files, matching reader keys and missing data. Build and run `node scripts/report-inventory.mjs` to refresh the reference. Run `node --test test/report-inventory.test.mjs` to check the session registry, compatibility classes and available readers. Also compare the native producer with offline replay. The inventory test checks coverage of names only.

## Start with a reproducible test

Use Node.js 22.16 or newer (not 23) and npm. From the repository root, install the locked dependencies and build both the SDK and CLI.

```sh
npm ci
npm run pack:cli
npm install -g ./release/maxoperf-miniperf-0.1.1.tgz
miniperf plan examples/api/journey/miniperf.yaml --explain --json
```

The plan should show the `reserve` scenario with one Chrome user and five steps. Planning leaves the browser closed and sends no requests.

Describe the user action, expected effects and a failure that would catch an incorrect implementation. For a bug, reproduce it before changing the code and keep the regression test. Prefer a small fixture with an owned loopback target and an observable result. The [journey example](examples/api/journey/miniperf.yaml) and [SDK example](examples/api/journey/sdk.mjs) show two ways to exercise the engine.

## Deliver the behavior through every relevant interface

Implement the behavior once in the shared engine. Keep validation, defaults, permissions, cancellation, results and failure reasons consistent across callers. Reuse an existing command or tool when it already exposes the behavior. Clients should consume typed APIs or versioned machine output.

**Account for every row in the pull request.** For each applicable interface, include a passing case and a negative case with tests or sanitized run evidence. Treat a missing implementation as a gap. Do not claim parity until every applicable interface is verified. If an interface already works unchanged, demonstrate that with the same fixture. For an exception, identify the constraint, cite evidence and describe what users see. Record unfinished work and its owner. An untested interface remains unverified.

| Interface | What to check |
| --- | --- |
| [Engine](docs/journey-internals.md) and [YAML](docs/journeys.md) | Handwritten and generated files produce the same plan. Exercise validation, compilation, frozen replay and runtime evaluation where relevant. Check results and target effects. |
| [Schemas](docs/schemas.md) | Align the parser, editor schema, generated types, fixtures and consumers. Test rejected input and an older valid file. |
| CLI and [terminal UI](docs/terminal.md) | Update help and discovery. Check JSON, exit codes, piped and interactive behavior, keyboard access and recovery after errors. Keep display filters independent of the run verdict. |
| [Library](src/index.ts) and [extension SDK](packages/sdk/README.md) | Exercise public exports, types, hooks and errors from a consumer. Test the installed package when exports or shipped files change. |
| [Local MCP and assistant](docs/assistants.md) | Test tool discovery, argument validation, preview, approval and execution through a client. Ensure declined or stale actions have no effects. |
| [AI providers](docs/inference-providers.md) and installed agents | Test affected compile and runtime paths separately. Cover supported capabilities, missing capabilities, invalid responses and timeouts. Never switch providers or share evidence silently. |
| [Agent skill](agent-skill/SKILL.md) | Keep the [tool reference](agent-skill/references/tools.md), prerequisites, examples, expected results and recovery instructions current. Try the documented workflow from a clean workspace. |
| [Managed runners](docs/maxoperf.md) | Compare the same reviewed revision locally and on compatible workers. Check archive contents, binding names, partition totals, result ingestion and final verdict. Record engine and worker versions, destination and observed limits. |

For example, a new header option needs a target that records inherited and overridden headers. Check that the plan accepts the YAML, the SDK and CLI send one effective value, and a rejected configuration sends no traffic. For partitioned runs, compare total requests across workers with the local total.

For every change, including docs, examples and tests, copy the [feature parity table](.github/pull_request_template.md) into the PR description. Use `changed`, `verified unchanged` or `out of scope` and give specific evidence or a reason in the final column. Mark missing checks `unverified` while drafting. The PR check flags incomplete rows when the change is ready for review. Reviewers verify the evidence itself, including whether each exception is justified.

## Accept both YAML key styles

Every new or changed MiniPerf-owned YAML option, including nested fields and step names, must accept `camelCase` and `kebab-case` with identical defaults, validation and behavior. Keep every previously accepted spelling. Use `camelCase` for generated examples and documentation, and show alternate spellings when teaching compatibility.

For example, `rampUp` and `ramp-up` select the same option. Reject duplicates in the same mapping, including repeated identical keys and mixed spellings with equal values. Name the conflicting keys and location in the diagnostic. Separate mappings can choose different spellings.

Resolve aliases only at known MiniPerf fields. Preserve literal user data and third-party keys, including scenario and variable names, headers, request bodies and tool arguments. A blanket recursive key conversion can change the test itself.

Register each new multiword workload option at its grammar position in `src/workload-keys.ts`, including built-in reporter options. Run `npm run check:parity` after building. It walks the registered workload paths, checks dotted overrides and rejects mixed spellings in both orders. It also checks the journey and control schemas, shared flow steps and standalone tool and MCP server definitions. When adding a new YAML entry point, include its production normalizer in the parity suite so future keys inherit these checks. A key read directly in an executor can escape these checks, so reviewers must verify registration against new option reads.

Include the following evidence in the YAML row of the PR.

1. Parse two real YAML fixtures through the production loader. Change only the key spelling. Compare the resulting plan and observable behavior, and verify equivalent errors for invalid values. A test of a helper or a schema snapshot alone is insufficient.
2. Exercise duplicate keys in both orders, missing and unknown options, an older valid file and a payload that must stay literal. Check that rejected input has no side effects.
3. Keep the schema, editor completion, generated types, affected clients and documentation in sync. Validate both fixtures and the conflict case through the relevant interfaces, including managed readers. Follow the [verification steps](#verify-the-change) below.

## Preserve compatibility and trust

- Preserve existing YAML, lockfiles, CLI flags, exit codes, SDK and plugin contracts, MCP messages and saved results. Prefer additive changes. For an incompatible change, document version negotiation, migration and the behavior of older clients and workers. Test both directions.
- Keep previews free of unapproved changes and load. Require explicit permission before running user code, sharing page data, writing files or launching billable work. Recheck the reviewed revision and destination before applying. Reconcile an uncertain launch using its original identity.
- Use synthetic data. Keep credentials and sensitive payloads out of examples, logs, prompts, snapshots, artifacts and PR evidence. Test redaction on failures. Reject unsupported capabilities before side effects.
- Bound work and propagate cancellation. On success, failure and interruption, drain results, restore the terminal, close browsers and sockets, reap owned child processes and remove only temporary files created by the run.

## Verify the change

Run focused tests while iterating. For example, after rebuilding, run `node --test test/journey-cli.test.mjs test/journey-schema.test.mjs`. Before review, run the following from the root with the PR base available locally. Substitute the actual base ref when targeting another branch.

```sh
npm test
npm run check:schemas -- --base origin/main
npm run check:parity
```

While working, `npm run test:affected -- --base main` runs only the test files your change can reach and prints why each was picked (`--list` only prints). It runs everything when a shared input or a file it cannot attribute changed. [CI](#how-ci-runs-the-tests) picks the tests of a pull request in the same way.

`npm test` rebuilds the packages. When running either check separately, build first. After changing schema sources, run `npm run build` and `node scripts/generate-schemas.mjs`, inspect the generated diff and rerun the checks. Preserve published files under `schemas/history` and `schemas/fixtures`. If an MCP contract changes, run `npm run docs:tools` after building, review the permission and schema changes, update `agent-skill/SKILL.md` and add a real client test. The parity check compares the built-in MCP tool catalog with the agent skill. Also run `npm run test:mcp` with `MINIPERF_K6_PATH` and `MINIPERF_TEST_CHROME` pointing to k6 and Chrome. This runs the client suites in [the MCP qualification entry point](test/qualify-mcp.mjs) and fails on skips or any discovered tool without a successful client call. CI requires the same from these suites. Add new suites there and use [the test client](test/mcp-client.mjs). Only tool names are counted. Assert the actual effects and error cases in each suite.

For native HTTP changes, run the [driver qualification suite](test/qualify-http-drivers.mjs) on Linux with the engines installed. Each selected engine must run both the frozen CLI test and the two-request MCP test. A missing executable, duplicate selection or skipped case fails qualification. Add each new driver to `MINIPERF_TEST_HTTP_DRIVERS` in the [toolbox](scripts/ci/install-toolbox.sh) and in `npm run test:qualification`.

```sh
# Example for k6 and JMeter after building MiniPerf
export MINIPERF_K6_PATH="$(command -v k6)"
export MINIPERF_JMETER_PATH="$(command -v jmeter)"
MINIPERF_TEST_HTTP_DRIVERS=k6,jmeter node --test --test-reporter=./scripts/ci/require-all-tests.mjs test/qualify-http-drivers.mjs
```

Ordinary tests may skip unavailable dependencies. With the full prerequisites installed, `npm run test:qualification` fails on skipped or unfinished tests. On Linux without a display, start it with `xvfb-run -a`. Report commands, versions, failures and skips. Identify fixtures and simulations separately from real provider and managed runs. Request maintainer verification when a restricted environment is needed.

Update user guides, internals, command help and runnable examples alongside behavior changes. Include prerequisites, expected output, a failure and how to recover. Run the examples you changed and link the results in the PR.

### How CI runs the tests

One workflow, [`ci.yml`](.github/workflows/ci.yml), tests pull requests, pushes to `main`, release tags and a nightly run. A pull request can merge when `ci-result` and `evidence`, the check of its description, are green.

1. `plan` picks the affected test files and splits them over several machines, so that each has about the same work. A pull request compares with its last commit where `ci-result` passed, or with its base branch. After a red run, the next push repeats only what has not passed yet, and test files that changed since. All other runs are full.
2. `toolbox` installs the tools once for each kind of Linux machine after their versions changed, and stores the downloads. Without a change it ends at once.
3. `test` runs on all these machines at the same time. Every Linux x64 test machine has the same tools, so any test file can run on any of them. [test-plan.json](scripts/ci/test-plan.json) also lists the machines for ARM, macOS, Windows, the packed CLI and other special checks.
4. `ci-result` joins the reports. It fails when a test failed, and when a test passed on no machine.

Small fixes go into the open pull request, or wait for the next planned one. Do not open a pull request for each.

**Every download goes through our proxy.** [`download-cache`](.github/actions/download-cache/action.yml) runs right after the checkout. It redirects the web connections of the machine to our proxy, which opens them, stores each file and serves it again, also while its source is down. A new host needs no list, and most tools need no setting. When the proxy does not answer, and in pull requests from forks, which have no password for it, the same downloads come from their sources. Checksums and lock files are checked as before.

- The machine trusts the certificate of the proxy, [ca.crt](scripts/ci/cache/ca.crt). A program with a list of its own reads it from `NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE` or a similar variable, so pass these on when a test starts a program that downloads with an environment of its own. Java reads none of them: Maven asks the proxy through `~/.m2/settings.xml`, and another Java program that downloads by itself needs the certificate in its own store.
- The proxy finds a source by its name, so an HTTPS address with an IP number instead of a name does not work.
- Windows and the jobs in a container cannot redirect every connection. They send only the hosts of [config.json](scripts/ci/cache/config.json) through the proxy. Add a new host there. Its list `direct` names what is passed on unopened, with the reason.
- `List the downloads` at the end of a job shows each host and the way it took.
- The jobs that sign and publish a release do not use the proxy.

CI finds a new `test/NAME.test.mjs` by itself. Always define your test, and skip it with a reason when its tool is missing, for example `{skip:!process.env.MINIPERF_K6_PATH&&'Set MINIPERF_K6_PATH'}`. A test that is not defined cannot be reported.

| You need | Do this |
| --- | --- |
| A new tool | Install it in [install-toolbox.sh](scripts/ci/install-toolbox.sh) with a fixed version, and a checksum for a downloaded archive. Write its path to `GITHUB_ENV` and add a `probe` line for its version. |
| A variable for some test files | Add the files and the variable to `environments` in `test-plan.json`. A value such as `$SYSTEM_CHROME` copies a variable of the machine. With `"extra": true` the files run once more with it. |
| A test file that runs alone | Add it to `serial` in `test-plan.json`. |
| A test file on ARM as well | Add it to `files` of `linux-arm64` in `test-plan.json`. |
| A full run of a pull request | Put `[ci full-tests]` in a commit message or the pull request body. |
| An exception | Add the test to [unrun-tests.json](test/unrun-tests.json) with a reason, an owner and an expiry date. This is only for tests that need a live AI model, a signed-in agent or a paid account. Name a `runner` to limit the exception to one kind of machine. A full run fails when an entry has expired or its test passes. |
| A machine that must not skip | Set `MINIPERF_NO_SKIPS` in its `env` in `test-plan.json`. The machines that qualify one platform or engine do this. |

When CI is red, open the summary of the run. `ci-result` lists the test problems there.

- `failed: TEST (MACHINE)`: open the log of `test (MACHINE)`.
- `ran nowhere: TEST: REASON`: the test was skipped on every machine. The reason names what is missing. With `on RUNNER`, it only passed on other kinds of machines.
- `no report from MACHINE` or `no report: FILE`: the machine stopped early. Its log shows why, for example a tool that could not be installed.
- No problem is listed, but `test (MACHINE)` is red: a command that is not a test failed. Its log shows which one.

## Review and support a change

Ask a reviewer to reproduce the failure from a clean checkout and check the same fixture after the fix. For a regression, keep the smallest reproducer in the suite and record the affected versions, cause, fix and verification in the issue or change notes. Resolve correctness, compatibility, consent, accessibility and data loss findings before release.

For long runs and external integrations, identify who owns each process, connection and temporary file. Bound retries, memory, disk use and shutdown time. Test interruption, unavailable dependencies and partial results. A failed transfer must leave a clear status and a safe recovery path. Show enough information in structured output to diagnose the failure while keeping secrets and private payloads out of logs. Keep local diagnostics usable offline.

For changes to managed execution, include version compatibility, migration order, operational metrics, alerts and a recovery drill in the MaxoPerf change. After the one-way runner cutover, stop affected allocations and repair forward. State how an older client or worker behaves. Exercise real target effects and compare final results after retries. Distinguish tests on local infrastructure from hosted qualification. Publish breaking changes with migration instructions.

## Release the CLI

A green push to `main` that changes CLI inputs automatically publishes `@maxoperf/miniperf` with its bundled SDK. Consumers import `@maxoperf/miniperf/sdk`. The SDK workspace remains available for internal builds, offline distribution and compatibility checks.

[The workflow](.github/workflows/cli-publish.yml) compares the full push for engine or CLI source, SDK source and binaries, manifests, locks, TypeScript settings, native helpers, schemas, plugin keys, the operator skill and packing scripts. Site, docs, example and test changes alone skip publication. When adding a build input, update the path list and `test/main-promotion.test.mjs` together.

Before release, verify the existing [plugin public key](keys/README.md) is committed. Configure [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/) for GitHub Actions, repository `MaxoPerf/miniperf`, workflow `cli-publish.yml`, with the environment field empty. Grant direct publish permission and allow staging for manual candidates. A missing key or stage-only access blocks automatic publication.

1. **Publish MiniPerf to npm** waits up to 180 minutes until the [CI](#how-ci-runs-the-tests) run of the same commit is green in its latest attempt, including its `ci-result` job. If CI fails, re-run its failed jobs. The release continues to wait.
2. Two independent clean builds use Node 22.22.0 and npm 10.9.4. Each computes the version from the full first-parent history. The first commit after the anchor uses the checked-in version. Each further first-parent commit adds one patch. Skipped pushes leave gaps. Keep the base version stable within a release line. The second archive must match the first by SHA-256.
3. The publish job checks the release attempt, archive and latest CI result before using GitHub OIDC to run `npm publish` with provenance. A newer version moves `latest` automatically. An older push finishing late uses `historical`. The workflow signs the archive and [runtime inventory](docs/releasing.md#inspect-the-release-inventory) before publishing. A read-only job then downloads the public package, checks its SHA-256, installs it and checks the CLI version.
4. After the public install passes, the workflow creates a GitHub Release at the exact commit, attaches the verified npm archive and deploys [release notes](https://miniperf.io/releases/) with the site. If GitHub or Pages fails, re-run the failed jobs. A retry checks the existing tag, notes and archive before continuing.

### Write release notes

Use a PR title that describes the user-visible change. Keep the PR number in the squash title. To supply a clearer summary, add a final paragraph such as `Release-Note: fix: Keep the browser open when a check times out.` to the merge commit. Use `feat`, `fix`, `docs`, `test` or `ci` to group related changes. Review the title and note for public use.

Each release includes all first-parent changes since the previous stable release tag, including intervening docs and test merges. Run `node scripts/ci/release-notes.mjs history` in a full checkout with tags to inspect the published history. The npm README shows the current release and up to three earlier releases. GitHub and MiniPerf.io keep the full history. The first two releases use verified entries in `scripts/ci/release-history.json`. Published npm archives stay unchanged.

Record the commit, run ID, attempt, version, digest and tag. Inspect the matching run and [verify the signatures](docs/distribution.md#verify-release-signatures).

```sh
gh run list --workflow cli-publish.yml --branch main --event push --commit "$RELEASE_SHA"
gh run view "$RUN_ID" --json headSha,attempt,conclusion,jobs
npm view "@maxoperf/miniperf@$VERSION" dist.integrity dist-tags
```

npm can accept a publish while the public package is still processing. The read-only install check waits up to 20 minutes for that version. If only `verify` fails, choose **Re-run failed jobs** on the original workflow run after the package appears. This retries the download and installation without publishing again. Investigate a checksum mismatch before retrying.

If the CI wait expires or a retry invalidates the release, re-run **all jobs** of the original push workflow after CI is green. Do the same after correcting npm permissions. An identical registry integrity value allows verification to resume without a duplicate write. Different bytes under the same version stop the release. Investigate and fix forward on a new commit.

Package verification alone cannot establish managed support. Before claiming cloud compatibility, deploy a MaxoPerf version that accepts `engineKind: miniperf` and `ingest_kind: miniperf_ldjson`. Record cloud test creation and live upload from the released CLI against that deployment.

### Reproduce a release locally

Use a fresh full checkout of the exact reviewed commit and the build versions above. For an automatic release, fetch tags and run the [version and README preparation commands](docs/releasing.md#inspect-the-release-inventory) once before the commands below. Skip preparation for a manual candidate.

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run pack:cli
node scripts/ci/qualify-npm.mjs --scoped --candidate
node scripts/ci/qualify-npm.mjs --scoped
node scripts/ci/release-inventory.mjs
sha256sum release/maxoperf-miniperf-*.tgz
```

These two checks simulate the candidate and default tags on a loopback registry. Only a receipt with `source: public` verifies an actual registry installation.

The check uses an isolated npm cache and global prefix. It verifies the executable, library, schemas, extension scaffolding and native HTTP execution against loopback.

The scoped check also builds the offline runner installation from the checkout lock. It compares all first-party files in the installed CLI and SDK, including schemas, native helpers and runtime manifest fields. It accounts for the bundled SDK location and packaging metadata. Record the archive integrity and both content hashes printed by the check. Third-party dependencies and image identities need separate verification against the managed lock and image receipts.

### Stage an optional manual candidate

For an unused checked-in version, dispatch **Publish MiniPerf to npm** on the reviewed main commit with its version and independent SHA-256. Qualification and staging both check the archive against this digest. The dispatch uses `npm stage publish` with `candidate`. Check the package, version, checksum and tag under **Staged Packages** on npmjs.com before approving with 2FA. This path leaves `latest` unchanged.

### Compare the standalone image with the npm package

After packing the CLI above, use Node 22.22.0 and npm 10.9.4 on Linux with Docker.

```sh
docker build --tag miniperf-ci:standalone .
python3 scripts/ci/qualify-standalone.py miniperf-ci:standalone
```

The check resolves the local image ID once. Before starting it, the check compares its runtime receipt with an independent offline build and compares the installed CLI and SDK files with the scoped archive. CI changes one SDK file in a second image and requires the check to identify it even though the lockfiles still match.

Compare the successful receipt's `identity.archiveSha256` and `identity.firstPartySha256` with the npm check. The image ID identifies the local Docker build. Registry signatures and hosted worker qualification need separate evidence.

### Publish the standalone image

Dispatch **Publish the standalone MiniPerf image** while main still points to the reviewed commit. Supply the actual npm version and SHA-256. Qualification accepts the checked-in candidate version or reproduces the automatic version before building. It rejects a different version or archive. The publish job pushes `ghcr.io/maxoperf/miniperf:candidate-VERSION`, refuses to replace an existing tag, and signs the registry digest and its receipt. It never moves `latest`. Keep `image-receipt.json` with the release records and follow [signature verification](docs/distribution.md#verify-release-signatures).

### Verify each public installation

Dispatch **Verify public MiniPerf installation** while main still points to the reviewed commit. Supply the reviewed SHA-256 and `latest` for an automatic default release. For an approved manual candidate choose `candidate`. After manual promotion choose `latest` and enable `manual_version`. Keep the verification artifact and run ID.

Linux verifies the archive signature and digest, registry tag, installed CLI and runner contents. The other Linux, macOS and Windows runners install the same archive and replay a loopback request. Every platform checks the cloud handoff against a loopback stand-in. See `test/provider-handoff-cli.test.mjs` for the terminal test of a confirmed start.

To reproduce locally, use the same clean build as above. Set `REVIEWED_SHA256` to the independently reviewed digest. Run each command only in its corresponding phase.

```sh
node scripts/ci/qualify-npm.mjs --scoped --public-tag=candidate --sha256="$REVIEWED_SHA256"
node scripts/ci/qualify-npm.mjs --scoped --public-tag=latest --sha256="$REVIEWED_SHA256"
```

### Promote a release and roll it back

Only a manual npm candidate or the standalone image needs manual promotion. Verify each candidate and its signature first. Keep the previous known-good npm version and image digest for rollback.

```sh
npm dist-tag ls @maxoperf/miniperf
docker buildx imagetools inspect ghcr.io/maxoperf/miniperf:latest
```

Run only the command for the tag you intend to move. Use the reviewed npm version or image digest from `image-receipt.json`. Keep `--prefer-index=false` so the tag names the signed image manifest itself.

```sh
npm dist-tag add @maxoperf/miniperf@VERSION latest
docker buildx imagetools create --prefer-index=false --tag ghcr.io/maxoperf/miniperf:latest ghcr.io/maxoperf/miniperf@sha256:DIGEST
```

Inspect the changed tag again. Verify the resulting installation or image digest and record both before and after values.

To roll back, rerun the corresponding command with the previous version or digest, inspect the tag and record why. A subsequent green CLI change on main can move npm `latest` again. Rollback only moves tags. Published versions, image digests and signatures stay, so never unpublish or push different bytes under an existing version. Fix forward with a new version. If there was no earlier image, remove nothing and publish the fix.

## Publish code and recordings

Use the [documentation rules](AGENTS.md#keep-documentation-readable-and-executable) for every new guide, reference and sample. Give each code fence a language and each new source extension a lexer. Verify syntax colors and copy fidelity in the built site. Capture actual command output with a local fixture, label previews and plans precisely, and place the GIF by the relevant command. Check playback, reduced motion, download links and mobile layouts with the [site checks](site/README.md#verify-the-library).

### Share native assertion plugins

Maintain each native runtime generator in the public [MaxoPerf load-testing plugins repository](https://github.com/MaxoPerf/load-testing-plugins), under `<engine>/ai-runtime/plugin.ts`. Keep the application-specific launch policy, provider grants and budgets in MiniPerf. Give each new engine a public example, contract tests, Docker build and real native integration test. Never include private endpoints, credentials or customer data.

After reviewing the public commit, check it out in a sibling clone and run `node scripts/runtime-plugins.mjs ../load-testing-plugins --sync`. Review the revision pin and generated diff. Run the same command without `--sync` to verify every byte. CI checks the pinned public commit. CLI users need no extra download at runtime.

## Previous-release check

`scripts/ci/journey-peers.sh` builds the revision it pins and checks that it and the current CLI read each other's projects. An annotated tag `journey-peer/<short revision>` keeps that revision reachable. Push the tag before merging the change that sets the pin, and do not delete it.

## Adversarial simplicity review

For every change, independently challenge the syntax, YAML, examples and agent instructions. Ask a reviewer to complete the common task from a clean directory using only the public guide. Identify fields that repeat defaults, avoidable commands, opaque identifiers, hidden prerequisites and needless shell or JSON processing. Try removing each one. Show the shortest working form first and put advanced controls beside the case that needs them.

Compare the concise form to the explicit form on the same fixture. Verify equivalent plans, requests, checks, isolation, output and failure behavior. Preserve existing syntax, advanced controls, permissions and cost limits. Try a counterexample such as conflicting keys, a stale review, ambiguous matches or missing evidence. Record the before and after, execution evidence, and why any remaining complexity is necessary. A shorter example that changes behavior or omits a required safety decision fails review.

## Feature matrix

`docs/feature-matrix.json` lists every command, flag, tool, key, action, module and code a user can reach. `test/feature-matrix.test.mjs` fails until a new one has a document that names it in a heading or code span and a test with a `// feature: area/name` comment above it. [Test tiers](#test-tiers) says which tests a feature needs.

## AI execution modes and prompt shorthand

For every AI-capable test action, directive and control, offer compiled, compile-on-run, runtime and auto, honoring inherited settings and explicit overrides. Verify each mode and its failure behavior across applicable clients and local and managed execution.

Natural prompt shorthand must match explicit ai with equivalent settings. Recognize natural prompts locally by default for every AI-capable test action and directive. The optional `ai:` form accepts settings. Preserve quoted and block scalar content exactly. Compiled predicates must be reusable and deterministic on fresh evidence with zero runtime model calls. Resolve native grammar first and reject malformed, ambiguous or unsafe inputs locally without model traffic. Preserve opaque data, interpolation, approvals and budgets. Verify equivalent plans and effects and rejection cases.

Authors and reviewers must verify these obligations for new and changed features. Run `node scripts/ci/check-ai-contribution-policy.mjs` and its mutation tests.
