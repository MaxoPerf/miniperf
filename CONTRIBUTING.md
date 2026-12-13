# Contributing to MiniPerf

Start with [AGENTS.md](AGENTS.md) and [the boundary between MiniPerf and the MaxoPerf CLI](docs/cli-boundaries.md). MiniPerf owns test behavior. Keep local authoring, execution and inspection usable without a MaxoPerf account. MaxoPerf owns platform resources, authorization, scheduling and admission.

## Start with a reproducible test

Use Node.js 22.12 or newer and npm. From the repository root, install the locked dependencies and build both the SDK and CLI.

```sh
npm ci
npm run pack:cli
npm install -g ./release/maxoperf-miniperf-0.1.0.tgz
miniperf plan examples/journey/miniperf.yaml --explain --json
```

The plan should show the `reserve` scenario with one Chrome user and five steps. Planning leaves the browser closed and sends no requests.

Describe the user action, expected effects and a failure that would catch an incorrect implementation. For a bug, reproduce it before changing the code and keep the regression test. Prefer a small fixture with an owned loopback target and an observable result. The [journey example](examples/journey/miniperf.yaml) and [SDK example](examples/journey/sdk.mjs) show two ways to exercise the engine.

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

`npm test` rebuilds the packages. When running either check separately, build first. After changing schema sources, run `npm run build` and `node scripts/generate-schemas.mjs`, inspect the generated diff and rerun the checks. Preserve published files under `schemas/history` and `schemas/fixtures`. If an MCP contract changes, run `npm run docs:tools` after building, review the permission and schema changes, update `agent-skill/SKILL.md` and add a real client test. The parity check compares the built-in MCP tool catalog with the agent skill. The Linux native job also runs `npm run test:mcp` with `MINIPERF_K6_PATH` and `MINIPERF_TEST_CHROME` pointing to k6 and Chrome. This runs the client suites in [the MCP qualification entry point](test/qualify-mcp.mjs) and fails on skips or any discovered tool without a successful client call. Add new suites there and use [the test client](test/mcp-client.mjs). Only tool names are counted. Assert the actual effects and error cases in each suite.

Follow the relevant [CI workflows](https://github.com/MaxoPerf/miniperf/actions) for browser, native executor, desktop and container changes. Ordinary tests may skip unavailable dependencies. With the full prerequisites installed, `npm run test:qualification` fails on skipped or unfinished tests. Report commands, versions, failures and skips. Identify fixtures and simulations separately from real provider and managed runs. Request maintainer verification when a restricted environment is needed.

Update user guides, internals, command help and runnable examples alongside behavior changes. Include prerequisites, expected output, a failure and how to recover. Run the examples you changed and link the results in the PR.

## Review and support a change

Ask a reviewer to reproduce the failure from a clean checkout and check the same fixture after the fix. For a regression, keep the smallest reproducer in the suite and record the affected versions, cause, fix and verification in the issue or change notes. Resolve correctness, compatibility, consent, accessibility and data loss findings before release.

For long runs and external integrations, identify who owns each process, connection and temporary file. Bound retries, memory, disk use and shutdown time. Test interruption, unavailable dependencies and partial results. A failed transfer must leave a clear status and a safe recovery path. Show enough information in structured output to diagnose the failure while keeping secrets and private payloads out of logs. Keep local diagnostics usable offline.

For changes to managed execution, include version compatibility, migration order, operational metrics, alerts and a rollback drill in the MaxoPerf change. State how an older client or worker behaves. Exercise real target effects and compare final results after retries. Distinguish tests on local infrastructure from hosted qualification. Publish breaking changes with migration instructions.

## Release the CLI

Use the installed `miniperf` command in examples. Both package names provide this executable. Use the scoped package for the JavaScript library and the official CLI.

From a clean, reviewed checkout, prepare the first scoped release with Node 22.12 or later and npm.

```sh
npm ci
npm run pack:cli
node scripts/ci/qualify-npm.mjs --scoped
npm publish ./release/maxoperf-miniperf-0.1.0.tgz --access public --dry-run
```

The check serves the actual package metadata and tarball on loopback, fetches ordinary dependencies from npm, and uses an isolated npm cache and global prefix. It verifies the executable, `npx`, the library and schema imports without publishing. The package includes the SDK and its production dependencies.

### Approve the first release on npmjs.com

Use npm 11.15 or later, Node 22.14 or later and an account with 2FA and publish rights in the MaxoPerf organization. From the reviewed checkout run

```sh
npm login
npm stage publish ./release/maxoperf-miniperf-0.1.0.tgz --access public
```

Open **Staged Packages** on npmjs.com, review the name and version, choose **Approve** and complete 2FA. [Staging a new package](https://docs.npmjs.com/staged-publishing/) immediately creates a public placeholder. Its pending contents stay private until approval. Use one publication method per version.

### Publish directly from the CLI

An npm maintainer with permission to publish under `@maxoperf` can create the package by publishing the verified archive. Check the version and complete npm authentication before the first publication.

```sh
npm login
npm whoami
npm publish ./release/maxoperf-miniperf-0.1.0.tgz --access public
npm view @maxoperf/miniperf@0.1.0 version dist.integrity
```

For later versions, configure [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/) for `MaxoPerf/miniperf`, workflow `publish-cli.yml`, environment `npm`. Require approval for that environment. Run **Publish MiniPerf CLI** on main with the reviewed version and package name. Verify the public install before removing prerelease instructions.

The separate short command `npx miniperf` requires a second publication of `release/miniperf-0.1.0.tgz` under the unscoped name. Confirm ownership separately and run `node scripts/ci/qualify-npm.mjs` before publishing that archive. Use the matching version in each command when releasing a newer build.
