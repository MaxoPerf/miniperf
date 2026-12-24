# Push, pull and version projects
<!-- navigation {"group":"cloud"} -->

Compare revisions before uploading files. Preserve the local result and the exact source that produced it.

See [MaxoPerf upload requirements](https://maxoperf.com/docs/academy/by-engine/miniperf-fundamentals/) before sending files. Managed actions require a compatible deployment and authorization.

## Exchange projects with MaxoPerf

These development commands require the matching MaxoPerf project API. Use a project where you can edit tests. Set MAXOPERF_ORIGIN to the HTTPS API origin without a path, ACCOUNT_ID and PROJECT_ID to the destination identifiers, and MAXOPERF_TOKEN to your bearer token in the environment. Keep the token out of YAML and shell history. HTTP is available only on loopback for local development.

Preview the transfer in Bash. The preview reads the current remote revision. Review the destination, changed files, missing bindings and local connections. Inspect every file for sensitive contents before sending it.

The file [`miniperf.yaml`](../../examples/api/journey/miniperf.yaml):

<!-- file: examples/api/journey/miniperf.yaml -->
```yaml
# Follow a book from API lookup to browser reservation
# The Reserve transaction imports lookup.yaml. Its bookId goes into catalog.link
# along with config.origin. The saved URL feeds go. The AI instruction specifies
# the #reserve selector.
version: 1
name: Reserve a book
config:
  origin: http://127.0.0.1:41417
headers:
  X-Reader: "reader-${user.id}"
tools:
  catalog: ./catalog.mjs
scenarios:
  reserve:
    browser: chrome
    steps:
      - transaction: Reserve
        steps:
          - use: ./lookup.yaml
          - call: catalog.link
            with:
              id: ${bookId}
              origin: ${config.origin}
            save: url
          - go: ${url}
          - id: reserve
            ai: "Click CSS #reserve"
          - assertText:
              locators: [{by: id, value: status}, {by: css, value: "output"}]
              expected: Reserved
reporting:
  - module: passfail
    criteria:
      - fail > 0%
```

```bash
target=(--origin "$MAXOPERF_ORIGIN" --account "$ACCOUNT_ID" --project "$PROJECT_ID" --name library --token-env MAXOPERF_TOKEN)
miniperf cloud diff examples/api/journey/miniperf.yaml "${target[@]}"
miniperf cloud push examples/api/journey/miniperf.yaml "${target[@]}" --json
```

Replace REVISION with the preview's local hash. For updates copy both the base hash and the base sequence from the preview. A concurrent change stops the update. Pull the other copy into a new directory, merge changes locally and preview again.

```bash
miniperf cloud push examples/api/journey/miniperf.yaml "${target[@]}" --apply --revision REVISION --base new
miniperf cloud pull "${target[@]}"
miniperf cloud pull "${target[@]}" --apply --revision REVISION --output library-copy
miniperf cloud sync examples/api/journey/miniperf.yaml "${target[@]}" --direction push
```

Use sync with an explicit push or pull direction to compare both copies before transferring. Review the downloaded code and restore local secret bindings before running it.

## Pin a local run to a project revision

For the library example, start `node examples/api/journey/server.mjs` in another terminal, install Chrome and review [the local tool](../../examples/api/journey/catalog.mjs) before trusting it. Compile first, then inspect the project manifest. Use its full `revision` for `REVISION`. Pick a new results directory for each pinned run.

```bash
miniperf compile examples/api/journey/miniperf.yaml
miniperf project pack examples/api/journey/miniperf.yaml --json
miniperf run examples/api/journey/miniperf.yaml --frozen --trust-tools --project-revision REVISION --json
```

The SDK accepts the same pin. Pass the hash you reviewed, including changes to flows, datasets and locks.

```js
import { runJourney } from '@maxoperf/miniperf';

const report = await runJourney('examples/api/journey/miniperf.yaml', {
  frozen: true,
  projectRevision: 'REVISION',
  trustTools: true,
  directory: 'library-results',
  onExecutionStart: () => console.log('Starting scenario workers'),
  signal: AbortSignal.timeout(60000)
});
console.log(report.directory);
```

The terminal stays in `STARTING` during validation, compilation and run setup. The SDK calls `onExecutionStart` once before dispatching scenario workers. This is when the terminal switches to `RUNNING`. A project that fails validation goes straight to `FAILED`. Wait for samples to confirm traffic.

If another writer updates the cloud project, keep the original results directory intact. Add `--at REVISION` to both upload commands below to select the original snapshot. For MCP, set `at` on `cloud_preview`. A mismatched revision stops the transfer. The local `project.revision` file contains only the source hash. It cannot certify the run or its environment.

## Upload local results

To share a completed local test, check that the destination revision matches the project you ran. Replace RESULTS_DIRECTORY with its output directory and DIGEST with the report hash from the first command.

```bash
miniperf cloud upload-results RESULTS_DIRECTORY "${target[@]}"
miniperf cloud upload-results RESULTS_DIRECTORY "${target[@]}" --apply --revision REVISION --digest DIGEST
```

Open **Local results** on the MaxoPerf project page to inspect totals, failures and percentile timings. Anyone with project viewing access can inspect these external summaries. The revision associates a report with a snapshot. It cannot prove which code produced the samples. Transfers never start a managed test or allocate runners.

## Share results with MaxoPerf

Create a local report from the `failed` directory that the [JMeter import](import-results.md#inspect-a-failed-assertion) saved. The original exit code stays in the source directory. The report includes per-second counts and timing histograms with hashed labels. It omits raw messages and bodies. Identical label hashes can still be matched across reports.

```bash
miniperf project report failed --output checkout-report.json --json
```

Open the file and check the totals. A replay report carries `schemaVersion: 2`, `executor: external-results-loader`, `provenance: external` and `trusted: false`. Request-only sources stay request-only. Missing outcomes, inconsistent counts or unmeasured timings can prevent export. Use `miniperf inspect` to investigate those files.

For a matching project already in MaxoPerf, set the API origin, account, project ID, source name and token in your environment. Use Bash for the array below. First inspect the destination and the report digest.

```bash
target=(--origin "$MAXOPERF_ORIGIN" --account "$ACCOUNT_ID" --project "$PROJECT_ID"
        --name "$SOURCE_NAME" --token-env MAXOPERF_TOKEN)
miniperf cloud upload-results failed "${target[@]}"
```

Check the project revision against the actual source of the measurements. Set `REVISION` and `DIGEST` to the reviewed SHA-256 values before applying.

```bash
miniperf cloud upload-results failed "${target[@]}" --apply --revision "$REVISION" --digest "$DIGEST"
```

Open **Local results** on the project. Repeating the same upload returns the saved report. Uploading evidence starts no load generators.

## Compile an uploaded source into a separate copy

Project editors can list uploads and restores without downloading files. Unlike the name-scoped local MCP tool `cloud_sources`, the CLI lists the whole project. Results are newest first. Restoring an older revision creates a new sequence and preserves its hash.

```bash
miniperf cloud sources --origin "$MAXOPERF_ORIGIN" --account "$ACCOUNT_ID" --project "$PROJECT_ID" --token-env MAXOPERF_TOKEN --json
```

Use the Bash target above with a project containing unpinned AI steps. Auto and compiled steps can reuse valid locks. Choose [compile-on-run](switch-modes.md#compile-an-instruction-on-every-run) for fresh resolution. Supply its uploaded SHA256 revision and an existing test ID in the same project. Choose an unused output name and a fresh request key. Preview works offline.

```bash
selection=("${target[@]}" --revision "$SOURCE_SHA" --test "$TEST_ID"
           --output library-frozen --max-calls 2 --key library-compile-001)
miniperf cloud compile "${selection[@]}"
```

Check the destination, source revision and call limit (0 to 100). Applying can send instructions to the configured AI provider and consume quota. Only proceed with approval for that cost.

```bash
miniperf cloud compile "${selection[@]}" --apply --authorize-generation
```

If interrupted, look up the receipt with the exact same inputs. This never calls the model.

```bash
miniperf cloud compile-status "${selection[@]}"
```

For `pending` or `missing`, check again before taking action. For `failed`, investigate the reason before approving a new attempt with a fresh key. For `ready`, pull the returned name and revision into a new directory. Inspect the generated actions and locator order before registration. The source remains intact. Generation grants no runtime AI permission and starts no load.

#### Review and compile with the Node SDK

The named client lists only the configured project file. Select a reviewed revision by its full hash. Keep the selection and request key if the connection drops. This example separates preview, approval and recovery so a restart never implicitly repeats a generation request.

```js
import { managedJourneys } from '@maxoperf/miniperf';

const client = managedJourneys({
  origin: process.env.MAXOPERF_ORIGIN,
  account: process.env.ACCOUNT_ID,
  project: process.env.PROJECT_ID,
  name: 'library',
  tokenEnv: 'MAXOPERF_TOKEN'
});
const selection = {
  revision: process.env.SOURCE_SHA,
  testId: process.env.TEST_ID,
  output: 'library-frozen',
  maxCalls: 2,
  key: 'library-compile-001'
};
if (process.env.ACTION === 'status') {
  console.log(await client.compilationStatus(selection));
} else if (process.env.ACTION === 'generate') {
  // Obtain the digest from the person who approved the preview.
  console.log(await client.compile(selection, {
    confirm: process.env.APPROVED_DIGEST,
    authorizeGeneration: true
  }));
} else {
  console.table(await client.sources());
  console.log(await client.previewCompilation(selection));
}
```

Changing the destination, revision, test, output, budget or key invalidates the approval digest. A successful response names a frozen copy. Pull and inspect it before you authorize any load.

## Prepare a report without sending test traffic

Run `miniperf project report RESULTS_DIRECTORY --output report.json` against a completed native journey or external results import. Built-in journey reports use schema version 1. Frozen native HTTP reports use version 3 and name the driver in `executor`. Imported reports use version 2 with `executor: external-results-loader` and permit a request-only report without creating parent samples. All three are untrusted. Add `--json` for machine-readable output. The SDK equivalent is `await externalReport(directory)`. The reader verifies the local KPI and error files, reconciles the outcome counts and emits per-second buckets with hashed labels. It omits raw messages, recordings and model responses. Hashed labels can still be correlated across reports.

The report marks its provenance as external and untrusted. These commands work offline.

For a local agent, use the read-only MCP tool `project_manifest` with a workspace-relative YAML path. It returns a revision, byte size, file count and binding counts. Use `results_export_preview` with a relative results directory to get the report identity, provenance and summary statistics. Both tools omit source, filenames and raw evidence. The CLI handles writing the reviewed files.

## Move a project between local workspaces

From the repository root, review the exact files and binding names first.

```sh
miniperf project pack examples/api/journey/miniperf.yaml --json
```

Check the source, referenced data and tools before sharing. Supply the reviewed digest in place of REVISION. The second pack checks that the bytes still match. Inspect and compare the bundle before you unpack it into a new directory.

```sh
miniperf project pack examples/api/journey/miniperf.yaml --output library.json --revision REVISION
miniperf project inspect library.json
miniperf project diff library.json examples/api/journey/miniperf.yaml
miniperf project unpack library.json --output other-workspace --revision REVISION
miniperf plan other-workspace/miniperf.yaml
```

The [SDK example](../../examples/api/journey/exchange.mjs) performs the same round trip. Run it with the YAML path alone to preview. Pass an existing output directory and reviewed revision as the next two arguments to write the bundle and another workspace.

The manifest includes referenced project files and an existing compilation lock. The bundle preserves comments and binary files using base64. It is readable by anyone holding the file. A digest detects byte changes but cannot identify its publisher. Review the code before running it. Bind named credentials on the new machine and install external dependencies separately. The scanner can reject common credential patterns but cannot recognize every sensitive value. Bundles accept up to 512 files and 16 MiB of decoded data.

## Reproduce a run after the project changes

Save the 64-character revision from the original push receipt. If a teammate updates the project, use that saved value for REVISION below. These commands compare your current files to the selected revision, inspect its contents and restore them into a new directory.

```bash
miniperf cloud diff examples/api/journey/miniperf.yaml "${target[@]}" --at REVISION --json
miniperf cloud pull "${target[@]}" --at REVISION
miniperf cloud pull "${target[@]}" --at REVISION --apply --revision REVISION --output original-copy
```

With JSON output, `selectedRevision` identifies the requested cloud version. On a diff, `revision` identifies your local files. Inspect the restored source, lock and named bindings before a frozen run. A missing version or a response containing a different version stops the transfer. Restoring a copy leaves the current cloud version unchanged.

If you finished the local run before that update, attach its results to the original version. Preview first, then confirm the same project revision and report digest.

```bash
miniperf cloud upload-results RESULTS_DIRECTORY "${target[@]}" --at REVISION
miniperf cloud upload-results RESULTS_DIRECTORY "${target[@]}" --at REVISION --apply --revision REVISION --digest DIGEST
```

## Move a Git project between workspaces

Use the source project’s target array from the exchange example. Pull into a fresh directory, even when you already have a working copy. Review the project before granting tools access. MiniPerf transfers referenced files, including local imports from your tools. It leaves Git metadata and unreferenced files behind. Keep Git history in your repository.

```bash
miniperf cloud pull "${target[@]}" --json
miniperf cloud pull "${target[@]}" --apply --revision REVISION --output transfer
dest=(--origin "$MAXOPERF_ORIGIN" --account "$DEST_ACCOUNT_ID" --project "$DEST_PROJECT_ID" --name library --token-env DEST_TOKEN)
miniperf cloud push transfer/miniperf.yaml "${dest[@]}" --json
```

Substitute the source revision from the first preview and use the actual entry filename. Confirm the destination account, project, name and file hashes. For a new name, check that `base` is `new` and that the revision matches the source. If the destination already has content, inspect `cloud diff` and resolve any differences before applying.

```bash
miniperf cloud push transfer/miniperf.yaml "${dest[@]}" --apply --revision REVISION --base new
miniperf cloud diff transfer/miniperf.yaml "${dest[@]}" --json
```

Expect empty `added`, `changed` and `removed` arrays. Inspect `missingLocalBindings` on the machine that will run the test. For a reference such as `${secret.READER}`, use the destination’s secret manager for managed runs. For local replay, use `miniperf secret set READER --for transfer/miniperf.yaml` with the actual entry file. The transfer never copies your environment. A project that uses a reviewed local tool also needs `--trust-tools` to execute. The destination has its own update sequence. To share an external report there, explicitly upload it to that project.

## Make an older revision current again

Pull the older revision into a new directory as above. Review its files, then preview a push from that directory. Use the actual entry filename from the pull receipt. This example assumes `miniperf.yaml`.

```bash
miniperf cloud push original-copy/miniperf.yaml "${target[@]}" --json
miniperf cloud push original-copy/miniperf.yaml "${target[@]}" --apply --revision REVISION --base HEAD_HASH --base-sequence HEAD_NUMBER
```

Check that `revision` is the old hash you intended to restore. Substitute the latest preview’s `base` for HEAD_HASH and `baseSequence` for HEAD_NUMBER. Omit `--at` when pushing. If someone changes the project and restores the same files while you review them, the hash may match again, but the sequence will have advanced. Preview again before deciding whether to proceed.

MaxoPerf records a restore as a new sequence pointing to the existing files. Previous versions and their reports remain available. Retrying while the desired version is current leaves the sequence unchanged. To undo the restore, repeat these steps with the previous head hash. Restoring a project never starts a test.

[Cloud CLI reference](https://miniperf.io/library/ref-cli-cloud.html) · [Back to the learning paths](../../docs/journeys.md#choose-a-learning-path)
