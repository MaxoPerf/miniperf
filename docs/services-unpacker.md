# Service: unpacker

The `unpacker` service extracts ZIP members into the run artifact directory during preparation. It keeps the directory layout inside each archive. List the files on the service entry.

```yaml
services:
  - module: unpacker
    files:
      - samples.jtl.zip

execution:
  - executor: external-results-loader
    data-file: samples.jtl.zip
```

If the archive contains `samples.jtl`, the result loader reads that file from the artifact directory. After successful extraction, the service replaces every configuration value that exactly matches the archive reference with its basename minus the last four characters. For example, `inputs/samples.jtl.zip` becomes `samples.jtl`. Longer strings containing the reference keep their original text. The effective configuration records the substitutions.

Relative archive paths are searched from the working directory, the project configuration directories and the artifact directory. Absolute paths, home-relative paths beginning with `~/`, and HTTP(S) URLs are also supported. A remote download has a 30-second timeout. After successful extraction its original ZIP is retained with the response filename or URL basename. A numbered suffix resolves filename collisions. The default `run-at` value is `local`. An explicit value selects the matching provisioning mode.

Each service invocation stages all inputs before publishing their files. The limits are 256 archives, 100,000 ZIP entries, 2 GiB of input and 2 GiB of uncompressed data across the invocation. Invalid ZIPs, unsafe member names, symbolic links, duplicate files, or a collision with an existing artifact file fail the run. Existing directories can receive new files. On failure, the service removes files and directories it published for that invocation.
