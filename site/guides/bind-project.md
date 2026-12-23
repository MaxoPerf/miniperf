# Bind a managed journey to its environment
<!-- navigation {"short":"Bind a managed journey to its environment","group":"cloud","destination":"Integrations"} -->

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

[Follow a binding into the worker](../../docs/journey-internals.md#follow-a-public-binding-into-the-worker) for archive compatibility and troubleshooting.

#### Validate the map

- Supply exactly the names referenced by the frozen journey, including shared flows. For `${env.SITE}`, use the key `SITE`. Case matters. Omit the option when there are no names.
- Use 1–32 unique keys of up to 64 ASCII characters each. Each key must match `^[A-Za-z_][A-Za-z0-9_]{0,63}$`. MiniPerf sorts keys in ascending ASCII order for review. The names `__proto__`, `prototype` and `constructor` are reserved.
- Use strings of 1–1,024 characters without control characters. Quote numbers and booleans. The entire compact JSON object must fit in 4,096 UTF-8 bytes, including quotes and punctuation.

#### Register the same values with the SDK

Pass `publicEnv` as a map on `ManagedRegistration`. Use a trusted [SDK scope](launch.md#register-and-launch-from-typescript) and the uploaded revision. This example saves a test, so choose either this registration or the CLI registration above.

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

## Store local secrets

The local secret store requires MiniPerf 0.1.1 or later. On 0.1.0, use your secret manager to supply an environment variable to the run process and pass `--secret NAME` for each approved name. Keep the values out of the command line.

MiniPerf finds every `${secret.NAME}` in the project and its frozen lock, so a local run never needs `--secret` to name them. For each name it uses the first value found, in this order:

1. `--secret NAME`, which reads the environment variable of that name.
2. `.miniperf/secrets.env` beside the project, one `NAME=value` per line.
3. The user store managed with `miniperf secret set NAME --for FILE`, only for a project it allows (see below).
4. A hidden prompt on a terminal, which offers to save the value. If an environment variable `NAME` exists and does not look like another system's credential, the prompt first asks `Use $NAME from the environment? [y/N]`. Without a terminal the run stops with `Missing secret NAME. Run: miniperf secret set NAME --for FILE`.

A project file is untrusted input, so MiniPerf never reads the environment for a name the project mentions unless you pass `--secret NAME` or answer yes at the prompt. The prompt offer skips names that usually hold other credentials: `AWS_*`, `GITHUB_*`, `GH_*`, `NPM_*`, `SSH_*`, `GOOGLE_*`, `AZURE_*`, `ANTHROPIC_*`, `OPENAI_*`, `MAXOPERF_*`, `MINIPERF_*` and common vendor token names. `miniperf doctor` also reads only the stores, never the environment.

Use an unused name and an existing project file. Setting a name replaces its value and access list. Run the following commands separately from the directory containing `examples/`. Enter a disposable value at the hidden prompt. Check that the name lists only the sign-in file, then remove the test value.

The file [`sign-in.yaml`](../../examples/api/journey/sign-in.yaml):

<!-- file: examples/api/journey/sign-in.yaml -->
```yaml
# Sign in and out of an existing account
version: 1
scenarios:
  sign-in:
    steps:
      - go: https://demo.maxoperf.com/login
      - ai: "Type ${secret.SHOPPER_EMAIL} into #login-email"
      - ai: "Type ${secret.SHOPPER_PASSWORD} into #login-password"
      - ai: Click button "Sign in"
      - ai:
          instruction: Check Logout is visible
          directives: [{file: maxomart-shop.md}]
      - ai:
          instruction: Click Logout
          directives: [{file: maxomart-shop.md}]
```

```bash
miniperf secret set SHOPPER_PASSWORD --for examples/api/journey/sign-in.yaml
miniperf secret list
miniperf secret rm SHOPPER_PASSWORD
```

A cloned project can name any secret, so the user store records which projects may use each name, by the real path of the project file, in `secret-projects.json` beside `secrets.json`. `secret set NAME` allows the project in the current directory (`miniperf.yaml`) by default. If that file is missing, omitting `--for` allows every project. Repeat `--for FILE` in the same command to allow several trusted files. The `--any-project` flag overrides those limits. For a project outside the allowed list, MiniPerf asks `Project PATH wants NAME. Allow? [y/N]` on a terminal and remembers a yes. Without a terminal the run fails with `Missing secret NAME for this project. Run: miniperf secret set NAME --for PROJECT`. `.miniperf/secrets.env` is implicitly allowed for the project beside it only, and `--secret` is unchanged. Entries stored before project lists existed stay usable by any project, and `secret list` says so once. An invalid `secrets.json` stops with `Secret store PATH is not valid JSON. Fix or delete it.`, and `miniperf doctor` reports it as a check error. A relative or empty `XDG_CONFIG_HOME` is ignored.

`secret set` writes `$XDG_CONFIG_HOME/miniperf/secrets.json` (default `~/.config/miniperf`) with mode 0600. Values never appear in output, locks or results. Managed assignments, public bindings and tunnels ignore all of this and use only their reviewed bindings.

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

The launch preview reads the saved references. Check `test.secretRefs` and `test.publicEnv` before [authorizing load](launch.md#register-and-launch-a-managed-revision). Only registration takes `--secret-refs`. If access fails, verify the workspace, secret ID and permissions. Keep values out of troubleshooting logs. See [worker delivery](../../docs/journey-internals.md#follow-a-workspace-secret-into-the-worker) for the transfer limit.

#### Register workspace secrets with the SDK

The optional `secretRefs` field on `ManagedRegistration` accepts a `Record<string, string>` of names to IDs. Use the same [trusted scope](launch.md#register-and-launch-from-typescript) and revision. Choose this registration or the CLI example above.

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

## Approve fixed MCP resource reads

Review the frozen revision, tunnel destinations and each entry in `plan.mcpResources.reads`. Compare the digest against `resourceReview.sha256`. Only approve known, versioned resources with positive worker counts and zero evidence reads. The digest covers the declarations. It cannot guarantee what a server will return.

Use one worker without shared state, secrets, hooks or runtime AI. Supply the reviewed digest separately from the [tunnel mapping](#register-workspace-tunnels). A tunnel alone never authorizes tools.

```bash
save=(cloud register "${target[@]}" --revision REVISION --region us-east-1
      --workers 1 --seconds 600 --key save-stock-001 --output stock.review.json
      --tunnel-refs ../stock.tunnels.json --resource-sha256 "$APPROVED_SHA256")
miniperf "${save[@]}"
miniperf "${save[@]}" --apply
```

With the SDK, use `await managedJourneys(scope).register({key, region, revision, workers: 1, seconds: 600, tunnelRefs, resourceSha256: approvedSha256})`. Compare `test.resourceSha256` and `test.resourceReads` in the saved review with the frozen plan before authorizing a launch. Register again after any change.

For example, the following entry means two places in the frozen plan read `inventory.policy` from version 1.0.0 of the MCP server through the `stock` tunnel.

```json
{"name":"inventory.policy","tunnel":"stock","version":"1.0.0","worker":2,"evidence":0}
```

The `worker` field counts static call sites. Loops, users and iterations can multiply the actual requests. The `evidence` field counts reads for AI evaluation and must be zero for this managed mode. The server derives these details from the frozen source. Leave `resourceReads` out of registration, launch and receipt requests.

For local MCP, call `cloud_review` with `schemaVersion: "1.2.0"` and the saved test ID. Version 1.1.0 returns the digest alone for these reads. Version 1.0.0 rejects reviews with resource grants. When a review contains only the digest, inspect the matching frozen project to identify the resources before approval.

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
- The [worker's map of aliases to origins](../../docs/journey-internals.md#follow-a-workspace-tunnel-into-the-worker) must fit in 8,192 UTF-8 bytes of compact, sorted JSON. This limit excludes the tunnel IDs.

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

The optional `tunnelRefs` field on `ManagedRegistration` accepts a `Record<string, { id: string, origin: string }>`. Use your [trusted SDK scope](launch.md#register-and-launch-from-typescript) and uploaded revision. Choose this registration or the CLI registration above.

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

## Send a token to a local MCP server

A frozen journey that [reads fixed MCP resources](#register-workspace-tunnels) can reach a server that requires a bearer token, such as a capability published with [`miniperf connect`](../../docs/connect.md). Store the token as a workspace secret. Add its ID to the tunnel reference:

```json
{"stock": {"id": "tun-0123456789", "origin": "https://stock.example.com", "tokenSecretId": "sec-0123456789"}}
```

The alias must be usable as a secret name (letters, digits and underscores, not starting with a digit), and `--resource-sha256` is required. Registration shows the secret ID for approval. Each worker retrieves the current value when it starts and sends it only as the `Authorization` header to that alias. The value never appears in the project, the review file, the environment or the results. Do not declare secret bindings in the same project. A wrong, deleted or revoked token fails the run. This requires matching MaxoPerf server and worker releases.

## Reach a local application through a named tunnel

For a managed run, [register an active workspace tunnel](#register-workspace-tunnels). The following commands configure local execution.

Use `${tunnel.library}` wherever a journey needs the library origin. The [example](../../examples/api/journey/tunnel.yaml) clicks Reserve and checks the result. Keep the fixture running in one terminal and try this from the checkout root in another.

The file [`tunnel.yaml`](../../examples/api/journey/tunnel.yaml):

<!-- file: examples/api/journey/tunnel.yaml -->
```yaml
# Bind a browser destination by tunnel name
# The go step appends /record to the library tunnel binding. The instruction names
# #reserve and the final text check looks for Reserved.
version: 1
name: Library through a named tunnel
scenarios:
  reserve:
    browser: chrome
    steps:
      - go: "${tunnel.library}/record"
      - ai: "Click #reserve"
      - assertText:
          locators: [{by: id, value: status}, {by: css, value: "output"}]
          expected: Reserved
```

```sh
export LIBRARY=http://127.0.0.1:41417
miniperf plan examples/api/journey/tunnel.yaml --explain
miniperf compile examples/api/journey/tunnel.yaml --live --tunnel library=LIBRARY
miniperf run examples/api/journey/tunnel.yaml --frozen --tunnel library=LIBRARY --json
```

Check for one completed iteration. Live compilation also clicks the button, so use disposable data. Planning lists required names without connecting. The selected profile and flows determine which names you need. Supply each once. Replace the environment value with an existing HTTPS tunnel origin to use a remote endpoint. Omit paths, credentials and query strings. Only loopback allows HTTP. You own the lifetime of an existing endpoint.

**Public exposure requires an explicit choice.** With `@maxoperf/tunnel` installed alongside MiniPerf, replacing `--tunnel library=LIBRARY` with `--expose library=41417` makes the whole local HTTP service publicly accessible through a temporary guest tunnel. Only use this for disposable services safe for public access. A guest warning page can interrupt browser automation. Use a configured authenticated tunnel for unattended browser runs. Managed assignments reject local port exposure.

For a token-backed session in Node, install both packages and supply a fresh handle per invocation. Keep the token outside the project.

```js
import tunnel from '@maxoperf/tunnel';
import {runJourney} from '@maxoperf/miniperf';

const token = process.env.LIBRARY_TUNNEL_TOKEN;
if (!token) throw Error('Set LIBRARY_TUNNEL_TOKEN');
const library = () => tunnel.runTunnelClient({
  host: '127.0.0.1', port: 41417, server: 'app.maxoperf.com:443',
  token, maxReconnects: 0
});
await runJourney('examples/api/journey/tunnel.yaml', {
  frozen: true, tunnels: {library}, signal: AbortSignal.timeout(60000),
  directory: 'library-results'
});
```

The SDK waits up to 20 seconds for each handle, then shares its origin across the invocation. It closes acquired handles on exit, including partial startup failure. If a session disconnects, execution stops. Check the target for partial writes before starting a new run. Review logs, traces and screenshots for resolved origins before sharing artifacts. Cloud operators must provide their own bindings. Uploading YAML does not forward a port.

## Check the example

Inspect the plan for [mcp-tunnel.yaml](../../examples/api/journey/mcp-tunnel.yaml) from the directory containing `examples/`. The preview reads the project without starting traffic.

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
miniperf plan examples/api/journey/mcp-tunnel.yaml --explain
```

Inspect the execution plan for mcp-tunnel.yaml.

[Cloud CLI reference](https://miniperf.io/library/ref-cli-cloud.html) · [Back to the learning paths](../../docs/journeys.md#choose-a-learning-path)
