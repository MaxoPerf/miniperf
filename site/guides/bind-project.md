# Bind secrets and values
<!-- navigation {"group":"cloud"} -->

Separate public configuration from secrets. Review tunnel access and the exact resources a tool may read before registration.

Use [the project transfer setup](exchange.md#exchange-projects-with-maxoperf) to configure the Bash target and check permissions. See [MaxoPerf upload requirements](https://maxoperf.com/docs/academy/by-engine/miniperf-fundamentals/) before sending files. Managed actions require a compatible deployment and authorization.

## Register public environment values

Use `cloud register --public-env FILE` to run the same frozen journey against a different site. This requires a matching MaxoPerf server and worker release. Use it with deterministic journeys or [combine it with runtime AI approval](approve-runtime.md#approve-managed-runtime-ai). Load plans cannot use this option.

**Values appear in plaintext in the registration review and the saved run configuration.** Only include information you can share with everyone who can read either. Keep passwords, tokens, cookies, signed URLs and other secrets out of the map. The CLI reads your MaxoPerf credential separately through `--token-env`.

Save this as `site.yaml`. The request uses the origin supplied for `SITE`.

<!-- file: site.yaml -->
```yaml
version: 1
scenarios:
  library:
    steps:
      - request:
          method: GET
          url: "${env.SITE}/choose"
          status: 200
```

For a local check, start `node examples/api/journey/server.mjs` in another terminal. Compile and run from the repository root.

```bash
miniperf compile site.yaml
SITE=http://127.0.0.1:41417 miniperf run site.yaml --frozen --env SITE --json
```

Expect one successful iteration. [Upload the compiled project](exchange.md#exchange-projects-with-maxoperf) using `site.yaml` as the entry file. The local `SITE` value stays on your machine. For managed execution, save the following JSON object as `site.public.json` outside the project. Replace the example origin with a site you control where the workers can reach `/choose`.

```json
{"SITE":"https://library.example"}
```

Use the same Bash `target` array as for the upload. Replace `REVISION` with the uploaded digest and adjust the file path if needed.

```bash
save=(cloud register "${target[@]}" --revision REVISION --region us-east-1
      --workers 1 --seconds 600 --key save-site-001 --output site.review.json
      --public-env ../site.public.json)
miniperf "${save[@]}" --json
```

Check the actual destination and every value before saving. Registration creates the test. The final command below previews the launch without starting traffic.

```bash
miniperf "${save[@]}" --apply --json
miniperf cloud run site.review.json "${target[@]}" --key run-site-001 --json
```

The launch uses the values in `site.review.json`. Pass `--public-env` only during registration. To change the site, register the revision again with a fresh registration key and review file. Review the new launch with a new launch key before [authorizing load](launch.md#register-and-launch-a-managed-revision).

[Follow a binding into the worker](../../docs/managed-worker.md#follow-a-public-binding-into-the-worker) for archive compatibility and troubleshooting.

#### Validate the map

- Supply exactly the names referenced by the frozen journey, including shared flows. For `${env.SITE}`, use the key `SITE`. Case matters. Omit the option when there are no names.
- Use 1–32 unique keys of up to 64 ASCII characters each. Each key must match `^[A-Za-z_][A-Za-z0-9_]{0,63}$`. MiniPerf sorts keys in ascending ASCII order for review. The names `__proto__`, `prototype` and `constructor` are reserved.
- Use strings of 1–1,024 characters without control characters. Quote numbers and booleans. The entire compact JSON object must fit in 4,096 UTF-8 bytes, including quotes and punctuation.

#### Register the same values with the SDK

Pass `publicEnv` as a map on `ManagedRegistration`. Use a trusted [SDK scope](launch-sdk.md#register-and-launch-from-typescript) and the uploaded revision. This example saves a test, so choose either this registration or the CLI registration above.

```ts
import { managedJourneys } from '@maxoperf/miniperf';

const client = managedJourneys(scope);
const review = await client.register({
  key: 'save-site-sdk-001', revision, region: 'us-east-1', workers: 1, seconds: 600,
  publicEnv: { SITE: 'https://library.example' }
});
const preview = client.preview(review, 'run-site-sdk-001');
```

Show the approver `review.test.publicEnv` alongside the resolved target and `preview.confirm`. The confirmation digest covers every value. Keep the review and the approved digest together.

## Register workspace secrets

Use `cloud register --secret-refs FILE` with a deterministic HTTP, browser or mixed journey on a matching MaxoPerf server and worker release. You can also supply [public environment values](#register-public-environment-values). Load plans and journeys that evaluate AI at runtime cannot use managed secret references.

**Approval pins each name to a workspace secret ID.** MaxoPerf rechecks authorization when the worker starts and resolves the latest value for that ID. A rotation under the same ID can therefore change the credential used by a later launch. Switching to a different ID requires a fresh registration and launch approval.

#### Use a token on one request

Save this as `catalog.yaml`. The request sends a bearer token to one endpoint and stops at redirects.

<!-- file: catalog.yaml -->
```yaml
version: 1
scenarios:
  catalog:
    steps:
      - request:
          method: GET
          url: "${env.SITE}/api/books"
          auth:
            bearer: "${secret.CATALOG_TOKEN}"
          followRedirects: false
          status: 200
```

For local replay, store `CATALOG_TOKEN` with `miniperf secret set CATALOG_TOKEN --for catalog.yaml`. Set `SITE` to an authorized HTTPS origin without a trailing slash. The CLI flags take the variable names.

```bash
miniperf compile catalog.yaml
miniperf run catalog.yaml --frozen --env SITE --json
```

[Upload the compiled project](exchange.md#exchange-projects-with-maxoperf) with `catalog.yaml` as its entry. For managed execution, save `../catalog.refs.json` outside the project. Replace the example ID with the ID of an existing secret in the destination workspace.

```json
{"CATALOG_TOKEN":"sec-0123456789"}
```

- Match every `${secret.NAME}` in the frozen journey and its shared flows exactly, including case. Omit the option if there are no secret bindings.
- Supply 1–32 unique names matching `^[A-Za-z_][A-Za-z0-9_]{0,63}$`. Each name has at most 64 ASCII characters. The names `__proto__`, `prototype` and `constructor` are reserved.
- Each ID must match `^sec-[a-f0-9]{10}$`. Never paste a secret value into this file, the public map, YAML or a review.

Use the [public map](#register-public-environment-values) at `../site.public.json` with just `SITE` set to the authorized catalog origin. Keep the same Bash `target` array as for the upload. Replace `REVISION` with the uploaded digest.

```bash
save=(cloud register "${target[@]}" --revision REVISION --region us-east-1
      --workers 1 --seconds 600 --key save-catalog-001 --output catalog.review.json
      --public-env ../site.public.json --secret-refs ../catalog.refs.json)
miniperf "${save[@]}" --json
```

Check the workspace, ID, public origin and every request that uses the token. An approved test can send the credential to its target. After review, save the test and preview the launch.

```bash
miniperf "${save[@]}" --apply --json
miniperf cloud run catalog.review.json "${target[@]}" --key run-catalog-001 --json
```

The launch preview reads the saved references. Check `test.secretRefs` and `test.publicEnv` before [authorizing load](launch.md#register-and-launch-a-managed-revision). Only registration takes `--secret-refs`. If access fails, verify the workspace, secret ID and permissions. Keep values out of troubleshooting logs. See [worker delivery](../../docs/managed-worker.md#follow-a-workspace-secret-into-the-worker) for the transfer limit.

#### Register workspace secrets with the SDK

The optional `secretRefs` field on `ManagedRegistration` accepts a `Record<string, string>` of names to IDs. Use the same [trusted scope](launch-sdk.md#register-and-launch-from-typescript) and revision. Choose this registration or the CLI example above.

```ts
import { managedJourneys } from '@maxoperf/miniperf';

const client = managedJourneys(scope);
const review = await client.register({
  key: 'save-catalog-sdk-001', revision, region: 'us-east-1', workers: 1, seconds: 600,
  publicEnv: { SITE: 'https://library.example' },
  secretRefs: { CATALOG_TOKEN: 'sec-0123456789' }
});
const preview = client.preview(review, 'run-catalog-sdk-001');
const { secretRefs, publicEnv } = preview.test;
```

Present the IDs and public destinations together for approval. Retain the private review file and approved digest for the launch job. The SDK needs no access to the catalog token value.

## Register workspace tunnels

Use `cloud register --tunnel-refs FILE` to route a frozen HTTP, browser or mixed journey through an **existing active tunnel** in the project's workspace. This requires matching MaxoPerf server and worker releases. Registration never opens a tunnel or exposes a local port. Keep the tunnel connected throughout the run.

You can supply [public values](#register-public-environment-values) alongside a tunnel. Deterministic journeys can also use [workspace secrets](#register-workspace-secrets). For [runtime AI through a tunnel](approve-runtime.md#review-a-tunnel-and-runtime-ai-together), omit secret references and approve AI origins separately. Load plans cannot use managed tunnel references.

#### Use the same alias locally and in MaxoPerf

Save this as `library.yaml`. The request uses the alias `library`. Keep the request path in YAML.

<!-- file: library.yaml -->
```yaml
version: 1
scenarios:
  browse:
    steps:
      - request:
          method: GET
          url: "${tunnel.library}/choose"
          followRedirects: false
          status: 200
```

For a local check, start `node examples/api/journey/server.mjs` in another terminal. Planning should list `library` as a required tunnel. The local run uses loopback and sends one request without publishing the fixture.

```bash
miniperf plan library.yaml --explain
miniperf compile library.yaml
LIBRARY=http://127.0.0.1:41417 miniperf run library.yaml --frozen --tunnel library=LIBRARY --json
```

[Upload the compiled project](exchange.md#exchange-projects-with-maxoperf) with `library.yaml` as the entry. Save `../library.tunnels.json` outside the project. Replace the sample ID and origin with the pair from your active workspace tunnel. Verify that the service behind it serves `/choose` and that you have permission to test it.

```json
{"library":{"id":"tun-0123456789","origin":"https://library.example"}}
```

- Supply exactly the aliases used across the frozen journey and its flows. Omit the option for a project with no tunnels. The map accepts 1–32 unique, case-sensitive aliases. Each must match `^[A-Za-z_][A-Za-z0-9_-]{0,62}$` and fit in 63 ASCII characters. The names `__proto__`, `prototype` and `constructor` are reserved.
- Each entry has exactly two fields. Use an `id` matching `^tun-[a-f0-9]{10}$` and a canonical HTTPS `origin` up to 2,048 characters. Use a lowercase host. Omit wildcards, credentials, the default port, trailing slash, path, query and fragment. Keep tunnel tokens out of the file.
- The [worker's map of aliases to origins](../../docs/managed-worker.md#follow-a-workspace-tunnel-into-the-worker) must fit in 8,192 UTF-8 bytes of compact, sorted JSON. This limit excludes the tunnel IDs.

Use the same Bash `target` array as for upload and replace `REVISION` with the uploaded digest. Preview the alias, ID and origin before saving.

```bash
save=(cloud register "${target[@]}" --revision REVISION --region us-east-1
      --workers 1 --seconds 600 --key save-library-001 --output library.review.json
      --tunnel-refs ../library.tunnels.json)
miniperf "${save[@]}" --json
```

After reviewing the destination, register the test and preview its launch.

```bash
miniperf "${save[@]}" --apply --json
miniperf cloud run library.review.json "${target[@]}" --key run-library-001 --json
```

Check `test.tunnelRefs` before [authorizing load](launch.md#register-and-launch-a-managed-revision). Pass `--tunnel-refs` only during registration. The launch uses the reviewed mapping. MaxoPerf checks the workspace, active state and exact origin at registration, launch and worker bootstrap. You can register before connecting the tunnel client. Launch and worker bootstrap also check whether the client is online. A local preview cannot verify connectivity. If the ID or origin changes, register again with a fresh key, then review the new launch. If the tunnel disconnects, restore it and [check the existing run](launch.md#check-a-launch-without-starting-work) before retrying.

#### Register a tunnel with the SDK

The optional `tunnelRefs` field on `ManagedRegistration` accepts a `Record<string, { id: string, origin: string }>`. Use your [trusted SDK scope](launch-sdk.md#register-and-launch-from-typescript) and uploaded revision. Choose this registration or the CLI registration above.

```ts
import { managedJourneys } from '@maxoperf/miniperf';

const client = managedJourneys(scope);
const review = await client.register({
  key: 'save-library-sdk-001', revision, region: 'us-east-1', workers: 1, seconds: 600,
  tunnelRefs: { library: { id: 'tun-0123456789', origin: 'https://library.example' } }
});
const preview = client.preview(review, 'run-library-sdk-001');
const { tunnelRefs, publicEnv, secretRefs } = preview.test;
```

Show the reviewer all resolved destinations, public inputs and secret IDs together. If a request carries a credential, verify the service at the other end of the tunnel before approving. The launch digest covers the complete mapping.

## Check the example

Run [mcp-tunnel.yaml](../../examples/api/journey/mcp-tunnel.yaml) from the directory containing `examples/`. Start `node examples/api/journey/warehouse-http.mjs` in another terminal first. It listens on port 41419.

The file [`mcp-tunnel.yaml`](../../examples/api/journey/mcp-tunnel.yaml):

<!-- file: examples/api/journey/mcp-tunnel.yaml -->
```yaml
# Read an MCP resource through a named tunnel
# The warehouse server expects version 1.0.0 at /mcp through the stock tunnel. The
# policy function pins one resource URI. The scenario reads it directly and through
# an AI instruction.
version: 1
mcp:
  servers:
    warehouse:
      expectedVersion: "1.0.0"
      tunnel: stock
      path: /mcp
tools:
  inventory:
    mcp: warehouse
    timeoutMs: 10000
    functions:
      policy:
        resource: warehouse://books/policy
        ai: true
scenarios:
  policy:
    steps:
      - call: inventory.policy
        save: policy
      - assert: {expression: "policy === 'Reserve only books in stock.'"}
      - ai:
          instruction: Call inventory.policy
          tools: [inventory.policy]
        save: reviewed
      - assert: {expression: "reviewed === policy"}
```

```sh
export STOCK=http://127.0.0.1:41419
miniperf run examples/api/journey/mcp-tunnel.yaml --trust-tools --tunnel stock=STOCK
```

[Cloud CLI reference](https://miniperf.io/library/ref-cli-cloud.html)
