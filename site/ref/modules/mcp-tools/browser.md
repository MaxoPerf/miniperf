# browser MCP tool: browser_session for local browser sessions

Lets an agent open, inspect, pause, take over and close a local browser session. Use it when a journey should connect to a browser that you can watch or hold.

You need an MCP client and MiniPerf installed as `miniperf`. Opening a session needs Chrome, Edge or a Playwright browser.

```json
{
  "mcpServers": {
    "miniperf": {
      "command": "miniperf",
      "args": [
        "mcp",
        "--workspace",
        "/absolute/path/to/project",
        "--allow-browser-debug",
        "http://127.0.0.1:41417"
      ]
    }
  }
}
```

Without `--allow-browser-debug` the tool is not registered. Then call a tool, shown here as `tools/call` parameters:

```json
{"name": "browser_session", "arguments": {"action": "list"}}
```

The reply lists the installed and downloaded browsers and whether each is present. Use `"action": "open"` with `"browser": "chrome"` to start one.

## Tools

| Tool | What it does | Needs |
| --- | --- | --- |
| [`browser_session`](../../../../agent-skill/references/tools.md#browser_session) | `list`, `open`, `inspect`, `pause`, `takeover`, `resume`, `close` | The startup flag. Remote changes also need `--allow-writes` and your approval |

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `--workspace DIR` | Path. Current directory | Root for every file the tools read or write. |
| `--allow-browser-debug ORIGIN` | Loopback HTTP origin. Off | Registers the tool. The same flag enables the journey debugger in the [debug group](ref-mcp-debug.html). |
| `--allow-writes` | Flag. Off | Enables the tools that change files. |
| `browser` | `chrome`, `edge`, `chromium`, `firefox` or `webkit` | Required for `open`. |
| `headed`, `cdp`, `webdriver` | Boolean. `false` | Show the window, or return a CDP or WebDriver endpoint (Chromium family). |
| `leaseMs` | Integer up to 86,400,000 | Closes the session after this time. |
| `session` | Session ID | Required except for `list` and `open`. |
| `provider` | `fleet` or `third-party`. Local | Selects remote sessions. |

## Limits and errors

- Local sessions close when the server stops.
- Remote sessions support `list`, `inspect` and approved lifecycle changes, never `open`. They need `MINIPERF_FLEET_SESSIONS_ALLOW_MCP=1` or `MINIPERF_THIRD_PARTY_SESSIONS_ALLOW_MCP=1`, plus the matching `URL`, `RUN_ID`, `TOKEN` and `ACCOUNT_ID` variables with the same prefix.
- The origin flag does not limit which pages a connected journey can open.

## Related

- [Set up the MCP server](../../../../docs/assistants.md)
- [Browser sessions](ref-browser.html)
- [Example project](../../../../examples/api/journey/miniperf.yaml)
