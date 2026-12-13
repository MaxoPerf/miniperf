# MiniPerf.io

The static site builds from the checked-out docs, agent skill and tracked examples. The Lab is a browser simulation. The downloadable library runs on localhost and the visual assertion requires an image-capable agent.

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
MINIPERF_TEST_CHROME=/usr/bin/google-chrome node site/check-library.mjs http://127.0.0.1:8090
```

## Add a guide or an example

Write a Markdown guide under `site/guides/` with an H1 title, a short opening paragraph, working commands, expected observations and failure handling. Register the topic and navigation label in `site/catalog.py`. Guide links resolve relative to the Markdown file. Link to the actual fixture inside `examples/` so the generated page opens its article.

Every tracked example YAML needs comments that explain the purpose and the important fields. Add a record keyed by repository path in `site/example-notes.json` with `title`, `why`, `read`, `verify` and `command`. Describe required permissions, traffic and file writes before the command. For a fragment, use an executable parent and explain the relationship. Verify the command and its failure case against the same CLI package as the download.

### Highlight every code block

Declare the language on every fenced block, including short commands and YAML fragments. For generated snippets use the same language class as the Markdown renderer. Add new file types to `LANGUAGES` in `site/syntax.py`. The shared build step escapes tokens, checks that their concatenation matches the input and uses the palette in `assets/docs.css`. Keep token markup out of Markdown, downloads and clipboard text. Plain text is for prose and output only.

### Record the operation at the point of use

Use the installed CLI and the local fixture. Record real terminal frames or browser interactions. Show the input, the command and its observed outcome. Do not substitute animated explanations. Never use help, lint or usage output as a demonstration. Use plan output only for planning, and identify offline reviews and loopback fixtures. Each executor must run and report its observed outcome. Never imply that it completed a cloud launch or called an AI provider. Avoid credentials, usernames, private paths and unrelated windows in every frame.

The current recordings use an isolated Xterm with 93 columns and 17 lines. Capture the example, type the command, capture it before Enter, then capture its result. Leave enough time to read each frame. The load examples use plain output filtered to the final lines. Keep pipeline failure propagation enabled and check exit codes before publishing. The checkout replay intentionally returns 3. Use a fresh loopback fixture for each repeatable experiment.

Save a looping GIF and a same-size PNG poster under `site/assets/tours/`. The example basename is `example-` followed by the path below `examples/` in lowercase with runs of punctuation replaced by a single hyphen. Map guide recordings to a nearby command in `site/recordings.py`. Each YAML article shows its clip after the command. Keep keyboard controls, direct links and reduced-motion posters accessible. Refresh the recording when the example, CLI behavior or terminal layout changes.

Update `site/captures.json` in the same change. Record the exact shell command, actual filtered standard output and error, exit code, caption and SHA-256 of both the GIF and the PNG. For interactive recordings document the keys pressed. For stitched walkthroughs list the source recordings in order. Never edit the measured output. Check that the last frame matches the result and that every command is legible. The build rejects untracked media, changed digests, missing outcomes, usage screens and incorrect command associations. The browser check exercises playback and reduced motion.

Include the generated media in the change. Rebuild the package after editing examples. The site check compares the YAML file on disk with both the raw download and its entry in the ZIP. Re-run the local and managed image comparisons after changing the package.

## Keep the reference complete

Document user installation with `npx @maxoperf/miniperf --help` or `npm install -g @maxoperf/miniperf`. Use the installed `miniperf` command for subsequent examples. State minimum versions for new features. Keep dry-run options and response field names literal.

The build reads the option declarations in MiniPerf's journey commands and the registered executor maps from the local build. Update `site/options.mjs`, `site/ref/options.json` and the relevant manual parser references together when adding commands. Record new configuration, native capability boundaries and controls in `site/ref/`. Each executor requires an entry in `executors.json` and its own terminal capture. Check the directory, command filter, Markdown index and search links. Use a fresh build before running the website checks.
