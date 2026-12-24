---
name: diataxis
description: Diátaxis documentation authoring and migration. Use when writing or revising tutorials, how-to guides, reference, or explanation; classifying or splitting mixed-mode docs; structuring project hubs (README, landing pages); or transforming an existing project's docs into Diátaxis.
license: CC-BY-SA-4.0
---

# Diátaxis Documentation

Author new documentation and transform existing project documentation using the [Diátaxis](https://diataxis.fr/) framework.

Diátaxis organizes documentation around four distinct user needs so each page serves one job cleanly and prevents **blur** (content bleeding across modes). Treat Diátaxis as a guide, not a rigid template: build structure from real content so the documentation is always **complete, not finished**.

Two quality layers apply to every task:

- **Functional quality** (accuracy, completeness, consistency, precision) is verified against the actual codebase and behavior.
- **Deep quality** (flow, anticipation, fit to user need) builds on functional quality through clean Diátaxis structure and mode discipline.

## The Compass

Classify any document, section, or user request with two questions:

1. Does the content inform **action** (doing) or **cognition** (knowing)?
2. Does it serve **acquisition** (study) or **application** (work)?

| | **Acquisition** (study) | **Application** (work) |
| --- | --- | --- |
| **Action** (practical steps) | **Tutorial** — a *lesson* | **How-to guide** — *directions* |
| **Cognition** (theoretical knowledge) | **Explanation** — a *discussion* | **Reference** — a *map* |

The horizontal split is **study vs. work**, never basic vs. advanced: a tutorial can teach an advanced skill, and a how-to guide can direct a routine task. Apply the compass at document scale, section scale, and sentence scale whenever classification feels uncertain.

## Reference Map

Load only the reference file(s) required for the current branch:

| Load when you need to… | Reference |
| --- | --- |
| Write or revise a **tutorial** | [references/tutorial.md](references/tutorial.md) |
| Write or revise a **how-to guide** (or resolve tutorial vs. how-to) | [references/how-to.md](references/how-to.md) |
| Write or revise **reference** docs (or resolve reference vs. explanation) | [references/reference.md](references/reference.md) |
| Write or revise **explanation** docs | [references/explanation.md](references/explanation.md) |
| Write or update a **README**, landing page, CHANGELOG, CONTRIBUTING, or multi-audience hierarchy | [references/project-hubs.md](references/project-hubs.md) |
| Audit, classify, split, or migrate an **existing doc set** | [references/transform.md](references/transform.md) |
| Draft or polish **English documentation prose** in STE-style | [references/ste-prose.md](references/ste-prose.md) |

## Workflow: Write or Revise a Page

1. **Classify with the compass.** Name the reader, their situation (study or work), and the single target mode. If the request bundles multiple needs, propose one page per mode—or anchor one primary mode and link out to the others—before drafting.
2. **Load branch references.** Read the matching mode reference and, for English prose, [references/ste-prose.md](references/ste-prose.md).
3. **Establish codebase evidence.** Inspect source code, CLI/config schemas, tests, and existing docs to verify every command, API signature, option, default, path, and behavior. Detect the repository's doc format (`.md`, `.mdx`, `.rst`, `.adoc`), generator config (`mkdocs.yml`, `conf.py`, `docusaurus.config.*`, Starlight, VitePress, etc.), and naming conventions from the repository itself.
4. **Draft or revise to the mode.** Apply the mode's form, voice, and flow rules. Preserve useful existing content and project terminology during revisions. Honor the repository's existing layout; when creating new folders, create only directories that hold real content.
5. **Verify quality.** Check the work against the mode reference's checklist and all [Completion Criteria](#completion-criteria) below.

## Workflow: Transform or Audit Existing Docs

Read [references/transform.md](references/transform.md) first, then follow the branch matching the user's scope:

- **Single-page iterative pass** (focused edit or "improve this page"): assess each section with the compass, resolve **blur** by rewriting or extracting secondary sections, apply [references/ste-prose.md](references/ste-prose.md), update affected links, and deliver one complete improvement.
- **Whole-repo audit or migration** ("audit", "reorganize", or "transform our docs into Diátaxis"):
  1. Inspect the repository environment and inventory every documentation file before editing.
  2. Classify every page with compass coordinates, confidence, evidence, and blur signals.
  3. Present the audit table and populated-only migration plan, then **wait for user approval before moving, splitting, or deleting files**.
  4. Execute the approved moves and splits, update navigation and landing pages ([references/project-hubs.md](references/project-hubs.md)), and verify all [Completion Criteria](#completion-criteria) below.

## Completion Criteria

Every run satisfies all applicable checks before delivery:

- [ ] Every created or modified page has one explicit mode (or hub role) and every section serves that mode.
- [ ] Every technical claim, API, CLI flag, config key, and example matches verified source code, or is explicitly flagged as unverified.
- [ ] Every runnable command or tutorial path was executed and confirmed, or explicitly reported as statically inspected only.
- [ ] Every internal link, anchor, and navigation entry touched by the change resolves; zero existing information was silently dropped during splits or moves.
- [ ] Zero empty quadrant directories or placeholder pages exist (*complete, not finished*).
- [ ] English prose follows [references/ste-prose.md](references/ste-prose.md) at the strictness level for its mode.
- [ ] Delivery summary states the mode(s) applied, verification performed (run vs. static), and any remaining gaps.

## Attribution

Adapted from the Diátaxis documentation framework by Daniele Procida ([diataxis.fr](https://diataxis.fr/), [source](https://github.com/evildmp/diataxis-documentation-framework)), licensed under CC-BY-SA 4.0.
