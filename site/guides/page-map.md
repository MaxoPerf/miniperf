# Reuse and repair selectors with page maps
<!-- navigation {"group":"browser"} -->

Store a reviewed locator in a page map. Verify the match and update one element without changing unrelated actions.

To compile a plain sentence you need an AI provider. Set one up once with `miniperf ai use`. Explicit steps and saved locks need none.

## Reuse a target from a live compilation

Run the library fixture, then try either command. Both execute the journey and write its normal compilation lock. Each also prints suggestions for review. Neither edits your source YAML or creates a page map.

The file [`live.yaml`](../../examples/api/journey/live.yaml):

<!-- file: examples/api/journey/live.yaml -->
```yaml
# Resolve a reservation button by its visible name
# The Chrome scenario opens /record, assigns the ID reserve to Click Reserve book
# and checks the status using an ID followed by a CSS fallback.
version: 1
name: Live library
scenarios:
  reserve:
    browser: chrome
    steps:
      - go: http://127.0.0.1:41417/record
      - id: reserve
        ai: Click Reserve book
      - assertText:
          locators: [{by: id, value: status}, {by: css, value: "output"}]
          expected: Reserved
```

```sh
miniperf compile examples/api/journey/live.yaml --live --suggest-pages --json
node examples/api/journey/page-map.mjs
```

Look for the scenario and step path in each suggestion. Review its `page` object and save the approved values in `library.yaml` next to your project. You can edit names and add elements, such as the reservation status below.

```yaml
match:
  url: http://127.0.0.1:41417/record
  title: Library
elements:
  reserve-book: {role: button, name: Reserve book}
  status:
    locators:
      - {by: id, value: reservation-status}
      - {by: css, value: "output#status"}
```

Reference these elements from a new project in the same directory.

```yaml
# part of a file
pages:
  library: ./library.yaml
scenarios:
  reserve:
    browser: chrome
    steps:
      - go: http://127.0.0.1:41417/record
      - click: library.reserve-book
      - assertText: {target: library.status, expected: Reserved}
```

The explicit name chooses the locator. The `match` fields describe the observed page for review. They do not restrict navigation or select a map at runtime. Check the URL and title separately if your test requires those assertions.

The [SDK example](../../examples/api/journey/page-map.mjs) opts in with `suggestPages: true`. Suggestions cover unique, eligible AI clicks on buttons and links by accessible name or a simple CSS ID. Manual steps, pinned actions, masked controls and bound tunnel origins are excluded. Numeric and ID-like path components become `*`. Query strings and fragments are dropped. Inspect the remaining host, path, title and labels for private data before sharing. Resolve conflicting suggestions by hand. The compiler never applies or uploads them automatically.

### Find an existing target before adding one

After saving the library map above, copy `examples/api/journey/live.yaml` to `review.yaml` next to `library.yaml`. Add this top-level binding to the copy and leave the AI instruction in place.

```yaml
pages:
  library: ./library.yaml
```

With the fixture still running, run `node examples/api/journey/page-map.mjs review.yaml` from the package root. The CLI equivalent is `miniperf compile review.yaml --live --suggest-pages --json`. Either command clicks the button. Inspect `suggestions[].matches` before editing the project.

| Match | What to review |
| --- | --- |
| `selector` | The suggested selector equals the stored one. Expect `library.reserve-book` here. Compare the returned stamp with the element in the plan after binding it. |
| `overlap` | An ordered locator list contains a matching ID, CSS ID or link text. Review earlier fallbacks before accepting. |
| `label` | The accessible role and name agree but the selector differs. Check the target manually. This hint has no stamp. |

