# Connect manifest and limits

Every key of a `connect.yaml` file, the limits of a session and the operations that a server must provide. For the steps, follow [Connect local apps and MCP tools](connect.md).

## Keys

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

## Limits

- Without `--register`, a session is not tied to a MaxoPerf workspace or run.
- WebSocket upgrades are refused unless the app sets `websocket: true`. An upgrade must be a `GET`. MiniPerf passes bytes through only after the target accepts the WebSocket, and answers 502 otherwise. A model server on loopback HTTP can be declared as an `app`.
- Managed cloud journeys cannot use a `browser` endpoint.
- Managed cloud workers can send an app credential from a workspace secret to a published named tunnel, and can read MCP resources from a published capability with a token secret. Save the capability's token as a workspace secret and name it as `tokenSecretId` on that alias in [the tunnel references](../site/guides/secrets.md#send-a-token-to-a-local-mcp-server). Workers call no MCP tools and cannot use a local browser or agent. A session bound to a run with `--run` refuses to start when you allow a browser, agent or tool-only MCP capability, and names the capability. You can also bind a session to its run after the run exists.
- Request bodies are limited to 10 MiB for apps and 1 MiB for MCP, with 32 concurrent requests per capability.

## Manifest schema and crash cleanup

The manifest is published as the versioned `connect-manifest` schema (see [schemas](schemas.md)); `miniperf connect` accepts exactly what the schema accepts. Audit events carry only the event, capability, operation template, status and outcome. They never carry credentials, query strings, tool arguments or results. A process that is killed cannot revoke its session: its listeners die with it, and the next `miniperf connect` that uses the same `--token-dir` removes the credential directories of sessions whose process no longer exists, leaving live sessions untouched.

## Register with MaxoPerf

`--register` records the session in your MaxoPerf account, so it can be revoked there. `--run RUN_ID` also binds it to one run and closes it when the run ends. Set `MAXOPERF_API_KEY` and `MAXOPERF_ACCOUNT_ID`, and `MAXOPERF_WORKSPACE_ID` to bind a workspace. A session registered without `--run` can be bound later, once, to an unfinished run of the same workspace with `maxoperf connect-session bind CONNECT_SESSION_ID RUN_ID --yes`; it then closes when that run ends.

The file [`connect.yaml`](../examples/integrations/connect/connect.yaml):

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

```sh
miniperf connect connect.yaml --allow library --publish library --register --run RUN_ID
```

MaxoPerf receives the session ID, expiry, run and workspace IDs, capability names and kinds, and published origins. It never receives credentials, local addresses, commands or traffic. If the service cannot confirm the session for about 30 seconds, MiniPerf closes it and exits 1. If registration fails, nothing stays exposed.

This needs server support that is not released yet. MiniPerf expects these operations.

| Request | Body or response |
| --- | --- |
| `POST /v1/connect-sessions` | Sends `sessionId`, `expiresAt`, `runId`, `workspaceId`, `capabilities: [{name, kind, publicOrigin}]`. Returns `{"connectSessionId":"ID"}` |
| `GET /v1/connect-sessions/{id}` | `{"state":"active"}`, `"revoked"` or `"run_finished"`. Polled every 5 seconds |
| `DELETE /v1/connect-sessions/{id}` | Sent when the session closes |

The server must scope each call to the account and workspace, expire a session at `expiresAt` and report `run_finished` for a run that reached a final state.
