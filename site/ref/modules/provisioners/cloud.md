# cloud provisioner: run a workload file on MaxoPerf

Uploads your workload to a MaxoPerf test, starts a run and waits for its verdict. Use it when one machine cannot produce the load.

The example needs `MAXOPERF_API_KEY` and a target that MaxoPerf can reach. It starts a real run in your account.

<!-- file: cloud.yaml -->
```yaml
provisioning: cloud
modules:
  cloud:
    project: demo
    test: checkout
execution:
  - executor: jmeter
    concurrency: 2
    holdFor: 1m
    scenario:
      requests:
        - https://shop.example.com/  # Use your own site.
```

```sh
miniperf cloud.yaml
```

The log prints the test and run links, and `final-stats` prints the totals when the run ends.

## Settings

Set these under `modules.cloud` or `modules.maxoperf`. When a key is in both, `modules.maxoperf` wins.

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `token` | `mpak_` key, `MAXOPERF_API_KEY` | Credential. There is no anonymous cloud access. |
| `account`, `workspace`, `project` | ID or name, matching `MAXOPERF_*_ID` variable, else the only one | A missing named workspace or project is created. |
| `test`, `test-id` | name or `tst-` ID, `MiniPerf Cloud Test` | Created or updated. |
| `default-location` | string, `us-central1-a` | Used without `locations`. If unknown, `us-east-1`, else the first location. |
| `detach` | boolean, `false` | Starts the run and exits. `-detach` sets it. |
| `check-interval` | duration, `5s` | Status polling. |
| `timeout` | duration, `30s` | Request limit. |
| `address` | URL, `MAXOPERF_API_URL` or `https://app.maxoperf.com` | API origin. |
| `launch-existing-test` | boolean, `false` | Runs the saved test without upload. |
| `delete-test-files` | boolean, `true` | `false` keeps remote files that you no longer have. |
| `prepare-only` | boolean, `false` | Read-only check of account, project and test. |
| `dump-locations` | boolean, `false` | Lists locations. `-locations` sets it. |
| `public-report` | boolean, `false` | Public link for one month. |

Write these names with dashes, except that `testId`, `defaultLocation`, `prepareOnly`, `dumpLocations`, `launchExistingTest` and `deleteTestFiles` also work. The workload's `locations` maps a location to a weight, or to an engine count with `locations-weighted: false`.

## Limits and errors

- Plugins cannot run in MaxoPerf, and only engines that MaxoPerf supports are accepted.
- All executions need the same `locations`. Different load profiles become a Vario test with at most 20 members.
- Credential-like `settings.env` entries are not uploaded.
- Failed criteria exit 3. Another failed or cancelled run exits 1. Interrupting an attached run cancels it.
- `dedicated-ips`, `send-report-email`, `cloud-mode` and unknown settings stop the run.

## Related

- [Cloud runs](../../../../docs/maxoperf.md#cloud-runs)
- [Scale a test in the cloud](../../../guides/cloud-scale.md)
