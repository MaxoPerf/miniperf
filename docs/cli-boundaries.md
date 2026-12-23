# Choose between MiniPerf and the MaxoPerf CLI

**Start with the file you want to change.** MiniPerf is the test engine. It reads journey YAML, compiles AI instructions, executes steps and explains results. Its cloud extension takes a reviewed project to MaxoPerf. The MaxoPerf CLI manages the platform as code. It reconciles resources in `.maxoperf/`, works with saved tests and gates CI jobs.

Both CLIs can work with saved tests and request cloud runs. That overlap is intentional and can grow. Shared operations use the same platform APIs and rules for permissions, test identity and run state. Keep execution semantics in MiniPerf and platform decisions in MaxoPerf when adding an integration. Command defaults and approval flags vary by workflow.

Check the installed commands before scripting them. Project exchange and managed runs require a matching MaxoPerf API, and execution requires compatible workers. See [building MiniPerf from source](distribution.md#build-and-install-an-offline-bundle).

| Goal | Start here | Effect |
| --- | --- | --- |
| Inspect a local journey | `miniperf plan miniperf.yaml --explain --json` | Expands the plan without starting the test |
| Check compilation offline | `miniperf compile miniperf.yaml --preview --json` | Leaves the lock unchanged |
| Compare platform resources with Git | `maxoperf plan --review --json` | Reads the platform and returns a review fingerprint |
| Edit a saved interactive HTTP test | `maxoperf export-miniperf "$TEST_ID" --http --json` | Previews export and returns a revision |
| Publish a local project or report | [MiniPerf cloud exchange](../site/guides/exchange.md#exchange-projects-with-maxoperf) | Push and result upload preview by default. Applying either transfers data without starting a run |
| Run a local journey file on MaxoPerf | [`miniperf cloud run FILE`](../site/guides/launch.md#run-a-file-after-one-approval) | Shows the review and asks once. Without a terminal it only prints the review and the approving command |
| Launch a registered MiniPerf revision | [MiniPerf cloud run](#preview-a-managed-run) | Previews the exact load by default |
| Gate CI on an existing saved test | `maxoperf run --test-id "$TEST_ID" --no-apply --junit reports/maxoperf.xml` | Starts a real run, waits and writes JUnit results |

## Review platform changes

From the repository containing `.maxoperf/`, configure `MAXOPERF_API_KEY`, `MAXOPERF_ACCOUNT_ID` and the default `MAXOPERF_PROJECT_ID` through your environment. Keep keys out of project files and agent prompts.

```sh
maxoperf validate --json
maxoperf plan --review --json
```

Check the destination and changes. To apply an approved plan, set `FINGERPRINT` to its `review.fingerprint` and run `maxoperf apply --reviewed-plan "$FINGERPRINT" --json`. Replan after any change. **`maxoperf push` is an alias for apply.** It can change saved resources immediately. Likewise, `maxoperf run --no-apply` skips resource updates and still starts load.

## Take a saved test through a local edit

Use the HTTP export preview in the table. Check the test and binding counts, set `EXPORT_REV` to its `revision`, and choose a new private directory.

<!-- file: catalog/project/miniperf.yaml -->
```yaml
# Example of an exported project. Yours holds the requests of your saved test.
version: 1
execution: [{executor: http, scenario: catalog}]
scenarios:
  catalog:
    steps:
      - request: http://127.0.0.1:8787/?item=atlas
```

```sh
maxoperf export-miniperf "$TEST_ID" --http --directory catalog --revision "$EXPORT_REV"
miniperf plan catalog/project/miniperf.yaml --explain
```

Keep `catalog/authoring.json` private and unchanged. Edit the YAML, preserving request order and bindings. For a self-contained test against an authorized service, compile and run it locally.

```sh
miniperf compile catalog/project/miniperf.yaml
miniperf run catalog/project/miniperf.yaml --frozen --json
```

Frozen replay checks compiled actions. Requests still reach the target and runtime AI can still call a provider. Review the [frozen run guide](../site/guides/frozen-replay.md#understand-a-frozen-run) before adding tools or credentials.

Preview a new saved copy with `maxoperf import-miniperf "$TEST_ID" --http --directory catalog --name "Reservation check" --json`. After approval, repeat with `--apply --revision "$IMPORT_REV"` using the **import** preview's revision. This creates a separate functional HTTP test and leaves the original intact.

## Preview a managed run

First [register a frozen revision](../site/guides/launch.md#register-and-launch-a-managed-revision). Use its private review file and the same HTTPS origin, account, project and name. Set a fresh `LAUNCH_KEY` for a new run. The cloud extension reads a bearer token from the variable named by `--token-env`.

```bash
target=(--origin "$MAXOPERF_ORIGIN" --account "$MAXOPERF_ACCOUNT_ID"
        --project "$MAXOPERF_PROJECT_ID" --name cart --token-env MAXOPERF_TOKEN)
miniperf cloud run cart.review.json "${target[@]}" --key "$LAUNCH_KEY" --json
```

Expect `startsTest: false`. Check the revision, targets, region, duration, users and worker count. Starting billable load requires repeating the command with `--apply --authorize-load --confirm "$CONFIRM"`, using this preview's `confirm` digest. After an interrupted launch, [check the receipt](../site/guides/launch.md#check-a-launch-without-starting-work) with the original key before retrying. A new key can start another run.

**For agents**, use [local MCP inspection](assistants.md#inspect-a-project-before-editing) or the JSON previews above. Present the proposed effects and destination for approval. Keep platform fingerprints, export and import revisions, and launch confirmations separate. A successful preview grants no permission to write or launch.

## Adding a feature

For every change, verify the CLI, terminal UI, SDK, local MCP, assistant, AI providers and [operator skill](../agent-skill/SKILL.md) against the shared engine. Update guides, examples and regression tests in the same change. Record what you tested and explain any exceptions.

Start new execution behavior in MiniPerf. Prove it with a local test and a failing example, then use the same engine capability in the MaxoPerf backend and runners. Check the worker version and compare the results for both examples. Keep local authoring and execution usable independently of MaxoPerf credentials.

Every platform feature also needs a MaxoPerf CLI workflow alongside API, UI and agent support. For example, when introducing a shared dataset, use MaxoPerf CLI to manage its configuration as code. Use MiniPerf to read the bound data during execution and to test with a local dataset. A MiniPerf cloud shortcut can make selecting that dataset easier while the platform remains responsible for permissions and lifecycle.
