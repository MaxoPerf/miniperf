# Follow a changing ID across API calls

Create a reservation, then look it up using the ID issued on that visit. Compare two recordings to find the link, optionally ask a model to review it, and run the approved rule with two users. Each iteration gets a new ID. No model is involved in replay.

## Start with a repeatable service

Install MiniPerf with `npm install -g @maxoperf/miniperf` or substitute `npx @maxoperf/miniperf` for `miniperf`. This lab uses Node.js 22.12 or later, a POSIX shell and k6. Save the following as `store.mjs` and run `node store.mjs` in another terminal. Keep it running through the exercise.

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

Prefer `extract` and `query` for new tests. Native API export also accepts `request.extract-jsonpath` (or `request.extractJsonpath`) and `request.params`. The same rules apply to both forms.

- To combine nonempty maps, use distinct names. MiniPerf reads `extract-jsonpath` before `extract` and `params` before `query`, regardless of YAML order. Choose one spelling of `extract-jsonpath`.
- Use plain JSON path strings and unique variable names. Extractor option objects are unsupported.
- Use whole variable references from earlier requests on the same origin. Keep fixed parameters in the URL. Query names must be unique across both maps and the URL, ignoring case.

## Discover a mapping from two visits

Save the original test as `shop.yaml`. Leave the changing query parameter out of the source. Keep constant query parameters in the URL.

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

Save this as `record.mjs`. Each inner array represents one real visit. The four fields per observation are the step ID, complete request URL, response status and response body as a string. The order and statuses must match the test. Use only approved fixture data. Store recordings locally and exclude them from source control.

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

```sh
node record.mjs
miniperf plan shop.yaml --correlate visits.json --output review.json
```

Check that choice 1 shows `reserve` → `$.reservation.id` → `lookup` → `ref`. The ID must change between visits and match the query value in every visit. If two fields always match, both candidates are marked ambiguous. Record another visit where they differ or choose the correct path yourself. Existing explicit query bindings take precedence. To repeat the exercise, use fresh filenames for recordings and review, such as `visits-2.json` and `review-2.json`. The recorder and CLI refuse to overwrite earlier files.

## Ask a model for a second opinion

