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

The static library groups every tracked guide, SDK and agent reference, example and fixture. Docs search includes their titles, topics and source paths. Mobile readers can use **Library** in the header. Each entry also has a direct link in `llms.txt`.

After building, run these checks with the local server above running.

```sh
python3 site/check_library.py ../miniperf-public
MINIPERF_TEST_CHROME=/usr/bin/google-chrome node site/check-library.mjs http://127.0.0.1:8090
```
