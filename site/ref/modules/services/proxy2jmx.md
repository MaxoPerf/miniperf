# proxy2jmx service: record traffic as a JMeter plan

Records a local workload through a MaxoPerf proxy recorder and writes two JMeter plans. Use it to turn a browser or script test into a load test.

The example needs Linux or Windows, `MAXOPERF_API_KEY`, a private datacenter with recorder support, pytest and your own `test_checkout.py`.

<!-- file: proxy2jmx.yaml -->
```yaml
services:
  - module: proxy2jmx
    smartOutput: checkout.smart.jmx
execution:
  - executor: pytest
    scenario:
      script: test_checkout.py
```

```sh
miniperf proxy2jmx.yaml
```

After a successful run, the log names the saved simple and smart plans.

## Settings

Set these on the entry or under `modules.proxy2jmx`. The entry wins.

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `simple-output`, `smart-output` | path, `generated_SCENARIO.simple.jmx` and `.smart.jmx` in artifacts | Plan paths, relative to the project. They must differ. |
| `recorder` | name or ID, `miniperf-generated_SCENARIO` | Created when it does not exist. |
| `private-datacenter` | name or ID, the only usable one | Needed when more than one supports recorders. |
| `exposure` | `gateway` or `direct`, `gateway` if available | For a new recorder. |
| `workspace`, `account` | ID or name, unset | Scope when the key reaches several. |
| `token` | MaxoPerf API key, `MAXOPERF_API_KEY` | Credential. Prefer the environment variable. |
| `start-timeout` | duration, `300s` | Time for the recorder to become ready. |
| `reveal` | boolean, `false` | Records masked values such as `Authorization`. Needs workspace admin and is audited. |
| `runAt` | provisioning name, unset | Skips the service unless it matches. |

The simple plan has every HTTP request. The smart plan drops page assets and uses a cookie manager.

## Limits and errors

- Local provisioning only. Generated Selenium scenarios must use Chrome.
- Clients that check HTTPS must trust `recorder-ca.pem` from artifacts. A client that ignores proxy variables is not recorded.
- Plans are written after a successful run or Ctrl+C, not after other failures.
- Binary request bodies and WebSocket traffic are left out.
- A recorder left running is stopped first, so give concurrent runs their own recorders.

## Related

- [Record traffic as a JMeter plan](../../../../docs/services-proxy-recorder.md)
