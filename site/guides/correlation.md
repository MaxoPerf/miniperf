# Correlate changing IDs and tokens

Create a reservation, then look it up using the ID issued on that visit. Compare two recordings to find the link, optionally ask a model to review it, and run the approved rule with two users. Each iteration gets a new ID. The approved reservation test replays without a model. For headers, redirects and forms, see [correlation cases](correlation-cases.md). To write requests as sentences, see [link sentences](correlation-sentences.md).

## Start with a repeatable service

Install MiniPerf with `npm install -g @maxoperf/miniperf` or substitute `npx @maxoperf/miniperf` for `miniperf`. This lab uses Node.js 22.16 or later (not 23), a POSIX shell and k6. Save the following as `store.mjs` and run `node store.mjs` in another terminal. Keep it running through the exercise.

```js
import {createServer} from 'node:http';
import {randomUUID} from 'node:crypto';

const pending = new Set();
createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1:8787');
  res.setHeader('content-type', 'application/json');
  if (req.method === 'POST' && url.pathname === '/reserve') {
    const id = randomUUID();
    pending.add(id);
    return res.writeHead(201).end(JSON.stringify({reservation: {id}}));
  }
  // An old ID fails, as does reusing the same ID twice.
  const found = url.pathname === '/lookup' && pending.delete(url.searchParams.get('ref'));
  res.writeHead(found ? 200 : 404).end(JSON.stringify({found}));
}).listen(8787, '127.0.0.1');
```

## Know the field already?

Save this complete example as `direct.yaml`. Use `extract` to save a response value and `query` to send it. Leave out the user and iteration counts for one visit.

<!-- file: direct.yaml -->
```yaml
version: 1
execution:
  - {executor: http, scenario: shop}
scenarios:
  shop:
    steps:
      - request:
          method: POST
          url: http://127.0.0.1:8787/reserve
          status: 201
          extract:
            reservation: '$.reservation.id'  # Save the issued ID.
      - request:
          url: http://127.0.0.1:8787/lookup
          query:
            ref: '${reservation}'  # Use it on the next call.
          status: 200
```

```sh
miniperf run direct.yaml --executor k6 --allow-generated
```

Expect two requests and zero failures. That completes the manual path. The rest of the guide starts with a separate file and finds the mapping for you.

Prefer `extract` and `query` for new tests. Native API export also accepts `request.extract-jsonpath` (or `request.extractJsonpath`) and `request.params`. These spellings support the same JSON paths and variable references.

- To combine nonempty maps, use distinct names. MiniPerf reads `extract-jsonpath` before `extract` and `params` before `query`, regardless of YAML order. Choose one spelling of `extract-jsonpath`.
- Use plain strings for JSON paths and unique variable names. For a public response header, use `extract` with a `header` mapping.
- Use whole variable references from earlier requests on the same origin. Keep fixed parameters in the URL. Query names must be unique across both maps and the URL, ignoring case.

## Discover a mapping from two visits

Save the original test as `shop.yaml`. Leave the changing query parameter out of the source. Keep constant query parameters in the URL.

<!-- file: shop.yaml -->
```yaml
version: 1
execution:
  - executor: http
    scenario: shop
    concurrency: 2     # Two independent users.
    iterations: 3      # Three reservations per user.
scenarios:
  shop:
    steps:
      - id: reserve
        request:
          method: POST
          url: http://127.0.0.1:8787/reserve
          status: 201
      - id: lookup
        request:
          url: http://127.0.0.1:8787/lookup
          status: 200  # A lookup without the right reference returns 404.
```

## Record two visits

Save this as `record.mjs`. Each inner array represents one real visit. The four required fields per observation are the step ID, complete request URL, response status and response body as a string. The order and statuses must match the test. Use only approved fixture data. Store recordings locally and exclude them from source control.

```js
import {writeFile} from 'node:fs/promises';
const visits = [];
const base = 'http://127.0.0.1:8787';
for (let visit = 0; visit < 2; visit++) {
  const rows = [];
  async function observe(id, path, method) {
    const url = base + path;
    const response = await fetch(url, {method, redirect: 'error'});
    const body = await response.text();
    rows.push({id, url, status: response.status, body});
    return JSON.parse(body);
  }
  const {reservation} = await observe('reserve', '/reserve', 'POST');
  await observe('lookup', '/lookup?ref=' + encodeURIComponent(reservation.id), 'GET');
  visits.push(rows);
}
await writeFile('visits.json', JSON.stringify(visits), {mode: 0o600, flag: 'wx'});
```

