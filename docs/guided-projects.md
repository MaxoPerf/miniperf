# Guided projects

One guide and one project for each topic. `test/guided-projects.test.mjs` checks that every project is accepted by MiniPerf. The test in the last column executes one of them.

| Topic | Guide | Project | Executed by |
| --- | --- | --- | --- |
| http | `site/ref/journey.md`, Smallest useful API journey | `examples/journey/lookup.yaml` | `test/journey-cli.test.mjs` |
| browser | `site/ref/browser.md`, A complete browser journey | `examples/journey/browse.yaml`, `examples/page-object/run.yaml` | `examples/page-object/verify.test.mjs` |
| mixed | `site/guides/cloud-scale.md`, Run the two executors together | `examples/journey/mixed.yaml`, `examples/mixed-load/load.yaml` | `test/api-intent-cli.test.mjs` |
| scheduling | `docs/journeys.md`, Schedule local load | `examples/hero/checkout-ramp.yaml` | `test/guided-projects-run.test.mjs` |
| scaling | `site/guides/cloud-scale.md`, Run the two executors together | `examples/journey/resize.yaml` | `test/journey-resize.test.mjs` |
| headers | `site/ref/journey.md`, HTTP request keys | `examples/journey/quoted-fields.yaml` | `test/guided-projects-run.test.mjs` |
| session-transfer | `site/ref/browser.md`, Read, save and share state | `examples/guided/session-transfer.yaml` | `examples/guided/verify.test.mjs` |
| extraction | `site/ref/journey.md`, API assertions, extraction and saved responses | `examples/journey/lookup.yaml` | `test/journey-cli.test.mjs` |
| datasets | `site/ref/journey.md`, Datasets and allocation | `examples/journey/datasets.yaml` | `test/journey-managed.test.mjs` |
| user-isolation | `docs/isolation-and-timing.md`, Isolate independent cases | `examples/journey/state.yaml` | `test/guided-projects-run.test.mjs` |
| shared-state | `site/ref/journey.md`, Shared state and synchronization | `examples/journey/shared-workers.yaml` | `test/journey-shared-workers.test.mjs` |
| secrets | `docs/journeys.md`, Store local secrets | `examples/guided/secrets.yaml`, `examples/journey/sign-in.yaml` | `test/guided-projects-run.test.mjs` |
| tunnels | `site/guides/tunnels.md`, Run locally with no public endpoint | `examples/journey/tunnel.yaml` | `test/journey-freeze.test.mjs` |
| browser-families | `site/ref/browser.md`, Browser selection and options | `examples/journey/browsers.yaml`, `examples/browser-selection/firefox.yaml` | `examples/browser-selection/verify.test.mjs`, `test/guided-projects-run.test.mjs` |
| failure-criteria | `site/ref/results.md`, Pass/fail rules | `examples/checkout/run.yml` | `test/guided-projects-run.test.mjs` |
| filtered-hdr | `docs/result-diagnosis.md`, Read a filtered percentile | `examples/checkout/run.yml` | `test/guided-projects-run.test.mjs` |
| ldjson | `docs/result-diagnosis.md`, Replay functional LDJSON | `examples/functional-replay/replay.yml` | `test/diagnosis-guides.test.mjs` |
| error-body-diagnosis | `docs/result-diagnosis.md`, Find out why a request failed | `examples/functional-replay/replay.yml` | `test/diagnosis-guides.test.mjs` |
| timing | `docs/isolation-and-timing.md`, Compare local and cloud timing | `examples/journey/quoted-fields.yaml` | `test/guided-projects-run.test.mjs` |

Every executor in the executor reference (`site/ref/executors.json`) has its own project, loaded by the same test. Read [how to compare local and cloud timing](isolation-and-timing.md) before you compare measured times.
