# Import written test steps
<!-- navigation {"group":"ai"} -->

Import a numbered outline, check which lines produced steps and remove sensitive inputs before compiling.

## Instructions that mention sensitive fields

MiniPerf checks each AI instruction together with its directives, exactly as a compile provider or runtime evaluator would receive them. If that text mentions a password, passphrase, passcode, PIN, OTP, token, secret, credential, API key, private key, access key, cookie, session ID or authorization, every sentence must use one of these forms. Anything else fails before MiniPerf contacts a provider.

`Bearer` and `Basic` trigger the same rule only when they read as an authorization scheme. That means they sit within two words of `auth`, `authentication`, `authorization` or `header`, or come before a credential-shaped token. Such a token is a secret reference, a JWT, at least 24 characters long, at least six characters with a digit, `_`, `+`, `/` or `=`, or has two or more lowercase-to-uppercase changes. Steps such as `Click the Basic plan` or `Select Basic shipping` keep free wording.

Page text that goes to a provider, and the question of an `If`, `While` or `Switch` with its case names, follow a stricter rule for the same two words. MiniPerf skips punctuation and the words `token`, `authentication`, `authorization`, `auth`, `scheme` and `of`, then checks the next word. After `Basic`, it also skips `is`, `user`, `username`, `login`, `header`, `credential`, `key` and `value`, as it does once it has skipped a first word after `Bearer`. After `Basic`, or after a skipped word, the next word must be a plain word of up to 20 letters in one letter case, or a small number or price, as in `Is the Basic plan selected?` or `Uses a Bearer token.` Directly after `Bearer`, only `bond` or `share` may follow. Anything else counts as a login header and is refused. Page text, evidence and tool output that hold a JSON web token, a private key or an `AKIA`, `gh*_` or `sk-` key are refused too.

