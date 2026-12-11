# Generated workload controls

Live control is opt-in. The local CLI control channel applies to a running generated workload, and an acknowledgement describes what the native runner actually observed. A request can be rejected or partially applied; a requested target alone does not establish that work has drained.

For a generated JMeter workload, select a positive hold period and an initial concurrency no greater than `max-vus`. Supply an absolute directory containing the pinned `casutg-3.1.1.jar` and `cmn-0.6.jar` plugins. The runner verifies their digests before launch. The generated plan uses one instrumented concurrency thread group; imported JMX files are not eligible. The real grow path is qualified on Linux. Other platforms and safe shrink/drain require their own qualification.

```yaml
execution:
  - executor: jmeter
    scenario: smoke
    concurrency: 2
    hold-for: 30s
    live-control:
      max-vus: 8
      plugins-dir: /opt/miniperf/jmeter-plugins
scenarios:
  smoke:
    requests:
      - https://example.test/
```

Generated k6 live control uses the same positive hold period and `max-vus` without `plugins-dir`. It requires Linux child-listener verification. Neither native live mode accepts a script or a simultaneous iteration limit. `max-vus` defaults to one. Runtime prerequisites and native observations are checked separately from the configuration schema.

Generated k6 workloads can instead opt into `cohort-control` with finite `iterations` and `max-vus` up to 1000. This mode cannot be combined with `live-control` or `hold-for`; it controls case admission, rather than changing a native executor's VU setting. Both modes require initial concurrency no greater than the configured maximum. The `live-control-config` and `cohort-control-config` catalog entries describe these explicit extensions without changing the legacy unversioned configuration grammar. Linux is the currently exercised platform for these controls.
