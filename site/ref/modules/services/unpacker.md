# unpacker service: extract ZIP files before a run

Extracts ZIP archives into the artifacts directory before the run. Use it to ship large test data or results as archives.

The example needs the `zip` command to build its input.

<!-- file: unpacker.yaml -->
```yaml
services:
  - module: unpacker
    files:
      - sample.jtl.zip
execution:
  - executor: external-results-loader
    dataFile: sample.jtl.zip
```

```sh
printf 'timeStamp,elapsed,label,responseCode,responseMessage,success\n1700000000000,37,lookup,200,OK,true\n' > sample.jtl
zip sample.jtl.zip sample.jtl
miniperf unpacker.yaml
```

The run completes. Every configuration value equal to `sample.jtl.zip` becomes `sample.jtl`, so the loader reads the extracted file.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `files` | list of up to 256 paths or HTTP(S) URLs, empty | Archives to extract. |
| `runAt` | provisioning name, `local` | The service runs only when it matches `provisioning`. |

Relative paths are searched in the working directory, the configuration folders and the artifacts directory. `~/` works. The replaced value is the archive's base name without its last four characters.

## Limits and errors

- Limits per entry: 100,000 ZIP members, 2 GiB of input and 2 GiB unpacked.
- A download must finish within 30 seconds. `MINIPERF_DISABLE_DOWNLOADS` refuses downloads.
- Unsafe member names, symbolic links, duplicate files and a clash with an existing file fail the run. Files already published by that entry are removed.

## Related

- [unpacker reference](../../../../docs/services-unpacker.md)
