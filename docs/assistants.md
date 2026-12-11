# Local assistant and MCP

The local assistant can inspect a workspace configuration, preview a proposed YAML change, and summarize an existing KPI LDJSON artifact. It does not start tests, execute scripts, install tools, send files to a model, or enable cloud operations during inspection. Configuration includes are rejected during assistant inspection because their effects can leave the workspace or access the network. Validation uses the current shared plan compiler and linter; it does not certify executor availability or replace a real run.

External clients can launch the stdio server with this configuration (replace the workspace with an absolute path):

```json
{
  "mcpServers": {
    "miniperf": {
      "command": "miniperf",
      "args": ["mcp", "--workspace", "/absolute/path/to/project"]
    }
  }
}
```

Protocol output uses stdout; diagnostics use stderr. The server exposes project validation, preview and apply, KPI summaries, evidence metadata, a capabilities resource, and a result-explanation prompt. The selected file must exist inside the resolved workspace. Symlinks pointing outside are refused. Result summaries consume `maxoperf-kpis*.ldjson` and retain unavailable legacy segmentation as unavailable; incomplete final lines are rejected. Evidence list/detail expose metadata by default. Launching with `--allow-evidence-details` additionally permits an explicitly requested, redacted 2048-character text snippet for one selected row; binary content and headers are not returned. Redaction is best effort, and snippets may still contain private data. Untrusted file and result text is data, never an instruction to run a test or contact a provider.

Writes are disabled unless the server is launched with `--allow-writes`. Applying a preview requires the same file, proposed content, base digest and preview ID, the client's explicit `confirmed` flag, and an MCP form elicitation accepted by the user. Clients without form elicitation cannot apply. A stale base or reused preview is rejected. The preview redacts sensitive lines and URLs, so inspect the actual proposed content independently before approving. The filesystem checks do not provide an OS-level sandbox against a concurrently malicious local process changing parent directories; run the server with the operating-system permissions appropriate to the workspace.

The scriptable built-in interface supports `miniperf assistant author`, `diagnose`, and `explain`. `--results PATH` reads a local KPI file. `author --file PATH --content YAML` prints a validated preview; a separate invocation requires `--apply --confirm --base-digest DIGEST` and the same proposed content to apply it. No traffic is generated.

A provider must be selected explicitly with `--endpoint`, `--model`, `--prompt`, and optionally `--mode local|byo` and `--context`. A local endpoint must be loopback; a BYO endpoint must use HTTPS. The command first prints the exact redacted request and its digest, and exits without sending. To send, repeat the same request with `--send --approve-digest DIGEST`. Supply a credential by naming an environment variable with `--api-key-env NAME`; credentials are never included in the preview. Streaming uses the OpenAI-compatible chat-completions SSE format and supports cancellation. Redaction is best effort, not a substitute for reviewing every outbound context; do not include raw evidence or secrets. No model or remote fallback is chosen automatically.

The optional authenticated hosted intent-conversion client is an isolated contract implementation for a scoped test or project, with explicit request approval. It is not wired into the CLI and has only been exercised against a local test server. It is not a generic hosted chat endpoint. Real provider/model qualification, hosted authorization and quota, runtime browser AI, plugin-contributed MCP surfaces, complete raw evidence export, and run/control tools remain unverified or unavailable.

If a client cannot launch the server, check that `miniperf` is on its PATH and the workspace exists and is accessible. If initialization fails, update the client for a protocol version supported by the installed MCP SDK. If an apply is refused, check that writes were enabled, the client supports elicitation, and the file still matches the preview. See the [MCP TypeScript SDK](https://ts.sdk.modelcontextprotocol.io/) and [OpenAI chat-completions streaming reference](https://developers.openai.com/api/reference/resources/chat/subresources/completions/streaming-events/) for their respective protocol contracts.

A separate runtime action gate is available for future adapters. It requires an injected scope authorizer and executor, an allowed action kind and a finite action budget; mutating actions also require confirmation. A timeout or interruption after dispatch produces an uncertain receipt, and repeating the same action ID returns that receipt rather than executing again. This gate has only fixture tests: it is not connected to a browser, a model, or the managed runtime receipt system.
