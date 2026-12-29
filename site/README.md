# MiniPerf.io

The static site builds from the checked-out docs, agent skill and tracked examples. The Lab is a browser simulation. The downloadable library runs on localhost and the visual assertion requires an image-capable agent.

## Shared navigation and tracking

Use [the MiniPerf wave](assets/miniperf.svg) for the header, footer, favicon and GitHub README. Keep Home linked to the root, Try the Lab linked to `#lab` and both the byline and MaxoPerf links pointed at `https://maxoperf.com/`. The homepage keeps the recording. The instructions for replaying it live in Get started.

The homepage headline types API, browser and load in turn. Keep the full sentence in the HTML beside it. Screen readers, search engines and visitors who prefer reduced motion get that one. When you add a kind of test, change both.

Include [the tag loader](assets/tag-manager.js) once in every MiniPerf page template, including the standalone playground and generated docs. It loads `GTM-WLGCCJ62` on `miniperf.io` and `www.miniperf.io`. Local builds and review copies stay off. The embedded playground shares the homepage visit. On the two public hosts the loader also sends `miniperf_command_copy` when a reader copies an npm or npx command that names `@maxoperf/miniperf`, with the Copy button or by hand. Google Ads counts it as a conversion, so keep that name. It carries `command_type` (`npm` or `npx`) and `copy_method` (`button` or `manual`), never the copied text. A selection longer than 500 characters and **Copy for agent** do not count. The browser check intercepts the container request and verifies initialization and these events without sending analytics. After publication, check the container in Tag Assistant on the homepage and a library page.

## Build and serve locally

From the repository root with Node 22 and Python 3.11 or later, use a fresh output directory outside this checkout.

```sh
npm ci
npm run pack:cli
python3 -m venv ../miniperf-doc-tools
../miniperf-doc-tools/bin/pip install -r site/requirements.txt
../miniperf-doc-tools/bin/python site/build.py ../miniperf-public
python3 -m http.server 8090 --bind 127.0.0.1 --directory ../miniperf-public
```

Open http://127.0.0.1:8090/ in a browser. Use Chrome and the command below to check the packaged forest examples against a loopback evaluator. This test detects cover pixels and removes the artwork for the failure case. It does not submit screenshots to a paid provider.

```sh
MINIPERF_TEST_CHROME=/usr/bin/google-chrome node --test test/journey-forest.test.mjs
```

Publish only the generated directory. Use npm or npx for user installations. Keep package build steps in maintainer documentation. Refresh the quickstart lock excerpt after changing the example. Update the developer guide, agent guide, Lab and browser tests together whenever the execution contract changes.

The Checkout tab replays recorded MaxoMart screens without contacting the store. Its two-word checkout instruction uses the store context in maxomart.md. The example uses synthetic generation to reproduce the recorded demo values. The recorded screens predate the change from supplied to generated data. The lock records the reviewed SDK compiler response. The run used one guest, one iteration and an extra screenshot after confirmation. The visual evaluator checked the masked product image before submission. Run the offline consistency check with `node --test test/journey-checkout.test.mjs` after building. Never refresh the order by running the public site from CI.

## Verify the library

The static library groups every tracked guide, SDK and agent reference, example and fixture. Docs search includes their titles, topics and source paths. Mobile readers can use **Docs** or **Reference** or search from the header. Each entry also has a direct link in `llms.txt`.

After building, run these checks with the local server above running.

```sh
python3 site/check_library.py ../miniperf-public
python3 site/check_seo.py ../miniperf-public
python3 site/check_addresses.py ../miniperf-public
MINIPERF_TEST_CHROME=/usr/bin/google-chrome node site/check-library.mjs http://127.0.0.1:8090
```