This step is optional. The example uses a local Chat Completions server. Change the endpoint and model for your installation. You can also use an installed agent such as `--compile-provider codex` with its existing authentication. Check the [agent setup guide](#local-agents) first.

```sh
miniperf plan shop.yaml --correlate visits.json --compile-provider local \
  --compile-endpoint http://127.0.0.1:8080/v1 --compile-model local --output ai-review.json
```

The provider sees candidate IDs, step names, JSON paths, parameter names and ambiguity flags. Review those names for sensitive information. MiniPerf keeps recorded URLs, bodies and values local. A model can recommend candidate IDs or abstain. It cannot supply code or approve the result. Inspect the selected mapping even if both reviewers agree.

## Approve a mapping and run it

After checking the numbered list, accept the first mapping. Substitute `ai-review.json` to use your model-assisted review. Repeat `--accept-correlation` for additional choices. A reordered list, changed recording or edited YAML requires a fresh review.

```sh
miniperf compile shop.yaml --correlate visits.json --approve-correlation review.json \
  --accept-correlation 1 --output reviewed
cat reviewed/api.yaml
```

Compare the new mappings with `direct.yaml`. The generated file keeps your load settings. The new directory also contains `correlation.lock.json` with the selected IDs, digest of both inputs and SHA-256 of the resulting project. Protect the YAML like any test source. A run executes the file’s current contents. Compare the hash before relying on an earlier review. Choose a new directory for the next approval.

```sh
miniperf plan reviewed/api.yaml --executor k6
miniperf run reviewed/api.yaml --executor k6 --allow-generated
```

Expect 12 measured requests, zero failures and zero runtime decisions. The CLI generates a clean project for this run. To inspect the standalone script and helper, use `miniperf compile reviewed/api.yaml --executor k6 --output scripts`. Replace `k6` with `jmeter`, `locust` or `gatling` after [setting up the engine](#native-api). Stop the store with Ctrl+C.

## Correlate a string inside a JSON array

Native API exports can reuse a response string in a later same-origin query. Use an explicit rule when the response shape is known. Save this as `orders.yaml` and check it offline with `miniperf plan orders.yaml --executor k6`.

```yaml
version: 1
execution:
  - {executor: http, scenario: shop}
scenarios:
  shop:
    steps:
      - id: reserve
        request:
          method: POST
          url: http://127.0.0.1:8787/reserve
          status: 201
          extract:
            order: '$.orders[0].id'  # First order in this response
      - id: lookup
        request:
          url: http://127.0.0.1:8787/lookup
          query:
            ref: '${order}'  # Send the current ID as ref
          status: 200
```

Start at `$` and use 1–16 segments. Each public identifier or array index counts once. Indexes are zero-based integers from 0 to 65535 without leading zeros. For a root array, `$[1][0].sku` selects the second group, then its first item, then the string field `sku`. Use fixed positions only when the service guarantees ordering. An absent index or a non-string value fails extraction.

For automatic discovery, copy `orders.yaml` to `unbound.yaml` and remove the entire `extract` and `query` blocks. Explicit bindings take precedence. Record 2–16 complete visits to the same endpoints. Save a JSON array of visits in `visits.json`. Each visit is an ordered array of objects with `id`, full `url`, numeric `status` and response `body` as a string. Keep these files private.

To try this with the store above, use a fresh directory and copy `store.mjs` and `record.mjs` into it. In `store.mjs`, change `JSON.stringify({reservation: {id}})` to `JSON.stringify({orders: [{id}]})`. Replace the two calls to `observe` in `record.mjs` with these lines.

```js
const {orders} = await observe('reserve', '/reserve', 'POST');
await observe('lookup', '/lookup?ref=' + encodeURIComponent(orders[0].id), 'GET');
```

Start the modified store with `node store.mjs`. In another terminal, run `node record.mjs` to capture two real visits. Keep the store running for replay. The following review works offline.

Discovery considers public paths up to 128 characters and nonempty string values up to 1,024 characters. The string at the same path must match the later query value on every visit and change across visits. Check the producer, index, consumer and parameter before approving. If several paths match, compare another visit where their values differ.

```sh
miniperf plan unbound.yaml --correlate visits.json --output order-review.json
# Only if choice 1 maps reserve → $.orders[0].id → lookup → ref
miniperf compile unbound.yaml --correlate visits.json --approve-correlation order-review.json \
  --accept-correlation 1 --output order-review
cat order-review/api.yaml
miniperf plan order-review/api.yaml --executor k6
```

The approved YAML reads a fresh ID on each iteration. Keep the generated `correlation.lock.json` with that file. Repeat discovery and approval if the inputs change.

Compare the handwritten and generated rules against the modified store. The variable names may differ, but both must use the first order’s ID. Stop the store with Ctrl+C afterward.

```sh
miniperf run orders.yaml --executor k6 --allow-generated
miniperf run order-review/api.yaml --executor k6 --allow-generated
```

## Automate a reviewed selection

Use `--json` on the plan command to emit a machine-readable review. Automation can pass the returned `digest` directly to `--approve-correlation` and the selected candidate's full `id` to `--accept-correlation`. Numeric choices require a saved JSON review. Both forms resolve the same mappings. The native helpers are available independently in the [public plugin collection](https://github.com/MaxoPerf/load-testing-plugins/tree/81cc313348c5858104ce87bd9b57f52e7b1a8ce4).

## Diagnose a missing or incorrect mapping

- **No candidates** — compare two to sixteen visits in the same order. Check that the identifier changes, the producer comes first, and both requests have the same origin. Use string values at a stable path through object keys and array indexes. Numeric IDs, headers and body substitutions fall outside this native rule.
- **Failed extraction** — check response status, JSON shape and encoding. Use a nonempty string up to 4,096 UTF-8 bytes from a JSON response no larger than 32 KiB. A failed extraction must stop dependent requests for that iteration.
- **Too many candidates** — narrow discovery to a smaller scenario. The comparison accepts up to 256 requests per visit, 2 MiB of combined URLs and bodies and 128 candidates.
- **Sensitive data** — keep credentials and personal information out of query strings. The target, proxies or third-party logs may save the full URL. Protect the original recordings separately.

## Review with a local agent

Call `journey_compile` over the [local MCP server](#mcp) with the following arguments. Use workspace-relative files of at most 1 MiB each. The server compares recordings without sending them to a provider, creating files or starting a test.

```json
{"path":"shop.yaml","correlate":"visits.json"}
```
