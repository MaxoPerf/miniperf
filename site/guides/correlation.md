# Follow a changing ID across API calls

Create a reservation, then look it up using the ID issued on that visit. Compare two recordings to find the link, optionally ask a model to review it, and run the approved rule with two users. Each iteration gets a new ID. The approved reservation test replays without a model. The final order example uses live AI.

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

## Correlate a string inside a JSON array

Native API exports can reuse a response string in a later same-origin query. Use an explicit rule when the response shape is known. Save this as `orders.yaml` and check it offline with `miniperf plan orders.yaml --executor k6`.

<!-- file: orders.yaml -->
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

```sh
cp orders.yaml unbound.yaml
```

To try this with the store above, use a fresh directory and copy `store.mjs` and `record.mjs` into it. In `store.mjs`, change `JSON.stringify({reservation: {id}})` to `JSON.stringify({orders: [{id}]})`. Replace the two calls to `observe` in `record.mjs` with these lines.

```js
const {orders} = await observe('reserve', '/reserve', 'POST');
await observe('lookup', '/lookup?ref=' + encodeURIComponent(orders[0].id), 'GET');
```

Start the modified store with `node store.mjs`. In another terminal, run `node record.mjs` to capture two real visits. Keep the store running for replay. The following review works offline.

For JSON, discovery considers public paths up to 128 characters and nonempty string values up to 1,024 characters. The string at the same path must match the later query value on every visit and change across visits. Check the producer, index, consumer and parameter before approving. If several paths match, compare another visit where their values differ. A candidate marked `ambiguous` has several matching producers. The review lists the rivals in `alternatives` (producer and path, never a value) and a SHA-256 `evidence` hash of the values seen across visits. Approving an ambiguous candidate fails unless you also pass `--accept-ambiguous`. Explicit extract rules always win.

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

## Reuse a public response header and a JSON value

Save `receipt.yaml`. The first request returns an order ID in `X-Order-Id` and a line ID in the JSON body. The second sends both as query parameters on the same origin.

<!-- file: receipt.yaml -->
```yaml
version: 1
execution:
  - {executor: http, scenario: receipt}
scenarios:
  receipt:
    steps:
      - id: issue
        request:
          method: POST
          url: http://127.0.0.1:8789/issue
          status: 201
          extract:
            order: {header: X-Order-Id}  # Read one public response header
            line: '$.lines[0].id'        # Read the first line from JSON
      - id: verify
        request:
          url: http://127.0.0.1:8789/verify
          query:
            ref: '${order}'
            item: '${line}'
          status: 200
```

Use `request.extract` for header mappings. Only public `X-…-Id` names qualify. Between `X-` and `-Id`, use one to three hyphen-separated segments of 1–31 ASCII letters or digits, each starting with a letter. Names match case-insensitively. The response must contain exactly one matching value of 1–4096 visible ASCII bytes without spaces or commas. Missing or duplicate values stop the dependent request. Sensitive names are rejected. Never put secrets in these fields or query strings.

Compile offline to fresh directories. Each pair uses the same extraction rules.

```sh
for engine in k6 jmeter locust gatling; do
  miniperf compile receipt.yaml --executor "$engine" --output "native-$engine"
  miniperf compile receipt.yaml --executor "$engine" --portable --output "load-$engine"
done
```

To capture real visits, save this as `receipts.mjs` and start `node receipts.mjs` in a fresh directory alongside the YAML. The recorder saves only the selected public header.

```js
import {createServer} from 'node:http';
import {randomUUID} from 'node:crypto';
import {writeFile} from 'node:fs/promises';
import {once} from 'node:events';

const base = 'http://127.0.0.1:8789';
const pending = new Map();
const server = createServer((req, res) => {
  const {pathname, searchParams} = new URL(req.url, base);
  res.setHeader('content-type', 'application/json');
  if (pathname === '/issue' && req.method === 'POST') {
    const order = randomUUID(), id = randomUUID();
    pending.set(order, id);
    res.setHeader('X-Order-Id', order);
    return res.writeHead(201).end(JSON.stringify({lines: [{id}]}));
  }
  const ref = searchParams.get('ref');
  const ok = pathname === '/verify' && pending.get(ref) === searchParams.get('item');
  if (ok) pending.delete(ref);
  res.writeHead(ok ? 200 : 404).end(JSON.stringify({ok}));
}).listen(8789, '127.0.0.1');
await once(server, 'listening');

const visits = [];
for (let i = 0; i < 2; i++) {
  const first = await fetch(base + '/issue', {method: 'POST', redirect: 'error'});
  const body = await first.text();
  const ref = first.headers.get('X-Order-Id');
  const item = JSON.parse(body).lines[0].id;
  const last = await fetch(base + '/verify?' + new URLSearchParams({ref, item}), {redirect: 'error'});
  if (!last.ok) throw Error('Lookup failed');
  visits.push([
    {id: 'issue', url: first.url, status: first.status, body, responseHeaders: {'X-Order-Id': ref}},
    {id: 'verify', url: last.url, status: last.status, body: await last.text()}
  ]);
}
await writeFile('receipts.json', JSON.stringify(visits), {mode: 0o600, flag: 'wx'});
console.log('Ready for replay');
```

