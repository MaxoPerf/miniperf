---
name: miniperf-docs
description: Place and verify MiniPerf documentation during design, implementation and review of every change in MiniPerf or its MaxoPerf integration.
---

# Maintain MiniPerf documentation

Work in the MiniPerf checkout for the change. The [packaged operator skill](../../../agent-skill/SKILL.md) teaches users to run tests. Keep contributor instructions here.

## Design

1. Follow the [documentation placement checklist](../../../CONTRIBUTING.md#documentation-placement). Classify every affected row, including fixes, deprecations, removals and internal work.
2. Find the existing article ID, owner, format and anchor in `site/navigation.json` or the generated catalog. Reuse it. For example, both `assertText` and `assert-text` belong in the same [Journey browser action](../../../site/ref/browser.md#waits-and-assertions). Link the guide and project to that entry.
3. Identify the versions and evidence for each claim. A build version alone cannot establish the first supported release. Distinguish local behavior from managed availability.

## Implement in the same change

- Update source declarations, the [feature matrix](../../../CONTRIBUTING.md#feature-matrix), reference, articles, aliases, discovery and affected examples together. Check search, `llms.txt`, help, SDK and agent instructions. Regenerate tool guidance with `npm run docs:tools` after building when discovery changes.
- For a default change, update the [CLI reference](../../../site/ref/cli.md) and test the omitted option and explicit overrides. For a fix, compare old and new results on the same input, including [exit status](../../../site/ref/results.md#exit-codes-and-verdicts) and JSON when applicable.
- For deprecation or removal, preserve old URLs and anchors with the affected version, migration and replacement. Remove unsupported recommendations and update consumers. For moved projects, test old and new paths, the index, notes, raw source and extracted ZIP.
- Preserve the README and site hero GIF, full-size stills, videos, diagrams and Lab links. Compare asset placement before and after the build. Keep a real recording beside each guide, topic, executor and YAML example. [Refresh stale recordings](../../../site/README.md#record-the-operation-at-the-point-of-use) with the actual operation, result, exit status, caption, poster and capture evidence. Never substitute help or unrelated footage.
- Inspect every changed frame for leaks. Record a human assessment on desktop and phone of crop, spacing, contrast, legibility and pacing through the final result. Check descriptive alt text, full-size views, keyboard play and stop, reduced-motion posters and static and text equivalents for GitHub and agents. Avoid simultaneous autoplay.

## Verify and review

Follow [local setup](../../../site/README.md#build-and-serve-locally) from the repository root. Build from the proposed tracked files. With the local server running, use the same Python environment and installed Chrome for the [library checks](../../../site/README.md#verify-the-library).

```sh
npm run check:parity
../miniperf-doc-tools/bin/python site/check_library.py ../miniperf-public
MINIPERF_TEST_CHROME=/usr/bin/google-chrome node site/check-library.mjs http://127.0.0.1:8090
```

Follow the links from the rendered page and agent Markdown independently. Compare help and runtime with the reference. Reproduce a passing example, a failure and recovery using a trusted offline or loopback fixture. Keep remote, paid or destructive operations out of routine checks. If evidence needs separate authorization, report the gap and withhold the claim.

Authors link exact destinations and checks or cite specific unchanged evidence in the PR narrative. Reviewers inspect the diff independently and confirm findings outside the parity table. Return missing updates, stale media or unsupported exceptions for correction before approval. A complete parity table can still miss a changed default.

**Example review of a spelling clarification.** “I checked [browser assertions](../../../site/ref/browser.md#waits-and-assertions) and ran the [MCP spelling test](../../../test/agent-parity.test.mjs). Both action spellings produced identical plans. The mixed `holdFor` and `hold-for` mapping failed. The [example](../../../examples/journey/reviewed-form.yaml) still uses `assertText`. Only the explanation changed, so the recorded plan command and output still apply.”

## Check release boundaries

Use public MiniPerf branches for the sources and private MaxoPerf changes for managed integration. Update [public shared runtime plugins](../../../CONTRIBUTING.md#share-native-assertion-plugins) first. Exclude secrets and private evidence from all public branches.

Follow [the release instructions](../../../CONTRIBUTING.md#where-changes-ship). A source push leaves Pages deployment manual. npm stages a reviewed archive for approval, then requires public candidate verification before separate promotion. If the site shows a newer option than npm `latest` supports, label the required version and keep a working released path. Hold any unsupported recommendation until verified.
