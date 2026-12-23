# Launch a reviewed revision
<!-- navigation {"short":"Launch a reviewed revision","group":"cloud","destination":"Integrations"} -->

Register a saved revision, preview the selected workers and review the cost before approving traffic.

Use [the project transfer setup](exchange.md#exchange-projects-with-maxoperf) to configure the Bash target and check permissions. See [MaxoPerf upload requirements](https://maxoperf.com/docs/academy/by-engine/miniperf-fundamentals/) before sending files. Managed actions require a compatible deployment and authorization.

## Run a file after one approval

`cloud run FILE` uploads a journey file, registers it and starts it. Set `MAXOPERF_API_KEY` and `MAXOPERF_REGION` first. The account comes from the key, and the project is chosen when the key sees only one. `MAXOPERF_WORKSPACE_ID` narrows the list to one workspace.

<!-- file: shop.yaml -->
```yaml
version: 1
baseURL: https://staging.shop.example
execution:
  - {scenario: shop, concurrency: 10, duration: 30s}
scenarios:
  shop:
    steps:
      - request: /
```

```bash
miniperf cloud run shop.yaml --region eu-west-1
```

The review shows the account and project, the target addresses, changed and removed files, users, workers, region, longest duration, browsers, estimated virtual user hours and failure criteria. Target addresses are shown with `config`, `variables` and public values filled in. `set by` marks only a value that the run itself provides, such as a secret. On a terminal it asks once. Only Yes uploads, registers and starts. Every start adds a saved test, and earlier tests and their schedules stay as they are.

Without a terminal, in CI or with `--json`, the review ends with a command that carries `--base`, `--key`, `--confirm`, `--apply` and `--authorize-load`. It starts exactly the reviewed run. A changed file, destination, load or cloud revision refuses it. After any failure repeat that same command: the same key cannot start a second run. When the start is not confirmed, or a repeated command is refused, check with the printed `cloud status` line first, because the earlier attempt may have started. A plain call without it is a new review and can start another paid run.

After the start, the printed `cloud status` and `cloud cancel` lines work as they are. They read `.miniperf/cloud/KEY.json`, which names the account, project and test. The origin and the token come from your options or environment, never from that file.

Compile English steps first. A file with datasets or other local files needs its lock from `miniperf compile`. Secrets, tunnels and public values need `--secret-refs`, `--tunnel-refs` and `--public-env`. A file whose steps only finish by count needs `--seconds` as the time limit. Workload files, runtime AI and local addresses need the longer paths below or a public address.

## Register and launch a managed revision

These commands require a MaxoPerf API with MiniPerf registration and launch support. Use the same Bash `target` array as for the upload. For one region, supply `--region` and `--workers`. Portable load projects can also [use multiple AWS regions](#register-load-across-aws-regions). A matching deployment can resolve AWS, GCP or Azure from its catalog. Shared coordination requires AWS. Confirm the selected region, image and capabilities in the preview before launching. This path currently accepts [JMeter and k6 loads](plan-workers.md#package-jmeter-requests-and-k6-together) as well as HTTP, browser and mixed journeys. The only supported project tools are [approved fixed resource reads](bind-project.md#approve-fixed-mcp-resource-reads). For [generated Locust requests](pack-requests.md#package-a-generated-locust-request-list), [generated Gatling requests](pack-requests.md#package-generated-gatling-requests) and [JMeter terminal sessions](pack-requests.md#package-a-jmeter-terminal-session), first verify the worker capability. The provider must have a certified MiniPerf release and managed execution configured.

| Managed workload | [Public values](bind-project.md#register-public-environment-values) | [Workspace tunnels](bind-project.md#register-workspace-tunnels) | [Workspace secrets](bind-project.md#register-workspace-secrets) |
| --- | --- | --- | --- |
| Deterministic journey | Yes | Yes | Yes |
| Built-in journey with [approved runtime AI](approve-runtime.md#approve-managed-runtime-ai) | Yes | Yes, with [separate AI origin approval](approve-runtime.md#review-a-tunnel-and-runtime-ai-together) | No |
| Native HTTP or browser journey with AI controls | No | No | No |
| Load plan | No | No | No |

**Save the test without running it.** Replace `REVISION` with the full digest of the uploaded project. Choose fresh request keys for each new registration and launch. The examples below use fixed keys to demonstrate retries. Each key needs 8 to 128 letters, digits, underscores or dashes.

```bash
set -euo pipefail
register=(cloud register "${target[@]}" --revision REVISION --region us-east-1
          --workers 2 --seconds 600 --key save-cart-001 --output cart.review.json)
miniperf "${register[@]}"
miniperf "${register[@]}" --apply
```

The first command previews your choices locally. The second asks MaxoPerf to inspect the stored bytes and register the test. The requested duration limits execution. Each scenario must have enough users for every worker. Multi-worker registrations use a 30-second synchronized start window. The server may increase worker size for browser concurrency. The CLI writes a new private review file without overwriting an existing file. Keep this file outside the sources you publish.

**Review the load.** Inspect the exact uploaded project and confirm that you have permission to exercise every destination, including redirects. Check the user count, browser selection, duration limit, region, account, project and worker count. Estimated virtual user hours cover the maximum requested duration and do not quote a price.

```bash
launch=(cloud run cart.review.json "${target[@]}" --key run-cart-001)
miniperf "${launch[@]}" --json
```

The preview makes no network request. Its `confirm` digest covers the parsed review, destination and launch key. Changing any of them requires another preview. Give an agent a read-only review step first. Require explicit permission before it issues the following command, which can start billable load. Replace `CONFIRM` with the reviewed digest.

For [AI flow control](approve-runtime.md#approve-managed-runtime-ai), a matching version saves a version `1.1.0` review. Check `test.decisionGrant`, `test.controls` and `test.syncStartRequired` before using its digest. Keep the questions and refresh URLs private. Other reviews retain version `1.0.0`. SDK registration, launch and receipt requests still send the approved policy as `runtime`. If an older client refuses a decision review, upgrade the client and repeat the preview. Never remove fields to make the file load.

```bash
miniperf "${launch[@]}" --apply --authorize-load --confirm CONFIRM --json
```

The CLI and SDK submit approved runs to `POST /v1/runs` with `engineKind: miniperf`. Registration remains project-scoped. Use an API version that supports reviewed MiniPerf launches on the standard endpoint. The client sends one launch request per invocation and never switches endpoints after an error.

An accepted request returns a run ID and initial status. Monitor that run in MaxoPerf. If the connection drops, [check the receipt first](#check-a-launch-without-starting-work). If you still intend to start work, retry with the **same key, destination, credentials, review and confirmation**. A recovered receipt has `replayed: true` and `startsTest: false`, even when the original run was cancelled. A new key can create a second billable run. For a changed release, placement or project, register and review again. If registration succeeded but the local file could not be saved, repeat the registration with its original key and a new output path.

## Register load across AWS regions

Use `--regions` for a frozen **version 2 load plan** on a matching MaxoPerf deployment. Journeys, browser tests, runtime AI, public bindings, secrets and tunnels require the single-region workflow. The server verifies each AWS region against the current catalog, release and capacity policy. A local preview cannot establish availability.

First [inspect the worker groups](plan-workers.md#preview-weighted-worker-groups). Keep their order, counts and weights. Add an approved AWS region to each group. This example gives two workers in `us-east-1` twice the **combined** share of one worker in `eu-west-1`. With 11 users the worker counts are 4, 3 and 4. Every scenario must give each worker at least one user. Reordering groups can change rounding, worker indices and CSV offsets.

Use the same Bash `target` array as for upload. Set `REVISION` to the reviewed digest of an uploaded project with a reachable, authorized destination. The first command previews offline. The second saves a registration and private review file without starting load.

```bash
regions='[{"region":"us-east-1","count":2,"weight":2},{"region":"eu-west-1","count":1,"weight":1}]'
save=(cloud register "${target[@]}" --revision "$REVISION" --regions "$regions"
      --seconds 600 --key save-weighted-001 --output weighted.review.json)
miniperf "${save[@]}" --json
miniperf "${save[@]}" --apply
```

If `maxoperf miniperf export-batch` produced a private `regions.json`, review the array and pass it directly. From the exported directory, preview the placement for the uploaded revision with the same destination flags.

```bash
miniperf cloud register "${target[@]}" --revision "$REVISION" --regions @regions.json \
  --seconds 600 --key save-weighted-002 --output weighted.review.json --json
```

The path after `@` resolves from the working directory. Use a regular UTF-8 file up to 64 KiB without symlinks or duplicate JSON keys. Keep the file private. The CLI reads it again on each invocation, so preview any change before repeating the command with `--apply`. Only the validated placement enters the registration. Export and upload never register a test or launch traffic.

Supply 2–100 unique AWS region entries. Each count is a positive integer and the total is at most 10,000. Each weight is a positive number up to 1,000,000. Decimal weights work. Omit `--region` and `--workers`. The CLI derives the first region and total worker count and requests a 30-second synchronized start window.

In the SDK, supply the matching first region and total explicitly. This alternative registers the same placement with a trusted [SDK scope](#register-and-launch-from-typescript).

```js
import { managedJourneys } from '@maxoperf/miniperf';

const regions = [
  { region: 'us-east-1', count: 2, weight: 2 },
  { region: 'eu-west-1', count: 1, weight: 1 }
];
const client = managedJourneys(scope);
const review = await client.register({
  revision: process.env.REVISION, seconds: 600, key: 'save-weighted-001',
  regions, region: regions[0].region, workers: regions.reduce((n, r) => n + r.count, 0)
});
console.table(review.test.placement.regions);
```

Compare every row in `test.placement.regions` with the approved split. Follow the [launch preview](#register-and-launch-a-managed-revision) with `weighted.review.json` and a fresh launch key. The confirmation covers the ordered placement. Register and review again after any change. An offline group preview or a migrated project never grants launch permission.

## Recover a lost review file

Use the original account, project, name and origin in `target` and the registered MaxoPerf test ID. You need editor access to both the project and test. Preview the review before saving a new private file outside your source directory.

```bash
recover=(cloud review "${target[@]}" --test "$TEST_ID")
miniperf "${recover[@]}"
miniperf "${recover[@]}" --output ../cart.recovered.json --apply
```

MaxoPerf checks the frozen source, placement, bindings and any runtime AI permission again. Neither command starts traffic. Use the recovered file with `cloud run` and review the targets before authorizing a launch. If a launch might already have succeeded, [check its receipt](#check-a-launch-without-starting-work) with the original request key first.

In a trusted process, `await managedJourneys(scope).review(testId)` returns the full review. The file and JSON output include the proof and any public environment values. Keep them out of logs. For agents, the local MCP tool `cloud_review` requires `--allow-cloud` and returns a summary without proof, binding values or runtime origins. Older registrations may require the original file.

## Check a launch without starting work

Use the original launch key and registration review. You can check the current status even if you lost the response before saving the run ID.

```bash
miniperf cloud status cart.review.json "${target[@]}" --key run-cart-001 --json
```

* `found: true` includes the original `runId` and current `status`. Use that ID to inspect results in MaxoPerf.
* `found: false` means no committed receipt was visible. The launch may still be pending. Check again with the same key. A fresh key can start another billable run.
* A changed review, missing access or unavailable API produces an error. Preserve the review and key while you resolve it.

For a managed load run, look for `miniPerfCaptureStatus` in the JSON output or in the result of `await sdk.status(review, 'run-cart-001')`. It records the decision at launch, even if someone later changes the saved test.

| Value | What it tells you |
| --- | --- |
| `enabled` | The worker could capture failed exchanges. Check the report for retained samples. |
| `disabled` | The test had capture turned off at launch. |
| `image_unavailable` | The test requested capture, but the worker image lacked approval for it. |
| `unknown` | The stored run lacks consistent information about capture. |

A journey supports capture when it has explicit HTTP `request` steps with plain `transaction` and `label` names, and needs no tools, hooks, page scripts or file actions. Data sources and browser steps can be part of the same journey. MaxoPerf managed runs don't support capture yet for journeys with runtime AI, shared variables or shared actions, and project inspection doesn't advertise it for them. Only failed HTTP requests are sampled. A snapshot keeps the method, status and a few fixed response fields, never URLs, headers, request bodies or AI evidence. Tunnels, secret or public environment bindings and native HTTP drivers turn capture off.

To keep the same samples from a local journey run, set `MAXOPERF_RUNNER_ERROR_BODY_CAPTURE=1`. Capture is off without it. MiniPerf writes `maxoperf-error-bodies.*.json` to the results directory and warns when the project doesn't qualify.

Older servers and other workloads may omit this field. Leave it unset when absent. Clients reading the API directly can check the optional `X-MiniPerf-Capture-Status` response header. The receipt body stays the same.

This command never supplies load authorization. It reads the receipt through `POST /v1/projects/{projectId}/miniperf/receipts` and always reports `startsTest: false` on success. A lookup needs the same actor, account, project and reviewed settings, including any public environment values, workspace secret or tunnel references, or runtime AI policy. Keep the token in the configured environment variable.

## Cancel a managed run

Use the original registration review, launch key and trusted destination. You need permission to view the launch receipt and cancel the run. The first command only reads the current receipt.

```bash
stop=(cloud cancel cart.review.json "${target[@]}" --key run-cart-001 --mode graceful)
miniperf "${stop[@]}" --json
```

Check the account, project, run ID and current status. For a graceful shutdown the runner can finish work in progress. To request an immediate stop instead, change `--mode graceful` to `--mode kill` and preview again. **Force stopping can lose results.**

After approval, replace `CANCEL_DIGEST` with the cancellation preview's `confirm` value. A launch digest cannot authorize a stop. A graceful digest cannot authorize a kill.

```bash
miniperf "${stop[@]}" --apply --confirm CANCEL_DIGEST --json
miniperf cloud status cart.review.json "${target[@]}" --key run-cart-001 --json
```

MiniPerf checks the receipt again before sending `POST /v1/runs/{runId}/cancel`. The digest covers the reviewed project, original key, resolved run ID and mode. A missing or changed receipt stops the request. The server can return `stopping` while workers drain. Check status again until the run reaches a terminal state. If the response is lost, check status before retrying. Cancellation cannot undo actions that the test already performed.

## Register and launch from TypeScript

The [SDK example](../../examples/api/journey/managed.ts) separates registration, review and launch so you can put each in a different CI job. You can also review a CLI file with the SDK or launch an SDK registration from the CLI. Keep the approved origin, account, project, name and token variable in trusted configuration. Never select the server from an imported file.

```ts
import {register, preview} from './managed.js';

const scope = {origin:'https://api.example.com', account:'account-1',
  project:'proj-1', name:'cart', tokenEnv:'MAXOPERF_TOKEN'};
const path = 'cart.review.json';
await register(scope, {key:'save-cart-001', revision, region:'us-east-1',
  workers:2, seconds:600}, path);
console.log(await preview(scope, path, 'run-cart-001'));
```

Set `revision` to the uploaded SHA-256 digest. The preview needs the configured token variable but sends no network request. Preserve the private file and present the preview to the approver. In the approved job, import `launch` and call `await launch(scope, path, {key:'run-cart-001', confirm:approvedDigest, authorizeLoad:true})`. Supply the digest from the approval record. Computing a fresh digest during launch would bypass human review. Keep the same key on retries and record the returned run ID.

To recover the run ID in a separate read-only CI job, use the same path and launch key.

```ts
import {status} from './managed.js';

const receipt = await status(scope, path, 'run-cart-001');
if (receipt.found) console.log(receipt.runId, receipt.status);
else console.log('No receipt yet. Check again with the same key.');
```

Use the [TypeScript cancellation helpers](../../examples/api/journey/managed.ts) to separate stop review from execution in CI. The first job only reads the receipt.

```ts
import {previewCancel} from './managed.js';

console.log(await previewCancel(scope, path, 'run-cart-001', 'graceful'));
```

In a separately approved job, supply the saved digest from the cancellation review.

```ts
import {cancel} from './managed.js';

const result = await cancel(scope, path, {
  key:'run-cart-001', mode:'graceful', confirm:approvedCancellationDigest
});
console.log(result.runId, result.status);
```

#### Review public values and runtime AI together in TypeScript

For the [cart example](approve-runtime.md#combine-a-public-site-with-an-ai-assertion), supply both `publicEnv` and `runtime` when registering. Use the same trusted `scope` and uploaded `revision` as above. Replace both example origins after checking them independently. This saves a separate test if you already registered the CLI example.

```ts
import { managedJourneys } from '@maxoperf/miniperf';

const client = managedJourneys(scope);
const review = await client.register({
  key: 'save-cart-sdk-001', revision, region: 'us-east-1', workers: 1, seconds: 600,
  publicEnv: { SITE: 'https://shop.example' },
  runtime: {
    origins: ['https://shop.example'], modes: ['assert'],
    maxDecisions: 3, shareEvidence: true
  }
});
const approval = client.preview(review, 'run-cart-sdk-001');
const { publicEnv, runtime, placement, users } = approval.test;
```

Show the reviewer `publicEnv`, `runtime`, `placement` and `users` alongside the destination and revision. Preserve the full review and record the approved `approval.confirm` with its launch key. Keep the review out of public CI logs. Launch uses the saved `publicEnv` values even if the original map file or local `SITE` variable changes.

## Share projects from an editor agent

Start the local stdio server with one workspace and one named MaxoPerf destination. Use the same environment variables as the CLI example above. Supply only the name of the token variable in the server arguments.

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

To [check a launch](#check-a-launch-without-starting-work), call `cloud_status` with `{"schemaVersion":"1.0.0","path":"library.review.json","key":"run-library-001"}`. Use the original private review file inside the workspace for the configured project. The tool returns `receipt.found` and, when available, `receipt.runId` and `receipt.status`. It needs only `--allow-cloud`. Request `schemaVersion` `1.1.0` to receive the optional `miniPerfCaptureStatus` alongside `receipt`. Version `1.0.0` omits this field.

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

1. [Register the revision](#register-and-launch-a-managed-revision) and keep the private review file in your workspace, outside the uploaded sources. This example uses a registration named `library`. Use a fresh key for a new run.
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

## Check the example

Check the local package for [group.yaml](../../examples/performance/mixed-load/group.yaml) from the directory containing `examples/`. The preview reads the project without starting traffic.

The file [`group.yaml`](../../examples/performance/mixed-load/group.yaml):

<!-- file: examples/performance/mixed-load/group.yaml -->
```yaml
# Split a mixed workload across two workers
# The catalog request uses three JMeter users. The purchase script uses two k6
# users. Both executions specify two iterations. The script reads TARGET from its
# environment.
execution:
  - scenario: catalog
    concurrency: 3
    iterations: 2
  - scenario: purchase
    executor: k6
    concurrency: 2
    iterations: 2
    env:
      TARGET: http://127.0.0.1:41417
scenarios:
  catalog:
    requests:
      - url: http://127.0.0.1:41417/record
        label: Browse
  purchase:
    script: purchase.js
reporting:
  - module: passfail
    criteria:
      - fail > 0%
```

```sh
miniperf project pack examples/performance/mixed-load/group.yaml --json
```

Review the files and revision for group.yaml.

[Cloud CLI reference](https://miniperf.io/library/ref-cli-cloud.html) · [Back to the learning paths](../../docs/journeys.md#choose-a-learning-path)
