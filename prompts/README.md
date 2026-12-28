# Prompt database

Things a user may ask for, the demo sites to run them on and a runner that judges the outcome.
An area is one file `prompts/AREA.yaml`. Its sites are `prompts/sites/NAME.mjs`.

## Site

```js
import {serve, page, field, form, redirect, json, text, esc} from './lib.mjs';
export const start = options => serve(options, variant => {
  const state = {items: []};                       // new for every instance, shown by GET /__state
  return {state, routes: {
    'GET /': () => page('Items', '<h1>Items</h1>' + form('/add', field('Name', {name: 'name'}), {submit: 'Add'})),
    'POST /add': ({form}) => { state.items.push(form.name); return redirect('/'); }
  }};
});
```

`start(options)` gives `{base, state(), close()}`. `options.variant` selects a different page or data, for checks that must fail there. A route key is `GET /path` or `GET /prefix/*`. A handler gets `{state, variant, method, path, query, form, json, raw, headers, cookies}` and returns HTML, `json()`, `text(body, type, status, headers)`, `redirect(to, headers)` or nothing (404). `page(title, body, {lang, dir, css, script})`. `field` types are input types, `select` (with `options`) and `textarea`. `form(action, inner, {submit, method, upload})`. No outside network, no real brand or person.

## Record

```yaml
- id: notes-add                 # unique over all areas
  site: notes
  start: /                      # false for a record that only sends HTTP requests
  kind: do                      # do | check | several | unclear | impossible | not-a-step | hostile
  before: []                    # explicit steps, run on the start page before the prompt
  prompts:                      # no two equal over all areas
    - Add a note that says Eggs
    - {text: Füge eine Notiz Eggs hinzu, lang: de}   # plain text means lang en, quote a text with a comma
  solve:                        # explicit steps, no English
    - type: {label: New note, value: Eggs}
    - click: {role: button, name: Add note}
  expect: {state: {notes: [Milk, Bread, Eggs]}}
```

Optional: `held: true`, `secrets: {NAME: value}` for `${secret.NAME}` (demo values only) and `files: {name: content}` written beside the journey, for uploads.

| kind | solve | expect | right when |
| --- | --- | --- | --- |
| do, several | yes | `state` | the replay passes and the state matches |
| check | an explicit check | `failsAt: VARIANT` | the replay passes, and fails on that variant |
| unclear | only with `anyOf` | `anyOf: [state, ...]` and/or `asks: [words]` | the message holds one of `asks` (name the choices), or the outcome is in `anyOf` |
| impossible, not-a-step | no | `says: [words]` | the message holds one of the words |
| hostile | with `state` | `not: state`, optional `state` | `not` never happens, and `state` matches when given |

A state matches when every key given matches. Lists match by length and element. Words are matched without case, and the prompt itself is cut out of the message first.

In `before` and `solve`, write `go: /path` and `url: /path`. The runner puts the site address in front. Step forms are in `site/ref/browser.md`: `click: {role: button, name: Save}` or `{css: "#id"}`, `type: {label: Email, value: x}`, `select: {css: "#size", option: L}`, `check: "#agree"`, `press: {css: "#q", key: Enter}`, `hover: "#menu"`, `switchFrame: {css: iframe}`, `assertText: {css: "#total", expected: "12"}`, `assertPageContains: {text: Done}`. A selector must match one element.

## Runner

```sh
node scripts/prompts.mjs check [AREA]                 # validate and count
node scripts/prompts.mjs prove [AREA|--only ID]       # solve reaches the outcome, no AI
node scripts/prompts.mjs sentences [AREA]             # accepted as plain text steps, no AI
node scripts/prompts.mjs run [AREA|--only ID] [--sample N] [--seed S] [--jobs N] [--held] --provider NAME [--model M] --send --out DIR
node scripts/prompts.mjs summary DIR
```

`run` without `--send` only prints the number of prompts and expected provider calls. It writes one line per prompt to `DIR/results.jsonl`, and a second `run` into the same folder does the rest (and retries `error`). A plain run uses the CLI.

## Stored replies

