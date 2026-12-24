# Correlate headers, redirects and form fields
<!-- navigation {"group":"data"} -->

The [correlation guide](correlation.md) finds and approves a mapping. Use the examples on this page when the changing value is in an array, a header, a redirect address, a form or plain text.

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

## Read a public ID from a response header

For k6, JMeter, Locust and Gatling, both native and portable compilation accept `order: {header: X-Order-Id}` beside JSON paths under `request.extract`. On a later request to the same origin, use `ref: '${order}'` under `request.query`. See the [loopback exercise](correlation.md) for an example that discovers `header:x-order-id` from two visits.

For a 303 response, set `order: {location: orderId}` under `request.extract`. This reads the public, case-sensitive `orderId` query field from one same-origin `Location` without navigating there. Send it to the next request with `ref: '${order}'` under `query`. The [redirect exercise](correlation.md) shows how to compare and approve `location:orderId` before native or portable export.

## Reuse form and plain text fields

Use `order: {form: orderId}` under `request.extract` for an `application/x-www-form-urlencoded` response or `book: {text: sku}` for a `text/plain` response. Both require the matching `Content-Type`. Send the captured strings in a later same-origin `request.query`. The [correlation guide](correlation.md) includes a loopback recorder and approval example for both formats.
