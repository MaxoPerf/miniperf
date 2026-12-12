# MiniPerf contributor guidance

Read [Choose between MiniPerf and the MaxoPerf CLI](docs/cli-boundaries.md) before changing commands, cloud exchange, SDKs, MCP tools, schemas or execution behavior.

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

Test success and failure at each affected boundary. Compare the same revision across local and managed execution when semantics change. For shared hosted operations, check denied access, stale revisions, retries and final state. Report which environments actually ran. A local simulation cannot establish hosted support.
