# Install without internet access

Node.js 22.16 or newer (not 23) and npm are required. The source checkout builds the CLI and SDK packages with `npm ci && npm run build`. The packages use Apache-2.0; separately acquired native engines retain their own licenses and notices. No account or hosted service is required for local execution.

## Build and install an offline bundle

Create the bundle on a connected machine with the target OS and architecture. The installer accepts Linux and macOS x64/arm64 and Windows x64. A matching Node.js installation with npm must be available on the offline machine. From the source checkout, run

```sh
npm ci
npm run build
node scripts/offline-bundle.mjs create "$PWD/offline-bundle" --tool-cache "$HOME/.cache/miniperf/tools"
sha256sum "$PWD/offline-bundle/manifest.json"
```

The optional `--tool-cache` copies a previously warmed native tool cache. Omit it if the target already has the tools it needs. Use [the prewarm check](#prewarm-and-verify-k6) before packaging. Java is a system prerequisite for JMeter and is not included automatically. The cache and npm packages must be suitable for the target machine. The bundle directory must not already exist. Creation packs the CLI and SDK, resolves their npm dependencies into a dedicated npm cache, and records the SHA-256 and mode of each bundle file. It removes npm cache logs before packaging.

Transfer the bundle and the manifest checksum through a trusted channel. On the disconnected machine, verify the manifest checksum using the trusted value and from an existing npm project run:

```sh
sha256sum /path/to/offline-bundle/manifest.json
node /path/to/offline-bundle/install.mjs install /path/to/offline-bundle "$PWD" --tool-cache "$PWD/native-cache"
```

Omit `--tool-cache` on install if the bundle has no tools or no tool cache is needed. The destination for a copied tool cache must not already exist. The installer checks the manifest and every listed file before invoking npm with `--offline`; it makes a temporary copy of the npm cache so the bundle stays unchanged. The manifest detects accidental changes but is not a signature. A maliciously replaced bundle and manifest are not authenticated by this mechanism; obtain the expected manifest checksum independently. Run the installer from a trusted source, since the installer itself is executable code.

Bundle creation and installation support Linux and macOS on x64 and arm64, plus Windows on x64. The bundle records its creator's OS and architecture and rejects a different pair. The runtime resolver also has managed archive entries for k6 0.54.0 and JMeter 5.6.3 on macOS x64, macOS arm64 and Windows x64. The packaged CLI and SDK passed native qualification on all three desktop targets. An installed executable can be configured where no managed archive exists. JMeter needs a compatible Java installation. The selected native CI profile uses Java 17 and a separate Java 25 fixture to verify incompatible-runtime diagnostics; other Java versions and other platforms are not certified by that lane.

## Prewarm and verify k6

Before creating the bundle, save this as `prewarm.yaml` on the connected machine. From the built checkout, run `miniperf -install-tools prewarm.yaml` with the same CLI version you plan to bundle. The command checks only k6 and exits before sending workload requests.

```yaml
modules:
  install-checker:
    include: [k6]
  k6:
    cacheDir: ./native-cache
```

Look for `k6: 0.54.0 (managed)`. An executable from `PATH` or `MINIPERF_K6_PATH` takes precedence and does not populate this cache. Use a clean build environment for this example. Pass `--tool-cache "$PWD/native-cache"` to the bundle creation command. Transfer the bundle and trusted checksum, then follow the installation steps above.

On the destination, save the following as `offline.yaml` next to the restored `native-cache` directory. In the project where the bundle was installed, put its local executables first on `PATH` so the check uses the restored CLI. In a POSIX shell, run `export PATH="$PWD/node_modules/.bin:$PATH"`, then `miniperf -install-tools offline.yaml`. Check for the same managed version. Keep the k6 settings in the workload YAML.

```yaml
modules:
  install-checker:
    include: [k6]
    offline: true
  k6:
    cacheDir: ./native-cache
    downloadsDisabled: true
```

If npm reports `ENOTCACHED`, check the project's own dependencies. The bundle includes dependencies for MiniPerf and the SDK. Try a clean project with a minimal `package.json` or prepare the project's additional dependencies separately. The installer publishes the native cache after npm succeeds, so a failed npm install leaves that destination available for a retry. If the tool check reports a corrupt cache, restore a verified copy to a new directory. Offline installation does not prevent workload requests to network targets.

## Replay the bundled checkout in a container

From a source checkout, build the local image and replay its bundled native recording. This example runs as the image’s default non-root user and requires only local storage. The replay exits 3 because one of the twenty transactions failed the configured assertion. The second command reads the resulting artifacts in the same Docker volume and displays that one transaction at 186 ms.

```sh
docker build -t miniperf-local .
docker run --rm --network none -v miniperf-checkout:/work miniperf-local -n -o settings.artifacts-dir=/work/results /opt/miniperf/examples/performance/checkout/run.yml
docker run --rm --network none -v miniperf-checkout:/work miniperf-local inspect /work/results --plain --filter=failed_assertion
```

## Run a local workload

With a verified k6 executable installed, start a local target in another terminal:

```sh
python3 -m http.server 8765 --bind 127.0.0.1
```

Create `local.json` in the npm project, replacing the executable path with the verified local k6 path:

```json
{
  "modules": { "k6": { "path": "/absolute/path/to/k6", "downloads-disabled": true } },
  "execution": { "executor": "k6", "scenario": "local", "iterations": 1 },
  "scenarios": { "local": { "requests": ["http://127.0.0.1:8765/"] } }
}
```

Run `miniperf -n local.json` in the same shell. This sends a request only to the loopback target and writes local run artifacts. MiniPerf also tries to send [usage data](telemetry.md) when a command ends, so set `MINIPERF_TELEMETRY=0` first on a machine without a network; `MINIPERF_DISABLE_DOWNLOADS` also keeps it silent. If using a copied managed cache instead of an installed executable, replace `path` with `cache-dir` pointing to the restored cache. Keep `downloads-disabled` enabled for offline runs.

## Upgrade and uninstall

Create a new bundle from the new version and verify its manifest checksum independently. Run its install command in the same project to update the two packages. Preserve the previous bundle and project lockfile for rollback; reinstall from the previous bundle if needed. Run `npm uninstall @maxoperf/miniperf @maxoperf/miniperf-sdk` in the project to remove the packages. Remove a separately copied tool cache when it is no longer needed.

## Verify release signatures

The image workflow's last job pulls the pushed digest on a fresh runner and launches it: it checks the version and replays the shipped checkout example. A failed launch fails the run.

The release workflows sign with GitHub artifact attestations. The signature names the repository, workflow and commit that produced the bytes. You need the [GitHub CLI](https://cli.github.com/) 2.49 or newer, signed in to any GitHub account.

Both automatic publication and manual candidate staging in `cli-publish.yml` sign the archive, `runtime.cdx.json`, `runtime-notices.txt` and `SHA256SUMS`. Download the published archive and check it. The archive contains the compiler, engine, SDK, CLI and schemas.

```sh
npm pack @maxoperf/miniperf@VERSION
gh attestation verify maxoperf-miniperf-VERSION.tgz --repo MaxoPerf/miniperf \
  --cert-identity https://github.com/MaxoPerf/miniperf/.github/workflows/cli-publish.yml@refs/heads/main
```

The image workflow signs the registry digest and `image-receipt.json`, which records that digest with the package archive and content hashes. Verify the digest you intend to run, not a tag.

```sh
gh attestation verify oci://ghcr.io/maxoperf/miniperf@sha256:DIGEST --repo MaxoPerf/miniperf \
  --cert-identity https://github.com/MaxoPerf/miniperf/.github/workflows/image-publish.yml@refs/heads/main
```

`--cert-identity` accepts only a signature made by that workflow on `main`. A workflow path alone would also match an edited copy of the file run from another branch.

If signing or the receipt upload fails after the image push, choose **Re-run failed jobs** on the same workflow run. The publish job reuses the qualified image, finds it under the candidate tag and signs it without pushing again. A new dispatch builds a different image and stops at the existing tag.

A successful check does not say that a release passed qualification. Compare the digest with the approved value as well. On a disconnected machine, save the signature with `gh attestation download` while connected and pass it to `verify` with `--bundle`. The offline bundle above carries no signature.