The sentence forms apply to instructions and directives. Literal values in `ai.formInputs`, synthetic form data and [flow arguments](#write-the-input) are data, so ordinary text such as `Cookie jar`, `Company secretary`, `Secretary: Jane` or `plan=Basic plan` is fine. MiniPerf rejects these literal credentials in all of them:

- A key that contains a sensitive term, followed by `=`, `:` or `is` and a value. Examples are `access_token=`, `DB_PASSWORD=`, `"password":`, `X-Api-Key:`, `sid=` and `my password is`.
- `Bearer` followed by any word, or `Basic` used as an authorization scheme.
- Private key headers and `AKIA`, `gh*_` and `sk-` keys.
- URL user information, queries and fragments, including `//user@host`, `?key=value`, `#key=value` and `/path#fragment`. A bare `#id` stays a selector.

Typed values also reject sensitive target IDs.

| Form | Example |
| --- | --- |
| Type a named secret | `Type ${secret.PASSWORD} into the password field` (also `enter`, and `in`) |
| Fill with a named secret | `Fill #password with ${secret.PASSWORD}` |
| Click | `Click #signin`, `Click css .primary`, `Click button "Sign in"`, `Click link "Reset password"`, `Click "Forgot password"`, `Click the "Forgot password" button`, `Click the password reset link`, `Click Submit` |
| Check text | `Assert text "Password updated"`, `Verify that the text "Saved" is visible` |
| Wait | `Wait for #token-list to be visible within 10s` |
| Navigate | `Open https://example.test/account` (also `Visit`, `Go to`, `Navigate to`) |
| Sign in in your own words | `user mira, password ${secret.PASSWORD}, sign me in`. After the reference only plain words may follow |
| Message about a password | `make sure an error about the wrong password appears` |
| Page about a password | `go to the forgotten password page` |
| Choose cookies | `Reject all cookies` |

- A field is `#id`, `.class`, `css #id`, or up to four words followed by `field` or `input`. The words contain only letters and hyphens. Use a selector for a label that contains words such as `verify`, `type` or `click`.
- A quoted click label (`Click "Label"`, `Click button "Label"`, `Click link "Label"`, `Click the "Label" button` or `link`) may contain any text, including sensitive words, because it names a click target and is never typed. A secret reference inside the quotes, or any value after the closing quote, is rejected. Escape an inner quote as `\"`.
- A click label without quotes is a single word, or up to four words followed by `button`, `link`, `field` or `input`.
- A value for a sensitive field must be `${secret.NAME}`. Quotes around the reference are optional. MiniPerf types a secret into one-line fields only, never into a text such as a review or a message.
- Join sentences with a space, a new line, `.`, `,`, `;`, `and` or `then`. Directives follow the same rules, so remove general advice such as `Prefer accessible names` from these steps.
- Quoted labels and text are sent to the provider as written. Never put a credential in them.

To fix a rejected step, split it into supported sentences or write explicit YAML actions such as `type`, which need no model. Instructions that mention none of these terms keep their free wording.

## Import indented AI instructions

Start with [the library instructions](../../examples/api/journey/reserve.txt). The first visit clicks by CSS. The second uses the button name. Start `node examples/api/journey/server.mjs` in one terminal. From the checkout root in a second terminal, create a new draft and check the plan.

```sh
miniperf project import-ai examples/api/journey/reserve.txt --output reserve.yaml --json
miniperf plan reserve.yaml
```

Open `reserve.yaml` and review the target, modes and loop count. The importer creates scenario `main` without browsing, reading dependencies or contacting a model. An existing output file stays untouched. Expect three action steps across both branches. Compile and replay the reviewed example with Chrome.

```sh
miniperf compile reserve.yaml
miniperf run reserve.yaml --frozen --json
```

One completed iteration includes two visits. Stop the fixture with Ctrl+C. Keep the draft and `reserve.lock.yaml` together if you want to replay them.

### Write the input

Use a regular UTF-8 file up to 1 MiB. Keep credentials outside the file. The draft preserves authored text, including any sensitive values you enter.

- Start a transaction with `# Name`. Line numbers such as `1.`, `2)` and `Step 3:` are optional. Indent with two spaces or one tab per level, up to four levels.
- Put a child below `Repeat 2 times:`, or on the same line after a space. Pair `If loop.first:` with an optional `Otherwise:` or `Else:` at the same depth. Use a native boolean expression for plain `If`. With AI controls, explicitly prefix a free-form question with `@runtime`. The importer preserves both paths offline. A misplaced child fails with a source line number.
- Prefix a `Use` line with `@onrun` to compile the flow on every run. Other lines do not accept it.
- Prefix an action with `@compiled` or `@runtime`. Runtime instructions beginning with Assert, Check or Verify become assertions. Click, Select, Tap and Scroll become runtime actions. Write runtime reads and typed input directly in YAML. Check provider permissions before executing a runtime draft.
- A line ending in a colon with indented lines below it opens a JavaScript block, unless it is an `If`, `Otherwise`, `Else` or `Repeat N times` header. This includes `JavaScript:`, `For each row:`, `While the Next button is enabled:` and `Add every product to the cart:`, as in the MaxoPerf console. The header and its indented lines become one instruction with `action: [scriptEval]`. Body lines take no modes or pins. See [compile a JavaScript block](#compile-a-javascript-block).
- Use `Use Login with PASSWORD=secret:READER` for a named flow. Place the matching file under `flows/` beside the generated YAML before planning. The import does not fetch a workspace library.
- Flow arguments reject [literal credentials](#instructions-that-mention-sensitive-fields). `${secret.NAME}`, alone or after `Bearer` or `Basic`, is allowed. The argument name counts as context, so `auth="Basic value"` fails. Sensitive argument names need `secret:NAME`. A flow name cannot contain `=` or `:`, so write arguments after `with`.

For example, the following block becomes an [AI condition](https://miniperf.io/library/ref-journey.html#ai-flow-control) with a static question and two authored children. Select runtime mode on the If row when importing structured editor lines. Review the generated actions and evidence permissions before running.

```text
@runtime If the cookie banner is visible:
  Click accept
Otherwise:
  Click continue
```

### Compile a JavaScript block

Use a script when a rule needs logic that native steps cannot express. Only a step that asks for `action: [scriptEval]` can receive generated JavaScript. Any other instruction rejects a script from the provider.

```yaml
- ai:
    instruction: |-
      JavaScript block:
      For each row:
        Click its Add button
    action: [scriptEval]
```

The compiler writes one `scriptEval` with literal source and a `vars` mapping, using **journey-lock 1.3.0**. The script can read or write only journey variables that the instruction names. It cannot use AI tools or runtime mode. Read the code in the lock before you run it. Running it requires `--trust-tools`. `compile --live` rejects these blocks because it would run code that nobody has reviewed, so compile such a journey without `--live`. Automatic browser passes fall back to offline with a warning. If other steps need the live pass, replace the block with the `scriptEval` step you reviewed. A replay with `--frozen` uses the reviewed code without a provider. The MaxoPerf managed runner rejects projects that require the browser script permission.

### Fixed pauses

Instructions such as `Wait 5 seconds`, `Pause 1.5 seconds`, `Please wait for two seconds.` or `Sleep 1 minute` compile to `pauseFor`. Like every sentence, they need an AI provider to compile. Write `pauseFor: 5s` as a step to skip the provider. For other wording that says wait, pause or sleep and states the time, the provider may return one pause of that length. A provider cannot add a pause nobody asked for or change a stated timeout. To wait for an element, describe its state, for example `Wait up to 45 seconds for the results`.

### Map source lines in an editor

```js
import { importAIInstructions } from '@maxoperf/miniperf';

const { yaml, lines } = importAIInstructions('Repeat 2 times: Click #reserve');
console.log(lines.map(item => item.line)); // [1, 1]
```

The SDK returns YAML in memory. The CLI writes YAML to a new file and returns only the line map with `--json`. A block and an inline action can share a line number. Transaction headings and Else separators have no independent step ID. IDs use the text and occurrence number, so renumbering or inserting unrelated lines preserves them. Review identical lines if you insert a duplicate. This imports plain text. Existing MaxoPerf pins, compilation answers, line IDs and manual edits require separate migration.

### Import structured editor rows

When you have the original editor rows, pass one scenario at a time to `importAIEditorLines`. Run [the editor example](../../examples/api/journey/editor.mjs) with `node examples/api/journey/editor.mjs`. It maps the third input row to its YAML position without starting a browser. The example is an editor fragment. Add navigation before running any browser actions.

```js
import { importAIEditorLines } from '@maxoperf/miniperf';

const draft = importAIEditorLines([{
  lineId: 'pick',
  text: 'Click Reserve',
  executionMode: 'compiled',
  guidance: ['Use the catalog'],
  pin: [{ by: 'id', value: 'reserve' }],
}]);
console.log(draft.lines); // [{ line: 1, id: 'pick' }]
```

Supply one expanded row per header or action. Put the transaction name, nesting depth and execution mode in `transaction`, `depth` and `executionMode`. Use unique IDs with up to 64 letters, digits, underscores or hyphens. An `executionMode` of `onrun` is accepted on `Use` rows only, and `auto` keeps the flow or project default. The output scenario is named `main`. Keep your scenario ID and source revision alongside the draft. The `lines` array maps one-based input positions to YAML step IDs. The `separators` array maps each Else or Otherwise row to the ID of its parent If. Save both maps before editing.

Guidance becomes step directives. A reviewed pin on a Click instruction becomes a compiled action and takes precedence over the text. In runtime mode that action stays inactive. Inspect the locators and mode before compiling. Other pins, skipped rows, resets, open flow edits, saved answers and unknown metadata stop the import. Keep the original revision for those cases. An imported draft has no compilation history or reviewed lock.

[Intent YAML reference](https://miniperf.io/library/ref-intent.html) · [Back to the learning paths](../../docs/journeys.md#choose-a-learning-path)
