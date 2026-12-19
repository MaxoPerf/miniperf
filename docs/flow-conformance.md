# Shared flow conformance map

Each requirement for shared flows, page maps and directives maps to the tests that prove it. Run `npm run build` and then `node --test test/journey-flows.test.mjs test/journey-flow-rewrite.test.mjs test/journey-flow-snapshots.test.mjs test/journey-flow-sources.test.mjs test/journey-flow-stability.test.mjs test/journey-page-maps.test.mjs test/assistant-yaml-directives.test.mjs` in a checkout to check every row.

| Requirement | Proving test |
| --- | --- |
| `Use` lines and YAML `use` calls with named arguments | `journey-flows.test.mjs`: "Use lines, immutable external lookup and page map bindings" |
| Typed parameters, secrets and defaults | `journey-flows.test.mjs`: "nested flow calls preserve typed arguments, late-bound variables and scoped AI guidance" |
| Inferred parameters and conditional flow inputs | `journey-flows.test.mjs`: "each branch sees its own writes..." and "partial writes require a runtime fallback..."; `journey-flow-stability.test.mjs`: "flow parameters used only inside conditional branches bind per call" |
| Suggested matches | `journey-flow-rewrite.test.mjs`: "suggest an existing flow for a matching run and replace it without changing the expansion" |
| Editable materialization | `journey-flow-rewrite.test.mjs`: "detach one call into editable steps, keeping guidance, nested calls and the reviewed pin" |
| Cycles reported with the full path | `journey-flows.test.mjs`: "reject nested cycles, unsafe paths and unsupported use fields" |
| Immutable identity for Git, package and workspace sources | `journey-flow-sources.test.mjs` covers Git commit and package integrity checks, workspace revision mismatches, nested pins whose names were reused, and two sibling calls that pin different versions in either order. |
| Workspace discovery and updates | `journey-flow-sources.test.mjs` checks the SDK and CLI on a second page of results. A full page without a total or an overlapping page fails before a flow can be reported as deleted. |
| Pins, one-consumer updates, upstream deletion and offline replay | `journey-flow-snapshots.test.mjs`: "pin two scenario consumers, upgrade just one, remove upstream and replay the portable bundle" the EUX and Vario replay test and "Vario load members and an EUX consumer execute their own pins after one update and upstream deletion" |
| Document preservation and no unnecessary rewrites | `journey-flow-snapshots.test.mjs` (comments survive a pin); `journey-flow-stability.test.mjs`: "repeat pin and compile leave the project and lock files untouched" |
| Editable page maps (URL, title, locators) | `journey-page-maps.test.mjs`: "a page map reads with a revision and edits URL, title and locators in place" |
| Locator repair for one consumer | `journey-page-maps.test.mjs`: "a locator repair exports only the named element and applies to another map" |
| Effective directives with temporary overrides and fixed precedence (project, scenario, flow, step, then temporary) | `journey-flows.test.mjs`: the first test checks the order `guide`, project, flow, step, temporary; `assistant-yaml-directives.test.mjs` |

## Public surface and diagnostics

The SDK exports `previewFlowSnapshot`, `pinJourneyFlows`, `previewPageElement` and `pinPageElement`. Preview returns a revision. Applying requires that revision, so a project or flow that changed after review fails with "Project or flow revision changed". The [SDK example](../examples/api/journey/edit-flow.mjs) shows an in-place edit.

Diagnostics name the call path and never include a rejected value. Common messages:

- `Invalid parameter NAME, expected TYPE`: the argument has the wrong type, or a secret was passed as plain text.
- `Conditional write to NAME: initialize and pass ${NAME} as the fallback`: a branch writes a flow variable that a later step reads, so the caller must supply a fallback.
- A digest mismatch: a pinned file changed. Review with `miniperf project pin-flows` and apply the new revision.
- `Project changed after review`: the file changed between review and apply. Review again.

## Flow source declarations

`flow-sources.yaml` sits beside the project and is the only place that names an external source. The file is strict: unknown keys are rejected.

| Field | Meaning |
| --- | --- |
| `version` | Always `1`. |
| `sources.NAME` | A name of letters, digits, `.`, `_` or `-`, used as `KIND://NAME@REVISION/PATH`. |
| `git` | An `https`, `ssh` or `file` URL without credentials, query or fragment. The revision is a full 40 or 64 character commit id. |
| `npm`, `registry`, `tokenEnv`, `integrity` | A package name, an optional registry (HTTPS, or HTTP on loopback only), an optional environment variable holding a bearer token, and a map from exact version to `sha512-` integrity. |
| `maxoperf`, `account`, `workspace`, `tokenEnv` | A workspace flow library; the revision is a flow version number. |

Acquisition errors say what to change and never echo a rejected value:

- `Pin git sources by a full 40 or 64 character commit id`: a branch or tag was used. Resolve it to a commit first.
- `Record the sha512 integrity of NAME@VERSION in flow-sources.yaml`: copy `dist.integrity` from the registry after reviewing the release.
- `Could not fetch commit ... Check access and the commit id`: the remote refused the commit, or it does not exist. Check the SSH agent or credential helper.
- `Remove credentials from the git URL`: use a credential helper or the SSH agent.
- `Ambiguous workspace flow pin` means a Use line needs its own version marker, or two identities share one path. Review the nested calls and save a version with unambiguous pins.
- `Workspace flow identity changed` means a name or version number refers to a different flow or nested version. Review the parent pin before fetching into a clean cache.
- `Incomplete workspace flow list` means a page disagreed with the total number of matches. Repeat the lookup when workspace edits finish.
- `Offline and commit ... is not cached`: run `miniperf project fetch-flows` once online, then pin.

## Older snapshots

A project pinned by an older build with local keys is migrated read-only with the [review example](../examples/api/journey/review-flow-migration.mjs), then applied to a fresh copy with `pin-flows --restore SNAPSHOT --apply --revision REVISION`. The original YAML stays byte-identical. Three older builds (fd8b871, 998626a, 6360110) were run through real `project pack` and `project unpack` and then reviewed and applied by the current build.

## Live remote qualification

Acquisition was exercised against a real npm registry server (verdaccio 6, package published through `npm publish --ignore-scripts`) and a real SSH Git server (sshd plus git in a container, commit pushed over SSH). Positive fetches, a wrong integrity, an offline empty cache, an unknown commit and a mutable ref were each checked.