Only the strongest matching group appears. Multiple candidates stay visible for review. With no matches the suggestion omits the field. To accept a match, [keep the instruction and bind the compiled action](#bind-an-ai-action-to-a-page-map) or replace the AI step with an explicit step such as `- click: library.reserve-book`. Compile again after editing.

Review uses the observed origin, path and title. Case-insensitive `*` patterns match inside one path segment or anywhere in the title. Escape a literal star with a backslash. An empty title pattern matches any title. Query strings and fragments are ignored. Map inspection uses local files, or only the available pins for a snapshot. Maps read solely for review do not become execution dependencies. The review does not search workspace revision history, choose among ties or change a stored map.

### Bind an AI action to a page map

Keep the original instruction, ID and runtime option when accepting a reviewed match. Declare the map under `pages` as shown in [named-twins.yaml](../../examples/api/journey/named-twins.yaml), then reference an element of the [library page](../../examples/api/journey/pages/library.yaml) inside `ai.compiled`.

```yaml
- id: reserve-book
  ai:
    action: act
    instruction: Click the Reserve book button
    compiled:
      - click: library.reserve-book
- id: check-reservation
  ai:
    action: assert
    instruction: Verify the status and the Reserve book button label
    compiled:
      - assertText: {target: library.status, expected: Reserved}
      - assertText: {target: library.reserve-book, expected: Reserve book}
```

With the library fixture running, try the example from the repository root.

The file [`named-twins.yaml`](../../examples/api/journey/named-twins.yaml):

<!-- file: examples/api/journey/named-twins.yaml -->
```yaml
# Share selectors across reviewed actions
# The pages block loads pages/library.yaml. The scenario sets compiled mode. Both
# the click and the label check reference library.reserve-book. The status check
# uses library.status.
version: 1
pages:
  library: ./pages/library.yaml
scenarios:
  reserve:
    ai: {mode: compiled}
    steps:
      - go: http://127.0.0.1:41417/record
      - id: reserve-book
        ai:
          action: act
          instruction: Click the Reserve book button
          compiled:
            - click: library.reserve-book
      - id: check-reservation
        ai:
          action: assert
          instruction: Verify the status and the Reserve book button label
          compiled:
            - assertText: {target: library.status, expected: Reserved}
            - assertText: {target: library.reserve-book, expected: Reserve book}
```

```sh
miniperf plan examples/api/journey/named-twins.yaml --explain --json
miniperf compile examples/api/journey/named-twins.yaml --progress
miniperf run examples/api/journey/named-twins.yaml --frozen --json
```

Check `pageUses` for all three references to the two targets and compare the click stamp with the selector you reviewed. Expect two pinned decisions and one completed iteration with no model calls. If the stamp changes, inspect the new selector before running. [Pin the scenario](pinned-flows.md#pin-a-scenario-to-a-reviewed-flow-version) to keep the reviewed files available when upstream changes or disappears.

| Intent | Example inside `compiled` | To also support runtime mode |
| --- | --- | --- |
| Act | `- click: library.reserve-book` | Set `ai.action: act` |
| Read | `- storeText: library.status` or `- storeValue: form.name` | Set `ai.action: read` and `save` |
| Assert | `- assertText: {target: library.status, expected: Reserved}` | Set `ai.action: assert`. Use `assertValue` for an input. |
| Type | `- type: {target: form.name, value: Ada}` | Set `ai.action: type` and `ai.input: Ada` |

For deterministic replay alone, omit the action and input. Reads still require `save`. The form examples assume your project declares a form map with a name field. A map supplies the selector only. Keep values and assertions in the test. Even in runtime mode the compiler validates and tracks the inactive alternative. The evaluator receives the runtime instruction without the compiled selector. Changing the mode or a dependency requires a fresh compilation.

### Repair one named page element

Suppose a teammate fixed the Buy button and changed Cancel in the same page map. Your test needs the Buy fix now. Run [the SDK example](../../examples/api/journey/repair.mjs) with `node examples/api/journey/repair.mjs` to try this in a temporary project. It needs no browser, provider or account.

For your own project, first [pin the scenario](pinned-flows.md#pin-a-scenario-to-a-reviewed-flow-version) while its locators still work. Use the names from your YAML in place of `buyer` and `cart.buy`. When the upstream map changes, inspect the affected steps and preview the proposed snapshot.

For example, your `shop.yaml` may look like this:

<!-- file: shop.yaml -->
```yaml
version: 1
pages:
  cart: ./pages/cart.yaml
scenarios:
  buyer:
    browser: chrome
    steps:
      - go: https://shop.example.test/cart
      - click: cart.buy
```

```sh
miniperf plan shop.yaml --scenario buyer --explain
miniperf project pin-flows shop.yaml --scenario buyer --element cart.buy --show-source
```

The plan lists expanded step paths, including nested flow calls. The preview reports the number of references, old and new locator hashes and a revision for approval. The optional `--show-source` prints the full old and proposed map locally. Verify that only the intended selector changed. To keep selector text out of logs, omit this option.

```sh
miniperf project pin-flows shop.yaml --scenario buyer --element cart.buy --apply --revision REVISION
miniperf compile shop.yaml --scenario buyer
miniperf run shop.yaml --scenario buyer --frozen
```

All explicit references to `cart.buy` in this scenario take the new locator. Other locators, match rules, manual selectors and other scenarios retain their reviewed values. You can delete the upstream files after applying the update. Keep the new snapshot directory with your project. To undo the change, [restore the previous snapshot](pinned-flows.md#restore-a-previous-snapshot).

Agents can read `pageUses` in `flow_resolve`. Pass the same `element` to `flow_compare` and `flow_pin` with the returned revision and client confirmation. The agent receives hashes and paths without the selector source. The SDK equivalents are `previewPageElement(file, scenario, element)` and `pinPageElement(file, scenario, element, revision)`.

Use a static named selector or an ordered list such as `buy: {locators: [{by: id, value: buy}, {by: css, value: ".buy"}]}`. References also resolve in a named single compiled action, each item in a compiled sequence, both drag endpoints and scroll targets. A repair replaces the ordered list as a unit. The list supports `id`, `name`, `css`, `xpath` and `linktext`. If the element is missing, unreferenced or shared under another binding, inspect the source and review the full dependency change. If the revision is stale, compare again. Never reuse an approval from a whole-file update.

## Wait for the right page state

A button can be ready to click while the application is still saving a change. After a successful interaction, MiniPerf checks for pending fetch and XHR requests in the active frame. This applies to live compilation, frozen playback and runtime AI clicks and typing. The wait adds to the elapsed action time. It does not create an extra step or repeat the interaction.

A request can finish before the application updates the page. When you know the signal that distinguishes the new state, name it explicitly. Here the checkout page shows an indicator while it updates the total.

```yaml
# part of a file
scenarios:
  cart:
    steps:
      - go: https://shop.example/cart
      - ai: "Click CSS #update"
      - ai: "Wait for #spinner to disappear"
      - ai: "Wait for .total to be visible within 3500ms"
      - ai: "Click CSS #checkout"
```

Quote instructions containing a space followed by `#` so YAML keeps the selector. For example, write `- ai: "Click CSS #update"`. A sentence that waits for a simple ID or class becomes a wait step. They default to 30 seconds. Use `to be present` or `to be removed` for DOM membership, and `to be clickable` for action readiness. A disappearance check can pass before an indicator first appears. Prefer a positive signal unique to the new state when available.

An automatic wait ends after five seconds at most. A runtime action may have less time left. Two capped waits disable automatic request waiting for the rest of that browser session. Look for `MINIPERF_SETTLE_CAPPED` on long-polling pages. Explicit waits and assertions still run. Background workers, WebSockets and delayed timers can change the application after the automatic check.

## Share and edit a page map

A page map is a YAML file with `match` (a `url` and an optional `title`) and `elements`, one locator mapping per element. The Node API reads and edits it without losing comments:

```js
import {readPageMap,editPageMap,exportPageMap,importPageMap} from '@maxoperf/miniperf';
const map=readPageMap('pages/cart.yaml');
editPageMap('pages/cart.yaml',map.revision,{title:'Basket',elements:{buy:{css:'#renamed'},old:null}});
const repair=exportPageMap('pages/cart.yaml',['buy']);          // only the repaired locator
importPageMap('../other/pages/cart.yaml',readPageMap('../other/pages/cart.yaml').revision,repair);
```

Every edit needs the `revision` you read, so a concurrent change is refused. Element names cannot contain a dot because `page.element` is the target syntax. `null` removes an element, and a map keeps at least one. `importPageMap` changes only the exported elements unless you pass `{match:true}`. After an edit, review the repair with `previewPageElement` and apply it with `pinPageElement`; scenarios that were pinned earlier keep their old locators until you do.


Agents pass the same `only` path to both `flow_compare` and `flow_pin`. The client still needs write access and user confirmation. The [SDK example](../../examples/api/journey/snapshot.mjs) updates one file after removing another upstream dependency.

## Check the example

Run [named-twins.yaml](../../examples/api/journey/named-twins.yaml) from the directory containing `examples/`. Start `node examples/api/journey/server.mjs` in another terminal first.

```sh
miniperf run examples/api/journey/named-twins.yaml
```

[MiniPerf browser reference](https://miniperf.io/library/ref-browser.html)
