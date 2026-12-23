# AI compiler: scope, modes, versions and diagnostics

The compiler turns plain-language lines into frozen, reviewable actions and records them in the project lock (`<project>.lock.yaml`, public schema `schemas/journey-lock-v1.schema.json`). The same lock is read by local runs and by managed runs of the same project revision.

## Choose what to compile

| Goal | Command |
| --- | --- |
| Everything | `miniperf compile project.yaml` |
| One scenario by name | `miniperf compile project.yaml --scenario checkout` |
| Only lines whose inputs changed | `miniperf compile project.yaml --changed` |
| Up to a line, or one line | `miniperf compile project.yaml --scenario checkout --until 3` or `--step 3` |
| Replay without any provider call | `miniperf compile project.yaml --frozen` |

A repeat compile of an unchanged scope makes no provider call. A scenario name that does not exist is rejected with `No matching execution` and nothing is written. `--step` and `--until` need one scenario.

## Choose the provider

Run `miniperf ai use` once on a terminal. It checks the installed agents with one small request each, saves the only one that answers or asks which one to keep, and offers `openai` or `anthropic` when their key variable is set. Run it again to change. In CI nothing is checked or saved: pass `--compile-provider` or set `MINIPERF_AI_PROVIDER`. See [the order and the settings](../site/guides/choose-provider.md#set-your-ai-provider-once). For what compile sends and does on your page, read [how AI reads your page and acts](../site/guides/compilation.md#how-ai-reads-your-page-and-acts).

## Choose how a line runs

The mode is resolved from the most specific level: line, then call (`use:` with `mode:`), then flow, then scenario, then project, then the default `auto`. `miniperf plan project.yaml --explain` prints the winning mode and its source for every line. A compile that fails never becomes runtime spend: the run stops with the compile error and the runtime provider is not called.

A lock does not depend on the engine that replays it. `test/journey-compile-engines.test.mjs` replays one compiled lock with its indicator waits in Chromium, Firefox and WebKit, and checks that a wait which never completes fails the run before the next click. Choose the engine with `browser.name`.

A compile with a browser pass never guesses between identical controls: it fails and writes no lock. A lost or rejected provider behaves the same way. A draft compiled with `--until` cannot run with `--frozen`.

### Hosted defaults

A MaxoPerf test exports its default AI mode as the project `ai.mode` and each scenario's default as the scenario `ai.mode`: hosted `compiled`, `runtime` and `onrun` become `compiled`, `runtime` and `compile-on-run`, and `auto` is never written. `plan --explain` then reports `scenario` or `project` as the mode source, exactly as it does for a hand-written project. Importing a project's `ai.mode` back into a hosted test is not yet mapped.

## Compare, activate and roll back

Review is available to agents as `compilation_compare` and `compilation_activate`, and to code as `compareJourneyCompilation` and `activateJourneyCompilation`. Compare lists the changed steps without revealing provider replies. Activation needs the revision from the comparison, writes a backup of the current project to a new `.json` file first, then replaces the lock. Compare against that backup and activate it again to roll back; the earlier lock bytes are restored.

## Developer example

```js
import {compileJourney,compareJourneyCompilation,activateJourneyCompilation} from '@maxoperf/miniperf';
await compileJourney('shop.yaml',{scenario:'checkout',compileProvider});
const review=await compareJourneyCompilation('shop.yaml','saved.json');
await activateJourneyCompilation('shop.yaml','saved.json',{revision:review.revision,backup:'before.json'});
```

Runnable proof: `node --test test/journey-compile-scope.test.mjs`.

## Bound what a step may spend: `ai_fallback` and `heal`

A pinned browser step replays its saved locator. When it cannot, MiniPerf walks a fallback chain. Two keys bound that chain on an `ai` block or on one step:

- `ai_fallback: false` forbids model calls when the pinned step cannot replay. The step fails instead.
- `heal: forbidden` forbids repairing the pin. `heal: {max_attempts, confidence, review_diff}` bounds an attempt count, a minimum confidence and whether the repair waits for review. An `assert` step accepts only `forbidden`.
- `mode: frozen` replays pins and never spends AI. `miniperf run --frozen` applies it to the whole run. A frozen step still tries every pinned locator alternative, but it never reaches the model, even when `ai_fallback: true` is set. When all of them fail, the step fails with `missing actionable target (frozen)`, which names the step.

Each heal is written as a receipt row in the run's AI log. Inspect the effective policy of a project, or the heals of a retained run, without running a test: `miniperf inspect policy PROJECT.yaml` and `miniperf inspect heal RUN_DIR`, with `--json` for scripts. The MCP tools `inspect_policy` and `inspect_heal` return the same rows.

## Diagnostics

| Message | Meaning | Fix |
| --- | --- | --- |
| `Invalid compilation lock or unsafe action` | The lock was edited or holds an action the safety check refuses | Restore a reviewed version or remove the lock and recompile |
| `frozen compilation lock missing` or `dependency drift` | `--frozen` found no lock, or a source, flow or data input changed | Recompile the project |
| `Partial selectors cannot be used with frozen compilation` | `--step` or `--until` with `--frozen` | Compile first, then replay the whole scenario |
| `missing actionable target (frozen)` | A step with `mode: frozen` (or a `--frozen` run) found none of its pinned locators and never calls the model | Repair the locator and recompile, or remove `mode: frozen` |
| `Incompatible compilation lock version` | The lock was written by another compiler version | Recompile |
| `No matching execution` | The scenario name is not in the project | Check `miniperf plan project.yaml` |
| `Activation revision mismatch` | The project changed after the comparison | Compare again |
| `Dependencies changed during compilation` | A source file changed while compiling | Review and recompile |
| `compile provider failed (unauthorized)` | The provider rejected the credential | Check the API key |
| `compile provider failed (unreachable)` | No connection to the provider | Check the endpoint and the network |
| `compile provider failed (rate_limited)` or `(unavailable)` | The provider refused or failed the request | Compile again later |

## Shared compiler pieces

`@maxoperf/miniperf/compiler` exports the editor line parser (`parseAiStepLines`, `linesToText`, `normalizeLinesText`, `sourceLineDepths`, `depthSequenceError`) and the directive catalog (`AI_DIRECTIVES`). It loads no filesystem, process or network module, so a browser or a server can use it.

```js
import {parseAiStepLines, AI_DIRECTIVES} from '@maxoperf/miniperf/compiler';

const lines = parseAiStepLines('1: If the banner shows: click Accept\n2: pay now');
```

`miniperf project import-ai` reads the same grammar (`AI_LINES_CONTRACT` 2, shared with the hosted editor): lines before the first `# Heading` belong to a transaction named `Main`; an indent counts only under a line that ends with a colon (two spaces or one tab per level, an odd indent rounds down); the hosted editor flattens a stray indent to its level, while `import-ai` refuses it with `Indent only under a block` so a reviewed draft never hides the mistake; `If cond: step`, `Repeat N times: step` and `Otherwise: step` expand to a header and a child. Drafts written before contract 2 had no `Main` block; re-import to get it. `import-ai` additionally checks blocks, native conditions and sensitive instructions. The catalog is editor vocabulary: `project import-ai` refuses the examples for `clearCookies`, `typeSecret`, `storeCookie`, `storeStorage` and `setCookie` (exported as `HOSTED_ONLY_DIRECTIVES`, and the hosted editor pins the same list) and the guard stays that way: a compiled instruction can only produce `go`, `click`, `wait`, `type`, a text check or a key press, so a draft with a cookie or storage instruction could not compile. For a secret, write `Type ${secret.NAME} into the password field` (see [journeys](journeys.md)). For cookies and storage, write the YAML steps yourself, for example `- {clearCookies: true}`, `- setCookie: {cookie: session_id, value: abc}` or `- storeCookie: session_id`. Page capture and the compile step itself are not part of this subpath.

