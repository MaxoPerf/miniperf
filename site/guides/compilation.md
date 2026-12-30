# How plain sentences become steps

Choose when MiniPerf decides which button to press. Use a known selector if you have one. Look at a live page when the button’s accessible name is the best clue. Ask for a fresh decision during execution when the answer depends on what each user sees.

These examples reserve a book against the same local fixture. Use Chrome, Node.js 22.16 or later (not 23) and the MiniPerf CLI. From the directory containing the unpacked examples, start the [library server](../../examples/api/journey/server.mjs) in one terminal. Run the other commands in a second terminal from the same directory.

```sh
node examples/api/journey/server.mjs
```

## How AI reads your page and acts

A plain English step is compiled once by your AI provider. MiniPerf does every action itself and saves the actions in the lock file, so replay needs no AI. Set the provider with `miniperf ai use`, or let MiniPerf ask you the first time on a terminal. See [choose a provider](choose-provider.md#set-your-ai-provider-once).

### When compile needs the page

Some sentences can be compiled from their words alone. The others need to see the page. For those, MiniPerf opens a browser, runs the steps before the sentence, and lets the AI look and act. The steps really happen there, for example an order. Use a test system with test data.

### What you are asked on a terminal

For example, save this as `notes.yaml` and change the address.

<!-- file: notes.yaml -->
```yaml
version: 1
baseURL: http://127.0.0.1:3000
scenarios:
  notes:
    browser: chrome
    steps:
      - go: /
      - Delete the Milk note
```

```sh
miniperf run notes.yaml
```

`run` and `compile` first compile what the words allow. If a line is left, they ask once before a browser opens:

```text
1 step needs to see the page:
  notes.yaml:8  Delete the Milk note
MiniPerf can open http://127.0.0.1:3000/ in a browser, run the steps once, and send what the page shows, as text and if needed as a screenshot, to codex. Passwords and field values are left out.
It may also try menus and buttons to find a target; what it uses is saved and repeated on each run. The steps really happen there, for example an order.
Continue? [y/N]
```

With `n`, nothing opens and the lock stays as it was.

`run` then lists new actions. It asks `Run these actions? [y/N]` when the file has more than one user or iteration, has a duration, or the AI tried something only to find a target. New actions from a line that needed no page are asked about too. `compile` does not ask this. It writes the lock, so review the lock.

### Without a terminal

Nothing is asked. `compile` needs `--allow-generated` to open a browser. It prints one line on stderr about what it sends.

```sh
miniperf compile notes.yaml --allow-generated
```

`run` without a terminal never opens a browser to compile. It stops and names the `compile` command. In CI, commit the lock and use `miniperf run notes.yaml --frozen`.

### What the AI sees

It starts with a short first view: the page path, the title, the visible texts and the controls with their names and states. It can then ask for more:

- the DOM, whole or one part, without scripts, styles and field values
- a screenshot, of the window or the whole page, with fields and frames blacked out

A line gets at most 8 looks. A model without image support works from text only.

### What is sent and what is never sent

Sharing is on by default. While a step is compiled, the AI provider gets:

- your sentence, its guidance, short notes about earlier steps and your answers to its questions
- what the page shows: texts, control names and states, list options, and on request parts of the DOM or a screenshot
- for HTTP sentences, the answers to the reads described below

It never gets passwords, project secrets or field values. Hidden fields and the content of text areas are left out. A list shows the option marked in the page source, not your current choice. A checkbox or radio button shows whether it is checked. URLs are sent without the query and fragment.

Other text on the page is sent as it is shown, and it may hold personal data. Add `data-runtime-ai-redact` to an element to keep it out. Compile against test data.

`--no-share-page` turns all of this off (SDK: `sharePage: false`). Steps then compile from their words only, and a step that needs the page stops before any traffic. `--share-page` is still accepted and changes nothing. The MCP server and the assistant do not open a browser to compile such a step. They name the command to run.

It also gets short messages that the last action showed and that are gone again, such as "Saved".

### What the AI does

It can click, type, choose from a list, press a key, hover, drag, give a file that your sentence names, wait, check a text or the value of a field, and open a URL that your sentence names. It may open a menu or a tab to find a target. Each action is checked first and stays on the addresses your file names. What it used is saved in the lock and repeated on each run. A line may take at most 40 actions.

A sentence such as `upload avatar.png as my picture` takes the file from the project folder. It needs `--trust-tools`, as an [`upload`](https://miniperf.io/library/ref-browser.html) step does. The AI gets the name of the file, never its content.

It never sees the value of a field. MiniPerf compares it on your machine, and says that a field holds a text only when your sentence itself names that text, never for a password field or a secret. A password field cannot be checked.

An older MiniPerf refuses a lock that holds `select`, `hover`, `drag`, `upload`, `assertValue`, `switchFrame` or `dialog`.

### When it asks, or says it cannot

A sentence with two meanings is asked back on a terminal:

```text
steps[1] · "Delete the note": Which note? (question of the AI)
1) Milk
2) Bread
3) Type an answer
Choose a number or press Enter to cancel:
```

MiniPerf then prints the clearer sentence to write in the file, such as `Delete the note: Bread`. Without a terminal the step fails and lists the choices. A step that cannot be done fails with the reason and often what to write instead. A step that was only partly done fails and names what is left. None of these passes, and no lock is written.

### HTTP sentences

In an `executor: http` scenario a sentence becomes a request or a check of the answer. When it names no URL, the AI may read your project's own addresses with GET or HEAD to find the path: at most 4 reads for a line, without credentials, cookies or secret headers, with no redirects followed, and with each body redacted and cut at 32 KB. On a terminal MiniPerf asks before the first read. Without one it reads only with `--allow-generated` and prints a line. With `--no-share-page` it never reads.

Name the path, or serve an API description at `/openapi.json`. The AI reads it first and never guesses a path. A path that nothing shows is refused.

A header is sent when the sentence writes its value, as in `Get the stats with X-Shop-Region: north`. A sentence cannot set `Cookie`, `Host` or a sign-in header. A saved token is added by name.

`Sign in as tester@example.com with ${secret.PASSWORD}` sends the secret in the password field of the sign-in request. The AI and the lock hold only its name. The token of the answer serves the rest of the line and later sentences.

A sentence can use what it just created: `Create an order for product 1, quantity 2, then read it back and check that it is pending`. A value from an answer goes only to the address it came from.

A line that sends one request twice with the same idempotency key is checked with the statuses that the description names for a new and a repeated request. A line that says to wait, poll or keep checking reads the state again every second until the checks of the line hold, at most 25 times and not past the end of a load run's `hold-for`. `should fail` is checked with the 4xx status that the description names. A GraphQL query counts as a read, a mutation does not.

A sentence that checks something needs a check of the answer. One that sends a value or a method you did not write asks first on a terminal and needs `--allow-generated` without one.

### Replay

`miniperf run FILE --frozen` replays the lock without AI. The exception is a step that asks during the run, such as `mode: runtime`, or a check saved as `runtime: assert`. See [decide from each screen](#decide-from-each-users-current-screen).

## Resolve a known selector locally

The [reservation flow](../../examples/api/journey/reserve.yaml) contains this instruction. Quotes keep YAML from treating the CSS ID as a comment.

```yaml
# Compile this selector once and review the resulting click.
- id: submit
  ai: "Click CSS #reserve"
```

The [reader scenario](../../examples/api/journey/guidance.yaml) calls the flow as `first`. Target the expanded ID to try the compiler without writing a lock. Then compile the complete scenario.

The file [`guidance.yaml`](../../examples/api/journey/guidance.yaml):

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
miniperf compile examples/api/journey/guidance.yaml --preview --step first.submit
miniperf compile examples/api/journey/guidance.yaml --progress
miniperf compile examples/api/journey/guidance.yaml --frozen
```

The flow contains a plain sentence, so the first compile needs an AI provider. Without one it stops with `needs an AI provider to compile` and names the ways to set one. The preview covers the opening navigation and click. The full compile adds the status assertion. The last command checks the saved lock without a provider and without sending traffic.

If a provider is needed for an uncached instruction, offline preview stops. Use `--until first.submit` to rebuild a changed prerequisite and its click. Use `--changed` to finish affected steps, then check the complete lock with `--frozen` before replay.

## Resolve a button from the page

The [live example](../../examples/api/journey/live.yaml) uses `ai: Click Reserve book`. The library has one visible button with that accessible name.

**A browser pass executes the journey.** `--live` forces it. Without `--live`, compile opens a browser only for a line that needs the page, as described [above](#how-ai-reads-your-page-and-acts). The first command clicks the button. The second opens another session and repeats the reservation. Use this pattern on a disposable fixture.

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
miniperf compile examples/api/journey/live.yaml --live --progress
miniperf run examples/api/journey/live.yaml --frozen --json
```

Pause between commands to check `examples/api/journey/live.lock.yaml` for `role: button` and `name: Reserve book`. The first compile needs an AI provider to read the sentence. The replay needs none. Expect one completed iteration with zero failures on replay.

For a deliberately ambiguous page, try the [two-edition example](../../examples/api/journey/choose.yaml). Use `miniperf compile examples/api/journey/choose.yaml --live --ask` in a terminal and select the hardcover edition. The final assertion checks that your choice produced **Hardcover**.

## Read a lock file

`miniperf compile` writes the chosen actions to `NAME.lock.yaml` beside your project. This excerpt comes from the [first browser journey](https://miniperf.io/library/guide-start.html). The source and dependency hashes detect edits. After a change, compile and review again.

```yaml
# part of a file
# Reviewed reservation actions. Match the source hash to the compiled project.
scenarios:
  reserve:
    sourceHash: sha256:9b92134fe531c3afed3ffa9a2b4bbfac6732722eb4e2daffe90485c6d9d39855
    steps:
      - id: reserve
        sourceHash: sha256:93d100731eed1277a631e0f45a9a244f136fab8ce533f6a6e6f0c563484761f5
        provider: native
        outputHash: sha256:e8c7bbee5bb09e9768e65548418449a971bf94c8f011ec04e3327521e659e71d
        actions:
          - click:
              css: "#reserve"
    dependencyHashes:
      "@tool/catalog": 7b4cdeeea73ce1179e635013212b483fb94bbd1152a2f38f41a33a9e133e2173
      catalog.mjs: bbcbc71602297d76839de58c7a9b37c3547ba06875a95b22c69dbafe371dcc28
      lookup.yaml: 7ea3003dd7d76a00819343e686ffc4d0e2267072d2e25003a1db05c7017f806d
```

## Keep the reviewed actions in YAML

Use an inline `compiled` list when a reviewer should see every action next to the intent. The [reviewed form](../../examples/api/journey/reviewed-form.yaml) opens the page, waits for a clickable button, presses Enter and checks two labels.

The file [`reviewed-form.yaml`](../../examples/api/journey/reviewed-form.yaml):

<!-- file: examples/api/journey/reviewed-form.yaml -->
```yaml
# Replay a keyboard reservation from reviewed actions
# The receipt list opens /record, waits up to five seconds for a clickable button
# and sends Enter. The wait and press each fall back from the reserve-book ID to
# #reserve.
version: 1
scenarios:
  reserve:
    steps:
      - id: receipt
        ai:
          instruction: Open the book, reserve it with Enter and confirm the status
          compiled:
            - go: http://127.0.0.1:41417/record
            - wait:
                locators:
                  - {by: id, value: reserve-book}
                  - {by: css, value: '#reserve'}
                condition: clickable
                timeout: 5s
            - press:
                locators:
                  - {by: id, value: reserve-book}
                  - {by: css, value: '#reserve'}
                key: Enter
            - assertText:
                locators:
                  - {by: id, value: status}
                  - {by: css, value: output}
                expected: Reserved
            - assertText: {css: '#reserve', expected: Reserve book}
```

```sh
miniperf compile examples/api/journey/reviewed-form.yaml --json
miniperf run examples/api/journey/reviewed-form.yaml --frozen --json
```

Expect five steps and one successful iteration. Inspect the wait and key press. The first locator deliberately misses. The second matches `#reserve`. The fallback helps find the target. An unsuccessful key press stops the test so the runner cannot submit twice through the second locator.

## Generate a fresh sequence for each run

The [compile-on-run scenario](../../examples/api/journey/compile-on-run.yaml) constrains the response to an ordered sequence.

```yaml
# Resolve the whole ordered action list again at launch.
- id: receipt
  ai:
    mode: compile-on-run
    action: [click, assertText, assertText]
    instruction: Reserve a book and check the reservation status and button label
    directives: [Check both controls]
```

Install the matching MiniPerf package locally for JavaScript imports. Review the [SDK compiler callback](../../examples/api/journey/compile-on-run.mjs) before executing it. This example allows immediate execution of the fixed actions returned by the callback. It needs no model key.

```sh
node examples/api/journey/compile-on-run.mjs
```

The two lines should show `calls` increasing from 1 to 2 with `failed` at 0. MiniPerf checks the action count, order and kinds before executing the group. The compiler runs before virtual users start. A different compiler could choose different targets or expected text, so grant permission to execute generated actions only to a compiler you trust.

## Decide from each user’s current screen

The [forest cover check](../../examples/api/journey/forest.yaml) needs current pixels. It uses `mode: runtime` and defaults to an assertion. Use an image-capable agent signed in on your PATH. This command sends masked browser evidence to the selected evaluator and may incur provider charges.

The file [`forest.yaml`](../../examples/api/journey/forest.yaml):

<!-- file: examples/api/journey/forest.yaml -->
```yaml
# Check the artwork on a book cover
# Chrome opens the local /forest page. The folded YAML text forms a single runtime
# instruction. With no action specified, the evaluator checks the page.
version: 1
browser: {name: chrome}
scenarios:
  library:
    steps:
      - go: http://127.0.0.1:41417/forest
      - ai:
          mode: runtime
          instruction: >-
            Ensure page shows a picture of a
            book with a forest cover
```

```sh
miniperf run examples/api/journey/forest.yaml --progress
```

Look for the runtime receipt. To combine both phases, use the [reservation and cover journey](../../examples/api/journey/forest-agent.yaml). Compile with `--compile-provider codex`, check the reservation action and the `runtime: assert` marker, then replay with `--frozen`. The action stays fixed while the cover gets a fresh verdict.

Stop the library server with Ctrl+C when finished.
