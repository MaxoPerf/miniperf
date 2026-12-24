# jmx-rampup service: change JMeter users during a run

Polls a local ramp controller and passes its user targets to the running JMeter processes. Use it when another program decides the load level of a JMeter test.

The example needs Java, a plan `plan.jmx` with a thread group that reads the property `BM_CTG_TargetLevel`, and a controller on port 6000.

<!-- file: jmx-rampup.yaml -->
```yaml
services:
  - module: jmx-rampup
modules:
  jmx-rampup:
    enabled: true
    rampup_addr: 127.0.0.1
    rampup_port: 6000
    rampup_pass: change-me
execution:
  - executor: jmeter
    scenario:
      script: plan.jmx
```

```sh
miniperf jmx-rampup.yaml
```

Each new target is logged and appended to `rampup.out` in artifacts.

## Settings

Set these under `modules.jmx-rampup`. The keys use underscores.

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `enabled` | boolean, `false` | Without it the service does nothing. |
| `rampup_addr` | `localhost`, `127.0.0.1` or `::1`, `localhost` | Controller host. |
| `rampup_port` | integer, `6000` | Controller port. |
| `rampup_pass` | string, `miniperf` | Shared key. Replace it before use. |

The controller speaks Python's `multiprocessing.connection` protocol and sends `concurrency`, `ramp_up_duration` in minutes and `ramp_up_steps`. MiniPerf polls every 500 ms and also sets `BM_CTG_Steps` to 1.

## Limits and errors

- At most 100,000 users or steps per command.
- A failed handshake or bad command stops polling, is written to `rampup.err` and does not fail the run. A refused connection is retried.
- A thread group with a fixed thread count does not change.

## Related

- [Services at a glance](../../../../docs/services.md)
- [Run JMeter tests](../../../guides/jmeter.md)
