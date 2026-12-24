# How-to Guide Reference

**Compass:** Action + Application (work). **Form:** *directions* / *recipe*.

A how-to guide directs an already-competent practitioner through a specific real-world goal or problem. It serves **work**, so practical usability outweighs completeness.

## Core Principles

1. **Frame around a human goal, not tool controls.** Define each guide by what the user needs to accomplish (*How to configure reconnection back-off*, *How to deploy with zero downtime*). Tools appear as means to that end, and a guide may cross multiple tools. Focus on meaningful user decisions and parameters rather than self-evident control mechanics ("To shut off water, turn the tap clockwise.").
2. **Name the guide with its exact outcome.** Use the form `How to <accomplish X>`. Contrast:
   - Clear: *How to integrate application performance monitoring*
   - Ambiguous: *Integrating application performance monitoring* or *Application performance monitoring*
3. **Assume competence and start/end practically.** State concrete prerequisites and applicability scope upfront. Begin at a sensible entry point and stop once the goal is achieved, letting the reader join the guide to their own workflow.
4. **Provide an executable sequence with judgment points.** Write ordered action steps that cover both physical operations and the decisions the practitioner must make along the way.
5. **Address real-world complexity.** Real problems fork, branch, and present surprises. Use conditional imperatives ("If your service runs behind a proxy, set X.", "To handle expired tokens, run Y."), warn about failure cases, and include verification or rollback steps when actions are risky.
6. **Optimize for *flow*.** Order steps to match how a human thinks and works:
   - Keep operations in the same file or tool grouped to reduce context switching.
   - Resolve open mental questions promptly rather than forcing the reader to remember details across sections.
   - Anticipate the next step so the right command or check appears when the reader reaches for it.
7. **Keep action pure.** Link to Reference for exhaustive option lists and to Explanation for background or design rationale.

## Voice and Language Patterns

| Intent | Pattern |
| --- | --- |
| Opening scope | `This guide shows how to <accomplish X> when <condition/context>.` |
| Conditional steps | `If you want X, do Y. To achieve W, do Z.` |
| Delegating options | `See [<Subject> Reference](...) for all configuration keys.` |
| Delegating rationale | `See [About <Topic>](...) for why <system> handles this behavior.` |

## Tutorial vs. How-to Guide

Each distinction below follows from **study** vs. **work** (either mode can cover basic or advanced subjects):

| Dimension | Tutorial (study) | How-to guide (work) |
| --- | --- | --- |
| Purpose | Build competence through guided experience | Complete a specific real-world task correctly |
| Starting assumption | Learner may lack vocabulary to ask the right question | Reader knows the domain and asks a specific question |
| Environment | Contrived, safe, reversible learning setup | Real world, unmanaged, sometimes one-shot |
| Path | Single linear concrete route | Forks, branches, multiple entry and exit points |
| Unexpected events | Eliminated by the author | Anticipated with conditionals and recovery steps |
| Scope | End-to-end lesson | Starts and ends at practical work boundaries |
| Responsibility | Author owns learner success | Practitioner owns execution and adaptation |

## How-to Verification Checklist

- [ ] Title matches `How to <specific user goal>` and addresses a human problem rather than a tool feature list.
- [ ] Opening states the goal, prerequisites, and applicability scope.
- [ ] Steps assume domain competence and omit beginner teaching and conceptual essays.
- [ ] Sequence has clear **flow** with minimal context switching and explicit verification of the final state.
- [ ] Real-world conditions and edge cases use conditional imperatives (`If X, do Y.`).
- [ ] Exhaustive options link to Reference; background links to Explanation.
- [ ] Every command, flag, config key, and path matches verified source code.
