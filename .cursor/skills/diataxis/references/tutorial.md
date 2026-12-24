# Tutorial Reference

**Compass:** Action + Acquisition (study). **Form:** a *lesson*.

A tutorial guides a learner by hand through a practical activity toward a meaningful, achievable result. The learner acquires concepts, terminology, workflows, and confidence **through doing** rather than through lectures.

## Teacher's Contract

The author carries the responsibility for what the learner encounters and for the learner's success. The learner's only responsibility is to follow the directions carefully.

Design every tutorial exercise to be:

- **Meaningful:** produces a real artifact or visible capability that gives a sense of achievement.
- **Successful:** runs cleanly to completion from the stated starting state.
- **Logical:** progresses in a clear sequence where each step builds directly on the previous step.
- **Usefully complete:** exposes the learner to the core actions, tools, names, and interactions of the subject.

## Core Principles

1. **Allow learning through doing.** Design concrete actions whose causes and effects build familiarity. Keep inline context to one plain sentence and link to an Explanation page for deeper background.
2. **Show the destination upfront.** Open by stating what the learner will build and encounter ("In this tutorial, we will create and run a local worker service."). State concrete outcomes rather than claiming "In this tutorial, you will learn...".
3. **Keep one concrete, direct path.** Choose one setup, one tool, one set of concrete values, and one route to completion. Defer alternatives, optional flags, and configuration choices to How-to guides and Reference.
4. **Deliver visible results early and often.** Ensure each step produces a comprehensible result the learner can see (a created file, a printed response, a running service, a passing check).
5. **Maintain a narrative of expectation.** Tell the learner what will happen at every step. Show exact or representative expected output, prepare them for noisy or slow steps ("This command prints about 200 lines of logs."), and flag likely mistakes ("If the server fails to start, check that port 8000 is free.").
6. **Point out what to notice.** Prompt active observation in passing so the learner connects actions to system state ("Notice that the shell prompt now starts with `(.venv)`.", "See that the status changed from `pending` to `ready`.").
7. **Build the *feeling of doing* and permit repetition.** Pace steps into a smooth rhythm and keep steps reversible or safely repeatable where possible so the learner can rerun a step to verify cause and effect.
8. **Aspire to perfect reliability.** Specify exact prerequisites, versions, and clean-state setup so the lesson succeeds every time. Execute every step in a clean environment when tools allow; otherwise verify every command and output against source code and state explicitly that it was inspected statically.

## Voice and Language Patterns

| Intent | Pattern |
| --- | --- |
| Shared journey | `We will ...`, `Now let's ...` |
| Opening goal | `In this tutorial, we will build <concrete artifact>. Along the way, we will use <tools/concepts>.` |
| Unambiguous steps | `First, run X. Next, create Y. Now run Z.` |
| Minimal context + link | `We enable TLS because it encrypts traffic in transit (see [About TLS security](...)).` |
| Expected output | `The command prints output similar to:` |
| Active observation | `Notice that ...`, `Check that ...` |
| Closing recognition | `You have built a working <artifact> that <concrete behavior>.` |

## Mode Boundaries and Split Triggers

- **Multi-paragraph "why" or architecture:** extract to an Explanation page and insert a link.
- **Branching conditions, real-world variations, or user-chosen goals:** move to a How-to guide (see [how-to.md](how-to.md) for the full tutorial vs. how-to distinction).
- **Exhaustive options, flags, or API details:** move to Reference and link to it.

## Tutorial Verification Checklist

- [ ] Opening states the concrete artifact to build and exact clean-state prerequisites.
- [ ] Path follows one concrete route with zero optional branches or alternative approaches.
- [ ] Every step produces an observable result and states the expected output.
- [ ] Observations prompt the learner to notice key signals in the environment.
- [ ] Inline explanations stay to one brief sentence, with links out for theory and reference.
- [ ] Every command, path, and output is verified against the codebase and executed if the environment allows.
