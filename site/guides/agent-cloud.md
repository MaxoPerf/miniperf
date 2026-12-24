# Use MaxoPerf from your agent
<!-- navigation {"group":"agents"} -->

Move a project to MaxoPerf and start a reviewed run through the local MCP server. Each change needs the revision that you approved. [Connect a workspace](mcp.md#connect-a-workspace) first.

## Exchange projects with MaxoPerf

A local server has no cloud tools by default. To compare versions, start it with an explicit workspace, `--allow-cloud` and a single destination. To publish source, pull files or upload local results, also enable `--allow-writes` and use a client that supports confirmation forms. Each transfer needs its own review. [Share projects from an editor agent](#share-projects-from-an-editor-agent) includes startup flags, JSON inputs and a [runnable client](../../examples/api/journey/cloud-agent.mjs).

To request **one billable run**, have the operator follow [Launch a reviewed test from MCP](#launch-a-reviewed-test-from-mcp). A cloud connection alone does not permit a launch. The operator sets a review digest at startup and confirms the load in the client. Never submit again after a lost response. Use `cloud_status` with the original review and key.

Discover the cloud tools with `tools/list`; the [tool reference](../../agent-skill/references/tools.md) lists which flags enable each. Use [the generation workflow](#share-projects-from-an-editor-agent) to review a specific revision and recover its compilation receipt, and [cloud_status](#share-projects-from-an-editor-agent) to recover a receipt without approving a launch. [Cancellation](launch.md#cancel-a-managed-run) (`--allow-cloud --allow-cloud-cancel`) needs a human approval for the exact run and mode. For `cloud_status`, request `schemaVersion` `1.1.0` to read the optional [capture decision at launch](launch.md#check-a-launch-without-starting-work) in `miniPerfCaptureStatus` alongside `receipt`. The [schema catalog](../../docs/schemas.md) lists the contracts. Compare revisions first. If you have permission to transfer, present the file counts, destination and revision to the user. Never approve a request on their behalf. Treat downloaded code as untrusted until reviewed.

When preparing a frozen journey for [managed registration](bind-project.md#register-public-environment-values), compare the inspected environment names with the explicit `--public-env` file or SDK `publicEnv` map. Never copy the process environment into the map. Show the reviewer every value and the resulting destination. Saved test metadata and reviews contain the values in plaintext. Keep credentials out of both.

For a [deterministic journey with workspace secrets](bind-project.md#register-workspace-secrets), compare the inspected secret names with the IDs in `--secret-refs` or SDK `secretRefs`. Ask the operator to review the mapping and every destination that receives a credential. Never request, retrieve or print the secret values. Approval pins IDs and the worker uses the latest authorized values at launch. If the test needs runtime AI, stop before registering with secrets. Moving credentials into `publicEnv` would expose them in plaintext.

For [managed workspace tunnels](bind-project.md#register-workspace-tunnels), compare the union of `plan.executions[].tunnels` with `--tunnel-refs` or SDK `tunnelRefs`. Present each alias, workspace tunnel ID, HTTPS origin and request path. Check which credentials the destination receives. Use an existing active tunnel in the project's workspace. Never request a tunnel token, start `--expose` or silently substitute another origin. If an ID or origin changes, register again and obtain a new review. Managed load plans cannot use tunnel references, public values or workspace secret references.

For [runtime AI through a tunnel](approve-runtime.md#review-a-tunnel-and-runtime-ai-together), present `tunnelRefs`, `publicEnv` and `runtime` together. A tunnel maps an alias to a destination. Never infer AI permission from that mapping or copy tunnel origins into the policy automatically. Confirm the final browser origin independently. Omit `secretRefs` whenever runtime AI is enabled.

For [runtime AI with public values](approve-runtime.md#combine-a-public-site-with-an-ai-assertion), present the approved AI origins, allowed actions, decision limit and evidence sharing alongside the map. Keep managed AI instructions and directives static. Use public inputs in ordinary HTTP and browser steps. A URL in the map grants no AI permission. Check redirects separately. Never add an origin automatically to make a failed assertion run. A change to either the policy or the map needs a new registration and review.

## Share projects from an editor agent

Start the local stdio server with one workspace and one named MaxoPerf destination. Set `MAXOPERF_ORIGIN` to the HTTPS API origin without a path, `ACCOUNT_ID` and `PROJECT_ID` to the destination identifiers and `MAXOPERF_TOKEN` to your bearer token, as in [Exchange projects with MaxoPerf](exchange.md#exchange-projects-with-maxoperf). Supply only the name of the token variable in the server arguments.

```bash
miniperf mcp --workspace "$PWD" --allow-cloud \
  --origin "$MAXOPERF_ORIGIN" --account "$ACCOUNT_ID" --project "$PROJECT_ID" \
  --name library --token-env MAXOPERF_TOKEN
```

This enables read-only comparisons. Add `--allow-writes` to enable `cloud_apply`, `cloud_compile` and the local editing tools. Use a client that supports MCP form elicitation and shows the confirmation to a human. Access to cloud transfers and permission to run local HTTP tests are independent.

For [managed compilation](exchange.md#compile-an-uploaded-source-into-a-separate-copy), call `cloud_sources` with `{"schemaVersion":"1.0.0"}` to see uploads and restores of the configured name. Preview with `cloud_compile`. Replace the revision and test ID below with values from the same project.

```json
{
  "schemaVersion": "1.0.0",
  "revision": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "testId": "tst-0123456789",
  "output": "library-frozen",
  "maxCalls": 2,
  "key": "library-compile-001"
}
```

Adding `"apply": true` requests human approval for metered generation. After an interruption, send the original preview fields to `cloud_compile_status` without `apply`. Read-only sessions can check receipts. To review a ready copy, start a separate named session for the returned output or pull it with the CLI. These tools never launch a test.

To [check a launch](launch.md#check-a-launch-without-starting-work), call `cloud_status` with `{"schemaVersion":"1.0.0","path":"library.review.json","key":"run-library-001"}`. Use the original private review file inside the workspace for the configured project. The tool returns `receipt.found` and, when available, `receipt.runId` and `receipt.status`. It needs only `--allow-cloud`. Request `schemaVersion` `1.1.0` to receive the optional `miniPerfCaptureStatus` alongside `receipt`. Version `1.0.0` omits this field.

To let an agent request a stop, add `--allow-cloud-cancel` to the server's `--allow-cloud` configuration. This permission is independent of `--allow-writes`. Call `cloud_cancel` with `{"schemaVersion":"1.0.0","path":"library.review.json","key":"run-library-001","mode":"graceful"}`. The client must show the human approval form. Verify the destination, revision, run ID and mode. The server reopens the review and checks the receipt again after approval. It rejects a changed review, a different run and an expired or declined prompt. Use `cloud_status` to check the outcome. Treat `kill` as a separate decision because it can lose results.

Call `cloud_preview` with one of these inputs. Paths are relative to the workspace.

| Goal | Tool arguments |
| --- | --- |
| Compare both copies | `{"schemaVersion":"1.0.0","action":"diff","path":"miniperf.yaml"}` |
| Publish reviewed files | `{"schemaVersion":"1.0.0","action":"push","path":"miniperf.yaml"}` |
| Download into a new directory | `{"schemaVersion":"1.0.0","action":"pull","path":"library-copy"}` |
| Share an external report | `{"schemaVersion":"1.0.0","action":"upload-results","path":"results"}` |

For synchronization, compare first, choose which copy to keep and preview that direction. Add `at` with a full revision hash to compare, pull or attach results to that exact revision. A push always checks the latest head. Pull accepts a fresh directory name at the workspace root with letters, digits, underscores or dashes.

Review the destination, revision, file counts and binding counts. Inspect actual source, comments, datasets and tool code locally before authorizing a push. For a report, check the project revision and report digest. Confirm the revision matches the run yourself. MiniPerf cannot establish that relationship from the local results alone.

For a write, pass the returned ID to `cloud_apply` as `{"schemaVersion":"1.0.0","previewId":"REPLACE_WITH_PREVIEW_ID"}`. Read the client prompt before approving. The server checks the files and remote state again after approval. Each ID lasts five minutes, works once in the same session and expires when you request another preview. If approval fails or the connection closes during a write, compare the destination again before retrying. No transfer starts a test.

The [Node MCP client example](../../examples/api/journey/cloud-agent.mjs) runs from a built checkout. It starts a scoped server for each invocation. The second command requests interactive confirmation before sending files.

```bash
node examples/api/journey/cloud-agent.mjs diff examples/api/journey/miniperf.yaml library
node examples/api/journey/cloud-agent.mjs push examples/api/journey/miniperf.yaml library --apply
```

## Launch a reviewed test from MCP

An editor agent can submit one reviewed load test to MaxoPerf. This starts **billable traffic**. Use a client that supports MCP approval forms. If you only need to read a receipt, use `cloud_status` with `--allow-cloud`.

1. [Register the revision](launch.md#register-and-launch-a-managed-revision) and keep the private review file in your workspace, outside the uploaded sources. This example uses a registration named `library`. Use a fresh key for a new run.
2. Run the following command in your terminal. It calculates a local digest without contacting MaxoPerf. Read the output privately and verify the destinations, user count, workers, duration, regions, bindings and any AI evidence sharing.

```bash
miniperf cloud run library.review.json --key run-library-001 --json \
  --origin "$MAXOPERF_ORIGIN" --account "$ACCOUNT_ID" --project "$PROJECT_ID" \
  --name library --token-env MAXOPERF_TOKEN
```

3. Set `REVIEW_DIGEST` to the exact `confirm` value in the editor's local server environment. Start the server with the same destination. You can leave file writes disabled.

```bash
miniperf mcp --workspace "$PWD" --allow-cloud --allow-cloud-run "$REVIEW_DIGEST" \
  --origin "$MAXOPERF_ORIGIN" --account "$ACCOUNT_ID" --project "$PROJECT_ID" \
  --name library --token-env MAXOPERF_TOKEN
```

4. Ask the agent to call `cloud_run` with this input. Check the approval form against your local review before approving. The server checks the file and key again after confirmation.

```json
{
  "schemaVersion": "1.0.0",
  "path": "library.review.json",
  "key": "run-library-001",
  "apply": true
}
```

5. Open `reportUrl` from the receipt to follow the run. If the response is lost, call `cloud_status` with the same input minus `apply`. A missing receipt can still mean the launch is pending. A new key can create a second billable run. Stop the launch-enabled server after the submission.
