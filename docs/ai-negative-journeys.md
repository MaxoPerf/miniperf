# AI journeys that fail on purpose

Each section breaks one thing, shows the failure you will see and gives the recovery. Run the commands from the repository root. The stale-lock journey runs offline with no provider and is checked by `test/ai-negative-journeys.test.mjs`. The others link the error table and name the tests that trigger the same condition with a stand-in provider, because the real condition needs a live provider, a spent quota or a live page. Run one with `node --test test/NAME.test.mjs` after `npm run build`.

## Source and lock

Your YAML is the source. `miniperf compile` writes `NAME.lock.yaml` beside it with the actions the AI chose, and `run --frozen` replays only the lock. Nothing is chosen at run time and no provider is called.

## Recover from a stale lock

<!-- file: examples/api/journey/guidance.yaml -->
```yaml
# Trace instructions from the workspace into a flow
# Workspace guidance comes from style.md. The project requests English, the
# scenario selects the catalog and the call requests one copy. The call sets
# compiled mode for reserve.yaml.
version: 1
workspace:
  directives: [{file: style.md}]
  ai: {mode: auto}
directives: [Use English]
scenarios:
  reader:
    directives: [Use the catalog]
    steps:
      - go: http://127.0.0.1:41417/record
      - id: first
        use: ./reserve.yaml
        mode: compiled
        directives: [Reserve one copy]
```

```sh
mkdir /tmp/stale-demo
cp examples/api/journey/guidance.yaml examples/api/journey/reserve.yaml examples/api/journey/style.md /tmp/stale-demo/
cd /tmp/stale-demo
miniperf compile guidance.yaml
echo '# changed' >> style.md
miniperf run guidance.yaml --frozen --json
```

The first command prints `Compiled 3 steps`. The last exits 1 and prints `frozen compilation lock dependency drift (changed style.md)`. It names the stale steps and the position in the source. No traffic was sent. Recompile, review the new lock diff, then run again. A frozen run never silently recompiles.

## Recover from quota exhaustion

When a free allowance or budget runs out the decision stops before any browser action. See the codes `RUNTIME_AI_FREE_ALLOWANCE_EXHAUSTED`, `RUNTIME_AI_BUDGET_EXCEEDED` and `RUNTIME_AI_CALL_BUDGET_EXCEEDED` in [the error table](errors.md). Wait for the reset in the message, choose another provider with `--runtime-provider`, or raise the budget after reviewing the cost.

Tests: `RUNTIME_AI_FREE_ALLOWANCE_EXHAUSTED` in `test/journey-runtime.test.mjs`, `RUNTIME_AI_BUDGET_EXCEEDED` in `test/journey-cli.test.mjs`, `RUNTIME_AI_CALL_BUDGET_EXCEEDED` in `test/http-runtime-actions.test.mjs`.

## Recover from an uncertain action

`RUNTIME_AI_TARGET_UNCERTAIN` and `RUNTIME_AI_ASSERTION_UNCERTAIN` mean no action ran. Name the control more precisely, or ask a question the visible evidence answers. `RUNTIME_AI_ACTION_UNCERTAIN` and `RUNTIME_AI_RECEIPT_UNCONFIRMED` mean an action may have run. Check the effect in the application before retrying. A follow-up to a refused connection is `RUNTIME_AI_REQUEST_FAILED` and did not run. [Error codes](errors.md#uncertain) has the full table and the cases that stay uncertain.

Tests: `RUNTIME_AI_TARGET_UNCERTAIN` in `test/http-runtime-actions.test.mjs`, `RUNTIME_AI_ASSERTION_UNCERTAIN` in `test/http-journey-runtime.test.mjs`, `RUNTIME_AI_ACTION_UNCERTAIN` in `test/http-runtime-actions.test.mjs`, `RUNTIME_AI_RECEIPT_UNCONFIRMED` in `test/journey-api-broker.test.mjs`. Browser and producer cases: `test/journey-uncertain-browser.test.mjs`, `test/journey-uncertain-producers.test.mjs`, `test/journey-uncertain-registry.test.mjs`, `test/journey-uncertain-cli.test.mjs`.

## Missing capability

Check a provider before you rely on it: `miniperf ai probe --provider NAME --check compile --json` previews the capability check without calling the provider, and [provider setup](../site/guides/choose-provider.md#set-your-ai-provider-once) shows how to choose another one.

A provider plugin without the needed operation fails with `unsupported_operation` before any request. Test: `test/journey-provider-plugin.test.mjs`.

## Privacy and guest limits

Runtime AI sees a masked screenshot and element names; text that holds a masked value is blacked out. Visible private content can survive masking, so use a target you control. A guest tunnel shows visitors a warning page and the tunnel service can see requests; use a named tunnel token for anything sensitive ([tunnels](connect.md)). Details: [runtime AI evidence](journeys.md).

The free runtime AI allowance is daily and shared by browser and API decisions. A run needs a budget that covers every planned runtime call, and both the budget and the call count are at most 30 ([free allowance](../site/guides/choose-provider.md#check-http-responses-with-the-same-free-allowance)).
