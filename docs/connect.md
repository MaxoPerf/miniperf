# Connect local apps and MCP tools

Use `miniperf connect` to let a test session reach a few resources on your machine. You list them in a file, then consent to each one by name. Nothing else is reachable.

```yaml
version: 1
capabilities:
  library:
    app: http://127.0.0.1:41417
    paths: [/record]
    methods: [GET]
  stock:
    mcp: {url: "http://127.0.0.1:41419/mcp"}
    resources: ["warehouse://books/policy"]
```

| Key | Meaning |
| --- | --- |
| `app` | Loopback HTTP origin. Remote and private network hosts are rejected. |
| `paths` | Required. Exact paths, or a prefix ending in `/*`. `/*` allows every path. |
| `methods` | Default `[GET, HEAD]`. Add writes explicitly. |
| `mcp` | `{url}` for a loopback HTTP server, or `{command, args, env}` for a stdio server. `env` lists variable names to pass. A stdio command runs in the directory of the connect file. |
| `tools`, `resources` | Allowed MCP tool names and resource URIs. List at least one. |
| `websocket` | With `app`, set `true` to allow WebSocket upgrades on the listed `paths`. Default `false`. |
| `browser` | Loopback WebSocket URL of a Playwright browser server or a CDP endpoint. |
| `agent` | `claude`, the only agent that can be shared. Optional `model` and `calls`, the request limit for the session (default 100). |

A `command` runs as your user. Read the preview before allowing a file that someone else wrote.

## Preview, then connect

Start the two fixtures in separate terminals, from a source checkout.

```sh
node examples/api/journey/server.mjs
node examples/api/journey/warehouse-http.mjs
```

Preview the file. This starts nothing and contacts nothing. Add `--project` to see which journey resources need a live connection and which are bundled with the project or remote. A loopback address written in a step, `config`, variable, profile, inline dataset row, header, hook, inline monitor or browser setting is listed as a live connection. Addresses supplied at run time through `${env.NAME}` are not known to the preview.

<!-- file: examples/integrations/connect/connect.yaml -->
```yaml
# Expose a local app and one MCP resource to a journey.
# Start both fixtures first:
#   node examples/api/journey/server.mjs
#   node examples/api/journey/warehouse-http.mjs
# Preview, then consent to each capability by name:
#   miniperf connect examples/integrations/connect/connect.yaml
#   miniperf connect examples/integrations/connect/connect.yaml --allow library --allow stock
version: 1
capabilities:
  library:
    app: http://127.0.0.1:41417
    paths: [/record]
    methods: [GET]
  stock:
    mcp: {url: "http://127.0.0.1:41419/mcp"}
    resources: ["warehouse://books/policy"]
```

<!-- file: examples/integrations/connect/journey.yaml -->
```yaml
# Use a local app and MCP resource through `miniperf connect`
# Each capability has its own origin and session credential. The secret header reaches
# the app listener, which removes it before forwarding. See docs/connect.md.
version: 1
headers:
  Miniperf-Session: "${secret.LIBRARY_TOKEN}"
mcp:
  servers:
    warehouse:
      tunnel: stock
      path: /mcp
      expectedVersion: "1.0.0"
tools:
  inventory:
    mcp: warehouse
    functions:
      policy:
        resource: warehouse://books/policy
scenarios:
  stock:
    steps:
      - request:
          url: "${tunnel.library}/record"
          status: 200
      - call: inventory.policy
        save: policy
      - assert: {expression: "policy === 'Reserve only books in stock.'"}
```

```sh
miniperf connect examples/integrations/connect/connect.yaml --project examples/integrations/connect/journey.yaml
```

Allow each capability and keep the command running.

```sh
miniperf connect examples/integrations/connect/connect.yaml --allow library --allow stock --ttl 10m
```

Each allowed capability gets its own loopback listener, origin and random session credential. The output names a credential file for each one. Files are readable only by you and are removed when the session ends.

## Use it from a journey

In a third terminal, bind the printed origins and read the printed credential files.

```sh
export LIBRARY=http://127.0.0.1:PORT STOCK=http://127.0.0.1:PORT
export LIBRARY_TOKEN="$(cat PATH/library.token)" STOCK_TOKEN="$(cat PATH/stock.token)"
miniperf run examples/integrations/connect/journey.yaml --trust-tools \
  --tunnel library=LIBRARY --tunnel stock=STOCK \
  --tunnel-token stock=STOCK_TOKEN --secret LIBRARY_TOKEN
```

`--tunnel-token` sends the credential to the MCP server declared on that tunnel. An MCP capability is served at `/mcp`. For an app, send a `Miniperf-Session` header, as [the example journey](../examples/integrations/connect/journey.yaml) does with a secret. A browser step can instead set the cookie `miniperf_session_NAME` on the app origin. The listener also accepts `Authorization: Bearer`. It removes session credentials before forwarding.

A journey header is sent with every request in its scope. Scope it to the steps that call the app when the journey also visits other sites.

SDK callers pass `tunnels: {stock: {origin, token}}`.

## Share a browser session

