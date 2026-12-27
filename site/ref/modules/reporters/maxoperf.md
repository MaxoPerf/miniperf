# maxoperf reporter: upload results to MaxoPerf

Uploads the results of a local run to MaxoPerf and prints a link. Use it to keep and share reports, with live results when you have an API key.

This sends your results to MaxoPerf. Set `MAXOPERF_API_KEY` first. Without a key the upload is anonymous, anyone with the link can read it and it expires after 24 hours.

<!-- file: maxoperf.yaml -->
```yaml
execution:
  - executor: external-results-loader
    dataFile: sample.jtl
reporting:
  - module: maxoperf
    report-name: checkout
```

```sh
printf 'timeStamp,elapsed,label,responseCode,responseMessage,success\n1700000000000,37,lookup,200,OK,true\n' > sample.jtl
miniperf maxoperf.yaml
```

With a key, the log names the project and prints the stored report link and digest. The `-report` option adds this reporter to any run.

## Settings

Set these on the entry or under `modules.maxoperf`. The entry wins.

Each setting also works in camelCase, for example `reportName`. A key under `modules.maxoperf` that MaxoPerf does not know stops the run and names the key.

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `token` | key starting `mpak_`, `MAXOPERF_API_KEY` | Credential. Prefer the variable. |
| `account`, `workspace`, `project` | ID or name, `MAXOPERF_ACCOUNT_ID`, `MAXOPERF_WORKSPACE_ID`, `MAXOPERF_PROJECT_ID`, else the only one | Destination. |
| `report-name` | string, `test`, else the file name | Stored as `NAME-results`. |
| `address` | URL, `MAXOPERF_API_URL` or `https://app.maxoperf.com` | An address outside `maxoperf.com` that differs from the variable is ignored. |
| `timeout` | duration, `30s` | Request limit. |
| `live` | boolean, `true` | Live results, with a key only. |
| `public-report` | boolean, `false` | Also prints a public link that lasts one month. The `-public` option sets it. |
| `upload-evidence` | boolean, `false` | Attaches redacted failure samples. Needs a key. |
| `send-data` | boolean, `true` | `false` uploads nothing. |
| `generate-failed-transactions` | boolean, `false` | Writes `failed_transactions.json` to artifacts. |

Write these names with dashes. `reportName`, `uploadEvidence` and `generateFailedTransactions` are rejected. Unsupported settings stop the run.

## Limits and errors

- Anonymous uploads: 2 MiB and 10,000 time buckets. Longer runs get wider buckets.
- Live results: 4 hours, 100 labels and 3 concurrent runs per account. A live problem only warns.
- A run with `provisioning: cloud` records its own results, so nothing is uploaded from here.
- A reporter name that is neither built in nor a plugin also uploads when an API key is set, and fails otherwise.
- Several upload entries share one upload.

## Related

- [MaxoPerf runs](../../../../docs/maxoperf.md#local-results): what is sent, and how to claim and share reports.
