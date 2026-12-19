# Feed generated JMeter requests from CSV

Put `data-sources` on a named HTTP scenario. JMeter assigns a row to the virtual user at the beginning of each iteration. All samplers in that iteration can use its columns in request paths, headers and bodies. An included scenario can declare its own data source.

```csv
sku,department
blue,writing
green,drawing
```

```yaml
execution:
  - executor: jmeter
    scenario: stock
    concurrency: 2
    iterations: 3
scenarios:
  stock:
    default-address: http://127.0.0.1:8080
    data-sources:
      - path: inventory.csv
        loop: false
    requests:
      - url: /stock/${sku}
        headers:
          X-Department: ${department}
      - url: /reserve
        method: POST
        body: ${sku}
```

Run `miniperf -n stock.yml` from your project. The two users share the file cursor. With the two data records above, the example sends two stock requests and two reservations. The user that receives each row depends on thread scheduling.

| Data-source field | Native behavior |
| --- | --- |
| `path` | Required. A string entry such as `- inventory.csv` is shorthand. Relative files are searched in the process working directory, the project directory and the supplied config directories. An HTTP(S) URL is downloaded during preparation. |
| `delimiter` | With a static path, the runner inspects a sample of up to 4096 characters for comma, semicolon or tab and falls back to comma. An explicit separator bypasses detection. Use `tab` or `'\t'` for a tab. |
| `variable-names` | By default the first line supplies the column names. A comma-separated string such as `sku,department` declares names and uses the first record as data. The list of names uses commas even when the file uses tabs. |
| `quoted` | Defaults to `false`. Set `true` for quoted separators, doubled quotes and multiline fields in the standard CSV Data Set. |
| `loop` | Defaults to `true` in load mode and `false` with the functional consolidator. Set `false` to stop the consuming thread at end of file. Set `true` to recycle rows. |
| `random-order` | Defaults to `false`. Set `true` to use the native Random CSV Data Set plugin. With a finite input, scheduling and randomization affect order. |

JMeter owns its CSV parsing and thread variables. A short row only replaces columns it supplies, so an omitted trailing value can retain its previous value in that virtual user. With `loop: false`, complete records before an unterminated quoted row can produce results before JMeter stops the thread. When a header-only finite file stops every thread before its first request, the runner reports that the workload produced no samples.

A path containing a JMeter variable or function is passed to the native engine for evaluation. Supply an absolute path through that variable when it points outside the generated JMX directory. Without an explicit delimiter, dynamic paths use comma. The runner can verify static file existence and the UTF-8 sample used for dialect detection before launching the load.

## Package a CSV for managed workers

The [Books example](../examples/engines/load-lab/jmeter.yaml) uses generated JMeter requests with a finite CSV. From the directory containing `examples`, run `miniperf project pack examples/engines/load-lab/jmeter.yaml --json`. Expect exactly two files, the YAML and [items.csv](../examples/engines/load-lab/items.csv). Inspect the file contents before upload.

Use `dataSources: [items.csv]` for default behavior. To change the defaults, use a mapping per file. This example assumes a headerless two-column file.

```yaml
# Under the named scenario, beside requests
dataSources:
  - path: inventory.csv
    delimiter: ","
    variableNames: sku,department
    quoted: true
    loop: false
    randomOrder: false
```

All six options in the table above have camelCase and kebab-case support where applicable. For portable plans, use only adjacent UTF-8 files with explicit `.csv` filenames. Keep the options literal. Local CSV downloads, dynamic file paths and UTF-16 conversion are outside this portable format. Use absolute request URLs without `defaultAddress` for column substitution, such as `http://127.0.0.1:8787/?item=${item}`. The example at the top of this page uses relative URLs with substitutions for local execution.

Each managed worker gets the full input file. Its sequential CSV cursor is local to that JMeter process. Two workers can each consume the first record even with `loop: false`. Use a reachable, approved target in place of the lab's loopback address before running remotely. Follow the [pack and inspect workflow](../site/guides/pack-requests.md#package-csv-inputs-for-k6-and-jmeter) to verify the changed revision.

## Use a UTF-16 spreadsheet export

For a local file or HTTP(S) download, MiniPerf detects UTF-16LE and UTF-16BE by the leading byte-order mark. It streams the file into a private UTF-8 copy before generating the JMX. The original stays unchanged. Delimiter detection and both sequential and random datasets use the copy. Repeated references to the same resolved local file in a plan share that copy so JMeter can share its cursor.

For a tab-separated export without a header, supply the column names explicitly to use the first row as data.

```yaml
data-sources:
  - path: inventory.tsv
    delimiter: tab
    variable-names: sku,department
    quoted: true
    loop: false
```

Malformed UTF-16 data stops preparation. MiniPerf rejects files with a UTF-32 byte-order mark. For files without a byte-order mark, save as UTF-8. Dynamic paths are resolved by JMeter and bypass conversion.

The converted file contains the original test values. Protect the run artifacts directory and remove the copy when you no longer need to replay the generated JMX.

## Random order and offline runs

The random option selects `bzm-random-csv` 0.8 and the verified common JAR 0.6. A plan that also uses a baseline plugin shares its common JAR 0.7. A generated sequential plan uses the CSV Data Set bundled with JMeter. The random plugin reads its native fields for delimiter, variable names and recycling. The standard dataset's `quoted` flag is specific to sequential mode.

The first random run retrieves the selected JARs from the configured mirror or Maven Central, verifies SHA-256, and stages them for this run. Set `modules.jmeter.cache-dir` to choose their persistent cache. With `modules.jmeter.downloads-disabled: true`, a warm verified cache runs offline. Missing or corrupt artifacts stop preparation. Authored JMX can select the same plugin through `modules.jmeter.plugins: [bzm-random-csv=0.8]`.
