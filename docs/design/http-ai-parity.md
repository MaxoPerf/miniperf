# HTTP AI parity with browser AI

## Goal

A runtime `ai` step in an `executor: http` scenario can do what the same step does in a browser scenario. The destination and method stay reviewed by the author. Everything else fails closed.

## Design

One browser step is one decision and at most one click. One HTTP step is one decision and at most one request. Several follow-ups are several steps, or a loop.

```yaml
- request: {url: https://shop.example/api/orders}
- ai:
    mode: runtime
    action: act
    instruction: Open the newest order
    allow: {origins: ["https://shop.example"], methods: [GET], calls: 5}
- ai: {mode: runtime, action: read, instruction: the order id}
  save: orderId
- ai: {mode: runtime, instruction: The order is paid}
```

| Action | Model sees | Model returns | Host does |
| --- | --- | --- | --- |
| `assert` | masked status and body | pass, fail, uncertain | verdict |
| `act` | the same, plus allowed origins and methods | method and URL, or uncertain | sends one request without a body |
| `type` | the same. Never the `input` | method and URL, or uncertain | sends the authored `input` as the body |
| `read` | the same as assert | a JSONPath, or uncertain | extracts from the real response. The model never writes the value |

The response of a follow-up request becomes the evidence for the next `ai` step.

`tools` work as in the browser: a name lets the model request a result, `{call, with}` fetches it before the decision. Both need `--trust-tools` and `ai: true`. `directives` and `instructions` prefix the instruction.

## Security invariants

- `allow.origins` and `allow.calls` are required literals. `methods` defaults to `[GET]`. `allow` on any other action or executor is an error.
- `calls` is a per virtual user, per step budget for the whole run. It is reserved before dispatch and never refunded.
- The chosen URL must have an allowed origin, no user information, no fragment, at most 2048 characters and no known secret. The method must be allowed.
- Follow-ups never follow redirects. A 3xx response is returned as is.
- Project headers and hook headers without a URL scope stay on the origin of the response that led to the request. `headerRules` apply by URL.
- Response data is untrusted. It can influence only the choice among allowed origins and methods.
- The model never receives request inputs, headers or secrets. Response bodies are masked as for assertions. A `read` of a private or masked value fails.
- Request body and response are each capped at 32 KiB.
- The run budget of 30 decisions applies. Frozen runs call the model only for declared runtime steps.
- Managed (brokered) and free evaluation support `assert` without tools. Other actions are rejected.
- Native drivers keep the model and tool calls on the host. The bridge checks `allow`, spends `calls` and returns the checked request or value to the engine plugin.

## Parity matrix

| Browser AI | HTTP AI | Status |
| --- | --- | --- |
| runtime assert | runtime assert | already present |
| runtime act (click) | `act`, one request | added |
| runtime type (authored input) | `type`, authored body | added |
| runtime read with `save` | `read` with `save` | added |
| runtime scroll and wait | none. A completed response does not change. Use `retry` or a loop | not applicable |
| up to 3 decisions per step | 1, since nothing can change between decisions | not applicable |
| optional and required tools, MCP | the same | added |
| directives and instructions | the same | already present |
| run budget, receipts, ambiguous failures | the same, plus a per user call budget | added |
| frozen replay of runtime steps | the same | already present |
| compile an instruction into ordered actions, lock, partial and live compile | the same with `ai.allow`, ordered requests in lock 1.3.0 | added |
| live compile grounded on the observed page | live compile sends requests but does not share responses with the compiler. Runtime `act` reads responses | gap |
| generated form data (`formInputs`, `data: synthetic`) | the same, sent as a urlencoded form | added |
| managed and free runtime evaluation | `assert` only | gap |
| native drivers k6, JMeter, Locust and Gatling | `assert`, `act`, `type`, `read`, `tools` | added |
| MCP `journey_http_ai_debug` | all four actions. Follow-ups stay on the granted fixture origin. No tools or driver follow-ups | added |
| `plan --explain` lists destinations | `resolution[].allow` | added |
| runnable example for the guide | `examples/ai/http-runtime` | added |
| recording for the guide | none | gap |
