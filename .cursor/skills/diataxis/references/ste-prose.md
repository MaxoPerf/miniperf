# ASD-STE100 Simplified Technical English Prose Rules

Apply these plain-English writing rules to English documentation so every sentence has one clear meaning.

**Scope note:** This file summarizes the public writing principles of ASD-STE100 Simplified Technical English ([asd-ste100.org](https://www.asd-ste100.org/)). It does not include the official ASD-STE100 controlled dictionary, so output is **STE-style**, not certified STE. Respect explicit repository style guides when they conflict with a rule here. For non-English documentation, apply only the language-neutral clarity rules (one idea per sentence, consistent terms, explicit conditions, preserved precision) and skip English-only grammar rules.

## Strictness by Diátaxis Mode

Calibrate enforcement to the documentation mode so clarity supports rather than flattens the mode's purpose:

- **Strict** — How-to guides, Reference pages, Tutorial action steps, warnings, cautions, and error messages. Apply every structural rule as a firm target.
- **Light** — Explanation prose, Tutorial framing and observations, and landing-page overviews. Enforce one idea per sentence, consistent terms, plain words, and active voice when the actor matters, while keeping natural reflective cadence and comparisons.

## Structural Rules

| Rule | Target Pattern | Avoid |
| --- | --- | --- |
| **Sentence length** | ≤ 20 words for instructions; ≤ 25 words for descriptions. Express one main idea per sentence. | Multi-clause sentences stacking conditions, causes, and exceptions together. |
| **Direct imperatives** | Write instructions as direct commands: `"Disconnect the power."` Put conditions first: `"If port 8000 is busy, pass --port."` | `"The power should be disconnected."` |
| **Active voice** | Name who acts: `"The server rejects expired tokens."` Reserve passive voice for descriptions only when the actor is unknown or irrelevant. | Passive voice in instructions or when the acting component matters. |
| **Simple verb tenses** | Use imperative, infinitive, simple present, simple past, simple future, and past participles as adjectives: `"We received the response."` | Present/past perfect stacks (`"We have been receiving..."`). |
| **Finite clauses over `-ing` verbs** | `"Before you edit the file, back it up."` Keep `-ing` only inside fixed technical nouns (`"logging driver"`, `"routing table"`). | `"Before editing the file..."` |
| **Single-word verbs** | Use direct verbs: `"Inspect the filter."` `"Start the worker."` | Nominalizations (`"Perform an inspection of..."`) and phrasal verbs (`"Spin up"`, `"Tear down"`). |
| **Explicit grammar** | Keep subjects, verbs, and articles: `"Make sure the socket is closed."` Split semicolon-joined clauses into two sentences. | Telegraphic drops (`"Ensure socket closed."`) and semicolons. |
| **Short noun clusters** | Keep noun strings to 3 words or fewer; use prepositions to show relationships: `"the retry timeout for the HTTP client"`. | `"the HTTP client connection retry timeout limit"` |
| **Paragraphs and lists** | Keep one topic per paragraph (≤ 6 sentences). Use a list for 3 or more steps, items, or conditions. | Long prose blocks hiding sequential steps or conditions. |
| **Warnings and cautions** | State the command or condition first, then the consequence: `"Stop the worker before you delete the queue file. Deleting it while the worker runs loses queued jobs."` | Burying the dangerous action at the end of a long warning. |

## Lexical Rules

- **One term per concept:** use the same word every time for the same object or action. Keep `"check"` throughout rather than rotating `"check"`, `"verify"`, and `"confirm"` for the same step.
- **One part of speech per word:** assign each word one grammatical role in a document (`"Apply oil to the valve"` rather than `"Oil the valve"`).
- **Common, concrete words:** prefer `"before"` over `"prior to"`, `"use"` over `"utilize"`, `"start"` over `"initiate"`, `"end"` over `"terminate"` (unless `"terminate"` is the exact API/OS term).
- **Necessary technical terms:** keep exact domain terms and product names; define unfamiliar terms once or link to a reference/glossary.
- **Consistent spelling:** match the repository's existing English variety; default to American English when none is established.

## Preservation and Conflict Rules

1. **Preserve technical artifacts unchanged:** keep code blocks, CLI commands, flags, identifiers, file paths, config keys, API names, error strings, tables, and direct quotations exact.
2. **Certainty wins over tense:** preserve modal hedges and uncertainty (`"may fail"`, `"can time out"`, `"might have expired"` stay hedged—never tighten `"may fail"` into `"fails"`).
3. **Precision wins over word count:** if splitting or shortening a sentence would drop a required condition, boundary, or exception, keep the accurate text and note why if needed.
4. **Stop when clear:** the goal is one unambiguous meaning, not minimal word count. Leave sentences that are already clear and rule-compliant unchanged.
