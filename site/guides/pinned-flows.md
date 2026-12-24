# Version and share flows
<!-- navigation {"group":"data"} -->

Review a flow update, control which child files change and restore a known version if the new behavior is wrong.

To compile a plain sentence you need an AI provider. Set one up once with `miniperf ai use`. Explicit steps and saved locks need none.

## Pin a scenario to a reviewed flow version

A flow snapshot stores the original source bytes of the selected scenario's nested flows, referenced page maps and Markdown instructions. Each scenario chooses its own snapshot. Two scenarios can use different versions of the same upstream file. A compilation lock records which dependencies produced executable actions. Recompile a scenario after changing its snapshot.

Try the [SDK walkthrough](../../examples/api/journey/snapshot.mjs) in a temporary project. It needs no browser or account.

```sh
node examples/api/journey/snapshot.mjs
```

Expect a before-and-after comparison for `style.md` followed by the restored hash and `first.submit`. The example removes its temporary project when it finishes.

### Review and apply a change

The file [`guidance.yaml`](../../examples/api/journey/guidance.yaml):

<!-- file: examples/api/journey/guidance.yaml -->
```yaml
# Trace instructions from the workspace into a flow
# Workspace guidance comes from style.md. The project requests English, the
# scenario selects the catalog and the call requests one copy. The call sets
# compiled mode for reserve.yaml.
version: 1
workspace:
  directives: [{file: style.md}]
  ai: {mode: auto}
directives: [Use English]
scenarios:
  reader:
    directives: [Use the catalog]
    steps:
      - go: http://127.0.0.1:41417/record
      - id: first
        use: ./reserve.yaml
        mode: compiled
        directives: [Reserve one copy]
```

From the repository root, preview the reader scenario. The first command lists file names and hashes. The second includes the original and proposed text of every changed file. Only display source in a trusted terminal.

```sh
miniperf project pin-flows examples/api/journey/guidance.yaml --scenario reader --json
miniperf project pin-flows examples/api/journey/guidance.yaml --scenario reader --show-source
```

Save the current `previous` value if you might want to roll back. Replace REVISION with the preview's `revision` after reviewing the diff. The revision covers the entry file, selected scenario and proposed snapshot. A source change during review requires another preview.

```sh
miniperf project pin-flows examples/api/journey/guidance.yaml --scenario reader --apply --revision REVISION
miniperf compile examples/api/journey/guidance.yaml --scenario reader
miniperf plan examples/api/journey/guidance.yaml --scenario reader --explain --json
```

Commit the YAML, the reviewed lock and the referenced `flow-snapshots` directory together. The YAML keeps its original calls and gains a `flowSnapshot` digest. The directory contains a manifest mapping the original paths to content hashes and a text file per distinct hash. Treat those files as private project source. Keep literal credentials out of them. Use a single writer when editing the same project.

The runner verifies every digest and uses only the pinned copies, including when upstream files have disappeared. If a copy is missing or damaged, restore it from version control. Data, tools and browser uploads retain their own dependency checks. Project export includes the snapshots currently referenced by scenarios. Keep older snapshot directories in version control for rollback.

