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
