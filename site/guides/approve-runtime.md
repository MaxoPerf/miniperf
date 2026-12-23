# Approve managed AI checks
<!-- navigation {"short":"Approve managed AI checks","group":"cloud","destination":"Integrations"} -->

Review exactly which browser evidence can leave a worker and what the decision budget allows. Inspect the reservation locally first.

Use [the project transfer setup](exchange.md#exchange-projects-with-maxoperf) to configure the Bash target and check permissions. See [MaxoPerf upload requirements](https://maxoperf.com/docs/academy/by-engine/miniperf-fundamentals/) before sending files. Managed actions require a compatible deployment and authorization.

## Approve managed runtime AI

Use this path on a MaxoPerf installation with the matching inspector, worker and runtime broker. For a journey using the built-in runner, you can combine [workspace tunnels](#review-a-tunnel-and-runtime-ai-together) and public values with the approved runtime policy. Keep workspace secret references out of runtime AI journeys. Compile and upload your journey first. Review every runtime step, including steps in shared flows. Inspect the pages for sensitive information before allowing the broker to send redacted browser evidence to the configured model. Masking cannot detect every secret.

#### Try a mixed reservation journey locally

The [reservation example](../../examples/api/journey/managed-reservation.yaml) makes an HTTP request with a public reader label, then opens the library in Chrome. A compiled click reserves the book. Two ordered `assertText` actions check the status and button label. The first deliberately tries an outdated ID before the CSS selector `output#status`. Finally, a runtime AI assertion checks the visual placement of the status.

Start `node examples/api/journey/server.mjs` in another terminal. Compile the example from the repository root. To run it, use a MaxoPerf installation with [accountless evaluation](choose-provider.md#use-maxoperf-runtime-ai-without-an-account) configured. This sends redacted browser evidence to the selected evaluator. Use only a test page you are authorized to share.

The file [`managed-reservation.yaml`](../../examples/api/journey/managed-reservation.yaml):

<!-- file: examples/api/journey/managed-reservation.yaml -->
```yaml
# Review a reservation before moving to managed execution
# SITE supplies the API and browser origin. READER is a public header value. Two
# compiled instructions click the button and check the status and label. A runtime
# assertion checks their placement.
version: 1
scenarios:
  reserve:
    steps:
      - request:
          url: "${env.SITE}/api/books"
          headers: {X-Reader: "${env.READER}"}
          status: 200
      - go: "${env.SITE}/record"
      - id: reserve-book
        ai:
          mode: compiled
          action: act
          instruction: Click the Reserve book button
          compiled:
            - click:
                locators:
                  - {by: id, value: reserve}
                  - {by: css, value: "button#reserve"}
      - id: check-reservation
        ai:
          instruction: Verify the status and the Reserve book button label
          compiled:
            - id: status
              assertText:
                locators:
                  - {by: id, value: reservation-status}
                  - {by: css, value: "output#status"}
                expected: Reserved
            - id: button
              assertText:
                locators:
                  - {by: id, value: reserve}
                  - {by: css, value: "button#reserve"}
                expected: Reserve book
      - id: review-reservation
        ai:
          mode: runtime
          action: assert
          instruction: Check that the Reserved status is visible beside the Reserve book button
```

```bash
miniperf compile examples/api/journey/managed-reservation.yaml
SITE=http://127.0.0.1:41417 READER=demo miniperf run \
  examples/api/journey/managed-reservation.yaml --frozen --env SITE --env READER \
  --runtime-provider maxoperf --runtime-endpoint http://127.0.0.1:3000 --json
```

For managed execution, host the fixture where workers can reach it. Use the [public site procedure](#combine-a-public-site-with-an-ai-assertion) with both public inputs, for example `{"READER":"demo","SITE":"https://library.example"}`. Approve the actual library origin and keep the mode at `assert`. The reader label is public. Never replace it with a credential.

#### Review a tunnel and runtime AI together

This example uses one workspace tunnel for an HTTP request and a browser visit. A public reader label goes on the HTTP request. The runtime AI assertion checks the page in Chrome. Use a matching MaxoPerf API, inspector, worker and runtime broker.

Save the journey as `library-ai.yaml`. Keep AI instructions and directives static. Use the tunnel alias and public values in ordinary steps.

```yaml
version: 1
scenarios:
  browse:
    browsers: [chrome]
    steps:
      - request:
          url: "${tunnel.library}/api/books"
          headers: {X-Reader: "${env.READER}"}
          status: 200
      - go: "${tunnel.library}/choose"
      - ai:
          mode: runtime
          action: assert
          instruction: Check that the Paperback and Hardcover buttons are both visible
```

Compile with `miniperf compile library-ai.yaml`, then [upload the project](exchange.md#exchange-projects-with-maxoperf). Use the [workspace tunnel file](bind-project.md#register-workspace-tunnels) at `../library.tunnels.json` with the ID and exact HTTPS origin of the active library tunnel. Save `{"READER":"demo"}` in `../reader.public.json`. This label appears in plaintext. Never put a credential there.

**A tunnel grants no AI permission.** Check the page and its final origin after redirects. Only include an origin in `--runtime-origin` if you approve sharing masked responses or browser evidence from that origin. The origin list limits runtime AI observations and actions. Ordinary browser navigation and HTTP requests can still reach other origins.

Replace `https://library.example` with the independently approved browser origin. Use the uploaded `REVISION` and the same Bash `target` array as for upload.

```bash
review=(cloud register "${target[@]}" --revision REVISION --region us-east-1
  --workers 1 --seconds 600 --key save-library-ai-001 --output library-ai.review.json
  --tunnel-refs ../library.tunnels.json --public-env ../reader.public.json
  --runtime-origin https://library.example --runtime-mode assert
  --max-decisions 3 --share-evidence)
miniperf "${review[@]}" --json
```

Review the tunnel ID, origin, public label and AI policy. Connect the tunnel client before launch. The following commands save the test and preview the run.

```bash
miniperf "${review[@]}" --apply --json
miniperf cloud run library-ai.review.json "${target[@]}" --key run-library-ai-001 --json
```

For an SDK registration instead, use the same [trusted scope](launch.md#register-and-launch-from-typescript) and replace both example origins after checking them independently.

```ts
import { managedJourneys } from '@maxoperf/miniperf';

const client = managedJourneys(scope);
const review = await client.register({
  key: 'save-library-ai-sdk-001', revision, region: 'us-east-1', workers: 1, seconds: 600,
  tunnelRefs: { library: { id: 'tun-0123456789', origin: 'https://library.example' } },
  publicEnv: { READER: 'demo' },
  runtime: {
    origins: ['https://library.example'], modes: ['assert'],
    maxDecisions: 3, shareEvidence: true
  }
});
const preview = client.preview(review, 'run-library-ai-sdk-001');
```

The launch digest covers `test.tunnelRefs`, `test.publicEnv` and `test.runtime` together. Review all three before [authorizing load](launch.md#register-and-launch-a-managed-revision). Changes require a new registration and launch review. If the page redirects to an unapproved origin, the runtime step stops before sending evidence from that page. Check the redirect and the application behind the tunnel before considering a new approval.

#### Combine a public site with an AI assertion

In this example, the worker opens a cart using the public `SITE` value. The runtime model can check for a total without permission to click. Save this as `cart.yaml`.

```yaml
version: 1
scenarios:
  cart:
    browsers: [chrome]
    steps:
      - go: "${env.SITE}/cart"
      - ai:
          mode: runtime
          action: assert
          instruction: Check that the order summary shows a total
```

Keep **managed AI instructions and directives static** and within 2,000 characters in total per step, including guidance inherited from shared flows. Use `${env.SITE}` in ordinary journey steps such as `go` or an HTTP request. A prompt such as `Check the total on ${env.SITE}` contains a variable reference and cannot be used for managed evaluation.

Save `../cart.public.json` outside the project. Replace the example origin here and in the approval command with a site you control.

```json
{"SITE":"https://shop.example"}
```

**Review these choices independently.** `SITE` sets the navigation destination. The runtime policy lists eligible origins separately through `--runtime-origin` and limits what AI can do through `--runtime-mode`. If the cart redirects to a separate sign-in origin, the browser can navigate there, but the AI step cannot evaluate that page without explicit approval. Inspect the redirect before deciding whether to grant access. Never derive the list of approved origins automatically from the map.

Public values appear in plaintext in the saved metadata and review file. Keep secrets out of the [map](bind-project.md#validate-the-map), instructions and page. With `--share-evidence`, visible page content can reach the model even after masking.

Compile `cart.yaml` and [upload the project](exchange.md#exchange-projects-with-maxoperf). Use that upload's `REVISION` and Bash `target` array. Preview registration first.

```bash
review=(cloud register "${target[@]}" --revision REVISION --region us-east-1
  --workers 1 --seconds 600 --key save-runtime-001 --output runtime.review.json
  --public-env ../cart.public.json
  --runtime-origin https://shop.example --runtime-mode assert
  --max-decisions 3 --share-evidence)
miniperf "${review[@]}" --json
```

Check the values, origins, modes and decision budget. Save the test and preview the launch using the resulting review file.

```bash
miniperf "${review[@]}" --apply
miniperf cloud run runtime.review.json "${target[@]}" --key run-runtime-001
```

The preview starts no traffic. The launch digest covers both `test.publicEnv` and `test.runtime`. A changed value or policy requires a fresh registration and launch review. Use the [launch approval procedure](launch.md#register-and-launch-a-managed-revision) with `runtime.review.json` and `run-runtime-001` only after reviewing the load and evidence sharing.

Each origin must include the scheme and optional port. Omit paths, wildcards and trailing slashes. Repeat `--runtime-origin` for each additional site. Review ordinary HTTP requests and browser navigation separately, since these origins do not filter that traffic.

- `--runtime-mode assert` permits assertions and reading. Add `--runtime-mode act` to allow clicks and typing.
- [AI flow control](https://miniperf.io/library/ref-journey.html#ai-flow-control) requires separate `--runtime-mode decide` consent in a compatible version. Neither existing mode grants it. Include each exact approved `--runtime-origin`, `--share-evidence` and a reviewed `--max-decisions` covering the peak. The inspector, broker and every worker must support the reviewed revision and driver. Local success does not establish managed availability.
  After registration, compare `test.decisionGrant` with the exact origins, modes and decision limit you requested. Check `test.controls` for the target, driver, peak demand and each question, branch or refresh. Native HTTP and native browser control runs reject external environment values and workspace tunnels, even with an approved runtime policy. For multiple workers, verify `test.syncStartRequired` and the synchronized start window. If these details are missing or differ, stop and [recover the current review](launch.md#recover-a-lost-review-file) before approving traffic.
- Use a duration of at most 86,398 seconds. The 1–30 decision cap covers all workers, users and iterations together. For two workers, set the cart execution to `concurrency: 2` and supply `--workers 2` when registering. Each execution must have at least as many users as workers. The CLI requests synchronized start and the service issues a separate broker credential to each worker. Budget at least one decision per runtime step per worker and allow for all iterations. A wait or scroll can require another decision. Budget exhaustion can stop an evaluation before the journey finishes.
- To change the approved scope, register again with a fresh key. A test editor can revoke it with `maxoperf revoke-miniperf-runtime test TEST_ID --yes --json` or `DELETE /v1/tests/{testId}/runtime-ai-authorization`. Verify that GET returns `authorization: null`. The deprecated PUT leaves existing grants unchanged. Revocation prevents new decisions. It cannot undo completed actions.

## Check the example

Run [managed-reservation.yaml](../../examples/api/journey/managed-reservation.yaml) from the directory containing `examples/`. Start `node examples/api/journey/server.mjs` in another terminal first.

```sh
SITE=http://127.0.0.1:41417 READER=demo miniperf run examples/api/journey/managed-reservation.yaml --env SITE --env READER --runtime-provider maxoperf --runtime-endpoint http://127.0.0.1:3000
```

Run managed-reservation.yaml from the folder above.

[Cloud CLI reference](https://miniperf.io/library/ref-cli-cloud.html) · [Back to the learning paths](../../docs/journeys.md#choose-a-learning-path)
