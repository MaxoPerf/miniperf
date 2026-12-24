# Use the hosted MaxoPerf assistant

Write and diagnose tests with the assistant that MaxoPerf hosts. Your project stays local until you approve a change.

## MaxoPerf hosted authoring and diagnosis

Use `miniperf assistant hosted` to call a specific MaxoPerf v1 API. Each command first prints the HTTPS origin, operation, scoped resource, redacted request and SHA-256 digest. Review it, then repeat the command with `--send --approve-digest DIGEST`. The client sends one request and returns JSON. It reads the bearer token from `MAXOPERF_API_KEY` or the environment variable named by `--token-env`. A changed request requires another review.

Keep the bearer token out of prompts and URLs. If the configured token contains whitespace or appears in the request, MiniPerf stops before printing the preview. Check the environment variable and remove any copied credentials from the request before trying again.

For authoring, choose a UUID for the editing session and keep it across both commands. The service uses the account and a test or project to authorize the operation and supply server-side context. Conversion uses the account’s AI allowance. The response includes the proposed object, source text, warnings, token usage and latency. Review the object before applying it through your usual workflow.

```sh
miniperf assistant hosted author --origin "$MAXOPERF_API_ORIGIN" \
  --account-id "$MAXOPERF_ACCOUNT_ID" --surface load-profile.section \
  --session-id "$AI_SESSION_UUID" --project-id "$MAXOPERF_PROJECT_ID" \
  --prompt 'Ramp to two users in 30 seconds'
```

The HTTP request, HTTP request list, load profile, failure criteria and browser step classification surfaces accept a test or project. The schedule and browser line resolution surfaces require an existing test. Run `miniperf assistant hosted --help` for their exact IDs. Only the prompt and selected anchor are included with the surface and session ID.

For diagnosis, choose how to access the run.

```sh
miniperf assistant hosted diagnose --origin "$MAXOPERF_API_ORIGIN" --run-id "$MAXOPERF_RUN_ID"
miniperf assistant hosted diagnose --origin "$MAXOPERF_API_ORIGIN" --share-token-env RUN_SHARE_TOKEN
```

The first command requires run-viewer permission. Opening a finished run can queue background analysis under the run account’s AI settings. The second reads an existing shared report and preserves its current analysis state. Set `RUN_SHARE_TOKEN` to the share token; the CLI binds it to the digest and displays only the share ID. A revoked or expired share returns HTTP 404. Diagnosis returns the reported AI state, verdict, timestamps, totals, bucket counts and per-entry analysis. Results can be pending or unavailable. The CLI omits raw evidence and log lines from its output.

Interrupting a request closes the client connection. A dispatched conversion may still complete or incur usage. The CLI surfaces refusals and performs no automatic retries. Loopback TLS tests cover the v1 request and response contracts. Live account authorization, metering and model quality still require a separately credentialed run.

If a client cannot launch the server, check that `miniperf` is on its PATH and the workspace exists and is accessible. If initialization fails, update the client for a protocol version supported by the installed MCP SDK. If an apply is refused, check that writes were enabled, the client supports elicitation, and the file still matches the preview. See the [MCP TypeScript SDK](https://ts.sdk.modelcontextprotocol.io/) and [OpenAI chat-completions streaming reference](https://developers.openai.com/api/reference/resources/chat/subresources/completions/streaming-events/) for their respective protocol contracts.

A separate runtime action gate is available for future adapters. It requires an injected scope authorizer and executor, an allowed action kind and a finite action budget; mutating actions also require confirmation. A timeout or interruption after dispatch produces an uncertain receipt, and repeating the same action ID returns that receipt rather than executing again. This gate has only fixture tests: it is not connected to a browser, a model, or the managed runtime receipt system.

The native-model integration test starts a loopback `llama-server` with greedy decoding and a fixed seed. Set `MINIPERF_LLAMA_SERVER` and `MINIPERF_LLAMA_MODEL`, build, then run `node --test test/assistant-local-model.test.mjs`. With llama.cpp b13146 and SmolLM2-135M-Instruct Q4_K_M, the CLI produced a three-iteration JSON edit, validated and explicitly applied it, distinguished assertion failures from error-code failures in two KPI fixtures, and reported the computed p95 of 80 ms. For a selected one-second window the model also returned the computed 65 ms difference between all and passed-only p95. The model file SHA-256 was `2e8040ceae7815abe0dcb3540b9995eaa1fa0d2ca9e797d0a635ae4433c68c2d`. These checks cover one constrained edit and two seeded populations. [Model revision](https://huggingface.co/bartowski/SmolLM2-135M-Instruct-GGUF/tree/09816acd5d99df7be770d85ea30822623dab342c).