For an exported workspace, Git or package flow, use the [restore commands](#restore-a-previous-snapshot) with the supplied snapshot hash. Planning, compiling and running resolve the source offline. Only [fetch-flows](#fetch-flows-from-git-packages-or-a-workspace) downloads it. For example, a call to `./form.yaml` inside `maxoperf://team@3/flows/login.yaml` needs the pin `maxoperf://team@3/flows/form.yaml`. The short call `Use form` selects that same child. Keep each revision in the source identifier before the first path segment. Keep credentials out of identifiers because they appear in plans and errors.

The [SDK walkthrough](../../examples/api/journey/snapshot.mjs) also shows how to expand a previously acquired package using `expandNativeApi`. The caller verifies the origin of the supplied pins. MiniPerf verifies their content hashes.

### Migrate a snapshot that used local child paths

Older exports could store a nested flow as `flows/form.yaml` or record a Markdown path as `maxoperf:/team@3/guide.md`. A current reader requires the complete external identity and can report `Missing immutable pin`. A local file with the same name cannot establish which version the workspace supplied.

1. Keep the original archive, lock and YAML unchanged. Work in a new private directory. If the current CLI cannot unpack the old archive, use the original trusted CLI version with `miniperf project unpack old.json --output migration --revision ARCHIVE_REVISION`. Use the current version for the remaining steps.
2. Get the old and corrected snapshot hashes from independent review records. Place both verified snapshot directories under `migration/flow-snapshots/` without replacing existing files. The corrected export must retain the parent and all child bytes. If the source was deleted and no trusted corrected snapshot is available, stop and recover it from a reviewed backup.
3. From the current MiniPerf checkout, run the [read-only SDK example](../../examples/api/journey/review-flow-migration.mjs). Substitute the project path, scenario and two approved hashes.

```sh
node examples/api/journey/review-flow-migration.mjs migration/miniperf.yaml main OLD_SHA256 CORRECTED_SHA256
```

Check each `from` and `to` against the intended source and revision. The example verifies both manifests and their contents, checks that the corrected scenario resolves offline, and rejects changed bytes or ambiguous moves. It prints no source text. For a shared child or a content change, review a complete replacement export separately.

Apply only the printed `revision` to the disposable copy. Repeat the review for each affected scenario. Check the plan before recompiling under your usual provider approvals.

The unpacked `migration/miniperf.yaml` looks like this:

<!-- file: migration/miniperf.yaml -->
```yaml
version: 1
scenarios:
  main:
    steps:
      - use: flows/form.yaml
```

```sh
miniperf project pin-flows migration/miniperf.yaml --scenario main --restore CORRECTED_SHA256 --apply --revision REVISION
miniperf plan migration/miniperf.yaml --scenario main --explain --json
miniperf compile migration/miniperf.yaml --scenario main
miniperf compile migration/miniperf.yaml --scenario main --frozen
```

Keep the newly reviewed lock with the corrected snapshot. Older readers can fail to resolve the corrected child keys. Use the untouched original archive with its matching reader for rollback.

### Update a single pinned file

Suppose the shared flow has changed, but you only want a correction to its instructions. After pinning the reader scenario above, edit `examples/api/journey/style.md`. Choose the exact path in the snapshot manifest, relative to the project file.

```sh
miniperf project pin-flows examples/api/journey/guidance.yaml --scenario reader --only style.md --show-source
miniperf project pin-flows examples/api/journey/guidance.yaml --scenario reader --only style.md --apply --revision REVISION
miniperf compile examples/api/journey/guidance.yaml --scenario reader
```

The same command works for a page map or a nested flow. For example, use `--only pages/cart.yaml` to take a selector repair. Every reference to that file in the selected scenario picks up the change. Other scenarios and other pinned files stay unchanged, even if their upstream files have disappeared. Adding or removing dependencies requires a full review. A full preview and a single-file preview have distinct revision tokens. Restore a snapshot separately.

Agents pass the same `only` path to both `flow_compare` and `flow_pin`. The client still needs write access and user confirmation. The [SDK example](../../examples/api/journey/snapshot.mjs) updates one file after removing another upstream dependency.

### Restore a previous snapshot

Use the old snapshot hash in both commands. The first prints a fresh review revision even when upstream sources are gone. Use that revision in the second command and recompile the selected scenario.

```sh
miniperf project pin-flows examples/api/journey/guidance.yaml --scenario reader --restore SNAPSHOT --json
miniperf project pin-flows examples/api/journey/guidance.yaml --scenario reader --restore SNAPSHOT --apply --revision REVISION
```

In MCP, call `flow_compare` with `path`, `scenario` and optional `restore`. A server started with `--allow-writes` also provides `flow_pin`. Send the same arguments plus the reviewed `revision`. The client must confirm the update. Neither tool returns source text or executes a test.

## Fetch flows from Git, packages or a workspace

Reference an external flow as `KIND://NAME@REVISION/PATH`, for example `Use git://shared@4f0c9d1e7a2b4c6d8e0f1a2b3c4d5e6f7a8b9c0d/flows/login.yaml`, `package://catalog@1.2.3/flows/login.yaml` or `maxoperf://team@3/flows/login.yaml`. Declare each `NAME` in `flow-sources.yaml` beside the project:

```yaml
version: 1
sources:
  shared:
    git: https://git.example.com/qa/flows.git
  catalog:
    npm: '@acme/flows'
    registry: https://registry.npmjs.org # optional
    tokenEnv: NPM_READ_TOKEN # optional
    integrity:
      1.2.3: sha512-BASE64 # dist.integrity of the reviewed version
  team:
    maxoperf: https://app.maxoperf.example
    account: ACCOUNT_ID
    workspace: WORKSPACE_ID
    tokenEnv: MAXOPERF_TOKEN
```

Your `miniperf.yaml` may look like this:

<!-- file: miniperf.yaml -->
```yaml
version: 1
scenarios:
  reader:
    steps:
      - use: maxoperf://team@3/flows/login.yaml
```

```sh
miniperf project fetch-flows miniperf.yaml --scenario reader \
  --allow-token MAXOPERF_TOKEN=https://app.maxoperf.example
miniperf project pin-flows miniperf.yaml --scenario reader --show-source
miniperf project pin-flows miniperf.yaml --scenario reader --apply --revision REVISION
```

`fetch-flows` is the only command that uses the network. It stores verified files in `~/.cache/miniperf/flow-sources`, or the directory named by `MINIPERF_FLOW_CACHE`, and leaves the project untouched. `pin-flows` reads that cache. After pinning, planning and replay need neither the cache, the declarations nor the source. Add `--offline` to check that the cache is complete.

- **Git** needs a full commit id and an `https`, `ssh` or `file` URL. Put credentials in your Git credential helper or SSH agent. URLs with embedded credentials are rejected. Only the referenced files are read from Git objects. Nothing is checked out, so hooks and filters do not run. Symlinks are rejected.
- **Packages** need an exact version and its `sha512` integrity. The tarball is verified and read in memory. npm does not run, so lifecycle scripts never execute and dependencies are not installed.
- **Workspace flows** use the flow name and version number. MiniPerf builds each flow from the version's authored lines and follows the child versions it pinned. It compiles those lines again. MaxoPerf compiled actions are not copied. Unsupported line metadata stops the fetch.

MiniPerf searches all matching pages for the exact workspace flow name, ignoring case. Two Use lines can pin different versions of the same child. MiniPerf matches each line to its recorded version ID, even after a rename. If someone deletes a child flow and creates another with the same name and version number, the new child cannot satisfy the original parent pin. Review the parent in MaxoPerf and select a version that pins the intended child. Set `MINIPERF_FLOW_CACHE` to an empty directory for a fresh fetch. Older caches without workspace IDs need one online fetch before you create new pins. Existing snapshots still replay offline.

A workspace flow also keeps its default mode, as MaxoPerf has it when you first fetch the version. `compiled` and `runtime` keep their names and `onrun` becomes `compile-on-run`. Runtime applies to lines that begin with `Assert`, `Verify`, `Click`, `Select`, `Tap` or `Scroll`. Other lines are compiled, including `Check` lines, which can tick a box or check text. A runtime flow with no line it can decide stops the fetch. A line or Use mode still wins, except that a `Check` line marked `@runtime` stays compiled. A pinned `Click` line keeps its pin and stays compiled under `compile-on-run`. Quoted Use arguments are literal text, as in MaxoPerf.

Run `miniperf project fetch-flows miniperf.yaml --scenario reader --check-updates` with the same `--allow-token` to list pinned workspace flows that have a newer version, a new default mode or were deleted. Nothing changes. To upgrade, edit the version in the flow reference, fetch and pin again. The SDK option is `checkUpdates`.

Downloads require HTTPS, except on loopback, and do not follow redirects. A project file can name an environment variable but cannot send it anywhere by itself. Bind each `tokenEnv` to its origin with `--allow-token NAME=ORIGIN`, after checking the destination. The SDK takes the same map as `tokens`. Tokens are never written to disk.

For names that belong to one call, see [Keep working values inside one call](flows.md#keep-working-values-inside-one-call).

To pace an HTTP journey, set `think-time` on a request, for example `request: {url: "https://shop.example/", think-time: 500ms}`. A scenario `think-time` is the default for its requests and `0` turns it off. The user waits after a request passes and after the assertions that follow it. A failed request does not wait. Request and step timings exclude the wait, while a transaction covers it. Use a literal duration of whole milliseconds, at most one hour.

## Check the example

Run [guidance.yaml](../../examples/api/journey/guidance.yaml) from the directory containing `examples/`.

<!-- file: examples/journey/guidance.yaml -->
```yaml
# Trace instructions from the workspace into a flow
# Workspace guidance comes from style.md. The project requests English, the
# scenario selects the catalog and the call requests one copy. The call sets
# compiled mode for reserve.yaml.
version: 1
workspace:
  directives: [{file: style.md}]
  ai: {mode: auto}
directives: [Use English]
scenarios:
  reader:
    directives: [Use the catalog]
    steps:
      - go: http://127.0.0.1:41417/record
      - id: first
        use: ./reserve.yaml
        mode: compiled
        directives: [Reserve one copy]
```

```sh
miniperf run examples/journey/guidance.yaml --frozen
```

The reservation inherits five directives, ending with the instruction to reserve one copy.

[Journey YAML reference](https://miniperf.io/library/ref-journey.html)