Before publishing, follow the [SEO and Google Search review](../.cursor/skills/miniperf-docs/SKILL.md#seo-and-google-search). The local audit walks the rendered links from the homepage, checks metadata and compares indexable pages with the sitemap. Review the search result copy for each changed page. Verify production headers and indexing separately after release.

## Add a guide or an example

Write a Markdown guide under `site/guides/` with an H1 title, a short opening paragraph, working commands, expected observations and failure handling. Guide links resolve relative to the Markdown file. Link to the actual fixture inside `examples/` so the generated page opens its article.

Use `site/navigation.json` for the ordered guide groups, primary destinations, related IDs, project moves and split pages. The public ID of `site/guides/selectors.md` is `guide.selectors`. A new guide can declare its group and label directly below its H1 with `<!-- navigation {"group":"browser","short":"Select a button","destination":"Guides"} -->`. Register its verified clip in `recordings.guides`. Keep old headings and link each one to the replacement section. For retired headings, map the original filename stem and anchor to the new library-relative path under `splits`. For example, `{"docs-journeys":{"old-heading":"guide-api-data.html#new-heading"}}` keeps the bookmark and adds a Markdown link.

The reference generator can supply a fourth tuple member with article metadata and `entries`. Each entry includes a unique `id`, a `title`, and the exact `anchor` in the rendered source. Use Markdown heading attributes such as `{#assertText}`. Include applicable `aliases`, `format`, `topic`, `owner` and `related` IDs. The build reads the current version from package.json. Add a version to `versions` only after verifying its published site. Give it a version string, a site-relative `root` ending with a slash and a list of available `paths`. Missing equivalents point to that version’s documentation home.

Every tracked example YAML needs comments that explain the purpose and the important fields. Add a record keyed by repository path in `site/example-notes.json` with `title`, `why`, `read`, `verify` and `command`. Describe required permissions, traffic and file writes before the command. For a fragment, use an executable parent and explain the relationship. Verify the command and its failure case against the same CLI package as the download.

Use repository-relative canonical paths for `project` (the project directory) and `entrypoint` (the runnable parent). Describe the project through `testType`, `executor`, `difficulty`, `requires`, `location` and `format` using strings or lists. The project README is its landing page. Files and recordings stay reachable from there and the full directory. Map each old project prefix to its new prefix in `moves`. The old path still determines the public HTML, Markdown, raw source filename and recording ID. Use the canonical source as the notes key even when shipping a working compatibility copy. Run `python -m unittest discover -s site -p test_navigation.py` before rebuilding.

### Highlight every code block

Declare the language on every fenced block, including short commands and YAML fragments. For generated snippets use the same language class as the Markdown renderer. Add new file types to `LANGUAGES` in `site/syntax.py`. The shared build step escapes tokens, checks that their concatenation matches the input and uses the palette in `assets/docs.css`. Keep token markup out of Markdown, downloads and clipboard text. Plain text is for prose and output only.

### Record the operation at the point of use

Use the installed CLI and the local fixture. Record real terminal frames or browser interactions. Show the input, the command and its observed outcome. Do not substitute animated explanations. Never use help, lint or usage output as a demonstration. Identify loopback fixtures in the caption. Never imply that a clip completed a cloud launch or called an AI provider. Avoid credentials, usernames, private paths and unrelated windows in every frame.

A clip of a test file shows the test running in the live dashboard and its finished result. Never record a plan in place of a run. A clip about `plan` or `compile` ends with the run that uses its output. A flow, page map or library file is shown through the project that uses it. A clip that needs a paid or outside service is removed, not replaced. A clip of `init`, `doctor`, `plugin install` or a conversion ends with the run of its result. A command after which nothing can run (`ai discover`, `--version`) gets no GIF: its row in `captures.json` has `"view": "text"` with the command, output, exit code and caption and no media, and its page shows the command and output as highlighted text.

The command in the clip and on the page is the same text, in its short form. Do not pipe or filter a run: without a terminal there is no dashboard. A run that fails on purpose keeps its exit code. All clips come from one build.

Save a looping GIF and a same-size PNG poster under `site/assets/tours/`. The example basename is `example-` followed by the path below `examples/` in lowercase with runs of punctuation replaced by a single hyphen. Map guide recordings to a nearby command in `site/recordings.py`. Each YAML article shows its clip after the command. Keep keyboard controls, direct links and reduced-motion posters accessible. Refresh the recording when the example, CLI behavior or terminal layout changes.

Update `site/captures.json` in the same change. Record the exact shell command, actual filtered standard output and error, exit code, caption and SHA-256 of both the GIF and the PNG. For interactive recordings document the keys pressed. For stitched walkthroughs list the source recordings in order. Never edit the measured output. Check that the last frame matches the result and that every command is legible. The build rejects untracked media, changed digests, missing outcomes, usage screens and incorrect command associations. The browser check exercises playback and reduced motion.

Include the generated media in the change. Rebuild the package after editing examples. The site check compares the YAML file on disk with both the raw download and its entry in the ZIP. Re-run the local and managed image comparisons after changing the package.

## Re-record the clips

`site/record.py` is the recorder. Run it after changing the CLI, a terminal view, an example or a command in `site/captures.json`.

```sh
npm run build
python3 site/record.py --list            # every clip and whether this machine can record it
python3 site/record.py                   # all recordable clips, one at a time (about 40 minutes)
python3 site/record.py k6-live version   # only the named clips
```

It needs tmux, Python 3.11 or later with Pillow, DejaVu Sans Mono and Node 22. Nothing is downloaded. For each clip it creates a scratch copy of `examples/` under `/tmp/mp` (`MINIPERF_RECORD_WORK` changes it, and a run prints this path), writes the fixture files that the guides tell the reader to save (`site/record_recipes.py`), starts the loopback servers and types the command from `captures.json` in a real bash inside tmux. The environment is fixed: `env -i`, a bare `$` prompt, an empty home and `XDG_CONFIG_HOME`, no `CI`, no MaxoPerf variables, no agent command on `PATH`, and the loopback provider named in `MINIPERF_AI_PROVIDER`. The frames come from `tmux capture-pane`; Pillow draws them (including the braille charts). Set `RECORD_SOCKET` to use a tmux server of your own.

A row drives its clip.

```json
"example-load-lab-k6-live-yaml": {
  "command": "miniperf k6-live.yaml",
  "view": "dashboard",
  "interaction": "a, Esc",
  "expect": ["0 failed"],
  "caption": "..."
}
```

With `"view": "dashboard"` each line of `command` is typed into a 100 by 24 terminal. The recorder takes a frame when the dashboard changes, holds the finished screen, presses `q` and takes the closing lines. `interaction` lists keys (`Esc`, `Enter`, `Tab`, `Up`, `Down` or a character), pressed 8 seconds into the run or on the finished screen of a shorter one. Close any sheet the keys open, or the finished screen stays hidden. `expect` lists text the output must hold. `consent` (a character such as `y`) answers the one question that ends in `[y/N]` before the dashboard opens; the recording shows the question and the answer, and fails if the question never comes. Without `view` the command is recorded as plain text in 120 columns, which is for commands that run no test.

The recorder writes the output (what the terminal kept), exit code, image size and SHA-256 of both files back into `captures.json`. The poster is the finished screen. A GIF over 400 KB is saved again with fewer frames of the run; the hero clip is exempt. It refuses to save a clip when the exit code is not the expected one, the output reports an error although the command exited 0, or the output contains a home path, user name, host name, token-like text or a retired product name. `terminal-results` and `terminal-control` also write the four still screens that `docs/terminal.md` links (`terminal-explain`, `terminal-help`, `terminal-review`, `terminal-applied`). `compile` types the plan, compile and frozen replay commands in one terminal for the home page. The target ports are fixed at 8787, 8789 and 41417 to 41419, so stop anything that uses them first and record one clip at a time.

To try a recording without touching the site, write the media and the manifest to another folder. `--rows` replaces rows for that trial.

```sh
python3 site/record.py --out ../clip-trial --rows ../rows.json example-api-first-run-books-yaml
```

Check all clips with `python3 site/audit_clips.py`. It builds the site, or reads one with `--site BUILT_SITE`, and fails a clip that lacks a finished run for its test file, comes from an older build than most others, shows a command its page does not, or shows an agent on the recording machine being checked.

Clips that drive third-party programs (ApacheBench, Siege, Tsung, Maven and Gatling, Python and npm test runners, .NET, a headed Chrome) read them from a folder you prepare outside the repository and name with `CLIP_TOOLS`; `site/record_tools.py` lists what each clip expects there, and the `MINIPERF_*_PATH` variables, `RECORD_EXTRA_PATH` (tool directories for `PATH`) and `CLIP_DISPLAY` (a private virtual display) locate the rest. Nothing is installed system-wide. The `remote-*` clips run against `site/record-bridge.mjs`, a loopback worker that serves one folder through the documented bridge contract. `cmd-record` opens Chrome on the virtual display and `site/record-click.py` plays the person: one real X click on **Reserve book**, then Enter in the terminal.

## Re-record the hero clip

`site/record_hero.py` records `assets/tours/hero.{gif,png,mp4,webm}` for the home page, the first docs page and the top of `README.md`. Part 1 runs `examples/hero/checkout-ramp.yaml` in the live terminal UI while 25 users start over 20 seconds (failed users stop, so about 11 are active at once; if that changes, update the caption in `README.md`, `site/index.html` and `site/recordings.py`). Part 2 runs `examples/hero/checkout-ai.yaml` with one `--break` per guidance line in a headed Chrome on a private virtual display (`CLIP_DISPLAY`, 1280x800); at each pause the recorder grabs the display, highlights the guidance line that is about to run and continues. With `HERO_KEY_FILE` (a shell env file) and `HERO_KEY_NAME` a hosted vision model answers the photo check; without them the loopback stand-in `site/record-inference.mjs` does. The caption names whichever answered. Set `HERO_SESSION` to a unique tmux session name, and free ports 8794 and 41417 first. The checkout steps run against the live demo store.

The recorder checks terminal text, panel text and window titles for leaks, and `site/check_library.py` re-checks the stored output and asset hashes. Text inside the browser pixels is not scanned: look at every frame in the printed `hero-frames` folder before committing.

```sh
CLIP_DISPLAY=:99 python3 site/record_hero.py
```

## Keep the reference complete

Document user installation with `npx @maxoperf/miniperf --help` or `npm install -g @maxoperf/miniperf`. Use the installed `miniperf` command for subsequent examples. State minimum versions for new features. Keep dry-run options and response field names literal.

The build reads the option declarations in MiniPerf's journey commands and the registered executor maps from the local build. Update `site/options.mjs`, `site/ref/options.json` and the relevant manual parser references together when adding commands. Record new configuration, native capability boundaries and controls in `site/ref/`. Each executor requires an entry in `executors.json` and its own terminal capture. Every other built-in part requires `site/ref/modules/<category>/<id>.md` with a complete YAML example. The build compares both with `miniperf plugin list --built-in`, publishes one page per part and one page per category with every example, and fails when a part has no page. Check the directory, command filter, Markdown index and search links. Use a fresh build before running the website checks.

## Release notes

Build from a full checkout with tags. The [release history](https://miniperf.io/releases/) uses the same data as GitHub Releases and the npm README. Inspect it with `node scripts/ci/release-notes.mjs history`. A shallow local checkout only shows the two backfilled versions. Verify links, version dates and install commands after the automatic Pages deployment for a CLI release. Site-only deployments still use the manual Site workflow.
