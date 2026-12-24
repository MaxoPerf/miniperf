# maxoperf provisioner: review and launch a MaxoPerf test

Binds your local files to a MaxoPerf test, shows what will change and starts it only after you approve. Use it when each remote change needs a review.

The example needs an interactive terminal, an existing test, and `MAXOPERF_API_URL`, `MAXOPERF_API_KEY` and `MAXOPERF_ACCOUNT_ID`.

<!-- file: maxoperf.yaml -->
```yaml
provisioning: maxoperf
modules:
  maxoperf:
    test-id: tst-0123456789
    project-id: prj-0123456789
    workspace-id: ws-0123456789
execution:
  - executor: jmeter
    scenario:
      requests:
        - https://shop.example.com/  # Use your own site.
```

```sh
miniperf maxoperf.yaml
```

MiniPerf prints the reviewed test and files and asks before it applies them and again before it starts the run.

## Settings

Set these under `modules.maxoperf`. Write `project-id`, `workspace-id` and the other new-test keys with dashes. Their camelCase forms are not read.

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `api-origin` | URL, `MAXOPERF_API_URL` | HTTPS, or HTTP on loopback. |
| `test-id`, `project-id`, `workspace-id` | IDs | All three select an existing test. |
| `name`, `engine-kind` | string | New test, with `project-id` and `workspace-id`. |
| `load-profile` | mapping | New test. |
| `location-plan`, `private-datacenter-id` | mapping, string | New test needs one of the two. |
| `assets` | list of relative paths, discovered | Files to upload. Discovery follows includes, scripts and data sources. |

The key and account come only from the environment. `MAXOPERF_CONSOLE_URL` adds a run link.

## Limits and errors

- Piped input declines every prompt.
- Uploaded file names are flat and must be unique. A changed input after review stops the launch.
- Plugins cannot run in MaxoPerf.
- Monitor criteria are refused.

## Related

- [Run a workload file on MaxoPerf](../../../../docs/maxoperf.md)
- [MaxoPerf provider settings](ref-modules.html#maxoperf-provider-settings)