When the recorder prints `Ready for replay`, run `miniperf run receipt.yaml --executor k6 --allow-generated` in another terminal. Stop the service with Ctrl+C afterward.

For discovery, copy `receipt.yaml` to `discover.yaml` and remove both the `extract` and `query` blocks. The optional `responseHeaders` field on a recording row maps public header names to strings. Record each name once, without case variants. Use 2–16 visits with rotating values in `receipts.json`.

```sh
cp receipt.yaml discover.yaml
```

```sh
miniperf plan discover.yaml --correlate receipts.json --output receipts-review.json
```

Review `header:x-order-id` → `ref` and `$.lines[0].id` → `item`. The prefix `header:` appears in the candidate path. Keep the `{header: X-Order-Id}` mapping in YAML.

When a recorded visit carries `responseHeaders` with `content-type` set to `application/xml`, `text/xml` or `text/html`, discovery also nominates XML and HTML input values. The candidate paths are `xml:/orders/order/@id` (a leaf element or attribute, at most eight unprefixed element names, every ancestor unique among its siblings) and `html:formRef` (one `<input name=… value=…>` with a unique name, not a password input). A body with a DOCTYPE, CDATA, a prefixed name, a numeric character reference, a duplicate or an over-long value is never nominated, and its values stay masked. Keep the matching `{xml: /orders/order/@id}` or `{html: formRef}` mapping in YAML. A compiled lock does not take these selectors, so they apply to `miniperf correlation` plans only. A cookie value is never a candidate: it stays masked like any credential. During `compile --correlate`, an AI proposal can instead name a cookie (`setCookie:NAME`). The compile reads the value itself, links it only when it differs between the two probe runs, and writes `{cookie: NAME}` into the lock; the provider sees cookie names only.

## Reuse a redirect parameter without following the redirect

Save `redirect.yaml`. The POST must return 303. Extract only the case-sensitive `orderId` query parameter from its `Location` header and send it as `ref` to the explicit lookup URL. No request goes to the redirect destination.

<!-- file: redirect.yaml -->
```yaml
version: 1
execution:
  - {executor: http, scenario: checkout}
scenarios:
  checkout:
    steps:
      - id: create
        request:
          method: POST
          url: http://127.0.0.1:8790/create
          status: 303
          extract:
            order: {location: orderId}
      - id: lookup
        request:
          url: http://127.0.0.1:8790/lookup
          query:
            ref: '${order}'        # MiniPerf encodes the decoded value once
          status: 200
```

Save this as `redirect.mjs` and start `node redirect.mjs` in a fresh directory. It records two real visits. The service accepts each ID once and returns 404 for the redirect path.

```js
import {createServer} from 'node:http';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {writeFile} from 'node:fs/promises';

const base = 'http://127.0.0.1:8790';
const issued = new Set();
const server = createServer((req, res) => {
  if (req.method === 'POST' && req.url === '/create') {
    const id = 'book+' + randomUUID();
    issued.add(id);
    return res.writeHead(303, {Location: '/done?orderId=' + encodeURIComponent(id)}).end();
  }
  const url = new URL(req.url, base);
  const ok = url.pathname === '/lookup' && issued.delete(url.searchParams.get('ref'));
  res.writeHead(ok ? 200 : 404).end();
}).listen(8790, '127.0.0.1');
await once(server, 'listening');

const visits = [];
for (let i = 0; i < 2; i++) {
  const first = await fetch(base + '/create', {method: 'POST', redirect: 'manual'});
  const Location = first.headers.get('location');
  if (first.status !== 303 || !Location) throw Error('Expected a redirect');
  const ref = new URL(Location, base).searchParams.get('orderId');
  const last = await fetch(base + '/lookup?' + new URLSearchParams({ref}), {redirect: 'error'});
  if (!last.ok) throw Error('Lookup failed');
  visits.push([
    {id: 'create', url: first.url, status: first.status, body: await first.text(), responseHeaders: {Location}},
    {id: 'lookup', url: last.url, status: last.status, body: await last.text()}
  ]);
}
await writeFile('redirects.json', JSON.stringify(visits), {mode: 0o600, flag: 'wx'});
console.log('Ready for replay');
```

