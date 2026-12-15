# Live runtime AI evaluation, 2026-12-15

Owner authorization: live-provider evaluations are authorized with no spend cap. Provider: OpenRouter `openai/gpt-4o` through `--provider byo` style settings (`createProvider`). Credential loaded by variable name only. Fixtures are synthetic: two buttons with the identical accessible name "Choose", each beside a colored square, with the colors swapped between two concurrent Chrome instances.

Run: `OR_KEY=... MINIPERF_TEST_CHROME=/usr/bin/google-chrome node scripts/live-runtime-eval.mjs out.json`

| Case | Result |
| --- | --- |
| Concurrent browsers, identical labels, opposite pixel layouts: "click the Choose button on the row of the red square" | Browser 1 clicked `first`, browser 2 clicked `second`. Both correct, receipt `clicked` |
| Assert "a red square is visible" on both pages | pass on both |
| Negative control: assert "a green square is visible" on both pages | `RUNTIME_AI_ASSERTION_FALSE` on both |
| Type `local-secret-42` then read the field | read returned the typed value; receipts contain no typed text |
| Broker interruption: abort right after the provider answered, before the click | `RUNTIME_AI_CANCELLED`, zero clicks; redelivery of the same invocation id also cancelled by the aborted dispatch, still zero clicks |
| Stale evidence (rerun 2026-12-16): the two squares swap colors after the provider answered | `RUNTIME_AI_TARGET_CHANGED`, zero clicks |
| Interruption during the mutation (rerun 2026-12-16): the dispatch is aborted from inside the click handler, then the same invocation id is redelivered | `RUNTIME_AI_ACTION_UNCERTAIN` both times, exactly one click, one receipt |

The 2026-12-16 rerun of all ten cases printed `SUMMARY 10/10` with no provider errors. As a negative control, the built `runtime.js` was edited to drop the freshness comparison, the invocation ledger and the uncertain mapping: the same script printed `SUMMARY 8/10`, clicked on stale evidence and clicked twice on redelivery.

## Defect found and fixed

Before the fix, type and read failed in four of four attempts with `RUNTIME_AI_PROVIDER_UNAVAILABLE`. gpt-4o answered "I'm unable to type into fields directly" for type and `op: "read"` for read, both invalid decisions. The runtime prompt in `src/journey/provider.ts` now says the model never types or reads, always answers with `op: "click"` and replies with JSON only. Test: `test/journey-provider.test.mjs`, "the runtime decision prompt tells vision models that type and read answer with a click target". The failure was observed in the raw reply and reproduced twice; after the change the raw reply and the full eval are valid (8 of 8). Earlier runs also showed one click flake (invalid decision on one of the concurrent browsers) that surfaced as `RUNTIME_AI_PROVIDER_UNAVAILABLE` with nothing clicked, never a wrong click.

## Limits

One model. The abort in these cases is the dispatch signal in the local runner, not a managed broker connection. The managed preview run is not done here.
