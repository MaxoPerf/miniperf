# Transforming and Auditing Existing Documentation

Apply Diátaxis as a **guide, not a plan**. Build structure from real content so the documentation stays **complete, not finished** at every stage. Create a directory only when moving or writing real content into it.

## Step 0: Inspect the Repository Environment

Before classifying or proposing changes, inspect the project directly:

1. **Locate all documentation:** check `docs/`, `doc/`, `documentation/`, root markdown/reST/AsciiDoc files (`README.*`, `CONTRIBUTING.*`, `CHANGELOG.*`, `ARCHITECTURE.*`), and auto-generated doc outputs.
2. **Detect tooling and conventions:** inspect doc-generator configs (`mkdocs.yml`, `conf.py`, `docusaurus.config.*`, `sidebars.*`, `astro.config.*`, `.vitepress/config.*`, `hugo.toml`, `antora.yml`, `SUMMARY.md`), file extensions, index-file style (`index.md` vs. `README.md`), and filename casing (`kebab-case`, `snake_case`).
3. **Check git history for deliberate prior moves:**
   ```bash
   git log --all --oneline --diff-filter=R -- 'docs/'
   ```
   Respect deliberate prior reclassifications unless the user explicitly asks to revisit them; flag questions rather than silently reversing prior team decisions.
4. **Scale to project size:** if a small project is served well by one concise `README.md`, keep it in one cleanly sectioned file rather than forcing four directories.

## Branch A: Single-Page Iterative Pass

Use this branch when improving one file, section, or PR without reorganizing the whole repository:

1. **Choose the scope:** target the requested page or section.
2. **Assess with the compass and quality checks:** identify the primary user need, flag any section bleeding into another mode (**blur**), and verify technical claims against the codebase.
3. **Choose the highest-value improvement:** rewrite blurred prose into the page's mode, extract secondary-mode sections into their proper pages (and link to them), or repair factual drift.
4. **Execute and verify:** apply the edit, apply [ste-prose.md](ste-prose.md), update every affected link, and deliver one complete improvement.

## Branch B: Whole-Repo Audit and Migration

Use this branch when auditing, reorganizing, or migrating a project's documentation set:

1. **Build the full inventory first.** List every documentation page, its current location and navigation entry, and any auto-generated reference outputs to leave under their generator.
2. **Classify every page.** Read each page (or prioritize adoption-path pages, long pages, and mixed-signal pages on very large sets, noting any sampling explicitly) and record:
   - **Assigned mode** (Tutorial, How-to, Reference, Explanation, or Hub role per [project-hubs.md](project-hubs.md))
   - **Compass axes** (action/cognition × acquisition/application)
   - **Confidence** (`high`, `medium`, `low`)
   - **Evidence and blur** (specific structural/voice signals and any secondary mode present)
   - **ROT signals** (**R**edundant, **O**utdated against current code, or **T**rivial)
3. **Design a minimal, populated-only target structure.**
   - Honor the repository's doc generator, URL/redirect rules, and filename conventions.
   - Include only quadrant folders (or audience/environment groups per [project-hubs.md](project-hubs.md)) that will hold real pages.
   - Keep pages that are already well-placed where they are.
   - List only genuine user-need gaps discovered from the product's actual workflows and surfaces.
4. **Present the plan and wait for approval.** Output:
   - An audit table:
     ```markdown
     | File | Current Location | Mode | Confidence | Evidence & Blur | Proposed Action |
     | --- | --- | --- | --- | --- | --- |
     ```
   - Proposed directory and navigation changes (plus redirect needs if URLs change).
   - Genuine user-need gaps.
   **Stop and wait for explicit user approval before moving, splitting, or deleting files.**
5. **Execute the approved migration.**
   - Use `git mv` when relocating intact files to preserve history.
   - Split mixed-mode pages using the splitting procedure below.
   - Update navigation configs, sidebars, `toctree` directives, landing pages ([project-hubs.md](project-hubs.md)), and every internal link and anchor across the repo (including `README.md` and code comments referencing docs).
6. **Verify completely.**
   - Confirm every modified and moved internal link and anchor resolves.
   - Run the repository's doc build or link-check command if configured.
   - Confirm zero useful content was silently dropped.

## Why Blur Happens

Each mode shares one axis with its two neighbors, which creates predictable drift:

| Shared Axis | Neighboring Modes | Common Blur Symptom |
| --- | --- | --- |
| **Action** | Tutorial ↔ How-to | Tutorial assumes competence or branches; how-to teaches basics from scratch |
| **Application** | How-to ↔ Reference | How-to dumps exhaustive option tables; reference gives task instructions |
| **Cognition** | Reference ↔ Explanation | Reference examples expand into "why" essays; explanation embeds raw flag specs |
| **Acquisition** | Explanation ↔ Tutorial | Tutorial stops to lecture on architecture; explanation turns into a walkthrough |

## Splitting Mixed-Mode Documents

When one file serves two or more modes:

1. **Mark mode shifts.** Identify the exact heading or paragraph where the reader need changes.
2. **Assign the primary home.** Keep the dominant mode in the current path (or place each piece in its target quadrant during a repo migration).
3. **Extract secondary sections.** Move each extracted section to a page serving its true mode.
4. **Rewrite into the target mode.** Load the target mode reference (`tutorial.md`, `how-to.md`, `reference.md`, or `explanation.md`) and [ste-prose.md](ste-prose.md) so the extracted piece has the proper opening, title, voice, and flow—never raw copy-paste fragments.
5. **Connect with reciprocal links.** Link each resulting page to its counterparts so readers can move smoothly across learning, doing, lookup, and understanding.
6. **Account for every fact.** Confirm every constraint, option, warning, and insight from the original file still exists in its proper home (unless explicitly marked outdated and approved for removal).

## Boundary Cases

Classify boundary genres by **how the reader uses the page and its actual form**, not by the topic word in its title:

| Genre | Form & Reader Use | Mode |
| --- | --- | --- |
| **Troubleshooting** | Symptom → cause → fix lookup table | **Reference** |
| **Troubleshooting** | Step-by-step diagnostic procedure | **How-to** |
| **Troubleshooting** | Analysis of why a failure mode occurs | **Explanation** |
| **Migration / upgrade** | Step-by-step upgrade procedure | **How-to** |
| **Migration / upgrade** | Breaking-change API/config table | **Reference** |
| **Migration / upgrade** | Rationale for breaking changes and architecture shift | **Explanation** |
| **FAQ** | Direct factual lookup Q&A | **Reference** |
| **FAQ** | Conceptual "why" Q&A (better distributed into quadrants when possible) | **Explanation** |
| **Quickstart / Getting Started** | Guided lesson teaching core workflow to a newcomer | **Tutorial** |
| **Quickstart / Getting Started** | Rapid install-and-run recipe for an experienced user | **How-to** |
