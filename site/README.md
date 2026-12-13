# MiniPerf.io

The static site builds from the checked-out docs, agent skill and tracked examples. The Lab is a browser simulation. The downloadable library runs on localhost and the visual assertion requires an image-capable agent.

## Build and preview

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

Publish only the generated directory. The preview archive must match the checkout. The build intentionally fails if the archive or an example is missing. Refresh the quickstart lock excerpt after changing the example. Update the developer guide, agent guide, Lab and browser tests together whenever the execution contract changes.

The Checkout tab replays recorded MaxoMart screens without contacting the store. Its two-word checkout instruction uses the store context in maxomart.md. The example uses synthetic generation to reproduce the recorded demo values. The recorded screens predate the change from supplied to generated data. The lock records the reviewed SDK compiler response. The run used one guest, one iteration and an extra screenshot after confirmation. The visual evaluator checked the masked product image before submission. Run the offline consistency check with `node --test test/journey-checkout.test.mjs` after building. Never refresh the order by running the public site from CI.

## Verify the library

The static library groups every tracked guide, SDK and agent reference, example and fixture. Docs search includes their titles, topics and source paths. Mobile readers can use **Topics** or search from the header. Each entry also has a direct link in `llms.txt`.

After building, run these checks with the local server above running.

```sh
python3 site/check_library.py ../miniperf-public
MINIPERF_TEST_CHROME=/usr/bin/google-chrome node site/check-library.mjs http://127.0.0.1:8090
```

## Add a guide or an example

Write a Markdown guide under `site/guides/` with an H1 title, a short opening paragraph, working commands, expected observations and failure handling. Register the topic and navigation label in `site/catalog.py`. Guide links resolve relative to the Markdown file. Link to the actual fixture inside `examples/` so the generated page opens its article.

Every tracked example YAML needs comments that explain the purpose and the important fields. Add a record keyed by repository path in `site/example-notes.json` with `title`, `why`, `read`, `verify` and `command`. Describe required permissions, traffic and file writes before the command. For a fragment, use an executable parent and explain the relationship. Verify the command and its failure case against the same CLI package as the download.

The walkthroughs illustrate control flow. They do not execute commands. Keep slide text within the viewport and only include verified observations. With ffmpeg and Chrome installed, regenerate the GIFs and reduced-motion posters from the root of the repository.

```bash
set -euo pipefail
export MINIPERF_TEST_CHROME=/usr/bin/google-chrome
scratch=$(mktemp -d "$HOME/.miniperf-walkthrough-XXXXXXXX")
trap 'rm -r -- "$scratch"' EXIT
node site/walkthroughs.mjs
python3 site/watch-examples.py "$scratch/examples.json"
node site/walkthroughs.mjs "$scratch/examples.json"
```

Include the generated media in the change. Rebuild the preview archive after editing examples. The site check compares the YAML file on disk with both the raw download and its entry in the ZIP. Re-run the local and managed image comparisons after changing the preview archive.
