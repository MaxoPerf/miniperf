---
name: miniperf-docs
description: Place and verify MiniPerf documentation during design, implementation and review. Apply SEO and Google Search checks to every MiniPerf.io change.
---

# Maintain MiniPerf documentation

Work in the MiniPerf checkout for the change. The [packaged operator skill](../../../agent-skill/SKILL.md) teaches users to run tests. Keep contributor instructions here.

## Design

1. Follow the [documentation placement checklist](../../../CONTRIBUTING.md#documentation-placement). Classify every affected row, including fixes, deprecations, removals and internal work.
2. Find the existing article ID, owner, format and anchor in `site/navigation.json` or the generated catalog. Reuse it. For example, both `assertText` and `assert-text` belong in the same [Journey browser action](../../../site/ref/browser.md#waits-and-assertions). Link the guide and project to that entry.
3. Identify the versions and evidence for each claim. A build version alone cannot establish the first supported release. Distinguish local behavior from managed availability.
4. For any MiniPerf.io change, start the [SEO and Google Search review](#seo-and-google-search) before editing. Include generated content, templates, media and hosting.

## Structure

Load the [Diátaxis skill](../diataxis/SKILL.md) for every documentation edit, together with this skill and the rules in [CONTRIBUTING.md](../../../CONTRIBUTING.md#keep-the-documentation-current). Where they disagree, the MiniPerf rules win.

| The reader wants to | Tab | Page |
| --- | --- | --- |
| Learn by doing a first test | Get started | A lesson with one path and a visible result |
| Finish a task | Guides | Steps for one task, titled with the task |
| Look something up | Reference | Facts, defaults and limits, no lesson |
| Understand why | Concepts | A discussion without steps |
| Write a plugin or hook | Extend | Steps and contracts for extension authors |
| Change MiniPerf itself | Contributors | Linked from the footer only |

- One page has one job and one place. Add the page ID to `menu` in `site/navigation.json`. The build fails for a page without a place.
- Every built-in part of every category has its own reference page with a complete YAML example, and its category page shows all of them. Write `site/ref/modules/<category>/<id>.md`. The build compares the files with `miniperf plugin list --built-in` and fails for a missing, extra or example-free page.
- A published address never breaks. A moved page goes in `moved`, a moved section in `splits`, an old title in `oldTitles`. Run `site/check_addresses.py` on the build. After adding pages, record them with `--write`, which only adds addresses. Never edit `site/addresses.json` to make the check pass.

## Compare executor coverage

Follow [THE BIG 6](../../../CONTRIBUTING.md#the-big-6) for every documentation edit, including help, examples, recordings and agent guidance. Check JMeter, k6 HTTP, k6 browser, Gatling, Locust, Selenium and Playwright independently. Start with the [Books comparison](../../../examples/engines/load-lab/README.md#compare-the-seven-targets). Keep each target’s tested version, prerequisites, runnable example, expected result and managed limits current. Link focused pages back to the comparison. Verify separate searches for `k6 HTTP` and `k6 browser` reach their respective examples.

Record a decision for each target in the pull request. Link success and failure evidence for changed behavior and existing evidence for unchanged behavior. Explain unaffected paths and track gaps. A local test, including one simulating a worker, cannot establish hosted availability.

## Implement in the same change

- Update source declarations, the [feature matrix](../../../CONTRIBUTING.md#feature-matrix), reference, articles, aliases, discovery and affected examples together. Check search, `llms.txt`, help, SDK and agent instructions. Regenerate tool guidance with `npm run docs:tools` after building when discovery changes.
- For any extension point, update [Extending MiniPerf](../../../site/guides/extending.md), the SDK or provider reference and a runnable example. Verify the host actually calls it, record what success looks like and label ignored or deprecated keys.
- For a default change, update the [CLI reference](../../../site/ref/cli.md) and test the omitted option and explicit overrides. For a fix, compare old and new results on the same input, including [exit status](../../../site/ref/results.md#exit-codes-and-verdicts) and JSON when applicable.
- For deprecation or removal, preserve old URLs and anchors with the affected version, migration and replacement. Remove unsupported recommendations and update consumers. For moved projects, test old and new paths, the index, notes, raw source and extracted ZIP.
- Preserve the README and site hero GIF, full-size stills, videos, diagrams and Lab links. Compare asset placement before and after the build. Keep a real recording beside each guide, topic, executor and YAML example. [Refresh stale recordings](../../../site/README.md#record-the-operation-at-the-point-of-use) with the actual operation, result, exit status, caption, poster and capture evidence. Never substitute help or unrelated footage.
- Inspect every changed frame for leaks. Record a human assessment on desktop and phone of crop, spacing, contrast, legibility and pacing through the final result. Check descriptive alt text, full-size views, keyboard play and stop, reduced-motion posters and static and text equivalents for GitHub and agents. Avoid simultaneous autoplay.

## Verify and review

Follow [local setup](../../../site/README.md#build-and-serve-locally) from the repository root. Build from the proposed tracked files. With the local server running, use the same Python environment and installed Chrome for the [library checks](../../../site/README.md#verify-the-library).

```sh
npm run check:parity
../miniperf-doc-tools/bin/python site/check_library.py ../miniperf-public
../miniperf-doc-tools/bin/python site/check_seo.py ../miniperf-public
../miniperf-doc-tools/bin/python site/check_addresses.py ../miniperf-public
MINIPERF_TEST_CHROME=/usr/bin/google-chrome node site/check-library.mjs http://127.0.0.1:8090
```

Follow the links from the rendered page and agent Markdown independently. Compare help and runtime with the reference. Reproduce a passing example, a failure and recovery using a trusted offline or loopback fixture. Keep remote, paid or destructive operations out of routine checks. If evidence needs separate authorization, report the gap and withhold the claim.

Authors link exact destinations and checks or cite specific unchanged evidence in the PR narrative. Reviewers inspect the diff independently and confirm findings outside the parity table. Return missing updates, stale media or unsupported exceptions for correction before approval. A complete parity table can still miss a changed default.

**Example review of a spelling clarification.** “I checked [browser assertions](../../../site/ref/browser.md#waits-and-assertions) and ran the [MCP spelling test](../../../test/agent-parity.test.mjs). Both action spellings produced identical plans. The mixed `holdFor` and `hold-for` mapping failed. The [example](../../../examples/api/journey/reviewed-form.yaml) still uses `assertText`. Only the explanation changed, so the recorded plan command and output still apply.”

## SEO and Google Search

### Before editing

Start with [Google Search Essentials](https://developers.google.com/search/docs/essentials) and the [spam policies](https://developers.google.com/search/docs/essentials/spam-policies). Identify the developer’s question and what this page adds. Lead with the answer and a tested example. Require human verification of claims, versions and metadata. Reject keyword stuffing, cloaking and pages that repeat one answer for different queries.

Record each affected URL, its incoming links, important fragments and intended indexing status before and after the change. Check the generated output of `site/build.py` and `site/catalog.py`, including every page affected by a shared template.

- **Add or edit.** Link from the relevant section and a related article with descriptive `<a href>` text. Keep the public URL stable when moving a source file. For example, keep `/docs.html#start` working when reorganizing Get started.
- **Move or split.** Update internal links, [canonical URLs](https://developers.google.com/search/docs/crawling-indexing/consolidate-duplicate-urls) and the [sitemap](https://developers.google.com/search/docs/crawling-indexing/sitemaps/build-sitemap) together. Preserve a useful index with the old anchors and direct links on static Pages. Where the host supports a [permanent move](https://developers.google.com/search/docs/crawling-indexing/site-move-with-url-changes), verify a single 301 or 308 to the equivalent page and keep it for at least a year.
- **Remove.** Drop obsolete links and sitemap entries. Test for a real 404 or 410 when there is no replacement. Reject a success page with an error message or a redirect to the homepage.

### Review the rendered build

Run the [checks above](#verify-and-review). Fetch the changed paths from the local server, including old paths and a missing URL. Inspect status, headers and raw HTML, then compare the rendered page on mobile and desktop. Review each changed template without JavaScript too.

1. Indexable pages must return 200 anonymously with the main text, one clear H1 and working links in HTML. Require a unique title naming MiniPerf once, a page-specific meta description and consistent social previews. Check the same content and metadata on mobile.
2. Verify one absolute HTTPS self-canonical per indexable page. Match the host, path and trailing slash in links and `/sitemap.xml`, including `https://miniperf.io/library/`. Exclude fragments, filter variants, duplicate listings, redirects and non-indexable pages from the sitemap. Only set `lastmod` for significant updates. Check that `/signal/` does not compete with `/`.
3. Check that `/robots.txt` names `https://miniperf.io/sitemap.xml` and permits public pages and their assets. Check both robots metadata and response headers. Require login or `X-Robots-Tag: noindex` on external previews. Keep [noindex](https://developers.google.com/search/docs/crawling-indexing/block-indexing) readable by crawlers. A robots disallow alone cannot exclude a page from Search. Reject accidental production blocks.
4. Check image dimensions, alt text and a crawlable, representative share image at least 1200 pixels wide. Verify accessible playback, captions for speech and written steps. For [video search](https://developers.google.com/search/docs/appearance/video), use a dedicated watch page with a visible player, stable video and poster URLs, matching `VideoObject` and video sitemap entry.
5. Match [structured data](https://developers.google.com/search/docs/appearance/structured-data/sd-policies) to visible facts, such as the home page name or article breadcrumbs. Validate JSON-LD with the [Schema Markup Validator](https://validator.schema.org/) and supported types with the [Rich Results Test](https://search.google.com/test/rich-results). Never submit private previews or invent ratings or dates.

Authors record the URL comparison, command results, manual observations, gaps and release owner in the PR. Reviewers repeat the checks and request corrections for failures or missing evidence. A static audit cannot establish live headers, indexing, rich results or rankings.

### After authorized publication

Repeat the HTTP checks on MiniPerf.io. In Search Console, verify sitemap processing and use [URL Inspection](https://support.google.com/webmasters/answer/9012289) for key pages. Compare the live render with the indexed report and Google’s selected canonical after recrawling. Review indexing errors and changes in clicks and impressions against the previous period. Never automate Google Search queries.

Check mobile and desktop [Core Web Vitals](https://web.dev/articles/vitals) at the 75th percentile. Target LCP at most 2.5 seconds, INP at most 200 ms and CLS at most 0.1. Record missing access or field data as unverified, with an owner and follow-up date.

## Check release boundaries

Use public MiniPerf branches for the sources and private MaxoPerf changes for managed integration. Update [public shared runtime plugins](../../../CONTRIBUTING.md#share-native-assertion-plugins) first. Exclude secrets and private evidence from all public branches.

Follow [the release instructions](../../../CONTRIBUTING.md#where-changes-ship). Qualifying pushes to `main` publish to npm, create a matching GitHub Release and deploy Pages. Verify the [release note](../../../CONTRIBUTING.md#write-release-notes) against the change and check the version links on all three surfaces. Deploy site-only updates manually. Manual candidates require approval and public verification before separate promotion. Verify `latest` after either release path. If the site shows a newer option than npm `latest` supports, label the required version and keep a working released path. Hold any unsupported recommendation until verified.
