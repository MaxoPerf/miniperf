# Test a change to the engine

Checks for people who change MiniPerf: compiler changes, local models, native monitors and compatibility between versions. Run them from a built checkout.

## Exercise a repair through Codex

From a built checkout on Linux, use the installed Codex app server, Python 3 and a local OpenAI-compatible model with JSON schema support. The following fixture creates a temporary Codex home, project, HTTP target and project API stand-in. Replace 8080 with your model server port.

```bash
python3 scripts/ci/codex-journey.py --port 8080 --healthy /ready
python3 scripts/ci/codex-journey.py --port 8080 --healthy /health
```

The script drives the installed client through its app-server protocol. It declines the first create request, approves a second one and checks the written project. The first debug request returns 404. The model extracts a replacement path from a supplied service notice. The fixture checks that choice before proposing the edit, applying it with approval, running the same test again and comparing the restored project bytes. The two commands use the same choices with different notices. Expect two HTTP hits per command, first /missing and then the path from the notice. Transfers generate no additional target requests.

The tool sequence and approval decisions are scripted. This verifies the actual client transport and a constrained local inference. It does not measure autonomous tool selection or production authorization. To check a separately installed package, pass `--cli /absolute/path/to/dist/cli.js`.

## Run the native checks

Install Linux Xvfb, `xdpyinfo` and pytest to exercise display inheritance. From the miniperf checkout, the following commands also qualify a pinned Appium executable in a temporary directory. Appium package lifecycle scripts are disabled for the server-only check.

```sh
appium_dir=$(mktemp -d)
npm install --prefix "$appium_dir" --ignore-scripts --no-audit --no-fund appium@1.22.0
npm run build
MINIPERF_APPIUM_BINARY="$appium_dir/node_modules/.bin/appium" \
MINIPERF_TEST_PYTEST="$(command -v pytest)" \
node --test test/service-appium.test.mjs test/service-virtual-display.test.mjs
```

The version check reads the binary's reported version and the native server's response. The Xvfb checks connect two X clients, run a pytest workload, verify that a failed launch releases display ownership, and stop a live display to verify failure propagation.

## Verify a compiler change

From the repository root with dependencies installed, run the focused contracts. They use local fixtures and controlled provider responses.

```sh
npm run build
node --test test/journey-compile.test.mjs test/journey-progress.test.mjs
node --test --test-name-pattern='publishes no scenario|pending batch' test/journey-cli.test.mjs
```

Check that a provider failure preserves the previous lock, a newer scenario survives an older reply and progress events omit prompts. These checks cover local behavior. A hosted release also needs an independent round trip against its deployed API and a separate managed execution check.

## Verify a local model with an MCP server

From a built checkout with Chrome installed, replace the endpoint and model alias below. The integration check starts a temporary local site and writes a disposable stdio server. It submits a synthetic instruction and tool data to the loopback model.

```sh
node scripts/ci/tool-journey.mjs http://127.0.0.1:8080/v1 vision
```

Expect one lookup, one compiled click and visits to `/` and `/done`. The script checks the exact fresh selector before launching Chrome. The fixture freezes the reviewed actions, inspects the archive for an empty permission list and deletes the original server script before replay. The freeze pass uses the dependency scanner on all pinned scenarios, branches and hooks to decide whether to omit the registry. It checks the resulting execution again and compares the resolved steps against the original lock. Frozen replay must make no further lookup.

## Qualify a local vision model

From a built checkout, run `node scripts/ci/vision-journey.mjs http://127.0.0.1:8080/v1 vision` against a loopback server with structured multimodal chat completions. Set `MINIPERF_TEST_CHROME` to an executable path or install Chrome. The script starts two concurrent browser contexts for each check. It requires the same element metadata, different screenshot bytes and distinct observation IDs.

The first pair checks a red and a blue background against the same assertion. A false assertion on blue is required. The second pair swaps two buttons with the same accessible name. Each page records the actual clicked index in its title. The model must select the red button on opposite sides in one decision per page. A timeout, stale reference, wrong element or extra observation fails the check. Keep the 20-second runtime deadline when comparing providers.

The reference run used llama.cpp build b13146 with two slots, an 8192-token total context, temperature zero and the vision alias. Both model files came from `ggml-org/Qwen3-VL-2B-Instruct-GGUF` revision `ea6a11058182570be6436b9a2e4ee7f7b49f908d`.

| File | SHA-256 |
| --- | --- |
| `Qwen3-VL-2B-Instruct-Q8_0.gguf` | `b7802e29f71a9e5b5e3f83f613df898a2204342dcea71a231ea501d481813c39` |
| `mmproj-Qwen3-VL-2B-Instruct-Q8_0.gguf` | `69066c8f279ec85ff48ab4059f6ebba0d2932ca57667f2bbdac7d9805bca9e7b` |

### Browser element lifetime