A `browser` capability forwards one WebSocket to a browser you started.

```yaml
version: 1
capabilities:
  chrome:
    browser: ws://127.0.0.1:9222/devtools/browser/BROWSER_ID
```

Allow it with `--allow chrome`. Connect with the printed origin as a `ws` URL and the content of the credential file as its path, such as `ws://127.0.0.1:PORT/CREDENTIAL`. Clients that send headers can use `Miniperf-Session` instead. The URL is a secret for the life of the session. Whoever holds it controls that browser and everything it is signed in to. Use a throwaway profile.

To run a journey in that browser, keep the URL in an environment variable and name the variable on the command line. Do not write the URL into the project file.

<!-- file: examples/api/journey/miniperf.yaml -->
```yaml
# Follow a book from API lookup to browser reservation
# The Reserve transaction imports lookup.yaml. Its bookId goes into catalog.link
# along with config.origin. The saved URL feeds go. The AI instruction specifies
# the #reserve selector.
version: 1
name: Reserve a book
config:
  origin: http://127.0.0.1:41417
headers:
  X-Reader: "reader-${user.id}"
tools:
  catalog: ./catalog.mjs
scenarios:
  reserve:
    browser: chrome
    steps:
      - transaction: Reserve
        steps:
          - use: ./lookup.yaml
          - call: catalog.link
            with:
              id: ${bookId}
              origin: ${config.origin}
            save: url
          - go: ${url}
          - id: reserve
            ai: "Click CSS #reserve"
          - assertText:
              locators: [{by: id, value: status}, {by: css, value: "output"}]
              expected: Reserved
reporting:
  - module: passfail
    criteria:
      - fail > 0%
```

```sh
export BROWSER="ws://127.0.0.1:PORT/$(cat PATH/chrome.token)"
miniperf run miniperf.yaml --browser-cdp BROWSER
```

Use `--browser-cdp` for a CDP endpoint such as the one above, and `--browser-endpoint` for a Playwright browser server. The binding replaces the project's own browser connection for every browser step. Remove `browser.headless` and `browser.executablePath` from the project, because they apply only to a browser that MiniPerf launches. These options work with `run` on your machine, not with `compile` or managed cloud runs.

## Share an installed agent

An `agent` capability lets a session use the Claude Code CLI you are signed in to. It is served as a Chat Completions endpoint. MiniPerf runs it in an empty directory with its tools, settings files and MCP servers turned off.

The session holder writes the whole prompt, so MiniPerf shares only an agent whose file and shell tools it can turn off. `codex`, `cursor` and `agy` are refused: they can keep some tools or load your personal instructions. They remain available as your own [AI providers](inference-providers.md).

```yaml
version: 1
capabilities:
  coder:
    agent: claude
    calls: 20
```

After `--allow coder`, use the printed origin with `/v1` as the endpoint and the credential as the API key. Choose provider `local` for the loopback origin, or `byo` for a published HTTPS origin. The model name is required but ignored; the capability's `model` decides.

```sh
export AGENT_KEY="$(cat PATH/coder.token)"
miniperf ai probe --provider local --model agent --endpoint http://127.0.0.1:PORT/v1 --api-key-env AGENT_KEY --check compile --send
```

Each request counts against `calls`, including failed ones, and uses your agent subscription or API credit. Streaming requests are refused.

## Publish for a remote session

The listeners are local unless you publish one. Install `@maxoperf/tunnel` alongside MiniPerf, then add `--publish NAME` for an allowed capability. A guest tunnel is used unless you supply a named tunnel token with `--publish-token NAME=ENV`. Set `MAXOPERF_TUNNEL_SERVER` to `host:port` to use a tunnel gateway other than `app.maxoperf.com:443`, as with the tunnel CLI.

```sh
miniperf connect connect.yaml --allow library --publish library --publish-token library=LIBRARY_TUNNEL_TOKEN
```

The public URL reaches only that listener and still requires its session credential. The tunnel service terminates TLS, so it can see requests including that credential. Guest tunnels show browser visitors a warning page.

The tunnel client retries a dropped connection up to five times per outage and keeps the same URL. Requests in flight during a drop are not sent again. When the retries run out, or the service closes the tunnel, the whole session is revoked and the command exits 1.

## Revoke and audit

Press Ctrl+C to revoke. Listeners close, open connections are cut, tunnels close and credential files are deleted. The session also ends at `--ttl`, 30 minutes by default and at most 8 hours. Credential files go under `.miniperf/connect`. Change the parent directory with `--token-dir DIR`.

Every request and tool call prints one audit line, or one JSON object with `--json`. It records the time, session, capability, allowed path pattern or tool name, status and outcome. It never records credentials, headers, query strings, arguments or bodies.

A write or tool call that was cut off is reported as `uncertain`. It may have taken effect. Check the target before running it again. A GET that was lost is an `error`. A peer that answers `InvalidParams` or `MethodNotFound` did not run the call, so that is an `error`. A tool result that fails its declared output schema is still `uncertain`, because the tool ran. See [Error codes](errors.md#uncertain).
