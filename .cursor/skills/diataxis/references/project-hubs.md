# Project Hubs and Complex Hierarchies

Real repositories include entry-point files and multi-dimensional structures that sit around or above the four Diátaxis quadrants. Keep hubs focused on navigation and orientation, and keep every leaf documentation page strictly single-mode.

## Project Front Door (`README.md`)

A repository `README.md` is a **front door**, not a catch-all manual. Keep it concise so a first-time visitor understands the project in seconds and reaches the right document immediately:

1. **Identity:** what the project does and who it serves (1–3 sentences).
2. **Minimal first contact:** install command and a minimal working example, or a direct link to the getting-started tutorial.
3. **Navigation hub:** clear links to tutorials, how-to guides, reference, and explanation (listing only sections that actually exist).
4. **Operational pointers:** license, contributing link, and support/issue pointers as needed.

Move full tutorials, exhaustive CLI/API tables, and architecture essays into `docs/` once the README grows long. For a very small tool where one concise README covers every user need clearly, keep the single README and separate its sections cleanly by purpose rather than splitting artificially.

## Landing and Contents Pages

Landing pages (the docs home page and section index pages) orient the reader to the material below them.

- **Honor the repository's index convention:** use `index.md` / `index.rst` when the doc generator expects it (MkDocs, Sphinx, Docusaurus, Starlight, VitePress, Hugo) or `README.md` for plain GitHub directory browsing.
- **Write as an overview, not a bare link list:** include a brief heading and 1–2 introductory sentences explaining when to use each group of pages.
- **Apply the seven-item rule:** human readers struggle with unordered lists longer than about seven items. Unless a list has a mechanical order (alphabetical or numerical), split lists over ~7 items into named subsections or sub-landing pages.

Example section landing page:

```markdown
# How-to Guides

Use these guides when you know what you want to achieve and need direct steps.

## Installation

Choose the guide for your target environment.

- [How to install locally](install/local.md)
- [How to run in Docker](install/docker.md)
- [How to deploy on Kubernetes](install/kubernetes.md)

## Operations

Use these guides to configure and maintain a running deployment.

- [How to configure rate limits](operations/rate-limits.md)
- [How to rotate signing keys](operations/rotate-keys.md)
```

## Standard Repository Files

| File | Role | Diátaxis Alignment |
| --- | --- | --- |
| `CHANGELOG.md` / Release Notes | Chronological history of versions and changes | Keep chronological; link breaking changes to migration **How-to** guides and updated **Reference** entries |
| `CONTRIBUTING.md` | Contributor onboarding, workflow, and repo rules | Blends contributor **How-to** (setup, test, PR steps) and **Reference** (conventions); split into contributor docs if it grows large |
| `ARCHITECTURE.md` | System design, component boundaries, and trade-offs | **Explanation**; link to code/API **Reference** for exact symbols |
| `SECURITY.md` | Supported versions, disclosure policy, reporting steps | Policy table (**Reference**) + reporting steps (**How-to**) |

## Complex Hierarchies

Diátaxis defines four documentation modes, not a mandate for exactly four top-level folders. When documentation spans multiple **user types** (end users, SDK developers, contributors) or **environments** (AWS, Azure, on-premise), organize around how readers experience the product:

- **Audience or environment first** when each group effectively sees a different product and rarely crosses into the others (for example, `cloud-a/{tutorials,how-to,reference,explanation}` or separate `contributing/` guides).
- **Diátaxis first** when most readers share the same concepts and reference, grouping by platform or audience inside individual sections (`how-to/aws/`, `how-to/on-prem/`).
- **Hybrid where natural** when audiences build on each other (for example, developer tutorials following user tutorials, while contributor how-to guides stay completely separate).

User-friendly section labels are valid when they match reader expectations better than literal framework names:

- **Explanation:** *Discussion*, *Background*, *Concepts*, *Topics*
- **How-to guides:** *Guides*, *Tasks*, *Recipes*

Whatever the top-level navigation shape, enforce strict single-mode discipline on every leaf page.
