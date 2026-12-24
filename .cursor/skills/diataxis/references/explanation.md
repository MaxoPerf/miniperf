# Explanation Reference

**Compass:** Cognition + Acquisition (study). **Form:** *discussion* / *reflection*.

Explanation deepens and broadens understanding from a higher, wider perspective than the other three modes. It answers *"Can you tell me about ...?"* and *"Why?"*, and makes sense to read away from the keyboard.

## Core Principles

1. **Bound the topic around a real "why" question.** Because explanation has no fixed mechanical boundary, define a clear area of knowledge and test the title with an implicit or explicit `About <topic>` (*About authentication tokens*, *About database connection policies*).
2. **Provide background and context.** Explain design decisions, historical evolution, technical constraints, trade-offs, and practical consequences so isolated facts connect into a coherent mental model.
3. **Make connections.** Relate concepts across parts of the system, draw analogies to familiar ideas outside the product, and unfold how components interact beneath the surface.
4. **Admit opinion, perspective, and alternatives.** Explanation is the one mode where informed judgment belongs. Weigh competing approaches, counter-examples, and trade-offs honestly—showing why one approach fits certain constraints better than another.
5. **Ground claims in real evidence.** Derive architecture, behavior, and history from the codebase, ADRs, issue/PR records, commit history, or user input. When the repository does not record why a design choice was made, ask the user or describe only what the code demonstrates rather than inventing historical rationale.
6. **Keep boundaries tight.** Explanation easily absorbs procedures and option tables. Keep step-by-step instructions in How-to guides and technical specifications in Reference, and link directly to them.

## Voice and Language Patterns

| Intent | Pattern |
| --- | --- |
| Design reason | `The reason for X is that <constraint/history>...` |
| Judgment / opinion | `W works better than Z for <workload> because ...` |
| Analogy / context | `An X in system A corresponds to a W in system B; however, ...` |
| Weighing alternatives | `Some teams choose W because <benefit>. The trade-off is ...` |
| Unfolding internals | `When <event> occurs, component A interacts with component B as follows: ...` |

## Mode Boundaries

For the boundary between Explanation and Reference (reflection away from work vs. lookup during work), see [reference.md](reference.md).

Split triggers:

- **Numbered commands or procedures to accomplish a task:** move to a How-to guide and link.
- **Exhaustive parameter, flag, or schema tables:** move to Reference and link.
- **Guided hands-on exercise:** move to a Tutorial and link.

## Explanation Verification Checklist

- [ ] Title works with an implicit or explicit `About <topic>` and frames a bounded area of knowledge.
- [ ] Text answers "why" (context, constraints, design decisions, history, or trade-offs) and connects related concepts.
- [ ] Alternatives or perspectives are weighed clearly where relevant.
- [ ] Every architectural or historical claim is grounded in inspected code, repo records, or user input (zero invented rationale).
- [ ] Procedural steps and exhaustive specifications live in How-to or Reference pages linked from the text.