The recorder sends two POSTs and two GETs to the local service. It writes full URLs and bodies to `visits.json` without redaction. The plan writes `review.json`. Check your environment and [saved provider settings](choose-provider.md#set-your-ai-provider-once) first. Even without a provider flag, `plan --correlate` can send candidate IDs, step names, field paths and query names to a configured provider for review. Check those names for sensitive data and approve any charges. For a rules-only review, use an environment with no compile provider configured.

```sh
node record.mjs
miniperf plan shop.yaml --correlate visits.json --output review.json
```

Check that choice 1 shows `reserve` → `$.reservation.id` → `lookup` → `ref`. The ID must change between visits and match the query value in every visit. If two fields always match, both candidates are marked ambiguous. Record another visit where they differ or choose the correct path yourself. Existing explicit query bindings take precedence. To repeat the exercise, use fresh filenames for recordings and review, such as `visits-2.json` and `review-2.json`. The recorder and CLI refuse to overwrite earlier files.

## Ask a model for a second opinion

This step is optional. The example uses a local Chat Completions server. Change the endpoint and model for your installation. You can also use an installed agent such as `--compile-provider codex` with its existing authentication. Check the [agent setup guide](local-agents.md) first.

```sh
miniperf plan shop.yaml --correlate visits.json --compile-provider local \
  --compile-endpoint http://127.0.0.1:8080/v1 --compile-model local --output ai-review.json
```

For this candidate review, MiniPerf keeps recorded URLs, bodies and values local. A model can recommend candidate IDs or abstain. It cannot supply code or approve the result. Inspect the selected mapping even if both reviewers agree.

## Approve a mapping and run it

After checking the numbered list, accept the first mapping. Substitute `ai-review.json` to use your model-assisted review. Repeat `--accept-correlation` for additional choices. A reordered list, changed recording or edited YAML requires a fresh review.

```sh
miniperf compile shop.yaml --correlate visits.json --approve-correlation review.json \
  --accept-correlation 1 --output reviewed
cat reviewed/api.yaml
```

Compare the new mappings with `direct.yaml`. The generated file keeps your load settings. The new directory also contains `correlation.lock.json` with the selected IDs, digest of both inputs and SHA-256 of the resulting project. Protect the YAML like any test source. A run executes the file’s current contents. Compare the hash before relying on an earlier review. Choose a new directory for the next approval.

```sh
miniperf run reviewed/api.yaml
```

Watch the six reservations in the live dashboard. To run the same project on k6, check the plan and run it:

```sh
miniperf plan reviewed/api.yaml --executor k6
miniperf run reviewed/api.yaml --executor k6 --allow-generated
```

Expect 12 measured requests, zero failures and zero runtime decisions. The CLI generates a clean project for this run. To inspect the standalone script and helper, use `miniperf compile reviewed/api.yaml --executor k6 --output scripts`. Replace `k6` with `jmeter`, `locust` or `gatling` after [setting up the engine](native-api.md). Stop the store with Ctrl+C.

## Automate a reviewed selection

Use `--json` on the plan command to emit a machine-readable review. Automation can pass the returned `digest` directly to `--approve-correlation` and the selected candidate's full `id` to `--accept-correlation`. Numeric choices require a saved JSON review. Both forms resolve the same mappings. The native helpers are available independently in the [public plugin collection](https://github.com/MaxoPerf/load-testing-plugins/tree/42807c8c9b40105a5e84b1a456ae80558c69763d).

## Diagnose a missing or incorrect mapping

- **No candidates** — compare two to sixteen visits in the same order. Check that the identifier changes, the producer comes first, and both requests have the same origin. Use strings at stable JSON paths or include a public ID header or eligible redirect in `responseHeaders`. For form and plain text responses include the matching `Content-Type`. JSON numbers and substitutions into request bodies fall outside this native rule.
- **Failed extraction** — check response status, JSON shape and encoding. For JSON, use a nonempty string up to 4,096 UTF-8 bytes from a response no larger than 32 KiB. A failed extraction must stop dependent requests for that iteration.
- **Too many candidates** — narrow discovery to a smaller scenario. The comparison accepts up to 256 requests per visit, 2 MiB of URLs, bodies and recorded headers combined, and 128 candidates.
- **Sensitive data** — keep credentials and personal information out of query strings. The target, proxies or third-party logs may save the full URL. Protect the original recordings separately.

## Check an approved project for drift

After a service changes a field name, compare one fresh run of an approved project with its bindings: `miniperf plan shop.yaml --correlate fresh.json --repair`. It prints each drifted binding with a reviewable repair diff and exits 1 on drift. It changes nothing. Ambiguous renames and malformed bodies get no repair candidate.

## Review with a local agent

Call `journey_compile` over the [local MCP server](mcp.md) with the following arguments. Use workspace-relative files of at most 1 MiB each. The server compares recordings without sending them to a provider, creating files or starting a test.

```json
{"path":"shop.yaml","correlate":"visits.json"}
```
