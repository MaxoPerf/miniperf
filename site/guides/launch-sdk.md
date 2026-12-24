# Register and launch from TypeScript
<!-- navigation {"group":"cloud"} -->

Use the SDK to register a reviewed revision and start it from your own program. The checks are the same as for [the command line](launch.md).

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