In another terminal, run the journey. For discovery, copy `redirect.yaml` to `redirect-source.yaml` and remove the entire `extract` and `query` blocks. The `location` selector disables automatic navigation. If you also run the unbound source as an ordinary HTTP journey, set `followRedirects: false` on the producer to retain its direct response. Compare the recorded `responseHeaders.Location` with the later query on every visit.

```sh
cp redirect.yaml redirect-source.yaml
```

```sh
miniperf run redirect.yaml --json
miniperf plan redirect-source.yaml --correlate redirects.json --output redirect-review.json
```

Proceed only if choice 1 maps `create` → `location:orderId` → `lookup` → `ref`. Review the generated YAML before replay. Stop the service with Ctrl+C afterward.

```sh
miniperf compile redirect-source.yaml --correlate redirects.json \
  --approve-correlation redirect-review.json --accept-correlation 1 --output approved-redirect
cat approved-redirect/api.yaml
miniperf run approved-redirect/api.yaml --executor k6 --allow-generated
```

**If extraction fails, check the direct status and header.** Use 301, 302, 303, 307 or 308 and exactly one `Location` with 1–4096 visible ASCII bytes. Relative paths, query-only references and absolute URLs must resolve to the original scheme, host and effective port. Network paths starting with `//`, credentials, raw commas, fragments and backslashes fail validation.

Use 1–128 `name=value` pairs separated by `&`. Names must be unique ignoring case, start with an ASCII letter or underscore and contain up to 64 ASCII letters, digits or underscores. Select only public fields. The selector accepts just the parameter name. Every decoded value must contain 1–4096 printable ASCII bytes. A literal `+` decodes to a space, so encode a plus sign as `%2B`. Missing fields, malformed escapes and duplicate names stop the dependent request. Never record private redirects.

## Reuse form and plain text response fields

Save `fields.yaml`. The lookup uses two public values from earlier responses on the same origin. Each selector takes one exact field name.

<!-- file: fields.yaml -->
```yaml
version: 1
execution:
  - {executor: http, scenario: shop}
scenarios:
  shop:
    steps:
      - id: reserve
        request:
          url: http://127.0.0.1:8791/reserve
          status: 200
          extract:
            order: {form: orderId}  # URL-encoded response
      - id: catalog
        request:
          url: http://127.0.0.1:8791/catalog
          status: 200
          extract:
            book: {text: sku}       # One name=value pair per line
      - id: lookup
        request:
          url: http://127.0.0.1:8791/lookup
          status: 200
          query: {ref: '${order}', item: '${book}'}
```

Save `fields.mjs` beside it and run `node fields.mjs`. This loopback service records two visits. The lookup checks that the form’s encoded plus and the text’s literal plus both survive.

```js
import {createServer} from 'node:http';
import {once} from 'node:events';
import {writeFile} from 'node:fs/promises';

const base = 'http://127.0.0.1:8791';
let visit = 0;
const server = createServer((req, res) => {
  const {pathname, searchParams} = new URL(req.url, base);
  if (pathname === '/reserve') {
    res.setHeader('Content-Type', 'application/x-www-form-urlencoded');
    return res.end('orderId=A%2B' + ++visit + '&quantity=1');
  }
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  if (pathname === '/catalog') return res.end('sku=B+' + visit + '\n');
  const ok = pathname === '/lookup' && searchParams.get('ref') === 'A+' + visit
    && searchParams.get('item') === 'B+' + visit;
  res.writeHead(ok ? 200 : 404).end();
}).listen(8791, '127.0.0.1');
await once(server, 'listening');

const visits = [];
for (let i = 0; i < 2; i++) {
  const rows = [];
  async function get(id, query = '') {
    const r = await fetch(base + '/' + id + query, {redirect: 'error'});
    if (!r.ok) throw Error(id);
    const body = await r.text();
    const responseHeaders = {'Content-Type': r.headers.get('content-type')};
    rows.push({id, url: r.url, status: r.status, body, responseHeaders});
    return body;
  }
  const ref = new URLSearchParams(await get('reserve')).get('orderId');
  const item = (await get('catalog')).split('\n')[0].slice('sku='.length);
  await get('lookup', '?' + new URLSearchParams({ref, item}));
  visits.push(rows);
}
await writeFile('fields.json', JSON.stringify(visits), {mode: 0o600, flag: 'wx'});
console.log('Ready for replay');
```

