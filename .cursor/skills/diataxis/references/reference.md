# Reference Documentation Guide

**Compass:** Cognition + Application (work). **Form:** *technical description* / *map*.

Reference provides accurate, complete, neutral facts about the machinery that a practitioner **consults** while working. Like a map or a food label, it gives truth and certainty with zero distraction.

## Core Principles

1. **Describe and only describe.** State objective facts about the product: what each item is, its exact signature or schema, inputs, types, defaults, return values, limits, error conditions, and constraints.
2. **Mirror the architecture of the machinery.** Match the documentation structure to the product's actual layout (package → module → class → method; CLI command → subcommand → flags; config hierarchy). Mirroring exposes undocumented surfaces immediately.
3. **Use one consistent structural pattern.** Document every sibling item with the same heading order, field names, and table columns so readers locate facts predictably. Example order for a function or endpoint:
   1. One-sentence summary
   2. Signature / syntax
   3. Parameters or fields (name, type, required/optional, default, constraints)
   4. Return value or response shape
   5. Errors / exceptions / exit codes
   6. Minimal usage example
   7. Operational notes and warnings
4. **Keep tone austere and authoritative.** Write declaratively and without ambiguity, enthusiasm, or speculation. State hard rules as direct warnings ("You must set X before Y. Never apply B unless C.").
5. **Aim for completeness and source sync.** Cover every public option, parameter, default, and constraint verified from the implementation. When the project already uses an auto-generator (Sphinx autodoc, TypeDoc, OpenAPI, rustdoc, Go doc), integrate with or update its source docstrings rather than maintaining a diverging manual copy.
6. **Provide succinct usage examples.** Include short, concrete examples that illustrate syntax and valid input without turning into step-by-step guides or conceptual commentary.
7. **Link out for workflows and rationale.** Link to How-to guides for task sequences and to Explanation for design decisions.

## Voice and Language Patterns

| Intent | Pattern |
| --- | --- |
| Factual statement | `<Setting> defaults to <value>. It is defined in <file>.` |
| Enumeration | `Sub-commands: <a, b, c>.` |
| Operational warning | `You must use A. Never apply B unless C.` |
| Cross-link | `To configure <goal>, see [How to <X>](...). For design details, see [About <Y>](...).` |

## Reference vs. Explanation

Both convey theoretical knowledge (cognition). Separate them with one test:

> **Work vs. study test:** Would a practitioner open this while executing a task at the keyboard (**Reference**), or read it away from work to reflect and deepen understanding (**Explanation**)?

| Signal | Reference (work) | Explanation (study) |
| --- | --- | --- |
| Use pattern | Consulted for quick lookup | Read for reflection ("in the bath") |
| Structure | Lists, tables, signatures mirroring the code | Discursive prose exploring a topic |
| Tone | Austere, neutral, authoritative | Contextual, comparative, admits perspective |
| Typical drift | Illustrative examples expanding into "why" or "what if" → extract commentary to Explanation | Technical option lists creeping into prose → extract tables to Reference |

## Reference Verification Checklist

- [ ] Structure mirrors the actual codebase, CLI, API, or schema hierarchy.
- [ ] Every sibling entry follows the same section order, field names, and table format.
- [ ] Every symbol, type, default, limit, and error matches inspected source code.
- [ ] Tone is neutral, austere, and free of procedural instructions or design essays.
- [ ] Usage examples are succinct and verified against the current version.
- [ ] Workflows link to How-to guides; rationale links to Explanation.
