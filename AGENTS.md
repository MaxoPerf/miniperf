# MiniPerf contributor guidance

## Always apply feature parity

For **every change**, use the [MiniPerf docs maintainer skill](.cursor/skills/miniperf-docs/SKILL.md) and [documentation placement checklist](CONTRIBUTING.md#documentation-placement) during design, implementation and review. Require destination links and checks or evidence that the reader’s instructions still work.

**Keep all documentation current.** Update every affected page in the same change, with the [Diátaxis skill](.cursor/skills/diataxis/SKILL.md) for structure and [our documentation rules](CONTRIBUTING.md#keep-the-documentation-current). Every built-in part of every category (executors, schedulers, services, monitoring sources, reporters and the rest) keeps its own reference page with a checked YAML example. Old addresses keep working. Outdated or missing pages block completion.

For any change to MiniPerf.io, including generated pages, assets or hosting, apply the [SEO and Google Search review](.cursor/skills/miniperf-docs/SKILL.md#seo-and-google-search) before editing and before approval. Record local checks separately from live verification.

For every new feature, behavior change, bug fix or removal, follow [the delivery and verification rules](CONTRIBUTING.md). Start with a failing case and account for **every** row in the [PR template](.github/pull_request_template.md) in design, implementation and review. Cover YAML, schemas, shared engine, CLI and JSON, TUI, SDK, local MCP, assistant and AI providers, [operator skill](agent-skill/SKILL.md), documentation, runnable examples and managed integration. Extend shared implementations first. Demonstrate equivalent results and failures with the same fixture. Preserve permission boundaries. Explain any inapplicable path with evidence. Missing applicable coverage blocks completion.

Update guides, internal design notes, examples and tests in the same change. Run the affected behavior tests, build, regenerate the tool reference with `npm run docs:tools` when discovery changes and run `npm run check:parity`. Review the generated diff and exercise the real client. Run `npm run test:mcp` with the native prerequisites for MCP changes. Never treat a refreshed snapshot as evidence of correct behavior.

Read [Choose between MiniPerf and the MaxoPerf CLI](docs/cli-boundaries.md) before changing commands, cloud exchange, SDKs, MCP tools, schemas or execution behavior.

Apply [test ownership](CONTRIBUTING.md#miniperf-and-maxoperf-test-ownership). Prove every supported capability here. MaxoPerf separately verifies every integration and use point it supports. Record both sets of evidence for shared behavior. Label every test file and prove every feature on its [test tiers](CONTRIBUTING.md#test-tiers).

## Prove every lifted limit

When you remove or widen a limit of the AI compiler, Runtime AI, a prompt, a look at the page, a step, a condition or an executor, tests in the same change must prove that the new behavior is correct. Follow [the proof for a lifted limit](CONTRIBUTING.md#proof-for-a-lifted-limit). Missing proof blocks completion.

## THE BIG 6

Apply [the executor and documentation rule](CONTRIBUTING.md#the-big-6) to every change, including documentation alone. Account for JMeter, k6 HTTP, k6 browser, Gatling, Locust, Selenium and Playwright separately in the pull request. Never count an HTTP result as browser evidence.

## Every executor installs itself

Every executor installs itself with everything it needs (runtimes such as Java, packages, browsers and matching drivers) on Linux, macOS and Windows. A new or changed executor ships its installer, its pins and its row in the install matrix in the same change. Follow [the install matrix](CONTRIBUTING.md#the-install-matrix). An executor without a row fails the build.

## Keep API and browser execution aligned

Apply [native executor parity](CONTRIBUTING.md#native-executor-parity) to every API test feature and executor change. Preserve browser and API intent semantics through the same YAML. Require native export, plugins, custom code, tools, load groups, scheduling and offline result import for each supported API executor. For live decisions require a native plugin per executor calling the configured MiniPerf AI runtime, with scoped permissions, budgets and control traffic excluded from application metrics. Verify the generated artifact on the real engine and through MiniPerf, locally and on MaxoPerf. This is a delivery requirement. Consult the tested capability matrix before advertising support.

## YAML keys

Use the installed `miniperf` command in CLI examples. Show `npm install -g @maxoperf/miniperf` for installation and `npx @maxoperf/miniperf` for one-off use. Keep standalone Node scripts and library imports distinct from CLI commands. See [release checks](CONTRIBUTING.md#release-the-cli).

For every new or changed MiniPerf-owned YAML key, accept `camelCase` and `kebab-case` equally, including nested options. Preserve existing spellings and use `camelCase` in examples. Reject duplicate spellings of one option in the same mapping, even with equal values. Preserve literal user data and third-party keys. Follow the [YAML compatibility checks](CONTRIBUTING.md#accept-both-yaml-key-styles) for real parser tests, schemas, editors, clients and documentation.

## Decide where a change belongs

- MiniPerf is the test engine with a cloud extension. Keep executable plans, AI compilation and evaluation, browser and API steps, hooks, load generation and result interpretation here. Use the same implementation for the CLI, SDK, TUI, local MCP and managed workers. Preserve local execution without a MaxoPerf account.
- MaxoPerf CLI manages the platform as code. Resource discovery, dependency ordering, reconciliation, pruning and platform CI belong to its resource core. Keep a project transfer scoped to the selected project.
- Overlap is intentional and may grow. Expose a shared operation when it helps a developer finish a workflow. Reuse platform APIs for identity, authorization, binding policy, admission, idempotency, status and verdicts. Avoid duplicating execution or reconciliation logic and avoid parsing another CLI's terminal output.
- Choose by user intent, input and side effects. A resource plan describes platform changes. A test plan describes execution. Distinguish local execution, upload, registration, preview and launch in help and structured output. Never change destinations silently or repeat an uncertain launch through another client.

## Develop execution features here first

When MaxoPerf needs a new test behavior, start with a local developer fixture and failure control. Prove an existing MiniPerf capability or extend the engine here first. Cover the YAML contract, runtime and affected SDK, MCP, TUI and CLI paths. Then integrate the compatible version into MaxoPerf backend services and runner workers. Keep authentication, scheduling and protected resources in the platform. Record the version, fallback restrictions and results from the same fixture in both environments.

Every MaxoPerf customer feature also needs MaxoPerf CLI management as code alongside API, UI and agent coverage. Provide declarative resource round trips for persistent configuration and scriptable operations for transient actions. A cloud shortcut in MiniPerf cannot replace that platform work. Record why a resource-only change leaves execution unaffected.

## Before shipping

Describe which component owns the change and which entry points it affects. Update command help, examples, SDK and MCP guidance together. Preserve public JSON and exit codes. Keep tokens out of files and output. Check explicit approval for data sharing, remote tools and billable operations.

Do not open a pull request for a small fix: put it into the open one or the next planned one. At the start of a pull request you may choose which tests run, on top of those you changed. In every fixing round after that, repeat only the tests that failed. CI does the same.

Test success and failure at each affected boundary. Compare the same revision across local and managed execution when semantics change. For shared hosted operations, check denied access, stale revisions, retries and final state. Report which environments actually ran. A local simulation cannot establish hosted support.

## Keep documentation readable and executable

Every code block in the docs and reference library must use syntax highlighting, including YAML examples, generated snippets and source files. Label Markdown fences and use the shared renderer. Preserve exact copyable text and agent Markdown. Every guide, topic and YAML example needs a real recording of the relevant command or example beside the operation it demonstrates. Keep full-size stills for terminal views. See [the publishing checks](site/README.md#add-a-guide-or-an-example) and run them for every change.

**Always show the YAML.** Every page whose command runs a YAML file shows that whole file on the same page, above the command, in a highlighted `yaml` block. A link or a download is not enough. `node scripts/embed-yaml.mjs` checks the sources, the site build adds a missing example and `site/check_library.py` checks the built pages.

**Every GIF is interactive.** A GIF shows a real run in the live, colored terminal dashboard, from the typed command to the finished screen. Never record plain text output, a piped or filtered command, a plan or a compilation alone. A command that prepares a test (`init`, `compile`, a conversion, a plugin install) is followed by the short run of its result in the same clip. A command after which nothing can run gets no GIF: show its command and output as highlighted text. The site build refuses a new clip without the dashboard.

**Required for every GIF.** Run the documented operation with the installed package and a working fixture. Capture the actual command, observable result and exit status. Never substitute help, lint, usage text, a fabricated response or an unrelated operation. Show a real test result for each executor. Identify offline reviews, local evaluators and loopback workers explicitly. Keep credentials and private paths out of recordings. Update the poster and evidence in `site/captures.json`, inspect every frame and run the [site checks](site/README.md#verify-the-library). Block publication when the command or its outcome is missing.

All MiniPerf long CLI options and built-in workload aliases accept both single and double dashes. This applies to every new command, the bundled SDK and converter binaries. Use the shared option parser or normalize at the option position only. Keep values, short switches, the end marker and tool arguments intact. Test both spellings and update the CLI reference and examples together.

Keep [the reference library](site/README.md#keep-the-reference-complete) synchronized with commands, option declarations, YAML, modules, executor registrations and platform support. Write user installation examples with npm or npx and use the installed `miniperf` command. Document minimum versions without directing users to development archives.

Maintain shared native runtime plugins in the public MaxoPerf/load-testing-plugins repository first. Follow the [plugin sync procedure](CONTRIBUTING.md#share-native-assertion-plugins) and verify the pinned copies, public examples and real engine tests before delivery.

Always run an adversarial simplicity review of syntax, YAML and examples. Compare the shortest working path with full explicit behavior, including failure cases. Keep compatibility, advanced controls, approvals and budgets intact. Require before/after evidence under “Adversarial simplicity review” in CONTRIBUTING.md.

## AI execution modes and prompt shorthand

For every AI-capable test action, directive and control, offer compiled, compile-on-run, runtime and auto, honoring inherited settings and explicit overrides. Verify each mode and its failure behavior across applicable clients and local and managed execution.

Natural prompt shorthand must match explicit ai with equivalent settings. Recognize natural prompts locally by default for every AI-capable test action and directive. The optional `ai:` form accepts settings. Preserve quoted and block scalar content exactly. Compiled predicates must be reusable and deterministic on fresh evidence with zero runtime model calls. Resolve native grammar first and reject malformed, ambiguous or unsafe inputs locally without model traffic. Preserve opaque data, interpolation, approvals and budgets. Verify equivalent plans and effects and rejection cases.

Authors and reviewers must verify these obligations for new and changed features. Run `node scripts/ci/check-ai-contribution-policy.mjs` and its mutation tests.
