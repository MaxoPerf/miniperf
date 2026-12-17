# Record local workload traffic as JMX

Select `proxy2jmx` to record a local Linux or Windows workload through a MaxoPerf proxy recorder. MiniPerf starts the recorder, runs the workload, stops the recorder and writes two JMeter plans.

```yaml
services:
  - module: proxy2jmx
    smart-output: checkout.smart.jmx
modules:
  proxy2jmx:
    private-datacenter: Lab
execution:
  - executor: pytest
    scenario: checkout
scenarios:
  checkout:
    script: test_checkout.py
```

Set `MAXOPERF_API_KEY`, or `token` under the module. The recorder runs on a private datacenter of your account that has proxy recorder support.

| Setting | Meaning |
| --- | --- |
| `simple-output`, `smart-output` | Plan paths, relative to the project. Default: `generated_<scenario>.simple.jmx` and `.smart.jmx` in the artifacts directory. |
| `recorder` | Name or ID of the recorder to use. Default: `miniperf-generated_<scenario>`, created when it does not exist. |
| `private-datacenter` | Name or ID. Needed to create a recorder when more than one datacenter supports it. |
| `exposure` | `gateway` or `direct` for a new recorder. Default: `gateway` when the datacenter supports it. |
| `workspace`, `account` | Scope, when the key reaches more than one. |
| `start-timeout` | Time allowed for the recorder to become ready. Default 300 seconds. |
| `reveal` | `true` records masked values such as `Authorization`. Needs workspace admin and is audited. |
| `run-at` | Skip the service unless it matches `provisioning`. |

A recorder left running by an earlier run is stopped first, so give concurrent runs separate recorders. A recorder you create stays in your account for the next run.

The workload receives `http_proxy`, `https_proxy`, `HTTP_PROXY`, `HTTPS_PROXY` and `CHROMIUM_USER_FLAGS` pointing at a loopback relay that adds the recorder credentials. They never reach the workload. Generated Selenium journeys need Chrome, which receives the relay and trusts the recorder certificate. Other HTTPS clients must trust `recorder-ca.pem` from the artifacts directory. A client that ignores the proxy variables is not recorded.

## Plans

Successful runs and Ctrl+C write both plans. Other failures stop the recorder and write none. The simple plan has every recorded HTTP request. The smart plan drops images, stylesheets, scripts and fonts and replaces recorded cookies with a JMeter cookie manager. Binary request bodies and WebSocket traffic are left out.