Once you see `Ready for replay`, open another terminal. Copy `fields.yaml` to `unbound-fields.yaml` and remove both `extract` blocks and the `query` line from the copy. Discovery uses the recorded `Content-Type` in `responseHeaders`.

```sh
cp fields.yaml unbound-fields.yaml
```

```sh
miniperf run fields.yaml --json
miniperf plan unbound-fields.yaml --correlate fields.json --output fields-review.json
```

Only accept choices 1 and 2 if they map `form:orderId` to `ref` and `text:sku` to `item`. Check the approved YAML before replay.

```sh
miniperf compile unbound-fields.yaml --correlate fields.json --approve-correlation fields-review.json \
  --accept-correlation 1 --accept-correlation 2 --output approved-fields
cat approved-fields/api.yaml
miniperf run approved-fields/api.yaml --executor k6 --allow-generated
```

Expect three requests. To test failure handling, change `{text: sku}` to `{form: sku}` in a copy of the approved file and replay that copy. The second request fails extraction and k6 skips the lookup. Stop the service with Ctrl+C.

| Selector | Required response Content-Type | Value handling |
| --- | --- | --- |
| `{form: orderId}` | `application/x-www-form-urlencoded` | Split on `&`. Decode percent escapes once and read `+` as space. Encode a literal plus as `%2B`. |
| `{text: sku}` | `text/plain` | Split on LF or CRLF. One final newline is allowed. Spaces, `+`, `%` and `&` stay literal. |

Require a single matching `Content-Type`, ignoring case and parameters such as `charset`. Each body holds 1–128 `name=value` pairs in at most 32 KiB of ASCII. The first `=` separates the name from its value.

- Names match case exactly but must be unique ignoring case. Use 1–64 ASCII letters, digits or underscores, starting with a letter or underscore.
- Values must contain 1–4096 printable ASCII bytes after decoding. A malformed pair, blank line or missing selected field stops the dependent request. Keep credentials and personal data out of recordings and query strings.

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

## Write sentences and let compile link the responses

Describe the requests in plain sentences. Name each URL and the status you expect. No ids, `allow` block or recordings are needed. A sentence that names a URL permits that origin, GET and the write method its verb states (create, submit or POST allow POST).

```yaml
version: 1
execution: [{executor: http, scenario: shop, concurrency: 100, rampUp: 1m}]
scenarios:
  shop:
    steps:
      - ai: Create an order at http://127.0.0.1:8787/orders and expect 201
      - ai: Check that order at http://127.0.0.1:8787/orders/lookup and expect 200
      - ai: {mode: runtime, instruction: The order is paid}
```

### Preview the load offline