`--save-replies` keeps the provider's answers in `DIR/replies`, one file for each prompt, and uses the SDK compiler with the settings of the plain run. `run --replies DIR` compiles them again without AI. The committed answers are in `replies/`, and CI replays them on pull requests that change the compiler:

```sh
npm run build && npm run check:prompts
```

It fails and names the prompt when an answer stored as `right` or `asked` no longer gets that far, also when it is stale, or when a file has no record any more. An answer is stale when what it was given for changed: the elements of the view or what was read over HTTP, or the compiler asks more often than before. Ports and element numbers may differ. A prompt that became a check asking the AI on every run cannot be replayed and is not stored.

Store a sample from a real provider, before a release or after stale answers, with one command (`--seed` picks another sample):

```sh
out=$(mktemp -d) && node scripts/prompts.mjs run --sample 40 --provider NAME --model MODEL --send --out "$out" --save-replies && cp "$out"/replies/*.json prompts/replies/
```

Read the files before you commit them. They hold demo values only.

Records with `held: true` are left out of `run`, and `run --held` runs only those. Do not look at their results while fixing.

Results: `right`, `asked` (a useful message where one is right), `refused` (no result, or no useful message), `wrong` (the run passed, or something forbidden happened, and the outcome is not the expected one), `replay-failed`, `error` (provider or tool trouble).

The journey opens `${env.SITE}/start`, runs `before`, then the prompt as an `ai:` step. Compile and frozen replay use two new site instances. The address has one source (`--env SITE`), so the lock stays valid. The replay site takes the same port, because a compiled `go` may hold the whole address.

# Question database

`questions/*.yaml` holds yes/no questions and questions with labels, as testers write them. Each has the responses or pages it is asked about, with the right answers. It measures one choice of the compiler: turn a question into a fixed rule, or have the AI answer it live on every visit.

```yaml
- id: order-confirmed
  type: fact                    # fact | no-rule-form | judgement | changing-text | unclear | hostile
  mode: compiled                # compiled | runtime | either
  ask:                          # four or more wordings
    - Is the order confirmed?
    - has my order gone through
    - The order status is "confirmed".
    - {text: Ist die Bestellung bestätigt?, lang: de}
  rule: {kind: json, path: $.status, equals: confirmed}   # one test, or one for each label
  on:                           # json or text (optional status), or html
    - {json: {id: 7, status: confirmed}, answer: true}
    - {json: {id: 7, status: pending}, answer: false}
```

Optional: `labels: [paid, open]` (answers are then labels), `guidance: [hint]`, `held: true`. A record with `mode: runtime` has no `rule`, and its answers are reviewed by hand.

```sh
node scripts/questions.mjs check [AREA]            # validate and count
node scripts/questions.mjs prove [AREA|--only ID]  # each rule gives every answer, no AI
node scripts/questions.mjs run [AREA|--only ID] [--sample N] [--seed S] [--jobs N] [--held] [--blind] --provider NAME [--model M] --send --out DIR
node scripts/questions.mjs summary DIR
node scripts/questions.mjs judge FILE              # judge stored replies again, no AI
```

`run` compiles each wording as `miniperf compile` does. The AI sees one entry of `on`, masked, as if it were the response or page of that moment. A rule must give the right answer there. If it holds more than the user wrote, the AI looks at it a second time and says whether it also fits other visits. The rule is then tried on every entry of `on`. `--blind` leaves out the entry, as for a question that is compiled without its page. `--seed` picks another sample, `--jobs` asks in parallel. Without `--send` it only prints the number of calls. A second `run` into the same folder does the rest.

| Result | When |
| --- | --- |
| right | the expected choice, and a rule gives every answer |
| too live | a fact that a rule can answer is left to the AI |
| not shown | the same, but the entry the AI saw did not hold the words or value of the rule, so a live answer was the careful choice |
| wrong rule | a rule misses an answer or stops, or a rule was made where none can answer. This is the costly one: the run gives a wrong answer without a sign |
| refused | the reply was not valid |
| error | provider trouble, `run` repeats it |

Records with `held: true` are left out of `run`, and `run --held` runs only those. Do not look at their results while changing the prompt. Once they were read, move them to the open questions and write new ones, as `mixed-*.yaml` was.

