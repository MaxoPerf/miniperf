## User impact

<!-- Use a public, user-facing title. See CONTRIBUTING.md#write-release-notes for the optional Release-Note trailer on the merge commit. -->

<!-- What can someone do now? Include the issue, a minimal reproduction, expected effects and a failure that catches the regression. -->

## Feature parity

<!-- Use the same fixture across interfaces. Mark each row changed, verified unchanged, out of scope or unverified. Cite tests or sanitized observations. For any exception, explain the constraint, evidence, user-visible behavior and remaining work with an owner. -->

<!-- For MiniPerf YAML keys, cite real parsing tests for equivalent plans, behavior and errors in camelCase and kebab-case. Reject duplicates in the same mapping even with equal values. Verify existing spellings, literal user data and third-party keys survive. Include schema, editor, client and documentation checks. Use camelCase in examples. -->

| Interface | Status | Success and failure evidence or exception |
| --- | --- | --- |
| Shared engine and YAML | | |
| MiniPerf YAML keys (camelCase and kebab-case) | | |
| Schemas, fixtures and generated types | | |
| CLI, JSON and exit codes | | |
| TUI and plain output | | |
| Library and extension SDK | | |
| Local MCP and assistant | | |
| AI providers and installed agents, compile and runtime | | |
| Agent skill and examples | | |
| Documentation, help and runnable examples | | |
| Adversarial simplicity review of syntax, YAML and examples | | |
| Regression and integration tests | | |
| Executor install matrix (installer, pins and row on every system) | | |
| Managed workers and MaxoPerf integration | | |

## Test ownership

<!-- Use changed, verified unchanged or out of scope, with proof or a specific reason. Cover every MiniPerf capability touched here, on each of its test tiers (CONTRIBUTING.md#test-tiers). `node scripts/tier-gaps.mjs` lists the proofs that are missing. For shared behavior link the MaxoPerf consumer tests or tracked gaps. Identify qualified skips by case, revision, target, version and host. -->

| Test boundary | Status | Cases and evidence or reason |
| --- | --- | --- |
| MiniPerf unit tests | | |
| MiniPerf integration tests | | |
| MiniPerf local end-to-end tests | | |
| MiniPerf native and package qualification, including skips | | |
| MaxoPerf use points and managed proof | | |

## THE BIG 6

<!-- Required for all changes, including docs. See CONTRIBUTING.md. Use changed, verified unchanged or out of scope. Link local and managed evidence, examples and limitations or give a reason for unrelated changes. Shared evidence can be referenced by name. -->

| Executor target | Status | Evidence and documentation or reason |
| --- | --- | --- |
| JMeter | | |
| k6 HTTP | | |
| k6 browser | | |
| Gatling | | |
| Locust | | |
| Selenium | | |
| Playwright | | |

## Verification

<!-- Author: Apply CONTRIBUTING.md#documentation-placement. Link the affected guides, exact reference entries, examples and recordings with checks here. For unchanged guidance, explain why and cite evidence. -->
<!-- Reviewer: Confirm here or in a review comment which links, passing and failing cases, media and exceptions you checked. Request changes for missing evidence or a stale default, even when parity passes. -->
<!-- MiniPerf.io changes only. Follow the SEO and Google Search review in .cursor/skills/miniperf-docs/SKILL.md. Include old and new URLs, indexing intent, rendered checks and the owner of the live follow-up. -->

<!-- Include commands, versions, counts and skips. Separate simulated results from real runs. For managed changes, compare local and worker results for the same revision. Keep credentials and private data out of evidence. -->

- [ ] `npm test`
- [ ] `npm run check:schemas -- --base origin/main` with the actual PR base
- [ ] `npm run check:parity` after building
- [ ] Relevant native, browser, package and integration checks including `npm run test:mcp` for MCP changes
- [ ] API and executor changes cover browser parity, YAML to native export, plugins, custom code, tools, custom groups, scheduling, the configured runtime plugin and offline result import. Link native and managed evidence or explain scope.
- [ ] Updated help, guides, internals and runnable examples verified
- [ ] Each changed GIF shows the actual operation and its result. Check the command, output, exit, poster, capture evidence and rendered page. Reject help or lint substitutes.

## Compatibility and safety

<!-- Describe older client and worker behavior, migration or rollback, approvals, redaction, cancellation, final result delivery and cleanup. State any outstanding risks. -->

## AI execution modes and prompt shorthand

For every AI-capable test action, directive and control, offer compiled, compile-on-run, runtime and auto, honoring inherited settings and explicit overrides. Verify each mode and its failure behavior across applicable clients and local and managed execution.

Natural prompt shorthand must match explicit ai with equivalent settings. Recognize natural prompts locally by default for every AI-capable test action and directive. The optional `ai:` form accepts settings. Preserve quoted and block scalar content exactly. Compiled predicates must be reusable and deterministic on fresh evidence with zero runtime model calls. Resolve native grammar first and reject malformed, ambiguous or unsafe inputs locally without model traffic. Preserve opaque data, interpolation, approvals and budgets. Verify equivalent plans and effects and rejection cases.

For affected changes, link mode and shorthand success and failure evidence and verify the policy check before approval.