From the repository root or the directory containing the unpacked [examples](https://miniperf.io/assets/miniperf-examples.zip), check [shop.yaml](../../examples/performance/api-load/shop.yaml) without contacting the target or an AI provider.

The file [`shop.yaml`](../../examples/performance/api-load/shop.yaml):

<!-- file: examples/performance/api-load/shop.yaml -->
```yaml
# Preview only: miniperf plan examples/performance/api-load/shop.yaml --explain
# 100 users need 100 runtime AI checks, above the limit of 30 decisions per run.
# For a live trial, set concurrency to 1, remove rampUp and check the plan again.
# Verify the compile and runtime providers first. An installed agent may be selected.
# Approve charges and sharing of instructions, URLs and response data. Use demo data.
# Compile sends real POST and GET probes and writes a local lock. Each frozen run
# creates orders, calls AI per user and saves results under .miniperf/results/.
# Start the target: node examples/performance/api-load/server.mjs
# Compile: miniperf compile examples/performance/api-load/shop.yaml --correlate
# Review shop.lock.yaml before running the one-user test.
# Run: miniperf run examples/performance/api-load/shop.yaml --frozen
version: 1
execution: [{executor: http, scenario: shop, concurrency: 100, rampUp: 1m}]
scenarios:
  shop:
    steps:
      - ai: Create an order at http://127.0.0.1:8787/orders and expect 201
      - ai: Check that order at http://127.0.0.1:8787/orders/lookup and expect 200
      - ai: {mode: runtime, instruction: The order is paid}
reporting:
  - module: passfail
    criteria:
      - fail > 0%
```

```sh
miniperf plan examples/performance/api-load/shop.yaml --explain
```

The plan shows one runtime AI check per user. **100 users need 100 decisions, above the shared limit of 30 decisions per run.** Stop here for an offline preview. For a live trial, change `concurrency` to `1` and remove `rampUp` in your copy of `shop.yaml`. Repeat the plan and verify one user and one decision.

### Review traffic and data sharing before compiling

Use only an authorized test service and disposable data. Compilation is traffic-free by default. With explicit `--correlate`, it sends real GET and POST probes, which create orders on the local server. It writes `shop.lock.yaml` beside the project. A run creates more orders and writes local results under `.miniperf/results/`.

Check [both AI providers](choose-provider.md#set-your-ai-provider-once) and approve the data transfer and possible charges first. MiniPerf can select a provider automatically from environment variables, saved settings or an installed agent. The compiler can send instructions, full URLs including query values, statuses and filtered response excerpts. Even with `--frozen`, each user asks the runtime provider to judge the order response.

**Protect recordings separately.** With `--save-recordings FILE`, MiniPerf reserves a new file before probing and refuses to overwrite an existing one. It replaces scalar values under credential-like JSON keys such as `token`, `password` and `apiKey` with `[redacted]`. Full URLs, other fields and non-JSON bodies can remain intact. This filter applies only to the saved file. Link detection uses the original bodies and provider evidence has separate filtering. Keep secrets and personal data out of URLs and responses. Inspect recordings before reuse or sharing, keep them out of source control and delete them when finished.

### Compile the one-user test

Stop your previous test service if it still uses port 8787. In one terminal, start the in-memory order service.

```sh
node examples/performance/api-load/server.mjs
```

In a second terminal, compile the edited project. Before probing, MiniPerf prints the methods and paths to standard error. It skips link-local and cloud metadata addresses, never follows redirects and discards response bodies over 32 KiB.

```sh
miniperf compile examples/performance/api-load/shop.yaml --correlate
```

Compile writes one request per sentence to the lock, taking the status from "expect 201". When a request needs a value an earlier response returned, compile looks for the link on the first run.

1. It sends the compiled requests to the origins your sentences name, in order. A request that fails with an unexpected status, such as a 400 saying `missing query parameter ref`, goes to the compile provider with that error and the earlier responses. The provider names the parameter and the response field that fills it.
2. It sends the whole sequence a second time with the proposed link.
3. The rule-based detector keeps the link only when the value is a unique public string that differs between the two runs and was returned by an earlier same-origin request. Anything else is not linked, and compile prints a warning naming the step.

```text
Compiled 3 steps
Sent 5 probe requests to the origins your sentences name to link responses
Linked steps[0] → steps[1]: $.orders[0].id → query ref
```

The lock records the link on the requests themselves (`extract` on the producer, `query: {ref: '${orders}'}` on the consumer), so the frozen run sends a fresh id each iteration. Probing sends real GET and POST requests, at most two passes plus one retry per linked step. A step that is not GET or POST, or sends form data, is not probed.

- `--correlate` (no value) opts in to live probing, including for a project whose lock is already compiled. `--no-correlate` turns off probes for this project. Compilation can still use a provider.
- `--correlate visits.json` links from recordings you supply instead of probing. Each visit is an array of `{id, url, status, body}` in step order. Use the compiled step id (`steps[0]`, `steps[1]`) or the default `step-1`, `step-2`.
- `--save-recordings FILE` keeps the recordings compile made, in that same format.
- To review a link before accepting it, use `miniperf plan` and `compile --approve-correlation` above on explicit `request` steps.
- The lock's `outputHash` covers each request but excludes its links. Open `examples/performance/api-load/shop.lock.yaml` and check the target and both sides of the link. If either is missing, fix the mapping before running.

### Run after reviewing the lock

Confirm the project still specifies one user. Only continue if you approve the live requests and runtime AI charges.

```sh
miniperf run examples/performance/api-load/shop.yaml --frozen
```

Check for one completed iteration and zero failures. Stop the order server with Ctrl+C to discard the test orders.