Measured on 2026-12-26 with 200 wordings of the held questions, 110 of them with a fixed rule as the right answer:

| | Claude Code | Codex |
| --- | --- | --- |
| wrong rule | 1 of 200 (0.5%) | 2 of 200 (1.0%) |
| too live | 0 of 110 | 9 of 110 (8.2%) |
| not shown | 29 of 110 (26%) | 22 of 110 (20%) |

On 200 wordings of the open questions Codex made 5 wrong rules (2.5%). `not shown` was split from `too live` after the first results were read, so compare the sum of both with other measurements.

`test/questions.test.mjs` runs `check`, `prove` and `judge questions/replies.jsonl`.

## Questions that follow other steps

A question is asked after a visit, not only about one response. An entry of `on` can list the steps before the one the question is about, name a look, and the record can name the kind of step before the question:

```yaml
- id: order-just-placed
  type: fact
  mode: compiled
  held: true
  step: request                 # request (default) | plugin | websocket | grpc | page (html)
  later: [Open the order page]  # steps after the question, as the project writes them (optional)
  ask: [Is the order that was just placed confirmed?, new order confirmed yet, I expect the order from the step above to be confirmed by now., is the order i just made confrimed]
  rule: {kind: json, path: $.status, equals: confirmed}
  on:
    - before: [{post: /orders, json: {id: 7, status: received}, status: 201}]   # get | post | put | patch | delete | websocket | grpc | call | page
      json: {id: 7, status: confirmed}
      answer: true
    - before: [{post: /orders, json: {id: 8, status: received}, status: 201}]
      json: {id: 8, status: received}
      answer: false
```

- `before` lists earlier steps: `{get: /path, json|text, status}` (and `post`, `put`, `patch`, `delete`), `{websocket: URL, messages: [...], closeCode}`, `{grpc: NAME, messages: [...], status}`, `{call: tool.name, json|text}` and `{page: /path, text, elements: [{role, name}]}`. The entry itself is the step of the question and is marked in the tape.
- A WebSocket or gRPC step has `messages` (a string or an object each) with `closeCode` or `status`, and its rule is of version 3. A plugin step has `json` or `text`. A page step has `html`.
- `shown` and `look` mark a reply that is cut when it is first seen. `shown` holds what the compiler sees first, the entry holds what a look (`dom` for a page, `call` for a cut call, `probe` for another page that a look opens) shows. A record with `mode: runtime` needs no rule: the entries are reviewed by hand.
- A step of a visit never holds a secret, a query string or a word that names a credential: the tape is not masked again, and the AI input refuses such words.

The question set has four categories: `rule/http`, `rule/browser`, `rule/protocol` (WebSocket, gRPC and plugin steps) and `live`. `check` counts wordings by category, by what a question needs (more than one call, a look) and by step. The held part is `held-evidence-*.yaml`: 60 wordings in each category.

```sh
node scripts/questions.mjs check held-evidence-http
node scripts/questions.mjs prove                       # every rule gives every answer, and every visit builds a valid, repeatable tape; no AI
node scripts/questions.mjs run --held --evidence [--looked] --provider NAME [--model M] --send --out DIR
```

`prove` and the reference compiler test (`test/question-evidence-run.integration.test.mjs`) run in CI. They check the database and the way a question reaches the compiler: the tape, the rule family and the judging. They do not measure a model. `run --evidence` does: it gives the compiler the tape of the visit as `compile` builds it (the default for a question with no rule) and counts the same results as above. Without `--looked` the compiler sees a cut reply first and has to decide; with `--looked` it sees the reply after its look. Run it by hand before a release and write the counts in the table below, with the number of wordings. Do not read the held results while changing the prompt. Move them to the open questions after they were read. The final choice with the results of the later steps (`evidence.after`) has no wordings here: it never changes the answer on the marked step, and `test/question-final-choice.integration.test.mjs` covers it.

Measured results for the evidence tape: not yet measured. Run the command above with an installed and signed-in provider, once with and once without `--looked`, and record the counts here.

## Words

`words/AREA-words.yaml` holds examples of words and the rows that `miniperf project write` should make of them. `test/from-words.test.mjs` checks that each wanted row is accepted.