The journey engine resolves selector templates once on entry to each element loop. The browser session owns a map of active element names to Playwright handles and frames. A nested loop saves the previous binding, visits a snapshot of handles, then restores the binding and disposes its handles in a finally block. The ordinary variable scope holds loop counters and explicitly saved results. Handles stay inside the browser session, outside tool arguments, provider payloads and compilation locks. See [the executable example](../examples/api/journey/elements.yaml).

### Keep execution order separate from lock order

The compiler indexes source paths after flow expansion. Each AI path has one preparation job whose actions can execute on multiple visits. The driver uses the same loop implementation as the run engine. It resolves variables for each visit and evaluates only the selected branch. A provider selection is checked against its observed element before the first click.

Lock fingerprints depend on the source prefix. The compiler advances that prefix in file order until it needs an unresolved output digest. It can execute a later branch first and fill the remaining digests when the earlier branch runs. A matching cached prefix is checked before starting live traffic. Once all required entries exist, it assembles the executable steps and checks source and dependency revisions before publication. A failure leaves prior locks intact. External changes already made by the test remain in effect.

### Evaluate a runtime prerequisite during compilation

The live driver checks the evaluator’s declared vision capability and tool trust settings before opening a page. Compilation strips inactive alternatives from the executable step and leaves its runtime mode intact. The browser session, variable scope, request headers and loop bindings span both kinds of steps. A runtime read writes the selected local value to the step's save destination. A runtime type resolves its input locally. After a successful click or type, the session marks the page for settling before the next observation.

The same runtime evaluator checks screenshots, node identity and actionability in both passes. Playwright masks form controls and marked private content during capture. MiniPerf fills those rectangles and one extra CSS pixel on each side with opaque black in the PNG before inference and comparison. This covers the fringe Chrome can paint around a character or control. A change to a visible pixel outside the padded masks still invalidates an action. Inspect the rest of the page before sharing it with a provider. The masks cannot identify every sensitive value on a page. During live compilation it also checks the YAML revision around inference and before a mutation. A changed source produces `RUNTIME_AI_SOURCE_CHANGED`. Each live compile has its own budget. A free session opens on the first runtime visit, admits only runtime instructions and closes on success or error. See the [mixed example](../examples/api/journey/mixed.yaml).

## Test compatibility across installations

From a built Git checkout with npm's cache populated, run `bash scripts/ci/journey-peers.sh > peers.json`. The script needs the Git history containing the previous revision pinned in the script. It builds that revision and installs two independent production CLI and SDK pairs, using npm's cache where it can. CI runs it on every push. The receipt includes package hashes because both development builds can advertise the same package version.

Read each matrix row as one writer and one reader. A reader must validate every shared historical fixture, reject an unsupported archive version and a wrong digest, preserve the unversioned YAML and lock bytes, and replay the restored flow with one loopback GET. An older reader can run that flow even if its schema catalog lacks the editor schema. A newer lock containing a scheduled tool call requires a compatible reader. The script checks that the old reader stops before the tool runs and that the current reader executes it once with explicit trust.

The `ordered` receipt tests the grammar boundary directly. The previous installation compiles a one-action mapping. The current CLI accepts the frozen lock. When the current compiler replaces that mapping with two ordered checks, the older worker must reject the new source before its first request and leave the lock intact. Upgrade all readers before using list syntax in a shared project. Existing projects can keep the original mapping for a single action.

## YAML key compatibility

`src/journey/yaml-keys.ts` resolves keys by their position in the native grammar.
The parser reads source locations from the original document. Execution timing
uses `src/journey/timing-keys.ts`. Shared flow and page bytes stay intact for
hashing. Source edits address the literal key. Project schema 1.3.0 adds both
spellings to the editor while keeping earlier validators available. The YAML
file still declares `version: 1`. Rebuild a lock when changing the source.

For a new key add a pair of fixtures with equivalent plans, a duplicate spelling
failure and a literal payload containing both names. Check the CLI and local MCP
from the same workspace. Use an alias-aware runner and inspector together
before uploading a project that uses the new spellings.

## Check the ServerAgent monitor

The native test uses the upstream Linux amd64 ServerAgent 2.2.3 archive. It runs the public CLI with a real Java agent in a network namespace containing only loopback, and checks its memory reading against `/proc/meminfo`. In that namespace select the extracted directory via `MINIPERF_TEST_SERVERAGENT_DIR` and the Java executable via `MINIPERF_TEST_JAVA`, then run `node --test test/service-server-agent.test.mjs` from a built checkout.

For a full qualification run on a host with other network interfaces, set `MINIPERF_TEST_SERVERAGENT_DIR` to the extracted Linux amd64 release directory and `MINIPERF_TEST_SERVERAGENT_IMAGE` to a locally available Linux amd64 container image containing Node 22 and Java. Then run `npm run test:qualification`. Each native peer test starts an isolated child with Docker's `--network none` and read-only mounts, checks its measured result and exits. Set `MINIPERF_TEST_SERVERAGENT_IMAGE_JAVA` if Java is outside the container's PATH. The dedicated Linux CI job verifies the release archive and uses an isolated network namespace containing only loopback for the same two native cases.
